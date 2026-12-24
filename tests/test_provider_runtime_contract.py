"""Provider runtime contract, pricing, retries, and adapter coverage."""

from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from google.genai.errors import APIError

from core.agent.capabilities import CapabilityDescriptor
from core.agent.catalog import (
    model_id_for_local_model_ref,
    build_provider_profile,
    known_local_model_refs,
    resolve_effort,
)
from core.agent.local_runtime.contract import LocalModelProfile, LocalModelRef
from core.agent.loop import is_local_profile, run_agent_loop
from core.agent.pricing import (
    PRICING_VERSION,
    _MODEL_RATES,
    agent_pricing,
    estimate_inference_cost,
)
from core.agent.providers.contract import (
    ProviderStreamEvent,
    ProviderToolEvent,
    ProviderTurnResult,
    is_local_inference_provider,
    merge_token_usage,
    resolve_inference_provider,
)
from core.agent.providers.gemini import GeminiProvider
from core.agent.providers.retries import call_with_bounded_retries
from core.agent.types import AgentMessage, AgentQueryRequest, TokenUsage, ToolCall, ToolResult


from core.agent.model_catalog import get_model_profile

def _concrete_profile(model_id: str = "openai/gpt-6-luna"):
    model_profile = get_model_profile(model_id)
    assert model_profile is not None
    native = resolve_effort(model_profile, None)
    return build_provider_profile(
        native_effort=native,
        local_reasoning_mode=(
            "none"
            if model_profile.runtime == "local"
            else None
        ),
        model_id=model_id,
    )


