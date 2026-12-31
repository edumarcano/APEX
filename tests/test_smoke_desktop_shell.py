"""Focused checks for the Windows desktop smoke's UI and API observations."""

from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from scripts import smoke_desktop_shell as smoke


class DesktopSmokeTests(unittest.TestCase):
    def test_demo_staging_requires_matching_build_and_leaves_shipped_backend_intact(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            application = root / "APEX.exe"
            application.write_bytes(b"shell")
            backend = root / "backend-bundle"
            backend.mkdir()
            (backend / "apex-backend.exe").write_bytes(b"production")
            (backend / "bundle-manifest.json").write_text(json.dumps({"build_id": "current"}))
            probe = root / "probe" / "apex-bundle-probe.exe"
            (probe.parent / "_internal").mkdir(parents=True)
            probe.write_bytes(b"demo")
            manifest = probe.parent / "bundle-manifest.json"
            manifest.write_text(json.dumps({"build_id": "older"}))
            with self.assertRaises(smoke.SmokeFailure):
                smoke._stage_demo_shell(application, probe, root / "copy")
            manifest.write_text(json.dumps({"build_id": "current", "files": [{"path": probe.name}]}))
            copy = smoke._stage_demo_shell(application, probe, root / "copy")
            self.assertEqual(smoke._expected_backend_image(copy).read_bytes(), b"demo")
            self.assertEqual(smoke._expected_backend_image(application).read_bytes(), b"production")

    def test_active_navigation_alone_does_not_prove_the_project_view_loaded(self):
        driver = Mock(spec=smoke.WebDriver)
        driver.find.side_effect = ["tab", "panel", "tab", "panel", None, "panel"]
        driver.is_displayed.side_effect = [True, False, True, True]
        self.assertFalse(smoke._project_view_visible(driver, "Library"))
        self.assertTrue(smoke._project_view_visible(driver, "Library"))
        self.assertFalse(smoke._project_view_visible(driver, "Library"))

    def test_fixture_text_must_be_visible_in_the_conversation_log(self):
        driver = Mock(spec=smoke.WebDriver)
        driver.find.return_value = "log"
        driver.is_displayed.side_effect = [False, True, True]
        driver.element_text.side_effect = ["Working", "First streamed segment"]
        self.assertFalse(smoke._lynx_delta_visible(driver))
        self.assertFalse(smoke._lynx_delta_visible(driver))
        self.assertTrue(smoke._lynx_delta_visible(driver))
        driver.element_text.assert_called_with("log")

    def test_demo_requires_visible_answer_and_completed_general_run(self):
        driver = Mock(spec=smoke.WebDriver)
        driver.find.return_value = "log"
        driver.is_displayed.return_value = True
        driver.element_text.side_effect = ["Still waiting", "Saved answer"]
        run = {"status": "completed", "conversation_id": "chat", "agent_message_id": "reply"}
        detail = {"messages": [{"id": "reply", "role": "agent", "status": "completed", "content": "Saved answer"}]}
        with patch.object(smoke, "_http_json", side_effect=[[{"status": "running"}], [run], detail, [run], detail]) as read:
            self.assertFalse(smoke._demo_answer_visible(driver))
            self.assertFalse(smoke._demo_answer_visible(driver))
            self.assertTrue(smoke._demo_answer_visible(driver))
            for request in read.call_args_list:
                self.assertEqual(parse_qs(urlsplit(request.args[0]).query)["project_scope"], ["general"])
            driver.is_displayed.return_value = False
            self.assertFalse(smoke._demo_answer_visible(driver))

    def test_historical_read_follows_the_imported_evidence_link(self):
        sessions = [{"id": "saved", "run_status": "completed"}]
        detail = {"id": "saved", "artifact": {"sections": [{}]}, "evidence_ids": ["item"]}
        evidence = {"id": "item", "source_id": "historical-news-fixture", "content": "saved"}
        with patch.object(smoke, "_http_json", side_effect=[sessions, detail, evidence]) as read:
            smoke._check_historical_briefing("saved")
            self.assertEqual(read.call_args.args[0], "/api/v1/briefing-sessions/saved/evidence/item")
        with patch.object(smoke, "_http_json", side_effect=[sessions, detail, dict(evidence, id="other")]):
            with self.assertRaises(smoke.SmokeFailure):
                smoke._check_historical_briefing("saved")

    def test_lynx_event_reads_use_portfolio_scope_and_idle_replay_stays_unscoped(self):
        requests = []
        cursors = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                requests.append(urlsplit(self.path))
                cursors.append(self.headers.get("Last-Event-ID"))
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                self.wfile.write(b"id: 7\nevent: response.delta\n\nevent: run.completed\n\n")

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
            thread.start()
            try:
                with patch.object(smoke, "API_ORIGIN", f"http://127.0.0.1:{server.server_port}"):
                    cursor = smoke._wait_sse_event_type("turn", "response.delta", timeout=2)
                    self.assertEqual(cursor, 7)
                    self.assertIn("run.completed", smoke._http_sse_event_types("turn", portfolio=True, after=cursor))
                    self.assertTrue(smoke._run_completion_replayed("idle"))
            finally:
                server.shutdown()
                thread.join()
        self.assertEqual(cursors, [None, "7", None])
        self.assertEqual([parse_qs(request.query) for request in requests], [
            {"project_scope": ["general"], "workspace": ["1"]}, {"project_scope": ["general"], "workspace": ["1"]}, {},
        ])
