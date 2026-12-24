"""Offline coverage of the Flash runner's provider boundary."""

import json
import unittest
from unittest.mock import patch

import httpx
from openai import APIConnectionError

from core.agent.providers.openrouter import OpenRouterModelProfile, OpenRouterProvider
from scripts.flash_accounting import AccountingError, Ledger, _reconcile

GLM = "z-ai/glm-5.3-flash"
EMBER = "meta/muse-ember-1.1"


def chunks():
    usage = {
        "prompt_tokens": 20, "completion_tokens": 12, "cost": 0.001, "is_byok": False,
        "prompt_tokens_details": {"cached_tokens": 4},
        "completion_tokens_details": {"reasoning_tokens": 7},
    }
    return [
        {"id": "private-id", "choices": [{"delta": {"reasoning": "hidden"}}]},
        {"id": "private-id", "choices": [{"delta": {"content": "private answer"}}], "usage": usage},
        {"id": "private-id", "choices": [], "usage": usage},
    ]


def generation():
    attempt = {"provider_name": "Z.AI", "is_byok": False}
    return dict(attempt, id="private-id", model=GLM, total_cost=0.001, provider_responses=[attempt | {"status": 200}])


class FlashAccountingTests(unittest.TestCase):
    def setUp(self):
        client = self.enterContext(patch("core.agent.providers.openrouter.OpenAI")).return_value
        client.base_url = "https://openrouter.ai/api/v1"
        client.max_retries = 0
        self.send = client.chat.completions.create
        self.send.return_value = chunks()
        self.provider = OpenRouterProvider("fixture")
        self.profile = OpenRouterModelProfile(display_name="GLM", api_model=GLM, max_tool_turns=2,
                                              max_tool_calls=2, system_instruction="fixture",
                                              reasoning_effort="low")
        self.get = self.enterContext(patch("scripts.flash_accounting.requests.get"))
        self.get.return_value.status_code = 200
        self.get.return_value.json.return_value = {"data": generation()}

    def turn(self):
        return self.provider.generate_turn([], [], self.profile, output_token_limit=100)

    def test_sdk_stream_and_generation_are_accounted_once(self):
        # Exercise the actual SDK's serialized request and typed chunks.
        from openai import OpenAI

        bodies = []

        def respond(request):
            bodies.append(json.loads(request.content))
            payload = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks())
            return httpx.Response(200, text=payload + "data: [DONE]\n\n",
                                  headers={"content-type": "text/event-stream"})

        client = self.enterContext(OpenAI(api_key="fixture", max_retries=0,
                                         base_url="https://openrouter.ai/api/v1",
                                         http_client=httpx.Client(transport=httpx.MockTransport(respond))))
        self.provider.client = client
        ledger = Ledger(live=True, max_usd=1)
        with ledger.task(GLM, "query") as metrics:
            self.turn()
        self.assertEqual(bodies[0]["max_tokens"], 16384)
        self.assertIn("max_price", bodies[0]["provider"])
        self.assertTrue(bodies[0]["provider"]["zdr"])
        self.assertEqual(metrics["gross_usd"], 0.001)
        self.assertIsNotNone(metrics["provider_first_text_ms"])
        self.assertIsNone(metrics["ttft_ms"])
        self.assertAlmostEqual(metrics["wall_ms"], metrics["elapsed_ms"] + metrics["reconciliation_ms"])
        record, = metrics["generations"]
        self.assertEqual((record["input_tokens"], record["cached_input_tokens"]), (20, 4))
        self.assertEqual((record["output_tokens"], record["reasoning_tokens"]), (5, 7))
        self.assertIsNone(record["net_usd"])
        self.assertNotIn("private", json.dumps(metrics))
        self.assertNotIn("hidden", json.dumps(metrics))
        with self.assertRaises(AccountingError), ledger.task(GLM, "duplicate"):
            self.turn()
        self.assertEqual(ledger.summary()["confirmed_usd"], 0.001)
        self.get.assert_called_once()

    def test_dry_retry_and_tool_only_turn_need_no_billing_or_text_latency(self):
        self.send.side_effect = [
            APIConnectionError(request=httpx.Request("POST", "https://example.invalid")),
            [{"choices": [{"delta": {"tool_calls": [
                {"id": "call", "function": {"name": "read", "arguments": "{}"}}
            ]}}]}],
        ]
        ledger = Ledger(live=False, max_usd=None)
        with patch("core.agent.providers.openrouter._wait_seconds", return_value=0):
            with ledger.task(GLM, "read") as metrics:
                self.turn()
        self.assertEqual((metrics["attempts"], metrics["retries"]), (2, 1))
        self.assertIsNone(metrics["ttft_ms"])
        self.assertIsNone(metrics["gross_usd"])
        self.assertGreater(ledger.summary()["estimated_usd"], 0)
        self.assertIs(self.provider.client.chat.completions.create, self.send)
        self.get.assert_not_called()

    def test_budget_checks_each_continuation_before_dispatch(self):
        ledger = Ledger(live=True, max_usd=0.166)
        with self.assertRaises(AccountingError), ledger.task(GLM, "read"):
            self.turn()
            self.turn()
        self.send.assert_called_once()
        self.assertEqual(ledger.summary()["confirmed_usd"], 0.001)

    def test_agent_turn_without_limit_has_an_explicit_reserved_cap(self):
        with self.assertRaises(AccountingError), Ledger(live=True, max_usd=0.16).task(GLM, "query"):
            self.provider.generate_turn([], [], self.profile)
        self.send.assert_not_called()
        with Ledger(live=True, max_usd=1).task(GLM, "query"):
            self.provider.generate_turn([], [], self.profile)
        self.assertEqual(self.send.call_args.kwargs["max_tokens"], 16384)

    def test_missing_usage_keeps_reservation_even_if_agent_catches_error(self):
        self.send.return_value = chunks()[:1]
        ledger = Ledger(live=True, max_usd=1)
        with self.assertRaises(AccountingError), ledger.task(GLM, "query"):
            with self.assertRaises(AccountingError):
                self.turn()
        self.assertGreater(ledger.summary()["reserved_usd"], 0)
        self.assertIsNone(ledger.summary()["gross_usd"])
        with self.assertRaises(AccountingError), ledger.task(GLM, "next"):
            self.turn()
        self.send.assert_called_once()

    def test_ember_fee_is_additive_and_cannot_prove_upstream_cost(self):
        attempt = dict(provider_name="Google Vertex", is_byok=True)
        data = dict(attempt, model=EMBER, id="id", upstream_inference_cost=0.01,
                    total_cost=0, provider_responses=[attempt | {"status": 200}])
        usage = dict(is_byok=True, cost=0, cost_details={"upstream_inference_cost": 0.01})
        _, upstream, fee = _reconcile(EMBER, "id", usage, data)
        self.assertEqual(float(upstream + fee), 0.01)
        for change in ({"is_byok": 1}, {"provider_responses": []}, {"provider_name": "other"},
                       {"upstream_inference_cost": 0}, {"total_cost": 0.01}):
            with self.subTest(change=change), self.assertRaises(AccountingError):
                _reconcile(EMBER, "id", usage, data | change)

    def test_unresolved_transport_blocks_next_request_and_restores_client(self):
        self.send.side_effect = TimeoutError("private")
        ledger = Ledger(live=True, max_usd=1)
        with self.assertRaises(AccountingError), ledger.task(GLM, "query"):
            self.turn()
        self.assertIs(self.provider.client.chat.completions.create, self.send)
        self.assertNotIn("private", json.dumps(ledger.summary()))
        self.assertGreater(ledger.summary()["reserved_usd"], 0)

    def test_conflicting_usage_cannot_be_replaced_by_the_last_chunk(self):
        stream = chunks()
        stream[-1]["usage"] = stream[-1]["usage"] | {"is_byok": True}
        self.send.return_value = stream
        ledger = Ledger(live=True, max_usd=1)
        with self.assertRaises(AccountingError), ledger.task(GLM, "query"):
            self.turn()
        self.assertIsNone(ledger.summary()["gross_usd"])
        self.get.assert_not_called()

    def test_ember_dry_projection_does_not_authorize_live_routing(self):
        self.profile.api_model = EMBER
        with Ledger(live=False, max_usd=None).task(EMBER, "query") as metrics:
            self.turn()
        self.assertGreater(metrics["estimated_usd"], 0)
        with self.assertRaises(AccountingError), Ledger(live=True, max_usd=1).task(EMBER, "query"):
            self.turn()
        self.send.assert_called_once()

    def test_live_requires_a_known_transport_and_no_hidden_retries(self):
        for field, value in (("base_url", "https://example.invalid"), ("max_retries", 1)):
            with self.subTest(field=field), patch.object(self.provider.client, field, value):
                with self.assertRaises(AccountingError), Ledger(live=True, max_usd=1).task(GLM, "query"):
                    self.turn()
        self.send.assert_not_called()

    def test_redirect_does_not_replay_paid_post(self):
        from openai import OpenAI

        calls = []

        def respond(request):
            calls.append(request.url.host)
            return httpx.Response(307, headers={"location": "https://elsewhere.invalid/"})

        self.provider.client = self.enterContext(OpenAI(
            api_key="fixture", max_retries=0, base_url="https://openrouter.ai/api/v1",
            http_client=httpx.Client(transport=httpx.MockTransport(respond), follow_redirects=True),
        ))
        ledger = Ledger(live=True, max_usd=1)
        with self.assertRaises(AccountingError), ledger.task(GLM, "query"):
            self.turn()
        self.assertEqual(calls, ["openrouter.ai"])
        self.assertGreater(ledger.reserved, 0)

    def test_dated_generation_matches_only_the_correct_catalog_model(self):
        data = generation() | {"model": "z-ai/glm-5.3-flash-20260826", "total_cost": 0.0010000001}
        usage = chunks()[-1]["usage"]
        _, gross, _ = _reconcile(GLM, "private-id", usage, data)
        self.assertEqual(float(gross), data["total_cost"])
        for change in ({"model": "z-ai/glm-5.3-flash-unknown"}, {"total_cost": 0.00101}):
            with self.assertRaises(AccountingError):
                _reconcile(GLM, "private-id", usage, data | change)