class ProviderContractTests(unittest.TestCase):
    def test_resolve_inference_provider_for_existing_profiles(self) -> None:
        self.assertEqual(
            resolve_inference_provider(_concrete_profile("gemini-helium")), "gemini"
        )
        self.assertEqual(
            resolve_inference_provider(_concrete_profile("openai/gpt-6-luna")), "openrouter"
        )
        self.assertEqual(
            resolve_inference_provider(_concrete_profile("z-ai/glm-5.3-flash")), "openrouter"
        )
        self.assertEqual(
            resolve_inference_provider(_concrete_profile("gemma-4-E2B-Q4_K_M.gguf")), "llama_cpp"
        )

    def test_local_profile_markers_and_runtime_ids(self) -> None:
        profile = _concrete_profile("gemma-4-E2B-Q4_K_M.gguf")
        self.assertIsInstance(profile, LocalModelProfile)
        self.assertTrue(is_local_inference_provider(profile.provider))
        self.assertTrue(profile.runtime_model_id)
        self.assertTrue(profile.api_model)

        self.assertIn(
            profile.default_context_window,
            profile.allowed_context_windows,
        )
        self.assertGreaterEqual(
            profile.maximum_context_window,
            max(profile.allowed_context_windows),
        )
        self.assertTrue(
            set(profile.high_resource_context_options).issubset(
                profile.allowed_context_windows
            )
        )
        self.assertIn(profile.reasoning_mode, profile.supported_reasoning_modes)
        for context_window in profile.allowed_context_windows:
            selected = build_provider_profile(
                native_effort=None,
                local_context_window=context_window,
                local_reasoning_mode=profile.reasoning_mode,
                model_id=profile.api_model,
            )
            self.assertEqual(selected.context_window, context_window)
            self.assertEqual(
                selected.high_resource,
                context_window in profile.high_resource_context_options,
            )

        self.assertTrue(is_local_inference_provider("llama_cpp"))
        self.assertFalse(is_local_inference_provider("gemini"))
        self.assertFalse(is_local_inference_provider("openrouter"))

    def test_local_model_refs_derive_from_concrete_profiles(self) -> None:
        from core.agent.catalog import local_model_refs_for_model

        for model_id in (
            "gemma-4-E2B-Q4_K_M.gguf",
        ):
            profile = _concrete_profile(model_id)
            self.assertTrue(is_local_profile(profile))
            refs = local_model_refs_for_model(model_id)
            self.assertTrue(refs)
            selected = next(iter(refs))
            self.assertEqual(selected.provider, profile.provider)
            self.assertEqual(model_id_for_local_model_ref(selected), profile.api_model)

        known = known_local_model_refs()
        self.assertTrue(known)
        self.assertIsNone(
            model_id_for_local_model_ref(
                LocalModelRef(provider="llama_cpp", model="unknown-model")
            )
        )

    def test_local_reasoning_mode_reaches_llama_cpp_profile(self) -> None:
        focused = build_provider_profile(
            native_effort=None,
            local_reasoning_mode="focused",
            model_id="gemma-4-E2B-Q4_K_M.gguf",
        )
        self.assertEqual(focused.reasoning_mode, "focused")

    def test_focused_llama_profiles_reserve_completion_headroom(self) -> None:
        profile = build_provider_profile(
            native_effort=None,
            local_reasoning_mode="focused",
            model_id="gemma-4-E2B-Q4_K_M.gguf",
        )
        self.assertEqual(
            (profile.tool_select_max_tokens, profile.final_answer_max_tokens),
            (1536, 1536),
        )

    def test_agent_loop_follows_local_policy_for_local_profile(self) -> None:
        class FakeLocalProfile:
            provider = "llama_cpp"
            runtime = "local"
            display_name = "Fake Local"
            agent_version = "1.0"
            api_model = "fake-local"
            runtime_model_id = "fake-local"
            max_tool_turns = 1
            max_tool_calls = 1
            context_window = 1024
            generation_timeout = 10
            ram_limit = 90.0
            cpu_limit = 90.0
            high_resource = False
            system_instruction = "test"

            def model_dump(self, *args: object, **kwargs: object) -> dict[str, object]:
                return {"api_model": self.api_model}

        profile = FakeLocalProfile()
        self.assertTrue(is_local_profile(profile))

        class Provider:
            def generate_turn(
                self,
                messages,
                tools,
                _profile,
                system_instruction_override=None,
                *,
                execution_control=None,
                stream_observer=None,
                output_schema=None,
            ):
                del (
                    messages,
                    system_instruction_override,
                    execution_control,
                    stream_observer,
                    output_schema,
                )
                self.tools = tools
                return ProviderTurnResult(
                    message=AgentMessage(role="agent", content="ok"),
                    usage=TokenUsage(input_tokens=1, output_tokens=1),
                    provider_ms=1.0,
                )

        provider = Provider()
        response = run_agent_loop(
            AgentQueryRequest(prompt="hello", agent="apex"),
            provider,
            profile,  # type: ignore[arg-type]
        )
        self.assertEqual(provider.tools, [])
        self.assertEqual(response.answer, "ok")
        self.assertIsNone(response.error)
        self.assertIsNotNone(response.local_context_usage)

    def test_loop_passes_the_operational_turn_contract_to_providers(self) -> None:
        class Control:
            def before_model_turn(self) -> None:
                pass

            def after_model_turn(self, _result: ProviderTurnResult) -> None:
                pass

            def before_tool(self) -> None:
                pass

            def after_tool(self) -> None:
                pass

            def before_provider_attempt(self) -> None:
                pass

            def before_retry(self, _retry_number: int = 0) -> None:
                pass

            def remaining_seconds(self) -> float:
                return 30.0

        class Provider:
            def generate_turn(
                self,
                _messages: list[AgentMessage],
                _tools: list[CapabilityDescriptor],
                _profile: object,
                system_instruction_override: str | None = None,
                *,
                execution_control: object | None = None,
                stream_observer: object | None = None,
                output_schema: dict[str, object] | None = None,
            ) -> ProviderTurnResult:
                self.system_instruction_override = system_instruction_override
                self.execution_control = execution_control
                self.stream_observer = stream_observer
                self.output_schema = output_schema
                assert callable(stream_observer)
                stream_observer(ProviderStreamEvent(kind="text", text="done"))
                return ProviderTurnResult(
                    message=AgentMessage(role="agent", content="done")
                )

        provider = Provider()
        control = Control()
        events: list[ProviderStreamEvent] = []
        output_schema = {"type": "object"}
        profile = _concrete_profile("gemini-helium").model_copy(
            update={"max_tool_turns": 1}
        )

        response = run_agent_loop(
            AgentQueryRequest(prompt="hello", agent="apex"),
            provider,
            profile,
            system_instruction_override="override",
            execution_control=control,
            stream_observer=events.append,
            output_schema=output_schema,
        )

        self.assertEqual(response.answer, "done")
        self.assertTrue(provider.system_instruction_override.startswith("override"))
        self.assertIs(provider.execution_control, control)
        self.assertEqual(provider.output_schema, output_schema)
        self.assertEqual(events, [ProviderStreamEvent(kind="text", text="done")])

    def test_merge_token_usage_sums_nullable_fields(self) -> None:
        merged = merge_token_usage(
            TokenUsage(input_tokens=10, output_tokens=4),
            TokenUsage(input_tokens=5, reasoning_tokens=2, output_tokens=1),
        )
        assert merged is not None
        self.assertEqual(merged.input_tokens, 15)
        self.assertEqual(merged.output_tokens, 5)
        self.assertEqual(merged.reasoning_tokens, 2)
        self.assertEqual(merged.total_tokens, 22)

    def test_loop_aggregates_usage_timing_cost_and_apex_origin(self) -> None:
        profile = _concrete_profile("gemini-helium")

        class Provider:
            def __init__(self) -> None:
                self.calls = 0

            def generate_turn(
                self,
                _messages: list[AgentMessage],
                _tools: list[CapabilityDescriptor],
                _profile: object,
                system_instruction_override: str | None = None,
                *,
                execution_control: object | None = None,
                stream_observer: object | None = None,
                output_schema: dict[str, object] | None = None,
            ) -> ProviderTurnResult:
                del (
                    system_instruction_override,
                    execution_control,
                    stream_observer,
                    output_schema,
                )
                self.calls += 1
                if self.calls == 1:
                    return ProviderTurnResult(
                        message=AgentMessage(
                            role="agent",
                            tool_calls=[
                                ToolCall(
                                    id="call-1",
                                    name="get_weather_forecast",
                                    arguments={"days": 1},
                                )
                            ],
                        ),
                        resolved_model="gemini-helium-rev",
                        usage=TokenUsage(input_tokens=100, output_tokens=20, total_tokens=120),
                        provider_ms=12.5,
                    )
                return ProviderTurnResult(
                    message=AgentMessage(role="agent", content="Clear skies."),
                    resolved_model="gemini-helium-rev",
                    usage=TokenUsage(input_tokens=140, output_tokens=30, total_tokens=170),
                    provider_ms=8.0,
                )

        response = run_agent_loop(
            AgentQueryRequest(prompt="Weather?", agent="apex"),
            Provider(),
            profile,
            tools_dispatcher=lambda _name, _args: {"summary": "clear"},
        )

        self.assertEqual(response.answer, "Clear skies.")
        self.assertEqual(response.resolved_model, "gemini-helium-rev")
        assert response.usage is not None
        self.assertEqual(response.usage.input_tokens, 240)
        self.assertEqual(response.usage.output_tokens, 50)
        assert response.timing is not None
        self.assertGreaterEqual(response.timing.provider_ms or 0, 20.5)
        self.assertGreaterEqual(response.timing.apex_tool_ms or 0, 0)
        assert response.cost_estimate is not None
        self.assertEqual(response.cost_estimate.pricing_version, PRICING_VERSION)
        self.assertEqual(response.cost_estimate.completeness, "complete")
        self.assertEqual(response.tool_trace[0]["origin"], "apex")

    def test_provider_tool_events_reach_the_trace_with_numeric_durations(self) -> None:
        class Provider:
            def generate_turn(
                self,
                _messages: list[AgentMessage],
                _tools: list[CapabilityDescriptor],
                _profile: object,
                system_instruction_override: str | None = None,
                *,
                execution_control: object | None = None,
                stream_observer: object | None = None,
                output_schema: dict[str, object] | None = None,
            ) -> ProviderTurnResult:
                del (
                    system_instruction_override,
                    execution_control,
                    stream_observer,
                    output_schema,
                )
                return ProviderTurnResult(
                    message=AgentMessage(role="agent", content="Grounded."),
                    provider_tool_events=[
                        ProviderToolEvent(
                            name="google_search",
                            status="ok",
                            duration_ms=41.5,
                            billable_units=1,
                        )
                    ],
                )

        response = run_agent_loop(
            AgentQueryRequest(prompt="Search?", agent="apex"),
            Provider(),
            _concrete_profile("gemini-helium"),
        )

        trace = response.tool_trace[0]
        self.assertEqual(trace["origin"], "provider")
        self.assertIsInstance(trace["duration_ms"], float)

