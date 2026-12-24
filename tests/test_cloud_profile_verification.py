"""Cloud catalog, non-generative verification, and sanitized status coverage."""

from __future__ import annotations

import unittest
from threading import Event, Thread
from unittest import mock

import requests
from fastapi import HTTPException

from core.agent.providers.cloud_verification import (
    classify_provider_failure,
    clear_cloud_status_cache,
    cloud_status,
    record_cloud_request_failure,
    verify_cloud_model,
)
from core.agent.model_catalog import get_model_profile
from core.api.cortex import verify_cloud_model_endpoint
from core.settings.models import AgentSettings, CloudSettings


class _ProviderError(Exception):
    def __init__(self, status_code: int, code: str = "") -> None:
        self.status_code = status_code
        self.code = code


class CloudModelVerificationTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_cloud_status_cache()

    def tearDown(self) -> None:
        clear_cloud_status_cache()

    def test_non_generative_probe_is_cached_as_verified(self) -> None:
        with (
            mock.patch("core.agent.providers.cloud_verification.os.getenv", return_value="secret"),
            mock.patch("core.agent.providers.cloud_verification._probe_model", return_value=("verified", None)) as probe,
        ):
            result = verify_cloud_model("openai/gpt-6-luna")

        self.assertEqual(result.status, "verified")
        self.assertEqual(cloud_status("openai/gpt-6-luna").status, "verified")
        probe.assert_called_once_with("openrouter", "openai/gpt-6-luna", "secret")

    def test_explicit_verification_forces_a_fresh_probe(self) -> None:
        with (
            mock.patch("core.agent.providers.cloud_verification.os.getenv", return_value="secret"),
            mock.patch("core.agent.providers.cloud_verification._probe_model", return_value=("verified", None)) as probe,
        ):
            verify_cloud_model("openai/gpt-6-luna")
            verify_cloud_model("openai/gpt-6-luna")

        self.assertEqual(probe.call_count, 2)

    def test_explicit_verification_records_the_route_it_captured(self) -> None:
        with (
            mock.patch("core.agent.providers.cloud_verification.os.getenv", return_value="secret"),
            mock.patch(
                "core.agent.providers.cloud_verification._probe_model",
                return_value=("verified", None),
            ) as probe,
        ):
            result = verify_cloud_model("openai/gpt-6-luna")

        self.assertEqual(result.status, "verified")
        probe.assert_called_once_with("openrouter", "openai/gpt-6-luna", "secret")
        self.assertEqual(cloud_status("openai/gpt-6-luna").status, "verified")

    def test_concurrent_verification_is_rejected(self) -> None:
        probe_started = Event()
        release_probe = Event()
        first_result: list[object] = []

        def slow_probe(*_args: object) -> tuple[str, None]:
            probe_started.set()
            release_probe.wait(timeout=1)
            return "verified", None

        with (
            mock.patch("core.agent.providers.cloud_verification.os.getenv", return_value="secret"),
            mock.patch("core.agent.providers.cloud_verification._probe_model", side_effect=slow_probe),
        ):
            worker = Thread(target=lambda: first_result.append(verify_cloud_model("openai/gpt-6-luna")))
            worker.start()
            self.assertTrue(probe_started.wait(timeout=1))
            with self.assertRaises(RuntimeError):
                verify_cloud_model("openai/gpt-6-luna")
            release_probe.set()
            worker.join(timeout=1)

        self.assertFalse(worker.is_alive())
        self.assertEqual(len(first_result), 1)

    def test_probe_uses_a_bounded_metadata_request(self) -> None:
        response = mock.Mock(ok=True)
        with mock.patch("core.agent.providers.cloud_verification.requests.get", return_value=response) as get:
            from core.agent.providers.cloud_verification import _probe_model

            status, reason = _probe_model("gemini", "gemini-3.7-flash", "secret")

        self.assertEqual((status, reason), ("verified", None))
        get.assert_called_once_with(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.7-flash",
            headers={"x-goog-api-key": "secret"},
            timeout=5,
        )

    def test_ember_requires_exact_model_and_endpoint_on_one_row(self) -> None:
        from core.agent.providers.cloud_verification import _probe_model

        model = "meta/muse-ember-1.1"
        tag = "google-vertex/global"
        with mock.patch("core.agent.providers.cloud_verification.requests.get") as get:
            response = get.return_value
            response.ok = True
            rows = [None, {"model_id": model}, {"model_id": model, "tag": [tag]},
                    {"model_id": model, "tag": "meta"}, {"model_id": "other", "tag": tag}]
            response.json.return_value = {"data": rows}
            self.assertEqual(_probe_model("openrouter", model, "fixture")[0], "model_unavailable")
            rows.append({"model_id": model, "tag": tag, "safety_retention": True})
            self.assertEqual(_probe_model("openrouter", model, "fixture"), ("verified", None))

    def test_openrouter_probe_requires_a_zdr_route_for_the_selected_model(self) -> None:
        response = mock.Mock(ok=True)
        response.json.return_value = {
            "data": [{"model_id": "z-ai/glm-5.3-flash"}]
        }
        with mock.patch("core.agent.providers.cloud_verification.requests.get", return_value=response) as get:
            from core.agent.providers.cloud_verification import _probe_model

            status, reason = _probe_model("openrouter", "z-ai/glm-5.3-flash", "secret")

        self.assertEqual((status, reason), ("verified", None))
        get.assert_called_once_with(
            "https://openrouter.ai/api/v1/endpoints/zdr",
            headers={"Authorization": "Bearer secret"},
            timeout=5,
        )

    def test_openrouter_probe_fails_closed_for_invalid_or_unavailable_zdr_responses(self) -> None:
        from core.agent.providers.cloud_verification import _probe_model

        cases = (
            ({"data": []}, "model_unavailable"),
            ({"unexpected": []}, "provider_error"),
        )
        for payload, expected_status in cases:
            with self.subTest(payload=payload):
                response = mock.Mock(ok=True)
                response.json.return_value = payload
                with mock.patch(
                    "core.agent.providers.cloud_verification.requests.get",
                    return_value=response,
                ):
                    status, _reason = _probe_model(
                        "openrouter", "z-ai/glm-5.3-flash", "secret"
                    )
                self.assertEqual(status, expected_status)

        for response, expected_status in (
            (mock.Mock(ok=False, status_code=401), "unauthorized"),
            (mock.Mock(ok=False, status_code=503), "provider_unreachable"),
        ):
            with self.subTest(status=response.status_code):
                with mock.patch(
                    "core.agent.providers.cloud_verification.requests.get",
                    return_value=response,
                ):
                    status, _reason = _probe_model(
                        "openrouter", "z-ai/glm-5.3-flash", "secret"
                    )
                self.assertEqual(status, expected_status)

        with mock.patch(
            "core.agent.providers.cloud_verification.requests.get",
            side_effect=requests.Timeout,
        ):
            status, _reason = _probe_model(
                "openrouter", "z-ai/glm-5.3-flash", "secret"
            )
        self.assertEqual(status, "provider_unreachable")

    def test_metadata_probe_does_not_clear_recent_account_failure(self) -> None:
        record_cloud_request_failure(
            _ProviderError(429, "insufficient_quota"),
            provider="openrouter",
            model="openai/gpt-6-luna",
        )
        with (
            mock.patch("core.agent.providers.cloud_verification.os.getenv", return_value="secret"),
            mock.patch("core.agent.providers.cloud_verification._probe_model", return_value=("verified", None)),
        ):
            result = verify_cloud_model("openai/gpt-6-luna")

        self.assertEqual(result.status, "quota_exhausted")
        self.assertEqual(result.source, "request")

    def test_failure_classification_is_conservative_and_sanitized(self) -> None:
        self.assertEqual(classify_provider_failure(_ProviderError(401))[0], "unauthorized")
        self.assertEqual(classify_provider_failure(_ProviderError(429))[0], "rate_limited")
        self.assertEqual(classify_provider_failure(_ProviderError(429, "insufficient_quota"))[0], "quota_exhausted")
        self.assertEqual(classify_provider_failure(_ProviderError(400, "billing_required"))[0], "billing_blocked")
        self.assertEqual(classify_provider_failure(_ProviderError(404))[0], "model_unavailable")
        self.assertEqual(classify_provider_failure(_ProviderError(500))[0], "provider_unreachable")

        record_cloud_request_failure(
            _ProviderError(429, "insufficient_quota"),
            provider="openrouter",
            model="openai/gpt-6-luna",
        )
        self.assertEqual(
            cloud_status("openai/gpt-6-luna").reason,
            "Provider reported exhausted quota or credits.",
        )

    def test_endpoint_rejects_demo_and_local_agents_without_probe(self) -> None:
        with mock.patch("core.api.cortex.DEMO_MODE", True), mock.patch(
            "core.api.cortex.verify_cloud_model"
        ) as verify:
            with self.assertRaises(HTTPException) as demo_error:
                verify_cloud_model_endpoint("openai/gpt-6-luna")
        self.assertEqual(demo_error.exception.status_code, 403)
        verify.assert_not_called()

        with mock.patch("core.api.cortex.DEMO_MODE", False), mock.patch(
            "core.api.cortex.is_dev_mode", return_value=True
        ), mock.patch(
            "core.agent.catalog.is_dev_mode", return_value=True
        ), mock.patch("core.api.cortex.verify_cloud_model") as verify:
            with self.assertRaises(HTTPException) as local_error:
                verify_cloud_model_endpoint("gemma-4-E2B-Q4_K_M.gguf")
        self.assertEqual(local_error.exception.status_code, 400)
        verify.assert_not_called()

    def test_verification_requires_configured_credentials(self) -> None:
        with mock.patch("core.agent.providers.cloud_verification.os.getenv", return_value=None):
            with self.assertRaises(ValueError):
                verify_cloud_model("openai/gpt-6-luna")

    def test_verification_cache_is_scoped_to_provider_and_model(self) -> None:
        with (
            mock.patch("core.agent.providers.cloud_verification.os.getenv", return_value="secret"),
            mock.patch(
                "core.agent.providers.cloud_verification._probe_model",
                return_value=("verified", None),
            ),
        ):
            verify_cloud_model("openai/gpt-6-luna")
            self.assertEqual(cloud_status("openai/gpt-6-luna").status, "verified")
            self.assertEqual(cloud_status("gemini-3.7-flash").status, "configured")

    @mock.patch("core.agent.providers.openrouter.OpenAI")
    def test_openrouter_inference_failure_updates_catalog_without_leaking_sdk_body(self, sdk):
        import httpx
        from openai import NotFoundError, PermissionDeniedError
        import traceback

        from core.agent.catalog import build_provider_profile
        from core.agent.types import AgentQueryRequest
        from core.api.cortex import _execute_agent_turn

        model = "meta/muse-ember-1.1"
        profile = build_provider_profile(model_id=model, native_effort="low")
        for code, error, expected in (
            (403, PermissionDeniedError, "unauthorized"),
            (404, NotFoundError, "model_unavailable"),
        ):
            with self.subTest(code=code):
                response = httpx.Response(code, request=httpx.Request("POST", "https://fixture.invalid"))
                sdk.return_value.chat.completions.create.side_effect = error(
                    "private-sdk-detail", response=response, body={"message": "private-sdk-detail"},
                )
                with mock.patch("core.tracing.spans.get_tracing_service") as service, self.assertLogs() as logs:
                    span = service.return_value.get_tracer.return_value.start_as_current_span.return_value
                    result = _execute_agent_turn(
                        AgentQueryRequest(prompt="test", model_id=model), profile,
                        agent_key="apex", api_key="fixture", resolved_effort="low",
                    )
                self.assertTrue(result.error)
                status = cloud_status(model)
                self.assertEqual(status.status, expected)
                self.assertIn("Vertex", status.reason)
                span_error = span.__exit__.call_args.args[1]
                self.assertNotIn("private-sdk-detail", str((
                    logs.output, result, status, traceback.format_exception(span_error),
                )))

    def test_request_cache_records_the_route_that_actually_ran(self) -> None:
        from core.agent.providers.cloud_verification import record_cloud_request_success

        record_cloud_request_success(
            provider="openrouter",
            model="openai/gpt-6-luna",
        )
        self.assertEqual(cloud_status("openai/gpt-6-luna").status, "verified")
        self.assertEqual(cloud_status("gemini-3.7-flash").status, "configured")

    def test_endpoint_returns_sanitized_result(self) -> None:
        result = mock.Mock(status="verified", reason=None)
        result.checked_at = cloud_status("openai/gpt-6-luna").checked_at
        with (
            mock.patch("core.api.cortex.DEMO_MODE", False),
            mock.patch("core.api.cortex.model_has_credentials", return_value=True),
            mock.patch("core.api.cortex.verify_cloud_model", return_value=result),
        ):
            response = verify_cloud_model_endpoint("openai/gpt-6-luna")
        self.assertEqual(response.status, "verified")
        self.assertIsNone(response.reason)


if __name__ == "__main__":
    unittest.main()
