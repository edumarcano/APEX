"""Portfolio fixture invariants and the registered read-only HTTP boundary."""

from datetime import UTC, datetime, timedelta, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from core.api import app
from core.api.routers import portfolio
from core.portfolio.demo import build_portfolio, utc_now
from core.portfolio.models import PortfolioResponse
from core.settings.models import SettingsPatch
from core.settings.store import RuntimeSettingsStore
from tests.support import LOOPBACK_API_BASE_URL


class PortfolioFixtureTests(unittest.TestCase):
    def test_fixture_window_is_utc_deterministic_and_relative_to_clock(self) -> None:
        anchor = datetime(2026, 12, 8, 9, 30, tzinfo=timezone(timedelta(hours=-5)))
        snapshot = build_portfolio("demo", clock=lambda: anchor)
        self.assertEqual(snapshot, build_portfolio("demo", clock=lambda: anchor))
        self.assertEqual(snapshot.window_end, anchor.astimezone(UTC))
        self.assertEqual(snapshot.window_end.utcoffset(), timedelta(0))
        self.assertEqual(snapshot.window_end - snapshot.window_start, timedelta(days=56))
        later = build_portfolio("demo", clock=lambda: anchor + timedelta(days=7))
        self.assertEqual(later.window_start - snapshot.window_start, timedelta(days=7))
        for project, shifted in zip(snapshot.projects, later.projects, strict=True):
            self.assertEqual(project.id, shifted.id)
            for item, shifted_item in zip(project.items, shifted.items, strict=True):
                self.assertEqual(item.id, shifted_item.id)
                self.assertEqual(shifted_item.created_at - item.created_at, timedelta(days=7))
                self.assertLessEqual(snapshot.window_start, item.created_at)
                self.assertLessEqual(item.created_at, snapshot.window_end)
                self.assertIn(item.repository_id, {repo.id for repo in project.repositories})
                for timestamp in (item.published_at, item.merged_at, item.closed_at):
                    if timestamp is not None:
                        self.assertLessEqual(item.created_at, timestamp)
                        self.assertLessEqual(timestamp, snapshot.window_end)
        with self.assertRaises(ValueError):
            build_portfolio("demo", clock=lambda: anchor.replace(tzinfo=None))

    def test_demo_exercises_coverage_and_activity_without_real_repository_links(self) -> None:
        snapshot = build_portfolio("demo", clock=lambda: datetime(2026, 12, 8, tzinfo=UTC))
        statuses = {repo.status for project in snapshot.projects for repo in project.repositories}
        self.assertEqual(statuses, {"complete", "partial", "failed", "never_checked"})
        self.assertTrue(any(not project.items and all(repo.status == "complete" for repo in project.repositories)
                            for project in snapshot.projects))
        self.assertTrue(any(sum(item.kind == "pull_request" for item in project.items) > 10
                            for project in snapshot.projects))
        for project in snapshot.projects:
            self.assertEqual(project.pin_count, 0)
            for repo in project.repositories:
                self.assertTrue(repo.full_name.startswith("example/"))
                self.assertTrue(repo.url.startswith("https://github.com/example/"))
                if repo.status == "never_checked":
                    self.assertIsNone(repo.last_attempt_at)
                    self.assertIsNone(repo.last_usable_at)
                    self.assertIsNone(repo.last_complete_at)
                if repo.status == "failed":
                    self.assertLess(repo.last_usable_at, repo.last_attempt_at)
            for item in project.items:
                self.assertTrue(item.id.startswith("synthetic-"))
                self.assertTrue(item.url.startswith("https://github.com/example/"))
                if item.kind == "release":
                    self.assertIsNotNone(item.published_at)
                    self.assertIsNone(item.merged_at)
                else:
                    self.assertIsNone(item.published_at)
                    self.assertEqual(item.closed_at, item.merged_at)


class PortfolioRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="apex_portfolio_")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        config = self.root / "config.json"
        config.write_text(json.dumps({"ask_apex": {"sandbox_mode": True}}), encoding="utf-8")
        self.store = RuntimeSettingsStore(config_path=config, local_config_path=self.root / "config.local.json")
        self.anchor = datetime(2026, 12, 8, 14, 30, tzinfo=UTC)
        prior = app.dependency_overrides.get(utc_now)
        app.dependency_overrides[utc_now] = lambda: self.anchor
        self.addCleanup(self._restore_clock, prior)
        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL)

    def _restore_clock(self, prior) -> None:
        if prior is None:
            app.dependency_overrides.pop(utc_now, None)
        else:
            app.dependency_overrides[utc_now] = prior

    def test_registered_route_resolves_modes_without_database_network_or_writes(self) -> None:
        for demo, dev, sandbox, mode in (
            (True, True, True, "demo"),
            (True, False, False, "demo"),
            (False, True, True, "sandbox"),
            (False, True, False, "production"),
            (False, False, True, "production"),
            (False, False, False, "production"),
        ):
            self.store.apply_patch(SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": sandbox}}))
            files_before = {path.name: path.read_bytes() for path in self.root.iterdir()}
            with (
                self.subTest(demo=demo, dev=dev, sandbox=sandbox),
                mock.patch.object(portfolio, "DEMO_MODE", demo),
                mock.patch.object(portfolio, "is_dev_mode", return_value=dev),
                mock.patch.object(portfolio, "get_settings_store", return_value=self.store),
                mock.patch("sqlite3.connect", side_effect=AssertionError("Unexpected database access")),
                mock.patch("socket.create_connection", side_effect=AssertionError("Unexpected network access")),
                mock.patch("anyio.connect_tcp", side_effect=AssertionError("Unexpected async network access")),
                mock.patch("requests.sessions.Session.request", side_effect=AssertionError("Unexpected HTTP call")),
                mock.patch.object(self.store, "apply_patch", side_effect=AssertionError("Unexpected settings write")),
            ):
                response = self.client.get("/api/v1/portfolio")
                self.assertEqual(response.status_code, 200)
                payload = response.json()
                self.assertEqual(payload["mode"], mode)
                self.assertEqual(payload["window_end"], "2026-12-08T14:30:00Z")
                self.assertEqual(payload["window_start"], "2026-10-13T14:30:00Z")
                self.assertEqual(bool(payload["projects"]), mode != "production")
                PortfolioResponse.model_validate(payload)
            self.assertEqual({path.name: path.read_bytes() for path in self.root.iterdir()}, files_before)

    def test_registered_schema_exposes_portfolio_response(self) -> None:
        schema = self.client.get("/openapi.json")
        self.assertEqual(schema.status_code, 200)
        self.assertEqual(
            schema.json()["paths"]["/api/v1/portfolio"]["get"]["responses"]["200"]
                ["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/PortfolioResponse",
        )


if __name__ == "__main__":
    unittest.main()