class PricingRegistryTests(unittest.TestCase):
    def test_paid_model_rates_match_the_active_paid_cloud_agents(self) -> None:
        from core.agent.model_catalog import CLOUD_MODEL_PROFILES

        self.assertEqual(set(_MODEL_RATES), set(CLOUD_MODEL_PROFILES))

    def test_luna_uses_the_current_standard_rates(self) -> None:
        standard = _MODEL_RATES["openai/gpt-6-luna"]
        self.assertEqual(standard.input_per_million, 0.10)
        self.assertEqual(standard.output_per_million, 0.50)
        self.assertEqual(standard.cached_input_per_million, 0.01)

        standard_estimate = estimate_inference_cost(
            model="openai/gpt-6-luna",
            usage=TokenUsage(input_tokens=1_000, output_tokens=1_000),
        )
        self.assertAlmostEqual(standard_estimate.token_cost or 0.0, 0.0006, places=6)

        estimate = estimate_inference_cost(
            model="openai/gpt-6-luna",
            usage=TokenUsage(
                input_tokens=1_000_000,
                cached_input_tokens=400_000,
                output_tokens=1_000_000,
            ),
        )
        self.assertAlmostEqual(estimate.token_cost or 0.0, 0.564, places=4)

    def test_glm_flash_uses_the_current_standard_rates(self) -> None:
        rates = _MODEL_RATES["z-ai/glm-5.3-flash"]
        self.assertEqual(rates.input_per_million, 0.15)
        self.assertEqual(rates.output_per_million, 0.50)
        self.assertEqual(rates.cached_input_per_million, 0.03)

        estimate = estimate_inference_cost(
            model="z-ai/glm-5.3-flash",
            usage=TokenUsage(
                input_tokens=1_000_000,
                cached_input_tokens=200_000,
                output_tokens=1_000_000,
            ),
        )
        self.assertAlmostEqual(estimate.token_cost or 0.0, 0.626, places=4)

    def test_gemini_helium_uses_standard_billing(self) -> None:
        pricing = agent_pricing(
            "apex",
            model="gemini-helium",
            provider="gemini",
        )

        self.assertEqual(pricing.billing_basis, "standard")
        self.assertEqual(pricing.rates.input_per_million, 1.50)
        self.assertEqual(pricing.rates.output_per_million, 7.50)
        self.assertEqual(pricing.rates.cached_input_per_million, 0.075)

    def test_token_cost_excludes_mcp_and_marks_unknown_hosted_partial(self) -> None:
        estimate = estimate_inference_cost(
            model="gemini-helium",
            usage=TokenUsage(input_tokens=1_000_000, output_tokens=1_000_000),
            hosted_tool_events=[
                ProviderToolEvent(name="google_search", status="ok", billable_units=2),
                ProviderToolEvent(name="google_maps", status="ok", billable_units=1),
                ProviderToolEvent(name="unknown_hosted", status="ok", billable_units=1),
            ],
        )
        self.assertAlmostEqual(estimate.token_cost or 0.0, 9.0, places=4)
        self.assertAlmostEqual(estimate.hosted_tool_cost or 0.0, 0.042, places=4)
        self.assertEqual(estimate.completeness, "partial")
        self.assertEqual(estimate.pricing_version, PRICING_VERSION)

    def test_local_llama_cpp_models_are_zero_cost(self) -> None:
        estimate = estimate_inference_cost(
            model="gemma-4-E2B-Q4_K_M.gguf",
            usage=TokenUsage(input_tokens=1000, output_tokens=200, total_tokens=1200),
            provider="llama_cpp",
        )
        self.assertEqual(estimate.token_cost, 0.0)
        self.assertEqual(estimate.hosted_tool_cost, 0.0)
        self.assertEqual(estimate.total_cost, 0.0)
        self.assertEqual(estimate.completeness, "complete")

    def test_cached_and_reasoning_tokens_are_not_charged_twice(self) -> None:
        estimate = estimate_inference_cost(
            model="gemini-helium",
            usage=TokenUsage(
                input_tokens=1_000_000,
                cached_input_tokens=400_000,
                reasoning_tokens=1_000_000,
                output_tokens=1_000_000,
            ),
        )
        # 0.6M uncached at 1.50 + 0.4M cached at 0.075 + 1M reasoning and 1M
        # output at the 7.50 output rate.
        self.assertAlmostEqual(estimate.token_cost or 0.0, 15.93, places=4)

    def test_long_context_rates_apply_after_the_provider_threshold(self) -> None:
        from core.agent.pricing import ModelTokenRates
        with patch.dict(
            _MODEL_RATES,
            {
                "test-long-context": ModelTokenRates(
                    input_per_million=0.20,
                    output_per_million=1.20,
                    cached_input_per_million=0.02,
                    long_context_threshold_tokens=272_000,
                    long_context_input_per_million=0.40,
                    long_context_output_per_million=1.80,
                    long_context_cached_input_per_million=0.04,
                )
            },
        ):
            estimate = estimate_inference_cost(
                model="test-long-context",
                usage=TokenUsage(input_tokens=272_001, output_tokens=1_000_000),
            )
            self.assertAlmostEqual(estimate.token_cost or 0.0, 1.9088004, places=6)

    def test_unknown_cloud_model_reports_unavailable_instead_of_guessing(self) -> None:
        estimate = estimate_inference_cost(
            model="mistral-large:latest",
            usage=TokenUsage(input_tokens=1000, output_tokens=200),
        )
        self.assertIsNone(estimate.token_cost)
        self.assertEqual(estimate.completeness, "unavailable")


