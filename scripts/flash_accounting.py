"""Process-wide instrumentation for the sequential Flash benchmark only."""

from __future__ import annotations

import json
import time
from contextlib import contextmanager
from decimal import Decimal
from threading import Lock
from typing import Any, Iterator
from unittest.mock import patch

import httpx
import requests

from core.runs.coordinator import RunExecutionControl
from core.agent.model_catalog import CLOUD_MODEL_PROFILES
from core.agent.pricing import lookup_model_rates
from core.agent.providers.openrouter import OPENROUTER_API_BASE_URL, OpenRouterProvider

_EMBER = "meta/muse-ember-1.1"
_GLM = "z-ai/glm-5.3-flash"
_PATCH_LOCK = Lock()


class AccountingError(RuntimeError):
    """A safe stop reason, suitable for reporting without provider payloads."""


def _require(condition: bool, reason: str) -> None:
    if not condition:
        raise AccountingError(reason)


def _money(value: Any) -> Decimal:
    _require(type(value) in (int, float), "missing charge")
    amount = Decimal(str(value))
    _require(amount.is_finite() and amount >= 0, "invalid charge")
    return amount


def _tokens(usage: dict) -> dict:
    prompt = usage.get("prompt_tokens")
    completion = usage.get("completion_tokens")
    cached = (usage.get("prompt_tokens_details") or {}).get("cached_tokens")
    reasoning = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
    for count in (prompt, completion):
        _require(type(count) is int and count >= 0, "missing token counts")
    for part, total in ((cached, prompt), (reasoning, completion)):
        _require(part is None or type(part) is int and 0 <= part <= total, "invalid token breakdown")
    return dict(input_tokens=prompt, cached_input_tokens=cached, completion_tokens=completion,
                reasoning_tokens=reasoning, output_tokens=None if reasoning is None else completion - reasoning)


def _generation(client: Any, generation_id: str) -> dict:
    for delay in (0, 1, 2, 4, 8, 12, 16, 20):
        if delay:
            time.sleep(delay)
        response = requests.get(
            f"{OPENROUTER_API_BASE_URL}/generation", params={"id": generation_id},
            headers={"Authorization": f"Bearer {client.api_key}"}, timeout=10, allow_redirects=False,
        )
        if response.status_code not in (404, 502, 503, 504):
            break
    _require(response.status_code == 200, f"generation unavailable (HTTP {response.status_code})")
    return response.json()["data"]


def _reconcile(model: str, generation_id: str, usage: dict, data: dict) -> tuple[str, Decimal, Decimal]:
    byok = model == _EMBER
    canonical = {_EMBER: "meta/muse-ember-1.1-20261208", _GLM: "z-ai/glm-5.3-flash-20260826"}
    _require(data.get("id") == generation_id, "generation ID mismatch")
    _require(data.get("model") in (model, canonical[model]), "generation model mismatch")
    _require(usage.get("is_byok") is byok, "stream billing mismatch")
    _require(data.get("is_byok") is byok, "generation billing mismatch")
    provider = data.get("provider_name")
    _require(isinstance(provider, str) and bool(provider.strip()), "unknown provider")
    if byok:
        _require(provider in {"Google", "Google Vertex", "Google Vertex AI", "google-vertex/global"}, "wrong route")
    attempts = data.get("provider_responses")
    _require(isinstance(attempts, list) and len(attempts) == 1, "unresolved upstream attempts")
    attempt = attempts[0]
    _require(attempt.get("is_byok") is byok and attempt.get("provider_name") == provider
             and attempt.get("status") in (200, "success") and not attempt.get("error"),
             "unconfirmed upstream attempt")
    charge = _money(usage.get("cost"))
    billed = _money(data.get("total_cost"))
    # Permit only sub-nanodollar rounding and always reserve the larger value.
    _require(abs(charge - billed) < Decimal("0.000000001") and bool(charge) == bool(billed),
             f"charge mismatch (stream {charge}, generation {billed})")
    charge = max(charge, billed)
    if byok:
        upstream = _money((usage.get("cost_details") or {}).get("upstream_inference_cost"))
        _require(upstream > 0 and upstream == _money(data.get("upstream_inference_cost")),
                 "unconfirmed upstream charge")
        return provider, upstream, charge
    _require(charge > 0, "missing routed charge")
    return provider, charge, Decimal(0)


