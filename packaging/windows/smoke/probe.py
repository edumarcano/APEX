"""Build-only frozen smoke probe; never included in the production distribution."""

from __future__ import annotations

import argparse
import asyncio
import faulthandler
import json
import logging
import multiprocessing
import os
import sys
import threading
import time
from contextlib import redirect_stdout
from pathlib import Path
from urllib.parse import urlsplit
from unittest.mock import patch

multiprocessing.freeze_support()
if getattr(sys, "frozen", False):
    # Match the production bootstrap: avoid importing NumPy after a worker
    # thread begins reading the frozen process's piped stdin.
    import numpy  # noqa: F401

_PROJECT_ROOT = Path(__file__).resolve().parents[3]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))
from scripts.smoke_backend_bundle import main as _run_smoke_suite
from scripts import data_import_rehearsal as _data_import_rehearsal


def _worker_dispatch(argv: list[str]) -> int | None:
    if not argv or argv[0] != "worker":
        return None
    from core.backend_host import main as backend_main
    return backend_main(argv)


def _imports() -> dict[str, object]:
    import clients.google_auth  # noqa: F401
    import fastembed  # noqa: F401
    import onnxruntime  # noqa: F401
    import opentelemetry.trace  # noqa: F401
    import opentelemetry.exporter.otlp.proto.http.trace_exporter  # noqa: F401
    from google.auth.credentials import AnonymousCredentials
    from google.cloud import texttospeech  # noqa: F401
    from googleapiclient.discovery import build
    service = build("drive", "v3", credentials=AnonymousCredentials(), cache_discovery=False)
    return {"google_auth": "loaded", "google_discovery": service._rootDesc.get("name", "drive"), "google_tts": "loaded", "tracing": "loaded", "fastembed": "loaded", "onnxruntime": "loaded"}


def _retrieval() -> dict[str, object]:
    from core.retrieval.docs import build_documentation_items, documentation_paths, search_documentation
    from core.retrieval.service import RetrievalService
    from core.retrieval.store import RetrievalStore
    from core.runtime_paths import get_runtime_paths
    paths, items = documentation_paths(), build_documentation_items()
    if not paths or not items:
        raise RuntimeError("frozen documentation resources were not discovered")
    db_path = get_runtime_paths().data_root / "smoke-retrieval-fts.db"
    service = RetrievalService(RetrievalStore(db_path), enabled=True)
    service.initialize()
    result = search_documentation("APEX local first workspace", service)
    if result.get("retrieval_mode") != "fts_only" or not result.get("results"):
        raise RuntimeError("production documentation search did not return FTS results")
    return {"documentation_files": len(paths), "documentation_items": len(items), "retrieval_mode": result["retrieval_mode"], "results": len(result["results"])}