class RetryHelperTests(unittest.TestCase):
    def test_bounded_retries_succeed_after_transient_failure(self) -> None:
        attempts = {"count": 0}

        def operation() -> str:
            attempts["count"] += 1
            if attempts["count"] < 3:
                raise RuntimeError("transient")
            return "ok"

        result, retry_count = call_with_bounded_retries(
            operation,
            is_retryable=lambda exc: isinstance(exc, RuntimeError),
            wait_seconds=lambda _attempt, _exc: 0.0,
            max_attempts=3,
        )
        self.assertEqual(result, "ok")
        self.assertEqual(retry_count, 2)

    @patch("core.agent.providers.gemini.genai.Client")
    @patch("core.agent.providers.gemini.time.sleep", return_value=None)
    def test_gemini_retries_429_then_succeeds(
        self, _sleep: MagicMock, mock_client_cls: MagicMock
    ) -> None:
        mock_client = MagicMock()
        mock_client_cls.return_value = mock_client
        mock_part = MagicMock()
        mock_part.text = "Recovered"
        mock_part.function_call = None
        mock_candidate = MagicMock()
        mock_candidate.content.parts = [mock_part]
        mock_chunk = MagicMock()
        mock_chunk.candidates = [mock_candidate]
        mock_chunk.usage_metadata = MagicMock(
            prompt_token_count=11,
            candidates_token_count=3,
            total_token_count=14,
            cached_content_token_count=None,
            thoughts_token_count=None,
        )
        mock_chunk.model_version = "gemini-helium"
        mock_client.models.generate_content_stream.side_effect = [
            APIError(429, {"error": {"message": "rate limited"}}),
            [mock_chunk],
        ]

        result = GeminiProvider(api_key="test").generate_turn(
            [AgentMessage(role="user", content="Hello")],
            [],
            _concrete_profile("gemini-helium"),
        )
        self.assertEqual(result.message.content, "Recovered")
        self.assertEqual(result.retry_count, 1)
        self.assertEqual(result.resolved_model, "gemini-helium")
        assert result.usage is not None
        self.assertEqual(result.usage.input_tokens, 11)
        self.assertEqual(result.usage.output_tokens, 3)
        request = mock_client.models.generate_content_stream.call_args.kwargs
        self.assertIsNone(request["config"].max_output_tokens)

    @patch("core.agent.providers.gemini.genai.Client")
    def test_explicit_output_limit_reaches_gemini_generation_config(
        self, client_cls: MagicMock
    ) -> None:
        client = MagicMock()
        client_cls.return_value = client
        part = MagicMock(text="Bounded output", function_call=None)
        candidate = MagicMock()
        candidate.content.parts = [part]
        chunk = MagicMock(candidates=[candidate], usage_metadata=None)
        client.models.generate_content_stream.return_value = [chunk]

        result = GeminiProvider(api_key="test").generate_turn(
            [AgentMessage(role="user", content="Hello")],
            [],
            _concrete_profile("gemini-helium"),
            output_token_limit=31,
        )

        request = client.models.generate_content_stream.call_args.kwargs
        self.assertEqual(request["config"].max_output_tokens, 31)
        self.assertEqual(result.message.content, "Bounded output")

    @patch("core.agent.providers.gemini.genai.Client")
    def test_gemini_briefings_use_json_mode_without_provider_schema(
        self, client_cls: MagicMock
    ) -> None:
        from core.briefings.models import BriefingDraft

        client = MagicMock()
        part = MagicMock(text='{"sections":[],"limitations":[]}', function_call=None)
        candidate = MagicMock()
        candidate.content.parts = [part]
        client.models.generate_content_stream.return_value = [
            MagicMock(candidates=[candidate], usage_metadata=None)
        ]
        client_cls.return_value = client

        result = GeminiProvider(api_key="test").generate_turn(
            [AgentMessage(role="user", content="Return a briefing draft.")],
            [],
            _concrete_profile("gemini-helium"),
            output_schema=BriefingDraft.model_json_schema(),
        )

        config = client.models.generate_content_stream.call_args.kwargs["config"]
        self.assertFalse(result.output_schema_applied)
        self.assertEqual(config.response_mime_type, "application/json")
        self.assertIsNone(config.response_schema)
        self.assertIsNone(config.response_json_schema)


if __name__ == "__main__":
    unittest.main()
