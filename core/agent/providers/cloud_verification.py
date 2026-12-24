"""Sanitized, non-generative cloud model verification and runtime health cache."""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

import requests

from core.agent.model_catalog import get_model_profile

CloudStatus = Literal[
    "configured",
    "verifying",
    "verified",
    "unauthorized",
    "model_unavailable",
    "rate_limited",
    "quota_exhausted",
    "billing_blocked",
    "provider_unreachable",
    "provider_error",
]
StatusSource = Literal["configuration", "verification", "request"]

_SUCCESS_TTL = timedelta(minutes=10)
_TRANSIENT_TTL = timedelta(minutes=1)
_ACCOUNT_TTL = timedelta(minutes=5)
_LOCK = threading.Lock()
_IN_FLIGHT: set[str] = set()
_CACHE: dict[str, "CloudStatusRecord"] = {}


@dataclass(frozen=True, slots=True)
class CloudStatusRecord:
    status: CloudStatus
    reason: str | None
    checked_at: datetime
    expires_at: datetime
    source: StatusSource


def _route_cache_key(*, provider: str, model: str) -> str:
    return f"{provider}:{model}"


def cloud_status(model_id: str) -> CloudStatusRecord:
    """Return the configured fallback or a non-expired sanitized status."""
    profile = get_model_profile(model_id)
    if profile is None or profile.runtime != "cloud":
        raise ValueError("Cloud status requires a registered cloud model.")
    cache_key = _route_cache_key(provider=profile.provider, model=profile.model_id)
    now = _now()
    with _LOCK:
        cached = _CACHE.get(cache_key)
        if cached is not None and cached.expires_at > now:
            return cached
        if cached is not None:
            _CACHE.pop(cache_key, None)
        if cache_key in _IN_FLIGHT:
            return CloudStatusRecord("verifying", None, now, now + _TRANSIENT_TTL, "verification")
    return CloudStatusRecord("configured", None, now, now, "configuration")


def verify_cloud_model(model_id: str) -> CloudStatusRecord:
    """Force a bounded model-metadata probe and cache its sanitized result."""
    model_profile = get_model_profile(model_id)
    if model_profile is None or model_profile.runtime != "cloud":
        raise ValueError("Cloud verification requires a credential-backed cloud model.")
    if model_profile.credential_env is None:
        raise ValueError("Cloud verification requires configured credentials.")
    api_key = os.getenv(model_profile.credential_env)
    if not api_key:
        raise ValueError("Cloud verification requires configured credentials.")

    cache_key = _route_cache_key(
        provider=model_profile.provider,
        model=model_profile.model_id,
    )
    with _LOCK:
        if cache_key in _IN_FLIGHT:
            raise RuntimeError("Cloud verification is already in progress.")
        _IN_FLIGHT.add(cache_key)
    try:
        status, reason = _probe_model(
            model_profile.provider, model_profile.model_id, api_key
        )
        record = _record(status, reason, "verification")
        with _LOCK:
            previous = _CACHE.get(cache_key)
            if (
                status == "verified"
                and previous is not None
                and previous.source == "request"
                and previous.status in {"quota_exhausted", "billing_blocked"}
                and previous.expires_at > _now()
            ):
                # Metadata access does not prove inference quota or billing health.
                return previous
            _CACHE[cache_key] = record
        return record
    finally:
        with _LOCK:
            _IN_FLIGHT.discard(cache_key)


def record_cloud_request_success(
    *,
    provider: str,
    model: str,
) -> None:
    """A completed inference is stronger evidence than a metadata probe."""
    cache_key = _route_cache_key(provider=provider, model=model)
    record = _record("verified", None, "request")
    with _LOCK:
        _CACHE[cache_key] = record


def record_cloud_request_failure(
    exc: BaseException,
    *,
    provider: str,
    model: str,
) -> None:
    """Remember only conservative provider failure categories, never raw content."""
    status, reason = classify_provider_failure(exc)
    profile = get_model_profile(model)
    if profile and profile.openrouter_endpoint and status in {"unauthorized", "model_unavailable"}:
        reason = "Check your OpenRouter key, Vertex access and privacy policies, or select another model."
    if status is None:
        return
    cache_key = _route_cache_key(provider=provider, model=model)
    record = _record(status, reason, "request")
    with _LOCK:
        _CACHE[cache_key] = record


def clear_cloud_status_cache() -> None:
    """Test-only cache reset."""
    with _LOCK:
        _CACHE.clear()
        _IN_FLIGHT.clear()


def classify_provider_failure(exc: BaseException) -> tuple[CloudStatus | None, str | None]:
    """Classify only explicit provider information into stable HUD states."""
    status_code = getattr(exc, "status_code", None)
    if not isinstance(status_code, int):
        response = getattr(exc, "response", None)
        status_code = getattr(response, "status_code", None)
        if not isinstance(status_code, int):
            status_code = getattr(exc, "code", None)

    text = _exception_text(exc).lower()
    if status_code == 401:
        return "unauthorized", "Provider rejected the configured credentials."
    if status_code == 403:
        return "unauthorized", "Provider denied access to this agent."
    if status_code == 404:
        return "model_unavailable", "Configured model is not available to this provider account."
    if "billing" in text or "payment" in text or "failed_precondition" in text:
        return "billing_blocked", "Provider reported a billing or account prerequisite."
    if "insufficient_quota" in text or "quota exhausted" in text or "credit balance" in text:
        return "quota_exhausted", "Provider reported exhausted quota or credits."
    if status_code == 429:
        return "rate_limited", "Provider rate limit is currently active."
    if isinstance(exc, (requests.ConnectionError, requests.Timeout)):
        return "provider_unreachable", "Provider could not be reached."
    if status_code is not None and status_code >= 500:
        return "provider_unreachable", "Provider service is temporarily unavailable."
    return None, None


