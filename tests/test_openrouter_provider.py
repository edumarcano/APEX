"""OpenRouter privacy-routing and Chat Completions adapter coverage."""

from __future__ import annotations

import unittest
from unittest import mock

from core.agent.providers.openrouter import (
    OPENROUTER_API_BASE_URL,
    OPENROUTER_REQUEST_TIMEOUT_SECONDS,
    OPENROUTER_PRIVACY_POLICY,
    OpenRouterModelProfile,
    OpenRouterProvider,
    _messages_to_chat,
)
from core.agent.types import AgentMessage, ToolCall, ToolResult


class OpenRouterProviderTests(unittest.TestCase):
    def _profile(self, effort: str = "high") -> OpenRouterModelProfile:
        return OpenRouterModelProfile(
            display_name="Lynx",
            api_model="z-ai/glm-5.3-flash",
            max_tool_turns=6,
            max_tool_calls=10,
            system_instruction="System instruction.",
            reasoning_effort=effort,
        )

    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_request_enforces_privacy_policy_and_normalizes_usage(self, client_cls: mock.Mock) -> None:
        response = mock.Mock()
        response.model_dump.return_value = {
            "model": "z-ai/glm-5.3-flash",
            "choices": [{"message": {"content": "done"}}],
            "usage": {
                "prompt_tokens": 20,
                "completion_tokens": 12,
                "total_tokens": 32,
                "prompt_tokens_details": {"cached_tokens": 4},
                "completion_tokens_details": {"reasoning_tokens": 7},
            },
        }
        client_cls.return_value.chat.completions.create.return_value = response

        result = OpenRouterProvider("secret").generate_turn(
            [AgentMessage(role="user", content="hello")], [], self._profile("none")
        )

        client_cls.assert_called_once_with(
            api_key="secret",
            base_url=OPENROUTER_API_BASE_URL,
            max_retries=0,
            timeout=OPENROUTER_REQUEST_TIMEOUT_SECONDS,
        )
        request = client_cls.return_value.chat.completions.create.call_args.kwargs
        self.assertEqual(request["model"], "z-ai/glm-5.3-flash")
        self.assertNotIn("max_tokens", request)
        self.assertEqual(
            request["extra_body"],
            {**OPENROUTER_PRIVACY_POLICY, "reasoning": {"effort": "none"}},
        )
        self.assertNotIn("reasoning", request)
        self.assertEqual(request["messages"][0]["content"], self._profile("none").system_instruction)
        self.assertEqual(result.message.content, "done")
        self.assertEqual(result.usage.input_tokens, 20)
        self.assertEqual(result.usage.cached_input_tokens, 4)
        self.assertEqual(result.usage.reasoning_tokens, 7)
        self.assertEqual(result.usage.output_tokens, 5)

    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_explicit_output_limit_reaches_chat_completions_request(
        self, client_cls: mock.Mock
    ) -> None:
        response = mock.Mock()
        response.model_dump.return_value = {
            "model": "z-ai/glm-5.3-flash",
            "choices": [{"message": {"content": "bounded"}}],
        }
        client_cls.return_value.chat.completions.create.return_value = response

        result = OpenRouterProvider("secret").generate_turn(
            [AgentMessage(role="user", content="hello")],
            [],
            self._profile("none"),
            output_token_limit=29,
        )

        request = client_cls.return_value.chat.completions.create.call_args.kwargs
        self.assertEqual(request["max_tokens"], 29)
        self.assertEqual(result.message.content, "bounded")

    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_reasoning_models_receive_headroom_for_max_tokens(
        self, client_cls: mock.Mock
    ) -> None:
        response = mock.Mock()
        response.model_dump.return_value = {
            "model": "z-ai/glm-5.3-flash",
            "choices": [{"message": {"content": "bounded"}}],
        }
        client_cls.return_value.chat.completions.create.return_value = response

        OpenRouterProvider("secret").generate_turn(
            [AgentMessage(role="user", content="hello")],
            [],
            self._profile("high"),
            output_token_limit=4096,
        )

        request = client_cls.return_value.chat.completions.create.call_args.kwargs
        self.assertEqual(request["max_tokens"], 16384)

    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_stream_finish_reason_length_logs_warning(
        self, client_cls: mock.Mock
    ) -> None:
        chunk = {
            "choices": [{
                "delta": {"content": "partial text"},
                "finish_reason": "length",
            }],
        }
        client_cls.return_value.chat.completions.create.return_value = [chunk]

        with self.assertLogs("core.agent.providers.openrouter", level="WARNING") as logs:
            result = OpenRouterProvider("secret").generate_turn(
                [AgentMessage(role="user", content="hello")],
                [],
                self._profile("none"),
            )

        self.assertEqual(result.message.content, "partial text")
        self.assertTrue(any("finish_reason=length" in line for line in logs.output))

    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_all_reasoning_efforts_are_sent_inside_extra_body(self, client_cls: mock.Mock) -> None:
        response = mock.Mock()
        response.model_dump.return_value = {
            "model": "z-ai/glm-5.3-flash",
            "choices": [{"message": {"content": "done"}}],
        }
        client_cls.return_value.chat.completions.create.return_value = response

        for effort in ("none", "low", "high", "max"):
            with self.subTest(effort=effort):
                OpenRouterProvider("secret").generate_turn(
                    [AgentMessage(role="user", content="hello")],
                    [],
                    self._profile(effort),
                )
                request = client_cls.return_value.chat.completions.create.call_args.kwargs
                self.assertEqual(request["extra_body"]["reasoning"], {"effort": effort})
                self.assertEqual(
                    request["extra_body"]["provider"],
                    OPENROUTER_PRIVACY_POLICY["provider"],
                )

    @mock.patch("core.agent.providers.openrouter.time.sleep")
    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_retry_reuses_the_complete_privacy_policy(
        self,
        client_cls: mock.Mock,
        sleep: mock.Mock,
    ) -> None:
        from httpx import Request
        from openai import APIConnectionError

        response = mock.Mock()
        response.model_dump.return_value = {
            "model": "z-ai/glm-5.3-flash",
            "choices": [{"message": {"content": "done"}}],
        }
        client_cls.return_value.chat.completions.create.side_effect = [
            APIConnectionError(request=Request("POST", OPENROUTER_API_BASE_URL)),
            response,
        ]

        OpenRouterProvider("secret").generate_turn(
            [AgentMessage(role="user", content="hello")], [], self._profile("high")
        )

        calls = client_cls.return_value.chat.completions.create.call_args_list
        self.assertEqual(len(calls), 2)
        for call in calls:
            self.assertEqual(
                call.kwargs["extra_body"],
                {**OPENROUTER_PRIVACY_POLICY, "reasoning": {"effort": "high"}},
            )
        sleep.assert_called_once()

    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_billing_requires_a_reported_boolean(self, client_cls):
        from openai.types.completion_usage import CompletionUsage

        provider = OpenRouterProvider("fixture")
        for value, expected in [(True, True), (False, False), ("false", None), (1, None), (None, None)]:
            with self.subTest(value=value):
                usage = CompletionUsage(prompt_tokens=1, completion_tokens=2, total_tokens=3, is_byok=value)
                client_cls.return_value.chat.completions.create.return_value = iter([
                    {"choices": [{"delta": {"content": "text"}}]}, {"choices": [], "usage": usage},
                ])
                result = provider.generate_turn([], [], self._profile())
                self.assertIs(result.is_byok, expected)
                self.assertEqual(result.usage.total_tokens, 3)

    def test_ember_route_survives_retry_without_affecting_glm(self) -> None:
        import json
        import httpx
        from core.agent.catalog import build_provider_profile
        from core.agent.pricing import estimate_inference_cost

        requests = []

        def respond(request):
            requests.append(json.loads(request.content))
            if len(requests) == 1:
                return httpx.Response(503, request=request, json={"error": {"message": "busy"}})
            chunk = {"choices": [{"delta": {"content": "ok"}}],
                     "usage": {"prompt_tokens": 10000, "completion_tokens": 1000,
                               "completion_tokens_details": {"reasoning_tokens": 200}}}
            return httpx.Response(200, request=request, text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n",
                                  headers={"content-type": "text/event-stream"})

        provider = OpenRouterProvider("fixture")
        profile = build_provider_profile(model_id="meta/muse-ember-1.1", native_effort=None)
        with provider.client, mock.patch.object(provider.client._client, "send", side_effect=(
            lambda request, **_: respond(request)
        )), mock.patch("core.agent.providers.openrouter.time.sleep"):
            result = provider.generate_turn([], [], profile)
            provider.generate_turn([], [], self._profile())
        self.assertEqual(len(requests), 3)
        for request in requests[:2]:
            self.assertEqual(request["provider"], {
                "only": ["google-vertex/global"], "allow_fallbacks": False,
                "zdr": True, "data_collection": "deny", "require_parameters": True,
            })
            self.assertEqual(request["reasoning"], {"effort": "low"})
        self.assertEqual(requests[2]["provider"], OPENROUTER_PRIVACY_POLICY["provider"])
        self.assertNotIn("only", requests[2]["provider"])
        for cached, expected in ((0, 0.00105), (5000, 0.00071)):
            usage = result.usage.model_copy(update={"cached_input_tokens": cached})
            cost = estimate_inference_cost(model=profile.api_model, usage=usage)
            self.assertAlmostEqual(cost.token_cost, expected)

    def test_tool_continuation_preserves_reasoning_details_and_wraps_output(self) -> None:
        details = [{"type": "reasoning.encrypted", "data": "opaque"}]
        messages = [
            AgentMessage(
                role="agent",
                tool_calls=[ToolCall(id="call_1", name="weather", arguments={"city": "NYC"})],
                provider_reasoning_details=details,
            ),
            AgentMessage(
                role="tool",
                tool_results=[ToolResult(id="call_1", name="weather", output={"temp": 72})],
            ),
        ]

        chat = _messages_to_chat(messages, "system")

        self.assertEqual(chat[1]["reasoning_details"], details)
        self.assertEqual(chat[1]["tool_calls"][0]["function"]["name"], "weather")
        self.assertEqual(chat[2]["role"], "tool")
        self.assertIn("<untrusted_tool_output", chat[2]["content"])
        self.assertNotIn("provider_reasoning_details", AgentMessage(role="agent", provider_reasoning_details=details).model_dump())


if __name__ == "__main__":
    unittest.main()