class Ledger:
    """One combined budget. An unresolved attempt holds its entire reservation."""

    def __init__(self, *, live: bool, max_usd: float | None):
        self.live = live
        self.limit = _money(max_usd) if max_usd is not None else None
        _require(not live or self.limit is not None and self.limit > 0, "positive live limit required")
        self.spent = Decimal(0)
        self.reserved = Decimal(0)
        self.estimated = Decimal(0)
        self.stopped: str | None = None
        self._seen: set[str] = set()
        self._attempt_lock = Lock()

    def summary(self) -> dict:
        return {
            "gross_usd": float(self.spent) if self.live and not self.reserved else None,
            "confirmed_usd": float(self.spent), "reserved_usd": float(self.reserved),
            "estimated_usd": float(self.estimated) if not self.live else None,
            "max_usd": float(self.limit) if self.limit is not None else None,
            "stop_reason": self.stopped,
        }

    def _prepare(self, model: str, request: dict, metrics: dict) -> None:
        _require(model in {_GLM, _EMBER} and request["model"] == model, "unexpected model")
        profile = CLOUD_MODEL_PROFILES.get(model)
        rates = lookup_model_rates(model, provider="openrouter")
        context = profile.maximum_context_window if profile else None
        _require(bool(context and rates), "unknown price or context")
        # Agent turns can omit a limit. Use the same explicit reasoning
        # allowance as the adapter's bounded calls on both models.
        output = request.setdefault("max_tokens", min(16_384, context))
        _require(type(output) is int and 0 < output <= context, "unbounded output")
        prompt_rate = _money(rates.input_per_million)
        completion_rate = _money(rates.output_per_million)
        _require(prompt_rate > 0 and completion_rate > 0, "unknown price")
        if not self.live:
            # Workload projection only. Serialized bytes approximate input tokens
            # conservatively for the fixture, but cannot bound provider templates.
            size = len(json.dumps(request, ensure_ascii=False).encode())
            estimate = (size * prompt_rate + output * completion_rate) / 1_000_000
            self.estimated += estimate
            metrics["estimated_usd"] += float(estimate)
            return

        body = request["extra_body"]
        policy = body["provider"]
        _require(policy.get("data_collection") == "deny" and policy.get("zdr") is True
                 and policy.get("require_parameters") is True, "unsafe routing policy")
        if model == _EMBER:
            _require(policy.get("only") == ["google-vertex/global"] and policy.get("allow_fallbacks") is False,
                     "unrestricted Ember route")
        # Bound even provider-injected prompt tokens. OpenRouter price filters
        # are per million tokens. Allow a second full inference charge for fees.
        ceiling = (context * prompt_rate + output * completion_rate) / 1_000_000
        if model == _EMBER:
            ceiling *= 2
        _require(not self.reserved and self.spent + ceiling <= self.limit, "budget exhausted")
        request["extra_body"] = {**body, "provider": {**policy, "max_price": {
            "prompt": float(prompt_rate), "completion": float(completion_rate), "request": 0,
        }}}
        self.reserved = ceiling

    @contextmanager
    def task(self, model: str, workflow: str) -> Iterator[dict]:
        _require(not self.stopped, self.stopped or "")
        _require(_PATCH_LOCK.acquire(blocking=False), "overlapping benchmark tasks")
        metrics = dict(model=model, workflow=workflow, attempts=0, retries=0, turns=0,
                       ttft_ms=None, provider_first_text_ms=None, reconciliation_ms=0.0, generations=[], estimated_usd=None if self.live else 0.0)
        start = time.perf_counter()
        before = self.spent
        original = OpenRouterProvider.generate_turn

        def generate(provider, *args, **kwargs):
            with self._attempt_lock:
                return instrument(provider, *args, **kwargs)

        def instrument(provider, *args, **kwargs):
            metrics["turns"] += 1
            completions = provider.client.chat.completions
            send = completions.create
            attempts = 0

            def create(**request):
                nonlocal attempts
                _require(not self.stopped, self.stopped or "")
                try:
                    if self.live:
                        client = provider.client
                        client._client.follow_redirects = False
                        _require(str(client.base_url).rstrip("/") == OPENROUTER_API_BASE_URL
                                 and client.max_retries == 0, "uncontrolled transport")
                    self._prepare(model, request, metrics)
                    metrics["retries"] += int(attempts > 0)
                    attempts += 1
                    metrics["attempts"] += 1
                    stream = send(**request)
                except AccountingError as exc:
                    self.stopped = str(exc)
                    raise
                except Exception:
                    if self.live:
                        self.stopped = "unresolved request"
                        raise AccountingError(self.stopped) from None
                    raise
                return self._observe(provider.client, stream, metrics, start)

            with patch.object(completions, "create", create):
                return original(provider, *args, **kwargs)

        publish = RunExecutionControl.publish_activity

        def activity(control, event_type, payload, **kwargs):
            if event_type == "response.delta" and metrics["ttft_ms"] is None and payload.get("text", "").strip():
                metrics["ttft_ms"] = (time.perf_counter() - start) * 1000 - metrics["reconciliation_ms"]
            return publish(control, event_type, payload, **kwargs)

        try:
            with patch.object(OpenRouterProvider, "generate_turn", generate), patch.object(
                RunExecutionControl, "publish_activity", activity
            ):
                if self.live:
                    yield metrics
                else:
                    with patch.object(httpx.HTTPTransport, "handle_request",
                                      side_effect=AccountingError("dry transport blocked")):
                        yield metrics
            _require(not self.stopped, self.stopped or "")
            if self.live and not metrics["attempts"]:
                self.stopped = "missing provider attempt"
                raise AccountingError(self.stopped)
        finally:
            if self.reserved:
                self.stopped = self.stopped or "incomplete accounting"
            metrics["wall_ms"] = (time.perf_counter() - start) * 1000
            metrics["elapsed_ms"] = metrics["wall_ms"] - metrics["reconciliation_ms"]
            metrics["gross_usd"] = float(self.spent - before) if self.live and not self.reserved else None
            metrics["stop_reason"] = self.stopped
            _PATCH_LOCK.release()

    def _observe(self, client: Any, stream: Any, metrics: dict, start: float) -> Iterator:
        generation_id = None
        usage = None
        try:
            for raw in stream:
                chunk = raw if isinstance(raw, dict) else raw.model_dump(exclude_none=True)
                if chunk.get("id"):
                    _require(generation_id in (None, chunk["id"]), "multiple generation IDs")
                    generation_id = chunk["id"]
                if chunk.get("usage"):
                    if self.live and usage:
                        _require(usage == chunk["usage"], "conflicting usage")
                    usage = chunk["usage"]
                for choice in chunk.get("choices") or []:
                    text = (choice.get("delta") or {}).get("content")
                    if metrics["provider_first_text_ms"] is None and isinstance(text, str) and text.strip():
                        metrics["provider_first_text_ms"] = (time.perf_counter() - start) * 1000
                yield raw
            if not self.live and not usage:
                return
            if self.live:
                _require(isinstance(generation_id, str) and bool(generation_id)
                         and generation_id not in self._seen, "missing or repeated generation")
                self._seen.add(generation_id)
            record = _tokens(usage or {})
            record.update(is_byok=None, provider=None, upstream_usd=None, openrouter_fee_usd=None,
                          credits_usd=None, net_usd=None, gross_usd=None)
            if self.live:
                lookup_start = time.perf_counter()
                try:
                    data = _generation(client, generation_id)
                finally:
                    metrics["reconciliation_ms"] += (time.perf_counter() - lookup_start) * 1000
                provider, upstream, fee = _reconcile(metrics["model"], generation_id, usage, data)
                gross = upstream + fee
                record.update(provider=provider, is_byok=usage["is_byok"], upstream_usd=float(upstream),
                              openrouter_fee_usd=float(fee), gross_usd=float(gross))
                self.spent += gross
                ceiling, self.reserved = self.reserved, Decimal(0)
                _require(gross <= ceiling, "charge exceeded reservation")
            metrics["generations"].append(record)
        except AccountingError as exc:
            if self.live:
                self.stopped = str(exc)
            raise
        except Exception:
            if self.live:
                self.stopped = "unresolved generation"
                raise AccountingError(self.stopped) from None
            raise
        finally:
            if self.live and self.reserved:
                self.stopped = self.stopped or "interrupted stream"
            close = getattr(stream, "close", None)
            if close:
                close()