def _probe_model(provider: str, model: str, api_key: str) -> tuple[CloudStatus, str | None]:
    if provider == "gemini":
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}"
        headers = {"x-goog-api-key": api_key}
    elif provider == "openrouter":
        return _probe_openrouter_zdr_model(model, api_key)
    else:
        return "provider_error", "Agent has no supported cloud verification probe."

    try:
        response = requests.get(url, headers=headers, timeout=5)
    except (requests.ConnectionError, requests.Timeout):
        return "provider_unreachable", "Provider could not be reached."
    except requests.RequestException:
        return "provider_error", "Provider verification request failed."

    if response.ok:
        return "verified", None
    return _classify_http_failure(response.status_code, _response_code(response))


def _probe_openrouter_zdr_model(model: str, api_key: str) -> tuple[CloudStatus, str | None]:
    """Check the public route listing without inferring account eligibility or billing."""
    try:
        response = requests.get(
            "https://openrouter.ai/api/v1/endpoints/zdr",
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=5,
        )
    except (requests.ConnectionError, requests.Timeout):
        return "provider_unreachable", "Provider could not be reached."
    except requests.RequestException:
        return "provider_error", "Provider verification request failed."
    if not response.ok:
        return _classify_http_failure(response.status_code, _response_code(response))
    try:
        payload = response.json()
    except ValueError:
        return "provider_error", "Provider returned an invalid ZDR endpoint response."
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        return "provider_error", "Provider returned an invalid ZDR endpoint response."
    profile = get_model_profile(model)
    endpoint = profile.openrouter_endpoint if profile else None
    if _zdr_payload_contains_model(payload, model, endpoint):
        return "verified", None
    if endpoint:
        return "model_unavailable", "Required Vertex route is unavailable. Check OpenRouter policies or select another model."
    return "model_unavailable", "Configured model has no currently available ZDR route."


def _zdr_payload_contains_model(payload: object, model: str, endpoint: str | None = None) -> bool:
    """Return true only for an exact model id reported by the ZDR endpoint."""
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        return False
    for row in rows:
        if not isinstance(row, dict):
            continue
        if endpoint:
            if row.get("model_id") == model and row.get("tag") == endpoint:
                return True
            continue
        for key in ("model", "model_id", "id", "slug"):
            if row.get(key) == model:
                return True
        models = row.get("models")
        if isinstance(models, list) and model in models:
            return True
    return False


def _classify_http_failure(status_code: int, code: str | None) -> tuple[CloudStatus, str]:
    normalized = (code or "").lower()
    if status_code == 401:
        return "unauthorized", "Provider rejected the configured credentials."
    if status_code == 403:
        return "unauthorized", "Provider denied access to this agent."
    if status_code == 404:
        return "model_unavailable", "Configured model is not available to this provider account."
    if "billing" in normalized or "payment" in normalized or "failed_precondition" in normalized:
        return "billing_blocked", "Provider reported a billing or account prerequisite."
    if "insufficient_quota" in normalized or "quota" in normalized or "credit" in normalized:
        return "quota_exhausted", "Provider reported exhausted quota or credits."
    if status_code == 429:
        return "rate_limited", "Provider rate limit is currently active."
    if status_code >= 500:
        return "provider_unreachable", "Provider service is temporarily unavailable."
    return "provider_error", "Provider rejected the verification request."


def _record(status: CloudStatus, reason: str | None, source: StatusSource) -> CloudStatusRecord:
    ttl = _SUCCESS_TTL
    if status in {"rate_limited", "provider_unreachable", "provider_error"}:
        ttl = _TRANSIENT_TTL
    elif status in {"quota_exhausted", "billing_blocked"}:
        ttl = _ACCOUNT_TTL
    now = _now()
    return CloudStatusRecord(status, reason, now, now + ttl, source)


def _response_code(response: requests.Response) -> str | None:
    try:
        payload = response.json()
    except ValueError:
        return None
    if not isinstance(payload, dict):
        return None
    error = payload.get("error")
    if isinstance(error, dict):
        for key in ("code", "type", "status"):
            value = error.get(key)
            if isinstance(value, str):
                return value
    for key in ("code", "status"):
        value = payload.get(key)
        if isinstance(value, str):
            return value
    return None


def _exception_text(exc: BaseException) -> str:
    body = getattr(exc, "body", None)
    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, dict):
            return " ".join(str(error.get(key) or "") for key in ("code", "type", "status"))
    return " ".join(str(getattr(exc, key, "") or "") for key in ("code", "type"))


def _now() -> datetime:
    return datetime.now(UTC)