def _audio_worker() -> dict[str, object]:
    import io
    import threading
    import wave

    from core.speaker import synthesize_audio

    speaker_module = sys.modules["core.speaker"]
    original_duration = speaker_module._audio_duration_seconds
    duration_failure: dict[str, object] | None = None

    def inspect_duration(data: bytes, content_type: str) -> float:
        nonlocal duration_failure
        duration = original_duration(data, content_type)
        if content_type == "audio/wav" and not 0 < duration <= 60:
            with wave.open(io.BytesIO(data), "rb") as wav_file:
                duration_failure = {
                    "wav_bytes": len(data),
                    "nframes": wav_file.getnframes(),
                    "framerate": wav_file.getframerate(),
                    "channels": wav_file.getnchannels(),
                    "sample_width_bytes": wav_file.getsampwidth(),
                    "duration_seconds": duration,
                }
        return duration

    def sapi_voice_inventory() -> dict[str, object]:
        engine = None
        voice_count = None
        error_type = None
        try:
            import pyttsx3

            engine = pyttsx3.init()
            voices = engine.getProperty("voices")
            voice_count = len(voices) if voices is not None else 0
        except Exception as exc:  # noqa: BLE001 - only the class name is reported
            error_type = type(exc).__name__
        finally:
            if engine is not None:
                try:
                    engine.stop()
                except Exception as exc:  # noqa: BLE001 - never expose raw COM errors
                    if error_type is None:
                        error_type = type(exc).__name__
        return {
            "sapi_voice_count": voice_count,
            "sapi_inventory_error_type": error_type,
        }

    try:
        with patch.object(speaker_module, "_audio_duration_seconds", inspect_duration):
            chunks, engine = synthesize_audio(
                "APEX frozen speech worker smoke.",
                tts_override="pyttsx3",
                voice_gender="female",
                cancellation_event=threading.Event(),
            )
    except ValueError as exc:
        if str(exc) != "speech_audio_chunk_duration_invalid" or duration_failure is None:
            raise
        diagnostic = {**duration_failure, **sapi_voice_inventory()}
        details = json.dumps(diagnostic, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
        raise ValueError(f"{exc}; diagnostic={details}") from None
    if engine != "pyttsx3" or not chunks or chunks[0].get("content_type") != "audio/wav":
        raise RuntimeError("frozen worker did not produce audio")
    audio = chunks[0]["audio"]
    if not isinstance(audio, bytes) or not audio.startswith(b"RIFF") or b"WAVE" not in audio[:16]:
        raise RuntimeError("frozen worker output was not a valid WAV file")
    return {"worker_engine": engine, "wav_bytes": len(audio)}


def _sapi_export_diagnostic(voice_gender: str) -> dict[str, object]:
    """Observe the production speech-export worker without changing its result."""
    import io
    import tempfile
    import types
    import wave

    import pyttsx3

    if voice_gender not in {"male", "female"}:
        raise ValueError("unsupported diagnostic voice gender")

    error_event_count = 0
    errors: list[dict[str, object]] = []
    save_to_file_code: types.CodeType | None = None

    def save_to_file_offset(exception: BaseException) -> int | None:
        code = save_to_file_code
        traceback = exception.__traceback__
        depth = 0
        while traceback is not None and depth < 32:
            if code is not None and traceback.tb_frame.f_code is code:
                offset = traceback.tb_lineno - code.co_firstlineno
                return offset if 0 <= offset <= 256 else None
            traceback = traceback.tb_next
            depth += 1
        return None

    def observe_error(*args: object, **kwargs: object) -> None:
        nonlocal error_event_count
        error_event_count = min(error_event_count + 1, 1_000_000)
        candidates = (*args, *kwargs.values())
        exception = next((item for item in candidates if isinstance(item, BaseException)), None)
        if exception is None or len(errors) >= 3:
            return
        exception_type = type(exception).__name__
        if not exception_type.isidentifier() or len(exception_type) > 80:
            exception_type = "Exception"
        hresult = getattr(exception, "hresult", None)
        if isinstance(hresult, bool) or not isinstance(hresult, int) or not -(2**31) <= hresult < 2**32:
            hresult = None
        errors.append({
            "exception_type": exception_type,
            "hresult": hresult,
            "sapi_save_to_file_line_offset": save_to_file_offset(exception),
        })

    real_init = pyttsx3.init

    def observed_init(*args: object, **kwargs: object) -> object:
        nonlocal save_to_file_code
        engine = real_init(*args, **kwargs)
        driver = getattr(getattr(engine, "proxy", None), "_driver", None)
        save_to_file = getattr(driver, "save_to_file", None)
        code = getattr(save_to_file, "__code__", None)
        save_to_file_code = code if isinstance(code, types.CodeType) else None
        engine.connect("error", observe_error)
        return engine

    evidence: dict[str, object] = {
        "schema_version": 1,
        "scenario": "sapi-export-diagnostic",
        "status": "diagnostic",
        "voice_gender": voice_gender,
        "worker_exit_code": None,
        "wav_present": False,
        "wav_bytes": 0,
        "wav_frames": None,
        "wav_rate": None,
        "wav_channels": None,
        "wav_sample_width_bytes": None,
        "wav_duration_seconds": None,
        "wav_parse_error_type": None,
        "error_event_count": 0,
        "errors": [],
    }
    with tempfile.TemporaryDirectory(prefix="apex-sapi-diagnostic-") as temporary_root:
        output_path = Path(temporary_root) / "speech.wav"
        request = json.dumps({"text": "APEX speech export diagnostic.", "gender": voice_gender})
        with patch.object(pyttsx3, "init", observed_init), patch.object(sys, "stdin", io.StringIO(request)):
            with redirect_stdout(sys.stderr):
                evidence["worker_exit_code"] = _worker_dispatch(["worker", "speech-export", str(output_path)])

        evidence["wav_present"] = output_path.is_file()
        if evidence["wav_present"]:
            wav_bytes = output_path.stat().st_size
            evidence["wav_bytes"] = wav_bytes
            try:
                with wave.open(str(output_path), "rb") as wav_file:
                    frames = wav_file.getnframes()
                    rate = wav_file.getframerate()
                    evidence.update({
                        "wav_frames": frames,
                        "wav_rate": rate,
                        "wav_channels": wav_file.getnchannels(),
                        "wav_sample_width_bytes": wav_file.getsampwidth(),
                        "wav_duration_seconds": frames / rate if rate else None,
                    })
            except (OSError, EOFError, wave.Error) as exc:
                evidence["wav_parse_error_type"] = type(exc).__name__

    evidence["error_event_count"] = error_event_count
    evidence["errors"] = errors
    return evidence


def _no_model_assets() -> dict[str, object]:
    import fastembed  # noqa: F401
    from core.retrieval.embedding import EmbeddingError, FastEmbedAdapter
    from core.runtime_paths import get_runtime_paths
    try:
        FastEmbedAdapter(get_runtime_paths().fastembed_cache_dir).prepare(allow_download=False)
    except EmbeddingError as exc:
        return {"package": "loaded", "model_status": exc.args[0] if exc.args else "unavailable"}
    return {"package": "loaded", "model_status": "available"}


def _semantic_assets() -> dict[str, object]:
    from core.retrieval.docs import search_documentation
    from core.retrieval.embedding import FastEmbedAdapter
    import core.retrieval.service as retrieval_service_module
    from core.retrieval.service import RetrievalService
    from core.retrieval.store import RetrievalStore
    from core.runtime_paths import get_runtime_paths
    paths = get_runtime_paths()
    adapter = FastEmbedAdapter(paths.fastembed_cache_dir)
    service = RetrievalService(RetrievalStore(paths.data_root / "smoke-retrieval-semantic.db"), adapter=adapter, enabled=True)
    service.initialize()
    initial = search_documentation("APEX local first workspace", service)
    initial_mode = initial.get("retrieval_mode")
    if initial_mode == "fts_only" and initial.get("results"):
        # Baseline bundles prepare explicitly. The idle-runtime implementation
        # prepares on the first cached-only semantic search instead.
        status = service.prepare(allow_download=False)
        if status.mode != "semantic":
            raise RuntimeError(f"FastEmbed model assets did not enable semantic retrieval: {status.error_category or status.mode}")
    elif initial_mode != "semantic" or not initial.get("results"):
        raise RuntimeError(f"first production documentation search returned no usable results: {initial_mode}")
    result = search_documentation("APEX local first workspace", service)
    if result.get("retrieval_mode") != "semantic" or not result.get("results"):
        raise RuntimeError("FastEmbed-backed production documentation search returned no results")
    before_signature = [
        (item.get("path"), item.get("heading"), item.get("line_start"), item.get("line_end"))
        for item in result["results"] if isinstance(item, dict)
    ]
    before_status = service.status()
    before_model_state = service.store.model_state()
    release = getattr(service, "release_if_idle", None)
    idle_release_status = "baseline_unavailable"
    reloaded_results = len(before_signature)
    if callable(release):
        class IdleClock:
            def __init__(self) -> None:
                self.base = time.monotonic
                self.offset = 0.0

            def __call__(self) -> float:
                return self.base() + self.offset

        clock = IdleClock()
        with patch.object(retrieval_service_module, "_monotonic", side_effect=clock):
            clock.offset = 301.0
            if release() is not True:
                raise RuntimeError("FastEmbed cached session did not release after the patched idle boundary")
            reloaded = search_documentation("APEX local first workspace", service)
        after_signature = [
            (item.get("path"), item.get("heading"), item.get("line_start"), item.get("line_end"))
            for item in reloaded.get("results", []) if isinstance(item, dict)
        ]
        after_status = service.status()
        after_model_state = service.store.model_state()
        if (
            reloaded.get("retrieval_mode") != "semantic"
            or before_signature != after_signature
            or before_status.indexed_items != after_status.indexed_items
            or before_status.embedding_items != after_status.embedding_items
            or before_model_state != after_model_state
        ):
            raise RuntimeError("semantic retrieval results, persisted index counts, or model metadata changed after release and reload")
        idle_release_status = "passed"
        reloaded_results = len(after_signature)
    elif os.environ.get("APEX_SMOKE_REQUIRE_IDLE_RELEASE") == "1":
        raise RuntimeError("candidate frozen probe requires RetrievalService.release_if_idle")
    close = getattr(service, "close", None)
    if callable(close) and close(timeout_seconds=30.0) is not True:
        raise RuntimeError("semantic retrieval runtime did not close within its bounded drain")
    return {
        "initial_retrieval_mode": initial_mode,
        "retrieval_mode": "semantic",
        "semantic_results": len(before_signature),
        "idle_release_status": idle_release_status,
        "reload_results_preserved": reloaded_results == len(before_signature),
    }


def _startup_no_optional_model_construction() -> dict[str, object]:
    """Observe real lifespan/status while intercepting only native constructors."""
    import fastembed
    import kokoro_onnx
    calls = {"fastembed": 0, "kokoro": 0}
    from core.runtime_paths import get_runtime_paths
    import core.speaker as speaker
    paths = get_runtime_paths()
    model_path, voices_path = speaker._kokoro_paths()
    fastembed_assets_present = paths.fastembed_cache_dir.is_dir() and any(
        path.is_file() for path in paths.fastembed_cache_dir.rglob("*")
    )
    kokoro_assets_present = model_path.is_file() and voices_path.is_file()

    def constructed(name: str):
        def reject(*_args: object, **_kwargs: object) -> None:
            calls[name] += 1
            raise RuntimeError("native model constructor intercepted by the build-only probe")
        return reject

    async def exercise() -> dict[str, object]:
        from core.api.app import _app_lifespan, app
        from core.api.routers.cortex import retrieval_status

        lifecycle = _app_lifespan(app)
        entered = False
        try:
            await lifecycle.__aenter__()
            entered = True
            # Yield to lifespan-created tasks, then queue a worker barrier so a
            # submitted retrieval warmup gets its opportunity before status.
            await asyncio.sleep(0)
            await asyncio.to_thread(lambda: None)
            status = retrieval_status()
            await asyncio.sleep(0)
            return {
                "retrieval_mode": status.mode,
                "fastembed_constructor_calls": calls["fastembed"],
                "kokoro_constructor_calls": calls["kokoro"],
            }
        finally:
            if entered:
                await lifecycle.__aexit__(None, None, None)

    with patch.object(fastembed, "TextEmbedding", side_effect=constructed("fastembed")), \
            patch.object(kokoro_onnx, "Kokoro", side_effect=constructed("kokoro")):
        evidence = asyncio.run(exercise())
    if calls["fastembed"] or calls["kokoro"]:
        raise RuntimeError("application startup or runtime status constructed an optional model")
    evidence["fastembed_assets_present"] = bool(fastembed_assets_present)
    evidence["kokoro_assets_present"] = bool(kokoro_assets_present)
    return evidence


def _kokoro_assets() -> dict[str, object]:
    import core.speaker as speaker
    model_path, voices_path = speaker._kokoro_paths()
    assets = {
        "model_path": str(model_path),
        "model_exists": model_path.is_file(),
        "model_bytes": model_path.stat().st_size if model_path.is_file() else 0,
        "voices_path": str(voices_path),
        "voices_exists": voices_path.is_file(),
        "voices_bytes": voices_path.stat().st_size if voices_path.is_file() else 0,
    }
    logger = logging.getLogger("core.speaker")
    previous_level = logger.level
    previous_propagate = logger.propagate
    handler = logging.StreamHandler(sys.stderr)
    handler.setLevel(logging.INFO)
    handler.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    try:
        chunks, engine = speaker.synthesize_audio("APEX frozen speech smoke.", tts_override="kokoro", voice_gender="female", cancellation_event=threading.Event())
    finally:
        logger.removeHandler(handler)
        logger.setLevel(previous_level)
        logger.propagate = previous_propagate
        handler.close()
    if engine != "kokoro" or not chunks or chunks[0].get("content_type") != "audio/wav":
        ram_percent, cpu_percent = speaker._kokoro_pressure_snapshot()
        raise RuntimeError(
            "Kokoro did not produce real WAV output; "
            f"returned_engine={engine}; readiness={speaker.readiness_snapshot()}; "
            f"pressure_snapshot={{'ram_percent': {ram_percent}, 'cpu_percent': {cpu_percent}}}"
        )
    audio = chunks[0]["audio"]
    if not isinstance(audio, bytes) or not audio.startswith(b"RIFF") or b"WAVE" not in audio[:16]:
        raise RuntimeError("Kokoro result was not a valid WAV file")
    release = getattr(speaker, "release_kokoro_if_idle", None)
    idle_release_status = "baseline_unavailable"
    if callable(release):
        original_speaker_time = speaker.time
        try:
            speaker.time = type("IdleClock", (), {"monotonic": staticmethod(lambda: original_speaker_time.monotonic() + 301.0)})()
            if release() is not True:
                raise RuntimeError("Kokoro session did not release after the patched idle boundary")
            reloaded_chunks, reloaded_engine = speaker.synthesize_audio(
                "APEX frozen speech reload check.", tts_override="kokoro", voice_gender="female", cancellation_event=threading.Event()
            )
        finally:
            speaker.time = original_speaker_time
        if reloaded_engine != "kokoro" or not reloaded_chunks or reloaded_chunks[0].get("content_type") != "audio/wav":
            raise RuntimeError("Kokoro did not reacquire cached assets and produce WAV after idle release")
        idle_release_status = "passed"
    elif os.environ.get("APEX_SMOKE_REQUIRE_IDLE_RELEASE") == "1":
        raise RuntimeError("candidate frozen probe requires speaker.release_kokoro_if_idle")
    close_kokoro = getattr(speaker, "close_kokoro", None)
    if callable(close_kokoro) and not close_kokoro(timeout_seconds=30.0):
        raise RuntimeError("Kokoro runtime did not close within its bounded drain")
    return {"kokoro_assets": assets, "kokoro_engine": engine, "wav_bytes": len(audio), "idle_release_status": idle_release_status, "reload_succeeded": idle_release_status == "passed"}


def _lifecycle() -> dict[str, object]:
    faulthandler.dump_traceback_later(15, repeat=True, file=sys.stderr)
    try:
        return _run_lifecycle()
    finally:
        faulthandler.cancel_dump_traceback_later()


def _run_lifecycle() -> dict[str, object]:
    from core.api.app import _app_lifespan, app

    phase = {"name": "before_startup"}

    def task_snapshot() -> list[dict[str, object]]:
        current = asyncio.current_task()
        snapshot = []
        for task in asyncio.all_tasks():
            if task is current:
                continue
            coroutine = task.get_coro()
            stack = task.get_stack(limit=6)
            snapshot.append({
                "name": task.get_name(),
                "done": task.done(),
                "coroutine": getattr(coroutine, "__qualname__", type(coroutine).__name__),
                "stack": [
                    {"function": frame.f_code.co_name, "file": frame.f_code.co_filename, "line": frame.f_lineno}
                    for frame in stack
                ],
            })
        return sorted(snapshot, key=lambda item: str(item["name"]))

    async def monitor_tasks() -> None:
        while True:
            await asyncio.sleep(5)
            print(
                "APEX_LIFECYCLE_DIAG " + json.dumps({"phase": phase["name"], "tasks": task_snapshot()}, ensure_ascii=True, separators=(",", ":")),
                file=sys.stderr,
                flush=True,
            )

    async def run() -> dict[str, object]:
        monitor = asyncio.create_task(monitor_tasks(), name="bundle-lifecycle-task-monitor")
        lifecycle = _app_lifespan(app)
        try:
            await lifecycle.__aenter__()
            phase["name"] = "lifespan_running"
            startup_tasks = task_snapshot()
            await asyncio.sleep(5)
            phase["name"] = "lifespan_shutdown"
            await lifecycle.__aexit__(None, None, None)
            return {"status": "started_and_stopped", "tasks_after_startup": startup_tasks, "tasks_after_shutdown": task_snapshot()}
        finally:
            phase["name"] = "monitor_cleanup"
            monitor.cancel()
            try:
                await monitor
            except asyncio.CancelledError:
                pass

    return asyncio.run(run())


def _managed_host_diagnostic() -> int:
    """Run the real managed host while collecting private startup diagnostics.

    This entry point intentionally speaks the production v1 control protocol
    on stdin/stdout. Diagnostic output is limited to stderr.
    """
    faulthandler.dump_traceback_later(15, repeat=True, file=sys.stderr)
    host = None
    original_serve = None
    original_http_json = None
    try:
        import core.backend_host as host

        original_serve = host._serve
        original_http_json = host._http_json

        def diagnostic_http_json(url: str, *, timeout: float = 0.5):
            started = time.monotonic()
            value = original_http_json(url, timeout=timeout)
            path = urlsplit(url).path
            if value is None:
                outcome = "no_json"
            elif path.endswith("/health/ready"):
                outcome = str(value.get("status", "json"))
            else:
                outcome = "identity_json" if {"app_id", "build_id", "pid"}.issubset(value) else "json"
            print(
                "APEX_MANAGED_HOST_DIAG " + json.dumps({
                    "kind": "http_self_probe",
                    "path": path,
                    "elapsed_ms": round((time.monotonic() - started) * 1000, 1),
                    "timeout_seconds": timeout,
                    "outcome": outcome,
                }, ensure_ascii=True, separators=(",", ":")),
                file=sys.stderr,
                flush=True,
            )
            return value

        async def diagnostic_serve(*args, **kwargs):
            phase = {"name": "production_serve_running"}
            serve_started = time.monotonic()

            def task_snapshot() -> list[dict[str, object]]:
                current = asyncio.current_task()
                snapshot = []
                for task in asyncio.all_tasks():
                    if task is current or task.get_name() == "bundle-managed-host-task-observer":
                        continue
                    coroutine = task.get_coro()
                    snapshot.append({
                        "name": task.get_name(),
                        "done": task.done(),
                        "coroutine": getattr(coroutine, "__qualname__", type(coroutine).__name__),
                        "stack": [
                            {"function": frame.f_code.co_name, "file": frame.f_code.co_filename, "line": frame.f_lineno}
                            for frame in task.get_stack(limit=6)
                        ],
                    })
                return sorted(snapshot, key=lambda item: str(item["name"]))

            async def observe_tasks() -> None:
                while True:
                    await asyncio.sleep(5)
                    print(
                        "APEX_MANAGED_HOST_TASKS " + json.dumps({
                            "phase": phase["name"],
                            "elapsed_seconds": round(time.monotonic() - serve_started, 1),
                            "tasks": task_snapshot(),
                        }, ensure_ascii=True, separators=(",", ":")),
                        file=sys.stderr,
                        flush=True,
                    )

            print("APEX_MANAGED_HOST_DIAG {\"kind\":\"serve_enter\"}", file=sys.stderr, flush=True)
            observer = asyncio.create_task(observe_tasks(), name="bundle-managed-host-task-observer")
            try:
                result = await original_serve(*args, **kwargs)
                phase["name"] = "production_serve_returned"
                print(
                    "APEX_MANAGED_HOST_DIAG " + json.dumps({
                        "kind": "serve_return", "elapsed_seconds": round(time.monotonic() - serve_started, 1),
                        "exit_code": result,
                    }, separators=(",", ":")),
                    file=sys.stderr,
                    flush=True,
                )
                return result
            except BaseException as exc:
                phase["name"] = "production_serve_raised"
                print(
                    "APEX_MANAGED_HOST_DIAG " + json.dumps({
                        "kind": "serve_exception", "elapsed_seconds": round(time.monotonic() - serve_started, 1),
                        "error_type": type(exc).__name__,
                    }, separators=(",", ":")),
                    file=sys.stderr,
                    flush=True,
                )
                raise
            finally:
                observer.cancel()
                try:
                    await observer
                except asyncio.CancelledError:
                    pass

        host._serve = diagnostic_serve
        host._http_json = diagnostic_http_json
        # This invokes the exact production managed-host entry point. The host
        # owns protocol stdout redirection and will preserve its control frames.
        return host.main(["serve", "--managed"])
    finally:
        if host is not None:
            if original_serve is not None:
                host._serve = original_serve
            if original_http_json is not None:
                host._http_json = original_http_json
        faulthandler.cancel_dump_traceback_later()


def _write_json_line(payload: dict[str, object], stream: object = None) -> None:
    print(json.dumps(payload, ensure_ascii=True, separators=(",", ":")), file=stream if stream is not None else sys.stdout)


class DesktopDemoProvider:
    """Deterministic turns for the disposable desktop build only."""

    def __init__(self, bundle: Path) -> None:
        self.bundle = bundle

    def generate_turn(self, history, tools, profile, *, stream_observer, execution_control, **kwargs):
        from core.agent.providers.contract import ProviderStreamEvent, ProviderTurnResult
        from core.agent.types import AgentMessage

        prompt = history[-1].content or ""
        if prompt.endswith("Run the idle retrieval fixture."):
            from core.retrieval import get_retrieval_service
            from core.retrieval.docs import search_documentation

            result = search_documentation("APEX local first workspace", get_retrieval_service())
            if result["retrieval_mode"] == "semantic" and result["results"]:
                content = "Semantic documentation match."
            else:
                content = "No semantic documentation match."
            return ProviderTurnResult(message=AgentMessage(role="agent", content=content))

        name = "hidden" if prompt.endswith("hidden-window fixture.") else "cancel"
        first = "The native WebView received the first streamed segment."
        stream_observer(ProviderStreamEvent(kind="text", text=first))
        (self.bundle / f"{name}.started").touch()
        deadline = time.monotonic() + 90
        while not (self.bundle / f"{name}.released").exists():
            if time.monotonic() >= deadline:
                raise TimeoutError("desktop smoke did not release the demo stream")
            time.sleep(0.05)
        execution_control.check_cancelled()
        last = " The demo stream finished."
        stream_observer(ProviderStreamEvent(kind="text", text=last))
        return ProviderTurnResult(message=AgentMessage(role="agent", content=first + last))


def _desktop_demo_host(values: list[str]) -> int:
    from core import backend_host

    serve = backend_host._serve

    async def serve_demo(**kwargs):
        # Wait for the host to reserve the port and lease the disposable profile.
        from core.api import cortex

        provider = DesktopDemoProvider(Path(sys.executable).parent)
        with (
            patch.object(cortex, "create_provider", return_value=provider),
            patch.object(cortex, "model_has_credentials", return_value=True),
        ):
            return await serve(**kwargs)

    with patch.object(backend_host, "_serve", serve_demo):
        return backend_host.main(values)


def main(argv: list[str] | None = None) -> int:
    multiprocessing.freeze_support()
    values = list(sys.argv[1:] if argv is None else argv)
    if getattr(sys, "frozen", False) and Path(sys.executable).name == "apex-backend.exe":
        return _desktop_demo_host(values)
    if values and values[0] == "import-fixture":
        # Build-only fixture entry point used by the frozen smoke controller.
        # The production backend executable does not include this probe.
        return _data_import_rehearsal.main(values[1:])
    if values and values[0] == "--distribution-suite":
        from scripts.smoke_distribution import main as distribution_main
        return distribution_main(values[1:])
    if values and values[0] == "--desktop-smoke-suite":
        from scripts.smoke_desktop_shell import main as desktop_main
        return desktop_main(values[1:])
    if values and values[0] == "--run-suite":
        suite_args = values[1:]
        if "--probe" not in suite_args:
            if not getattr(sys, "frozen", False):
                print("Source controller mode requires an explicit frozen --probe executable.", file=sys.stderr)
                return 2
            suite_args.extend(("--probe", sys.executable))
        return _run_smoke_suite(suite_args)
    with redirect_stdout(sys.stderr):
        worker = _worker_dispatch(values)
    if worker is not None:
        return worker
    parser = argparse.ArgumentParser(description="Constrained frozen APEX packaging checks.")
    parser.add_argument("scenario", choices=("imports", "retrieval", "audio-worker", "sapi-export-diagnostic", "no-model-assets", "startup-no-optional-models", "semantic-assets", "kokoro-assets", "lifecycle", "managed-host-diagnostic"))
    parser.add_argument("--voice-gender", choices=("male", "female"))
    args = parser.parse_args(values)
    if args.scenario == "sapi-export-diagnostic":
        if args.voice_gender is None:
            parser.error("sapi-export-diagnostic requires --voice-gender")
        try:
            evidence = _sapi_export_diagnostic(args.voice_gender)
            _write_json_line(evidence)
        except Exception as exc:  # noqa: BLE001 - diagnostic output is intentionally class-only
            _write_json_line({
                "schema_version": 1,
                "scenario": "sapi-export-diagnostic",
                "status": "unavailable",
                "voice_gender": args.voice_gender,
                "diagnostic_error_type": type(exc).__name__[:80],
            })
        return 0
    if args.voice_gender is not None:
        parser.error("--voice-gender is only valid with sapi-export-diagnostic")
    if args.scenario == "managed-host-diagnostic":
        return _managed_host_diagnostic()
    try:
        with redirect_stdout(sys.stderr):
            evidence = {"imports": _imports, "retrieval": _retrieval, "audio-worker": _audio_worker, "no-model-assets": _no_model_assets, "startup-no-optional-models": _startup_no_optional_model_construction, "semantic-assets": _semantic_assets, "kokoro-assets": _kokoro_assets, "lifecycle": _lifecycle}[args.scenario]()
        _write_json_line({"schema_version": 1, "scenario": args.scenario, "status": "passed", "evidence": evidence})
        return 0
    except Exception as exc:
        _write_json_line({"schema_version": 1, "scenario": args.scenario, "status": "failed", "error_type": type(exc).__name__, "error": str(exc)[:4096]})
        return 1


if __name__ == "__main__":
    multiprocessing.freeze_support()
    raise SystemExit(main())
