"""Focused tests for the small local model benchmark utility."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from core.agent.local_runtime.contract import LocalModelRef
from core.agent.types import AgentQueryResponse
from scripts import benchmark_local_models as benchmark


class _NullSampler:
    def __init__(self, *_args, **_kwargs) -> None:
        self.samples = ()

    def start(self) -> None:
        return None

    def stop(self) -> benchmark.MemorySnapshot:
        return benchmark.MemorySnapshot()


class BenchmarkUtilityTests(unittest.TestCase):
    def test_case_file_has_valid_nonempty_suites(self) -> None:
        cases = benchmark.load_benchmark_cases()

        self.assertTrue(cases["performance"])
        self.assertTrue(cases["tool_cases"])
        case_ids = [case["id"] for suite in cases.values() for case in suite]
        self.assertEqual(len(case_ids), len(set(case_ids)))
        for case in cases["performance"]:
            self.assertTrue(case["prompt"].strip())
        for case in cases["tool_cases"]:
            self.assertTrue(case["prompt"].strip())
            self.assertTrue(set(case["expected_tools"]).issubset(case["tools"]))
            self.assertEqual(
                set(case["tools"]),
                set(case["fixtures"]) | set(case.get("fixture_errors", {})),
                case["id"],
            )

    def test_runner_accepts_shipped_tools_without_loading_a_model(self) -> None:
        benchmark.BenchmarkRunner([], benchmark.load_benchmark_cases())

    def test_runner_identifies_unknown_tool_and_case(self) -> None:
        cases = benchmark.load_benchmark_cases()
        case = cases["tool_cases"][0]
        case["id"] = "invalid_case"
        case["tools"] = ["missing_capability"]

        with self.assertRaisesRegex(ValueError, "invalid_case.*unknown.*missing_capability"):
            benchmark.BenchmarkRunner([], cases)

    def test_context_change_requires_reload_but_reasoning_change_does_not(self) -> None:
        same_alias = LocalModelRef(provider="llama_cpp", model="gemma-4-e4b-16k")
        changed_alias = LocalModelRef(provider="llama_cpp", model="gemma-4-e4b-32k")

        self.assertFalse(benchmark.requires_model_reload(same_alias, same_alias))
        self.assertTrue(benchmark.requires_model_reload(same_alias, changed_alias))

    def test_candidate_profile_is_not_added_to_model_catalog(self) -> None:
        configurations = benchmark.build_configurations(
            models=None,
            context=16384,
            all_contexts=False,
            reasoning_modes=("none",),
            candidate_model="gemma-4-E4B-Q4_K_M.gguf",
            runtime_alias="benchmark-gemma-e4b-16k",
        )

        self.assertEqual(len(configurations), 1)
        candidate = configurations[0]
        self.assertEqual(candidate.model_id, "candidate")
        self.assertEqual(candidate.agent_key, "apex")
        self.assertEqual(candidate.runtime_alias, "benchmark-gemma-e4b-16k")
        self.assertIsNone(benchmark.get_model_profile("benchmark-gemma-e4b-16k"))

    def test_unknown_resident_aborts_before_any_unload(self) -> None:
        backend = mock.Mock()
        backend.provider = "llama_cpp"
        backend.enabled = True
        snapshot = {
            "provider": "llama_cpp",
            "reachable": True,
            "installed_models": ["external-alias"],
            "loaded_models": [
                {
                    "provider": "llama_cpp",
                    "name": "external-alias",
                    "model": "external-alias",
                    "state": "loaded",
                }
            ],
            "sampled_at": 0.0,
        }
        known = LocalModelRef(provider="llama_cpp", model="gemma-4-e2b-16k")

        with (
            mock.patch.object(
                benchmark,
                "iter_local_runtime_backends",
                return_value=(backend,),
            ),
            mock.patch.object(
                benchmark,
                "get_provider_snapshot",
                return_value=snapshot,
            ),
        ):
            with self.assertRaises(benchmark.BenchmarkAbort):
                benchmark.inspect_runtime_residents({known}, required_provider="llama_cpp")

        backend.unload_model.assert_not_called()

    def test_unload_failure_aborts_before_next_configuration(self) -> None:
        reference = LocalModelRef(provider="llama_cpp", model="gemma-4-e2b-16k")
        runner = benchmark.BenchmarkRunner.__new__(benchmark.BenchmarkRunner)
        runner._allowed_refs = frozenset({reference})
        runner._owned_model = True
        runner._owned_ref = reference

        with (
            mock.patch.object(
                benchmark,
                "inspect_runtime_residents",
                return_value=({}, frozenset({reference})),
            ),
            mock.patch.object(
                benchmark,
                "get_active_local_model",
                return_value=reference,
            ),
            mock.patch.object(
                benchmark,
                "unload_active_local_model",
                return_value=False,
            ) as unload,
        ):
            with self.assertRaises(benchmark.BenchmarkAbort):
                runner._unload_known_residents()

        unload.assert_called_once()

    def test_prepare_unloads_before_loading_a_different_alias(self) -> None:
        first = LocalModelRef(provider="llama_cpp", model="gemma-4-e2b-16k")
        second = LocalModelRef(provider="llama_cpp", model="gemma-4-e2b-32k")
        events: list[str] = []
        snapshots = {
            "llama_cpp": {
                "provider": "llama_cpp",
                "reachable": True,
                "installed_models": ["gemma-4-e2b-32k"],
                "loaded_models": [],
                "sampled_at": 0.0,
            }
        }
        backend = mock.Mock()
        backend.provider = "llama_cpp"
        backend.enabled = True
        profile = SimpleNamespace(
            provider="llama_cpp",
            runtime_model_id="gemma-4-e2b-32k",
            context_window=32768,
            reasoning_mode="none",
            ram_limit=90.0,
            cpu_limit=95.0,
        )
        configuration = benchmark.BenchmarkConfiguration(
            model_id="gemma-4-E2B-Q4_K_M.gguf",
            provider="llama_cpp",
            api_model="model.gguf",
            runtime_alias="gemma-4-e2b-32k",
            context=32768,
            reasoning="none",
            profile=profile,
            agent_key="apex",
            tool_projection_model_id="gemma-4-E2B-Q4_K_M.gguf",
        )
        runner = benchmark.BenchmarkRunner.__new__(benchmark.BenchmarkRunner)
        runner._allowed_refs = frozenset({first, second})
        runner._capture = lambda _provider: benchmark.MemorySnapshot()
        runner._owned_model = False
        runner._owned_ref = None
        runner._unload_known_residents = lambda: events.append("unload")
        runner.resource_recovery_timeout_seconds = 5.0
        runner.resource_recovery_poll_seconds = 0.5
        runner.resource_recovery_stable_samples = 2
        runner._sleep = lambda _seconds: None

        with (
            mock.patch.object(
                benchmark,
                "get_local_runtime_backend",
                return_value=backend,
            ),
            mock.patch.object(
                benchmark,
                "inspect_runtime_residents",
                side_effect=[
                    (snapshots, frozenset({first})),
                    (snapshots, frozenset()),
                ],
            ) as inspect,
            mock.patch.object(
                benchmark,
                "check_resource_gate",
                return_value=(True, None),
            ),
        ):
            events.append("before")
            reused, _ = runner._prepare_configuration(configuration)

        self.assertFalse(reused)
        self.assertEqual(events, ["before", "unload"])
        self.assertEqual(inspect.call_count, 2)

    def test_resource_recovery_requires_consecutive_open_samples(self) -> None:
        profile = SimpleNamespace(
            provider="llama_cpp",
            runtime_model_id="gemma-4-e4b-16k",
            context_window=16384,
            reasoning_mode="none",
            ram_limit=90.0,
            cpu_limit=95.0,
        )
        configuration = benchmark.BenchmarkConfiguration(
            model_id="gemma-4-E2B-Q4_K_M.gguf",
            provider="llama_cpp",
            api_model="model.gguf",
            runtime_alias="gemma-4-e4b-16k",
            context=16384,
            reasoning="none",
            profile=profile,
            agent_key="apex",
            tool_projection_model_id=benchmark.DEFAULT_LOCAL_MODEL,
        )
        runner = benchmark.BenchmarkRunner.__new__(benchmark.BenchmarkRunner)
        runner.resource_recovery_timeout_seconds = 5.0
        runner.resource_recovery_poll_seconds = 0.5
        runner.resource_recovery_stable_samples = 2
        sleeps: list[float] = []
        runner._sleep = sleeps.append

        with mock.patch.object(
            benchmark,
            "check_resource_gate",
            side_effect=[
                (False, "memory pressure"),
                (True, None),
                (False, "memory pressure"),
                (True, None),
                (True, None),
            ],
        ) as gate:
            recovered, reason = runner._wait_for_resource_recovery(configuration)

        self.assertTrue(recovered)
        self.assertIsNone(reason)
        self.assertEqual(gate.call_count, 5)
        self.assertEqual(sleeps, [0.5, 0.5, 0.5, 0.5])

    def test_resource_blocked_is_distinct_from_model_failure(self) -> None:
        profile = SimpleNamespace(
            provider="llama_cpp",
            runtime_model_id="gemma-4-e4b-16k",
            context_window=16384,
            reasoning_mode="none",
            ram_limit=90.0,
            cpu_limit=95.0,
        )
        configuration = benchmark.BenchmarkConfiguration(
            model_id="gemma-4-E2B-Q4_K_M.gguf",
            provider="llama_cpp",
            api_model="model.gguf",
            runtime_alias="gemma-4-e4b-16k",
            context=16384,
            reasoning="none",
            profile=profile,
            agent_key="apex",
            tool_projection_model_id=benchmark.DEFAULT_LOCAL_MODEL,
        )
        runner = benchmark.BenchmarkRunner.__new__(benchmark.BenchmarkRunner)
        runner._prepare_configuration = mock.Mock(
            side_effect=benchmark.ResourceBlocked("host resources did not recover")
        )
        runner._resource_sampler_factory = mock.Mock()
        runner._capture = mock.Mock()

        result = runner._run_configuration(configuration)

        self.assertEqual(result["status"], "resource_blocked")
        self.assertIn("did not recover", result["error"])
        self.assertIsNone(result["load_seconds"])
        runner._resource_sampler_factory.assert_not_called()

    def test_resource_record_preserves_unavailable_metrics(self) -> None:
        record = benchmark.build_resource_record(
            benchmark.MemorySnapshot(),
            benchmark.MemorySnapshot(),
            (),
        )

        self.assertIsNone(record["minimum_available_ram_bytes"])
        self.assertIsNone(record["peak_committed_memory_bytes"])
        self.assertIsNone(record["provider_process_private_peak_bytes"])
        self.assertEqual(record["sample_count"], 2)

    def test_expected_fixture_error_counts_as_completed_tool(self) -> None:
        name = "get_upcoming_calendar_events"
        case = {
            "id": "fixture_error_recovery",
            "category": "recovery",
            "expected_tools": [name],
            "required_answer_facts": ["service unavailable"],
            "fixture_errors": {name: "upstream"},
        }
        descriptor = benchmark.get_capability_descriptor(name)
        self.assertIsNotNone(descriptor)
        dispatcher = benchmark.FixtureDispatcher(case, [descriptor])
        with self.assertRaises(benchmark.CapabilityError):
            dispatcher(name, {"days": 1})
        response = AgentQueryResponse(
            answer="Calendar service unavailable.",
            agent_used={},
            tool_trace=[{"name": name, "status": "error"}],
        )

        result = benchmark.score_tool_case(case, response, dispatcher, 0.1)

        self.assertTrue(result["completed_required_tools"])
        self.assertTrue(result["task_success"])

    def test_context_mismatch_still_cleans_up_loaded_model(self) -> None:
        reference = LocalModelRef(provider="llama_cpp", model="gemma-4-e2b-16k")
        configuration = benchmark.BenchmarkConfiguration(
            model_id="gemma-4-E2B-Q4_K_M.gguf",
            provider="llama_cpp",
            api_model="model.gguf",
            runtime_alias="gemma-4-e2b-16k",
            context=16384,
            reasoning="none",
            profile=SimpleNamespace(),
            agent_key="apex",
            tool_projection_model_id=benchmark.DEFAULT_LOCAL_MODEL,
        )
        runner = benchmark.BenchmarkRunner.__new__(benchmark.BenchmarkRunner)
        runner.configurations = (configuration,)
        runner.cases = {"performance": [], "tool_cases": []}
        runner.repetitions = 1
        runner._allowed_refs = frozenset({reference})
        runner._owned_model = False
        runner._owned_ref = None
        runner._resource_sampler_factory = _NullSampler
        runner._capture = lambda _provider: benchmark.MemorySnapshot()
        runner._prepare_configuration = lambda _configuration: (
            False,
            benchmark.MemorySnapshot(),
        )
        runner._verify_target_resident = mock.Mock(
            side_effect=benchmark.BenchmarkFailure("context mismatch")
        )
        cleaned_refs: list[LocalModelRef | None] = []

        def cleanup() -> None:
            cleaned_refs.append(runner._owned_ref)
            runner._owned_model = False
            runner._owned_ref = None

        runner._cleanup_owned_model = cleanup

        with (
            mock.patch.object(benchmark, "try_begin_local_execution", return_value=True),
            mock.patch.object(benchmark, "end_local_execution"),
            mock.patch.object(benchmark, "switch_local_model", return_value=True),
        ):
            result = runner.run()

        self.assertFalse(result["aborted"])
        self.assertEqual(result["failed_runs"], 1)
        self.assertEqual(cleaned_refs, [reference])

    def test_warmup_is_not_counted_as_a_measured_repetition(self) -> None:
        default_profile = benchmark.get_model_profile(benchmark.DEFAULT_LOCAL_MODEL)
        assert default_profile is not None
        configurations = benchmark.build_configurations(
            models=None,
            context=16384,
            all_contexts=False,
            reasoning_modes=("none",),
            candidate_model="gemma-4-E2B-Q4_K_M.gguf",
            runtime_alias="benchmark-gemma-e2b-16k",
        )
        calls: list[str] = []
        response = AgentQueryResponse(answer="ready", agent_used={})

        class RecordingRunner(benchmark.BenchmarkRunner):
            def _prepare_configuration(self, _configuration):
                return False, benchmark.MemorySnapshot()

            def _verify_target_resident(self, _configuration):
                return None

            def _execute_query(
                self,
                _configuration,
                _provider,
                prompt,
                _descriptors,
                *,
                dispatcher=None,
            ):
                del dispatcher
                calls.append(prompt)
                return response, 0.01

            def _run_tool_suite(self, _configuration, _provider):
                return {
                    "metrics": {},
                    "cases": [],
                    "measured_tasks": 0,
                }

        runner = RecordingRunner(
            configurations,
            {"performance": benchmark.load_benchmark_cases()["performance"], "tool_cases": []},
            repetitions=2,
            capture=lambda _provider: benchmark.MemorySnapshot(),
            resource_sampler_factory=_NullSampler,
        )
        with (
            mock.patch.object(benchmark, "try_begin_local_execution", return_value=True),
            mock.patch.object(benchmark, "end_local_execution"),
            mock.patch.object(benchmark, "switch_local_model", return_value=True),
            mock.patch.object(runner, "_cleanup_owned_model"),
            mock.patch.object(
                benchmark,
                "_provider_for_profile",
                return_value=object(),
            ),
        ):
            result = runner.run()

        self.assertFalse(result["aborted"])
        suite = Path(__file__).resolve().parents[1] / "benchmarks" / "cases.json"
        version = json.loads(suite.read_text(encoding="utf-8"))["version"]
        self.assertEqual(result["benchmark_version"], version)
        self.assertIn(f"v{version}", benchmark.render_terminal_summary(result).splitlines()[0])
        run = result["runs"][0]
        self.assertEqual(run["performance"]["measured_requests"], 6)
        self.assertEqual(len(calls), 7)
        self.assertEqual(calls[0], "Reply with the single word READY.")
        self.assertNotIn(
            "Reply with the single word READY.",
            [record["case_id"] for record in run["performance"]["requests"]],
        )

    def test_json_and_markdown_outputs_are_serializable(self) -> None:
        result = {
            "benchmark_version": 0,
            "timestamp": "2026-08-08T11:30:00-04:00",
            "system": {"os": "Windows", "ram_gb": 16},
            "runs": [],
            "aborted": False,
        }
        with tempfile.TemporaryDirectory() as temporary:
            json_path, markdown_path = benchmark.write_results(
                result,
                Path(temporary) / "result.json",
            )

            self.assertEqual(json.loads(json_path.read_text(encoding="utf-8")), result)
            self.assertIn("APEX Local Model Benchmark v0", markdown_path.read_text())


if __name__ == "__main__":
    unittest.main()
