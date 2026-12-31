"""Portfolio fixture invariants and the registered local HTTP boundary."""

import json
import sqlite3
import tempfile
import unittest
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock
from uuid import UUID

from fastapi.testclient import TestClient

from core.api import app
from core.api.routers import portfolio
from core.portfolio.demo import build_portfolio, utc_now
from core.portfolio.models import PortfolioEnrollment, PortfolioPinCreate, PortfolioResponse
from core.portfolio.store import PortfolioStore
from core.settings.models import SettingsPatch
from core.settings.store import RuntimeSettingsStore
from tests.support import LOOPBACK_API_BASE_URL

ROOT = "/api/v1/portfolio"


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
        self.settings = RuntimeSettingsStore(config_path=config, local_config_path=self.root / "config.local.json")
        self.anchor = datetime(2026, 12, 8, 14, 30, tzinfo=UTC)
        prior = app.dependency_overrides.get(utc_now)
        app.dependency_overrides[utc_now] = lambda: self.anchor
        self.addCleanup(self._restore_clock, prior)
        self.database = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(self.database.close)
        self.database.seed_synthetic(self.anchor)
        self.demo_database = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(self.demo_database.close)
        self.demo_database.seed_synthetic(self.anchor)
        self.enterContext(mock.patch.object(portfolio, "get_settings_store", return_value=self.settings))
        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL)
        self.addCleanup(self.client.close)

    def _use_mode(self, *, demo=False, dev=False):
        stack = ExitStack()
        stack.enter_context(mock.patch.object(portfolio, "DEMO_MODE", demo))
        stack.enter_context(mock.patch.object(portfolio, "is_dev_mode", return_value=dev))
        prior = getattr(app.state, "portfolio_store", None)
        app.state.portfolio_store = self.demo_database if demo else self.database
        stack.callback(setattr, app.state, "portfolio_store", prior)
        return stack

    def test_workspace_uncertain_save_reconciles_in_the_displayed_mode_and_undo_returns_to_general(self):
        root = f"{ROOT}/workspace"
        headers = {"X-APEX-Portfolio-Mode": "production"}
        create = {"text": "private writing", "project_id": None, "operation_id": str(UUID(int=123))}
        with self._use_mode():
            for head, code in (({}, 422), ({"X-APEX-Portfolio-Mode": "sandbox"}, 412)):
                failed = self.client.post(f"{root}/thoughts", headers=head, json=create)
                self.assertEqual(failed.status_code, code)
                self.assertEqual(failed.headers["cache-control"], "no-store")
                self.assertNotIn(create["text"], failed.text)
            invalid = self.client.post(f"{root}/thoughts", headers=headers, json={**create, "invalid": True})
            self.assertEqual(invalid.status_code, 422)
            self.assertNotIn(create["text"], invalid.text)
            self.client.post(f"{root}/thoughts", headers=headers, json=create)
            receipt = self.client.get(f"{root}/operations/{create['operation_id']}", headers=headers)
            self.assertEqual(receipt.status_code, 200, receipt.text)
            self.assertEqual(receipt.headers["cache-control"], "no-store")
            retry = self.client.post(f"{root}/thoughts", headers=headers, json=create)
            self.assertEqual(retry.json(), receipt.json())
            conflict = self.client.post(f"{root}/thoughts", headers=headers, json={**create, "text": "different"})
            self.assertEqual(conflict.status_code, 409)
            saved = self.client.get(f"{root}/general", headers=headers).json()
            self.assertEqual(saved, receipt.json()["thoughts"])
            project = self.client.post(f"{root}/projects", headers=headers, json={
                "name": "Local", "operation_id": str(UUID(int=124)),
            }).json()
            moved = self.client.post(f"{root}/file", headers=headers, json={
                "project_id": project["id"], "operation_id": str(UUID(int=125)),
                "thoughts": [{"id": saved[0]["id"], "revision": saved[0]["revision"]}],
            })
            self.assertEqual(moved.status_code, 200, moved.text)
            self.assertEqual(self.client.get(f"{root}/general", headers=headers).json(), [])
            undone = self.client.post(f"{root}/undo", headers=headers, json={
                "receipt": moved.json()["operation_id"], "operation_id": str(UUID(int=126)),
            })
            self.assertEqual(undone.status_code, 200, undone.text)
            self.assertEqual(self.client.get(f"{root}/general", headers=headers).json(), [{**saved[0], "revision": 3}])
        with self._use_mode(dev=True):
            other = self.client.get(f"{root}/operations/{create['operation_id']}",
                                    headers={"X-APEX-Portfolio-Mode": "sandbox"})
            self.assertEqual(other.status_code, 404)
            self.assertNotIn(create["text"], other.text)

    def test_recovery_is_private_and_not_part_of_general_or_the_legacy_home(self):
        root = f"{ROOT}/workspace"
        headers = {"X-APEX-Portfolio-Mode": "production"}
        key = {"id": str(UUID(int=90)), "revision": 1}
        draft = {**key, "text": "private recovery", "context": "home", "origin": None, "project_id": None}
        with self._use_mode():
            invalid = self.client.put(f"{root}/drafts", headers=headers, json={**draft, "context": "lynx"})
            self.assertEqual(invalid.status_code, 422)
            self.assertNotIn(draft["text"], invalid.text)
            response = self.client.put(f"{root}/drafts", headers=headers, json=draft)
            self.assertEqual(response.json(), key)
            self.assertEqual(self.client.get(f"{root}/drafts").status_code, 422)
            recovery = self.client.get(f"{root}/drafts", headers=headers)
            self.assertEqual(recovery.headers["cache-control"], "no-store")
            self.assertEqual(recovery.json()[0]["text"], draft["text"])
            for path in ("workspace/general", "home", "workspace/projects"):
                response = self.client.get(f"{ROOT}/{path}", headers=headers)
                self.assertEqual(response.status_code, 200)
                self.assertNotIn(draft["text"], response.text)
            self.assertEqual(self.client.post(f"{root}/drafts/discard", headers=headers, json=key).status_code, 204)
            self.assertEqual(self.client.get(f"{root}/drafts", headers=headers).json(), [])

    def test_library_query_is_private_and_bound_to_the_displayed_partition(self) -> None:
        project = self.database.enroll("production", PortfolioEnrollment(name="A", repository="sample/a"))
        endpoint = f"{ROOT}/projects/{project.id}/library/query"
        headers = {"X-APEX-Portfolio-Mode": "production"}
        pin = self.database.create_pin("production", project.id, PortfolioPinCreate(
            id=UUID(int=1), text="Private draft",
        ), now=self.anchor)
        with self._use_mode():
            response = self.client.post(endpoint, headers=headers, json={"query": "draft"})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertEqual([row["key"] for row in response.json()["rows"]], [{"kind": "pin", "id": pin.id}])
            exact = self.client.post(endpoint, headers=headers, json={"key": {"kind": "pin", "id": pin.id}})
            self.assertEqual(exact.json(), response.json())
            for body in ({"key": {"kind": "pins", "id": "Private draft"}}, {"query": "Private draft" * 16}, {"query": "Private draft", "group_by_source": 1},
                         {"query": "Private draft", "offset": 25}):
                invalid = self.client.post(endpoint, headers=headers, json=body)
                self.assertEqual(invalid.status_code, 422)
                self.assertNotIn("Private draft", invalid.text)
                self.assertEqual(invalid.headers["cache-control"], "no-store")
            self.assertEqual(self.client.post(endpoint, json={}).status_code, 422)
            conflict = self.client.post(endpoint, headers=headers, json={"cursor": "Private draft"})
            self.assertEqual(conflict.status_code, 409)
            self.assertNotIn("Private draft", conflict.text)
            self.assertEqual(conflict.headers["cache-control"], "no-store")
        with self._use_mode(dev=True):
            self.assertEqual(self.client.post(endpoint, headers=headers, json={}).status_code, 412)
            missing = self.client.post(endpoint, headers={"X-APEX-Portfolio-Mode": "sandbox"}, json={})
            self.assertEqual(missing.status_code, 404)
            self.assertEqual(missing.headers["cache-control"], "no-store")

    def test_private_desk_requires_mode_and_both_current_revisions(self) -> None:
        project = self.database.enroll("production", PortfolioEnrollment(name="A", repository="sample/a"))
        endpoint = f"{ROOT}/projects/{project.id}/desk"
        headers = {"X-APEX-Portfolio-Mode": "production"}
        pin = self.database.create_pin("production", project.id, PortfolioPinCreate(
            id=UUID(int=1), text="Private draft",
        ), now=self.anchor)
        with self._use_mode():
            self.assertEqual(self.client.get(endpoint).status_code, 422)
            initial = self.client.get(endpoint, headers=headers)
            self.assertEqual(initial.headers["cache-control"], "no-store")
            desk = initial.json()
            payload = dict(revision=desk["revision"], desk_revision=desk["desk_revision"], items=[],
                           start_here_id=None, waiting_id=None, pin_id=pin.id)
            invalid = self.client.put(endpoint, headers=headers, json={**payload, "waiting_id": "Private draft"})
            self.assertEqual(invalid.status_code, 422)
            self.assertNotIn("Private draft", invalid.text)
            mixed = self.client.put(endpoint, headers=headers, json={**payload, "github_item_id": "another-item"})
            self.assertEqual(mixed.status_code, 422)
            saved = self.client.put(endpoint, headers=headers, json=payload)
            self.assertEqual(saved.headers["cache-control"], "no-store")
            self.assertEqual(saved.json()["items"][0]["source"]["pin_id"], pin.id)
            self.assertEqual(self.client.put(endpoint, headers=headers, json=payload).status_code, 409)
        with self._use_mode(dev=True):
            self.assertEqual(self.client.put(endpoint, headers=headers, json=payload).status_code, 412)
            self.assertEqual(self.client.get(endpoint, headers=headers).status_code, 412)

    def test_private_placement_returns_the_saved_desk_and_rejects_stale_requests(self) -> None:
        project = self.database.enroll("production", PortfolioEnrollment(name="A", repository="sample/a"))
        pin = self.database.create_pin("production", project.id, PortfolioPinCreate(
            id=UUID(int=1), text="Private draft",
        ), now=self.anchor)
        desk = f"{ROOT}/projects/{project.id}/desk"
        endpoint = f"{desk}/placements"
        headers = {"X-APEX-Portfolio-Mode": "production"}
        with self._use_mode():
            initial = self.client.get(desk, headers=headers).json()
            payload = dict(revision=initial["revision"], desk_revision=initial["desk_revision"],
                           sources=[{"kind": "pin", "id": pin.id}], role="start_here")
            self.assertEqual(self.client.post(endpoint, json=payload).status_code, 422)
            invalid = self.client.post(endpoint, headers=headers, json={**payload, "role": "Private draft"})
            self.assertEqual(invalid.status_code, 422)
            self.assertNotIn("Private draft", invalid.text)
            self.assertEqual(invalid.headers["cache-control"], "no-store")
            saved = self.client.post(endpoint, headers=headers, json=payload)
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.headers["cache-control"], "no-store")
            self.assertEqual(saved.json(), self.client.get(desk, headers=headers).json())
            self.assertEqual(saved.json()["start_here_id"], saved.json()["items"][0]["id"])
            stale = self.client.post(endpoint, headers=headers, json=payload)
            self.assertEqual(stale.status_code, 409)
            self.assertEqual(stale.headers["cache-control"], "no-store")
        with self._use_mode(dev=True):
            self.assertEqual(self.client.post(endpoint, headers=headers, json=payload).status_code, 412)
            missing = self.client.post(endpoint, headers={"X-APEX-Portfolio-Mode": "sandbox"}, json=payload)
            self.assertEqual(missing.status_code, 404)

    def test_shortlist_placement_payloads(self) -> None:
        project = self.database.enroll("production", PortfolioEnrollment(name="A", repository="sample/a"))
        target = self.database.enroll("production", PortfolioEnrollment(name="B", repository="sample/b"))
        headers = {"X-APEX-Portfolio-Mode": "production"}

        def patch_choice(project_id, **fields):
            revision = self.client.get(f"{ROOT}/home").json()["revision"]
            return self.client.patch(f"{ROOT}/projects/{project_id}/choices", headers=headers,
                                     json={"expected_revision": revision, **fields}).status_code

        with self._use_mode():
            for invalid in ({"action": "insert"}, {"action": "exchange", "target_id": ""},
                            {"action": "restore", "position": -1}, {"action": "restore", "position": True}):
                self.assertEqual(patch_choice(project.id, **invalid), 422)
            self.assertEqual(patch_choice(target.id, action="restore", position=0), 204)
            self.assertEqual(patch_choice(project.id, action="insert", target_id=target.id), 204)
            self.assertEqual(patch_choice(project.id, action="exchange", target_id=target.id), 204)
            self.assertEqual(patch_choice(project.id, action="restore", position=0), 409)

    def test_project_choices_fence_modes_and_keep_invalid_request_contents_private(self) -> None:
        project = self.database.enroll("production", PortfolioEnrollment(name="Private project", repository="sample/private"))
        endpoint = f"{ROOT}/projects/{project.id}"
        headers = {"X-APEX-Portfolio-Mode": "production"}
        with self._use_mode():
            home = self.client.get(f"{ROOT}/home")
            self.assertEqual(home.headers["cache-control"], "no-store")
            self.assertEqual(home.json()["mode"], "production")
            revision = home.json()["revision"]
            self.assertEqual(self.client.get(f"{endpoint}/references").status_code, 422)
            self.assertEqual(self.client.get(f"{endpoint}/references", headers=headers).status_code, 200)
            candidates = f"{endpoint}/reference-candidates"
            search = {"kind": "pin", "query": "synthetic private search phrase", "offset": 0}
            pin = self.database.create_pin("production", project.id, PortfolioPinCreate(
                id=UUID(int=1), text=f"A note with a {search['query']}",
            ), now=self.anchor)
            self.database.create_pin("production", project.id, PortfolioPinCreate(
                id=UUID(int=2), text="An unrelated note",
            ), now=self.anchor)
            self.assertEqual(self.client.post(candidates, json=search).status_code, 422)
            results = self.client.post(candidates, headers=headers, json=search)
            self.assertEqual(results.status_code, 200)
            self.assertEqual([item["source"] for item in results.json()["candidates"]], [{"kind": "pin", "pin_id": pin.id}])
            next_up = self.client.post(candidates, headers=headers, json={**search, "next_up_only": True})
            self.assertEqual(next_up.json()["candidates"], [])
            invalid_search = self.client.post(candidates, headers=headers, json={**search, "offset": -1})
            self.assertEqual(invalid_search.status_code, 422)
            self.assertNotIn(search["query"], invalid_search.text)
            self.assertEqual(invalid_search.headers["cache-control"], "no-store")
            sensitive = "file:///synthetic/private-plan"
            invalid = self.client.post(f"{endpoint}/references", headers=headers, json={
                "source": {"kind": "link", "locator": sensitive}, "expected_revision": revision,
            })
            self.assertEqual(invalid.status_code, 422)
            self.assertNotIn(sensitive, invalid.text)
            self.assertEqual(invalid.headers["cache-control"], "no-store")
            update = {"action": "enter", "expected_revision": revision}
            self.assertEqual(self.client.patch(f"{endpoint}/choices", json=update).status_code, 422)
            self.assertEqual(self.client.patch(f"{endpoint}/choices", headers=headers, json=update).status_code, 204)
            self.assertEqual(self.client.patch(f"{endpoint}/choices", headers=headers, json=update).status_code, 409)
        with self._use_mode(dev=True):
            stale_search = self.client.post(candidates, headers=headers, json=search)
            self.assertEqual(stale_search.status_code, 412)
            self.assertNotIn(search["query"], stale_search.text)
            stale = self.client.get(f"{endpoint}/references", headers=headers)
            self.assertEqual(stale.status_code, 412)
            self.assertNotIn("Private project", self.client.get(f"{ROOT}/home").text)
            self.assertEqual(self.client.patch(f"{endpoint}/choices", headers=headers, json=update).status_code, 412)
            self.assertEqual(self.client.get(f"{endpoint}/references", headers={"X-APEX-Portfolio-Mode": "sandbox"}).status_code, 404)
        with self._use_mode(demo=True, dev=True):
            self.assertEqual(self.client.get(f"{ROOT}/home").json()["mode"], "demo")
            self.assertEqual(self.client.get(f"{endpoint}/references", headers={"X-APEX-Portfolio-Mode": "sandbox"}).status_code, 412)

    def _restore_clock(self, prior) -> None:
        if prior is None:
            app.dependency_overrides.pop(utc_now, None)
        else:
            app.dependency_overrides[utc_now] = prior

    def test_attachment_context_authorizes_only_metadata_in_the_displayed_mode(self) -> None:
        project = self.database.enroll("production", PortfolioEnrollment(name="File project", repository="sample/files"))
        endpoint = f"{ROOT}/projects/{project.id}"
        headers = {"X-APEX-Portfolio-Mode": "production"}
        source = {"kind": "local_file", "binding_id": "afddaac1-1c38-486f-ae29-997643aab9d1", "filename": "Plan 👩‍💻.md"}
        with self._use_mode():
            context = self.client.get(f"{endpoint}/attachment-context", headers=headers)
            self.assertEqual(context.status_code, 200)
            self.assertEqual(context.headers["cache-control"], "no-store")
            self.assertIsNone(context.json()["source"])
            body = {"source": source, "expected_revision": context.json()["revision"]}
            private_path = "C:/synthetic/private.md"
            for invalid in ({**source, "filename": "sheet.xlsx.exe"}, {**source, "filename": "file.lnk"},
                            {**source, "path": private_path}, {**source, "filename": private_path},
                            {**source, "body": "synthetic document body"}, {**source, "filename": "txt"},
                            {**source, "filename": "Plan\u202etxt.md"}):
                with self.subTest(source=invalid):
                    rejected = self.client.post(f"{endpoint}/references", headers=headers, json={**body, "source": invalid})
                    self.assertEqual(rejected.status_code, 422)
                    self.assertNotIn(private_path, rejected.text)
                    self.assertNotIn("synthetic document body", rejected.text)
            saved = self.client.post(f"{endpoint}/references", headers=headers, json=body)
            self.assertEqual(saved.status_code, 201)
            reference = saved.json()
            self.assertEqual(reference["source"], source)
            self.assertIsNone(reference["url"])
            path = f"{endpoint}/attachment-context?reference_id={reference['id']}"
            self.assertEqual(self.client.get(path, headers=headers).json()["source"], source)
            self.assertEqual(self.client.get(path).status_code, 422)
            for filename in ("Reef.PNG", "Plan.PDF", "Draft.docx", "Budget.xlsx", "Deck.pptx", "Note.odt"):
                current = self.client.get(path, headers=headers).json()
                revised = {**source, "filename": filename}
                result = self.client.put(f"{endpoint}/references/{reference['id']}", headers=headers,
                                         json={"expected_revision": current["revision"], "source": revised})
                self.assertEqual(result.status_code, 200)
                self.assertEqual(self.client.get(path, headers=headers).json()["source"], revised)
        with self._use_mode(dev=True):
            self.assertEqual(self.client.get(path, headers=headers).status_code, 412)

    def test_registered_route_reads_the_active_store_without_network_or_settings_writes(self) -> None:
        for demo, dev, sandbox, mode in (
            (True, True, True, "demo"),
            (True, False, False, "demo"),
            (False, True, True, "sandbox"),
            (False, True, False, "production"),
            (False, False, True, "production"),
            (False, False, False, "production"),
        ):
            self.settings.apply_patch(SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": sandbox}}))
            files_before = {path.name: path.read_bytes() for path in self.root.iterdir()}
            with (
                self.subTest(demo=demo, dev=dev, sandbox=sandbox),
                self._use_mode(demo=demo, dev=dev),
                mock.patch("sqlite3.connect", side_effect=AssertionError("Unexpected new database connection")),
                mock.patch("socket.create_connection", side_effect=AssertionError("Unexpected network access")),
                mock.patch("anyio.connect_tcp", side_effect=AssertionError("Unexpected async network access")),
                mock.patch("requests.sessions.Session.request", side_effect=AssertionError("Unexpected HTTP call")),
                mock.patch.object(self.settings, "apply_patch", side_effect=AssertionError("Unexpected settings write")),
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

    def test_enrollment_and_restore_use_local_http_contracts(self) -> None:
        root = "/api/v1/portfolio"
        with (
            self._use_mode(),
            mock.patch("socket.create_connection", side_effect=AssertionError("Unexpected network access")),
            mock.patch("requests.sessions.Session.request", side_effect=AssertionError("Unexpected HTTP call")),
        ):
            enrolled = self.client.post(f"{root}/projects", json={"name": "Atlas", "repository": "Sample/Atlas"})
            self.assertEqual(enrolled.status_code, 200, enrolled.text)
            first = enrolled.json()
            other = self.client.post(f"{root}/projects", json={"name": "Beacon", "repository": "sample/beacon"})
            self.assertEqual(other.status_code, 200, other.text)
            retry = self.client.post(f"{root}/projects", json={"name": " Atlas ", "repository": "sample/atlas"})
            self.assertEqual(retry.json(), first)
            conflict = self.client.post(f"{root}/projects", json={"name": "Other", "repository": "sample/atlas"})
            self.assertEqual(conflict.status_code, 409)
            self.assertEqual(first["repositories"][0]["full_name"], "sample/atlas")
            self.assertEqual(first["repositories"][0]["status"], "never_checked")
            self.assertEqual(first["focus"], "active")

            path = f"{root}/projects/{first['id']}"
            for invalid in ({}, {"name": "Discarded", "focus": None}, {"focus": "later"}):
                with self.subTest(invalid=invalid):
                    self.assertEqual(self.client.patch(path, json=invalid).status_code, 422)
            self.assertEqual(self.client.get(root).json()["projects"], [first, other.json()])
            pin = self.client.post(f"{path}/pins", json={
                "id": "f16788eb-0f60-4b1f-bd26-eb9a3e6820cc", "text": "Keep this project note",
            })
            self.assertEqual(pin.status_code, 200, pin.text)
            updated = self.client.patch(path, json={"name": "Atlas renamed", "tracked": False, "focus": "paused"})
            self.assertEqual(updated.status_code, 200, updated.text)
            self.assertEqual(updated.json()["focus"], "paused")
            self.assertEqual([p["id"] for p in self.client.get(root).json()["projects"]], [other.json()["id"]])
            all_rows = self.client.get(root, params={"include_inactive": "true"}).json()["projects"]
            self.assertEqual([p["name"] for p in all_rows], ["Atlas renamed", "Beacon"])
            self.assertFalse(all_rows[0]["tracked"])
            restored = self.client.post(f"{root}/projects", json={"name": "Atlas renamed", "repository": "sample/atlas"})
            self.assertEqual(restored.status_code, 200, restored.text)
            self.assertEqual(restored.json(), {**updated.json(), "tracked": True})
            self.assertEqual(self.client.get(f"{path}/pins").json()["pins"], [pin.json()])
            self.assertEqual(
                [p["id"] for p in self.client.get(root).json()["projects"]],
                [first["id"], other.json()["id"]],
            )

    def test_enrollment_accepts_managed_github_owner_in_owner_repo_form(self) -> None:
        with self._use_mode():
            response = self.client.post(
                f"{ROOT}/projects", json={"name": "Trial", "repository": " Mona-Cat_Octo/Trial "},
            )
            self.assertEqual(response.status_code, 200, response.text)
            repository, = response.json()["repositories"]
            self.assertEqual(repository["full_name"], "mona-cat_octo/trial")
            self.assertEqual(repository["url"], "https://github.com/mona-cat_octo/trial")

    def test_scope_is_server_assigned_for_reads_and_writes(self) -> None:
        root = "/api/v1/portfolio"
        enrollment = {"name": "Private project", "repository": "sample/atlas"}
        with self._use_mode():
            production = self.client.post(f"{root}/projects", json=enrollment).json()
            path = f"{root}/projects/{production['id']}"
            self.assertEqual(self.client.patch(path, json={"scope": "sandbox"}).status_code, 422)
        with self._use_mode(dev=True):
            self.assertEqual(self.client.patch(path, json={"focus": "paused"}).status_code, 404)
            sandbox = self.client.post(f"{root}/projects", json=enrollment).json()
            self.assertNotEqual(production["id"], sandbox["id"])
            self.assertNotIn(production["id"], {p["id"] for p in self.client.get(root).json()["projects"]})
        with self._use_mode(demo=True, dev=True):
            self.assertEqual(self.client.patch(path, json={"tracked": False}).status_code, 404)
            sandbox_path = f"{root}/projects/{sandbox['id']}"
            self.assertEqual(self.client.patch(sandbox_path, json={"focus": "paused"}).status_code, 404)
        with self._use_mode():
            self.assertEqual(self.client.get(root).json()["projects"], [production])

    def test_stale_sandbox_snapshot_cannot_enroll_into_production(self) -> None:
        root = "/api/v1/portfolio"
        enrollment = {"name": "Sandbox draft", "repository": "sample/draft"}
        with self._use_mode(dev=True):
            mode = self.client.get(root).json()["mode"]
            self.assertEqual(mode, "sandbox")
            self.settings.apply_patch(SettingsPatch.model_validate({"ask_apex": {"sandbox_mode": False}}))
            stale = self.client.post(
                f"{root}/projects", json=enrollment, headers={"X-APEX-Portfolio-Mode": mode},
            )
            self.assertEqual(stale.status_code, 412)
            self.assertEqual(self.client.get(root).json()["projects"], [])
            current = self.client.post(
                f"{root}/projects", json=enrollment, headers={"X-APEX-Portfolio-Mode": "production"},
            )
            self.assertEqual(current.status_code, 200)
            stale_patch = self.client.patch(
                f"{root}/projects/{current.json()['id']}", json={"tracked": False},
                headers={"X-APEX-Portfolio-Mode": mode},
            )
            self.assertEqual(stale_patch.status_code, 412)
            self.assertEqual(self.client.get(root).json()["projects"], [current.json()])

    def _pin_project(self, name: str) -> str:
        response = self.client.post(f"{ROOT}/projects", json={"name": name, "repository": f"example/{name}"})
        self.assertEqual(response.status_code, 200, response.text)
        return f"{ROOT}/projects/{response.json()['id']}/pins"

    def test_catch_up_requires_displayed_mode_across_sandbox_demo_and_production(self) -> None:
        def read_project() -> dict:
            return next(row for row in self.client.get(ROOT).json()["projects"] if row["items"])

        with self._use_mode(dev=True):
            project = read_project()
            path = f"{ROOT}/projects/{project['id']}/catch-up"
            item_id = project["items"][0]["id"]
            body = {"item_ids": [item_id]}
            sandbox_headers = {"X-APEX-Portfolio-Mode": "sandbox"}
            saved = self.client.post(path, json=body, headers=sandbox_headers)
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.json(), {"acknowledged_item_ids": [item_id]})
            self.assertEqual(saved.headers["Cache-Control"], "no-store")
            self.assertTrue(read_project()["has_caught_up"])
        with self._use_mode():
            stale = self.client.post(path, json=body, headers=sandbox_headers)
            self.assertEqual(stale.status_code, 412)
            self.assertEqual(stale.headers["Cache-Control"], "no-store")
            missing_project = self.client.post(path, json=body, headers={"X-APEX-Portfolio-Mode": "production"})
            self.assertEqual(missing_project.status_code, 404)
        with self._use_mode(demo=True, dev=True):
            self.assertEqual(read_project(), project)
            missing_mode = self.client.post(path, json=body)
            self.assertEqual(missing_mode.status_code, 422, missing_mode.text)
            self.assertEqual(missing_mode.headers["Cache-Control"], "no-store")
            self.assertEqual(read_project(), project)
            rejected = self.client.post(path, json=body, headers=sandbox_headers)
            self.assertEqual(rejected.status_code, 412)
            self.assertEqual(rejected.headers["Cache-Control"], "no-store")
            self.assertEqual(read_project(), project)
            saved = self.client.post(path, json=body, headers={"X-APEX-Portfolio-Mode": "demo"})
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.json(), {"acknowledged_item_ids": [item_id]})
            self.assertTrue(read_project()["has_caught_up"])

    def test_catch_up_validates_batch_shape_and_keeps_acknowledgements_on_untracking(self) -> None:
        with self._use_mode(dev=True):
            row = next(row for row in self.client.get(ROOT).json()["projects"] if row["items"])
            project_path = f"{ROOT}/projects/{row['id']}"
            path = f"{project_path}/catch-up"
            item_id = row["items"][0]["id"]
            headers = {"X-APEX-Portfolio-Mode": "sandbox"}
            for malformed in (
                {}, {"item_ids": []}, {"item_ids": [item_id] * 101}, {"item_ids": [1]},
                {"item_ids": [None]}, {"item_ids": item_id}, {"item_ids": [item_id], "unexpected": True},
                {"item_ids": ["\ud800"]},
            ):
                with self.subTest(malformed=malformed):
                    # Escape the lone surrogate to exercise JSON validation at the server boundary.
                    rejected = self.client.post(path, content=json.dumps(malformed),
                                                headers={**headers, "Content-Type": "application/json"})
                    self.assertEqual(rejected.status_code, 422, rejected.text)
                    self.assertEqual(rejected.headers["Cache-Control"], "no-store")
                    self.assertNotIn(item_id, rejected.text)
            self.client.patch(project_path, json={"focus": "paused"}).raise_for_status()
            saved = self.client.post(path, json={"item_ids": [item_id] * 100}, headers=headers)
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.json(), {"acknowledged_item_ids": [item_id]})
            self.client.patch(project_path, json={"tracked": False}).raise_for_status()
            untracked = self.client.post(path, json={"item_ids": [item_id]}, headers=headers)
            self.assertEqual(untracked.status_code, 404)
            self.assertEqual(untracked.headers["Cache-Control"], "no-store")
            restored = self.client.patch(project_path, json={"tracked": True})
            self.assertEqual(restored.status_code, 200, restored.text)
            self.assertTrue(restored.json()["has_caught_up"])

    def test_pin_creation_replays_current_row_and_conflicting_ids_leave_it_intact(self) -> None:
        with self._use_mode(dev=True):
            project = next(project for project in self.client.get(ROOT).json()["projects"] if project["items"])
            path = f"{ROOT}/projects/{project['id']}/pins"
            other_path = self._pin_project("beacon")
            item = project["items"][0]
            pin_id = str(UUID(int=1))
            pin_path = f"{ROOT}/pins/{pin_id}"
            payload = {"id": pin_id, "item_id": item["id"], "text": "  <example>\nfollow up  "}
            response = self.client.post(path, json=payload)
            self.assertEqual(response.status_code, 200, response.text)
            created = response.json()
            self.assertEqual(created, {
                "id": pin_id, "project_id": project["id"], "item_id": item["id"], "anchor_title": item["title"],
                "status": "note", "source_url": item["url"],
                "text": "<example>\nfollow up", "created_at": "2026-12-08T14:30:00Z",
                "updated_at": "2026-12-08T14:30:00Z", "revision": 1,
            })
            self.anchor += timedelta(minutes=1)
            self.assertEqual(self.client.post(path, json=payload).json(), created)
            newer = self.client.patch(pin_path, json={"text": "Revised", "expected_revision": 1}).json()
            self.assertEqual(newer, {
                **created, "text": "Revised", "updated_at": "2026-12-08T14:31:00Z", "revision": 2,
            })
            self.assertEqual(self.client.post(path, json=payload).json(), newer)

            for target, conflict in (
                (path, {**payload, "text": "Revised"}),
                (path, {**payload, "item_id": None, "text": "Revised"}),
                (other_path, {**payload, "item_id": None, "text": "Revised"}),
            ):
                response = self.client.post(target, json=conflict)
                self.assertEqual(response.status_code, 409, response.text)
                self.assertNotIn(created["text"], response.text)
                self.assertNotIn(newer["text"], response.text)
            self.assertEqual(self.client.get(path).json(), {"pins": [newer], "next_cursor": None})
            self.assertEqual(self.client.get(other_path).json(), {"pins": [], "next_cursor": None})

    def test_pin_revision_conflicts_preserve_saved_text_until_current_delete(self) -> None:
        with self._use_mode():
            path = self._pin_project("atlas")
            pin_id = str(UUID(int=1))
            pin_path = f"{ROOT}/pins/{pin_id}"
            response = self.client.post(path, json={"id": pin_id, "text": "Draft"})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIsNone(response.json()["item_id"])
            self.assertIsNone(response.json()["anchor_title"])
            self.assertIsNone(response.json()["source_url"])
            saved = self.client.patch(pin_path, json={"text": "Saved", "expected_revision": 1}).json()
            for revision in (1, 2**63):
                edit = self.client.patch(pin_path, json={"text": "Stale edit", "expected_revision": revision})
                self.assertEqual(edit.status_code, 409, edit.text)
                removal = self.client.delete(pin_path, params={"expected_revision": revision})
                self.assertEqual(removal.status_code, 409, removal.text)
            self.assertEqual(self.client.get(path).json()["pins"], [saved])
            deleted = self.client.delete(pin_path, params={"expected_revision": saved["revision"]})
            self.assertEqual((deleted.status_code, deleted.content), (204, b""))
            self.assertEqual(self.client.get(path).json()["pins"], [])
            replay = self.client.post(path, json={"id": pin_id, "text": "Draft"})
            self.assertEqual(replay.status_code, 409)
            self.assertEqual(self.client.get(path).json()["pins"], [])
            self.assertEqual(self.client.delete(pin_path, params={"expected_revision": 2}).status_code, 404)
            missing = self.client.patch(pin_path, json={"text": "Stale", "expected_revision": 2})
            self.assertEqual(missing.status_code, 404)

    def complete_pin(self, path, pin):
        headers = {"X-APEX-Portfolio-Mode": "production"}
        desk = self.client.get(path.removesuffix("/pins") + "/desk", headers=headers).json()
        url = f"{path}/{pin['id']}/lifecycle"
        payload = dict(action="complete", expected_revision=pin["revision"],
                       revision=desk["revision"], desk_revision=desk["desk_revision"])
        self.assertEqual(self.client.post(url, json=payload, headers={"X-APEX-Portfolio-Mode": "sandbox"}).status_code, 412)
        response = self.client.post(url, json=payload, headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(response.json()["desk"], desk)
        return response.json()["pin"]

    def test_status_only_edit_and_delayed_create_retry_use_original_status(self) -> None:
        with self._use_mode():
            path = self._pin_project("atlas")
            pin_id = str(UUID(int=1))
            pin_path = f"{ROOT}/pins/{pin_id}"
            payload = {"id": pin_id, "text": "Private next step", "status": "next_up"}
            created = self.client.post(path, json=payload)
            self.assertEqual(created.status_code, 200, created.text)
            self.assertEqual(created.json()["status"], "next_up")
            self.anchor += timedelta(minutes=1)
            self.assertEqual(self.client.patch(pin_path, json={"status": "done", "expected_revision": 1}).status_code, 409)
            done = self.complete_pin(path, created.json())
            self.assertEqual(done, {
                **created.json(), "status": "done", "revision": 2, "updated_at": "2026-12-08T14:31:00Z",
            })
            self.assertEqual(self.client.post(path, json=payload).json(), done)
            for status in ("note", "done"):
                self.assertEqual(self.client.post(path, json={**payload, "status": status}).status_code, 409)
            self.assertEqual(self.client.patch(pin_path, json={"status": "next_up", "expected_revision": 1}).status_code, 409)
            self.assertEqual(self.client.get(pin_path).json(), done)
            self.assertEqual(self.client.delete(pin_path, params={"expected_revision": 2}).status_code, 204)
            self.assertEqual(self.client.post(path, json=payload).status_code, 409)
            self.assertEqual(self.client.get(pin_path).status_code, 404)

    def test_pin_scope_and_mode_precondition_apply_to_reads_and_writes(self) -> None:
        pin_id = str(UUID(int=1))
        pin_path = f"{ROOT}/pins/{pin_id}"
        payload = {"id": pin_id, "text": "Production draft", "status": "next_up"}
        with self._use_mode():
            production_path = self._pin_project("atlas")
            original = self.client.post(production_path, json=payload).json()

        with self._use_mode(dev=True):
            scope = self.client.get(ROOT).json()["projects"]
            owner = next(project for project in scope if project["items"])
            sandbox_path = f"{ROOT}/projects/{owner['id']}/pins"
            item_id = owner["items"][0]["id"]
            self.assertEqual(self.client.get(production_path).status_code, 404)
            self.assertEqual(self.client.get(pin_path).status_code, 404)
            self.assertEqual(self.client.get(f"{ROOT}/resume").json(), {"projects": []})
            self.assertEqual(self.client.post(production_path, json=payload).status_code, 404)
            edit = self.client.patch(pin_path, json={"text": "Wrong scope", "expected_revision": 1})
            self.assertEqual(edit.status_code, 404)
            self.assertEqual(self.client.delete(pin_path, params={"expected_revision": 1}).status_code, 404)
            self.assertEqual(self.client.post(sandbox_path, json={**payload, "item_id": "missing"}).status_code, 404)
            wrong_project = self._pin_project("beacon")
            self.assertEqual(self.client.post(wrong_project, json={**payload, "item_id": item_id}).status_code, 404)

            sandbox_payload = {**payload, "item_id": item_id, "text": "Sandbox draft"}
            sandbox = self.client.post(sandbox_path, json=sandbox_payload).json()
            for method, path, args in (
                ("GET", sandbox_path, {}),
                ("GET", sandbox_path, {"params": {"status": "next_up"}}),
                ("GET", pin_path, {}),
                ("GET", f"{ROOT}/resume", {}),
                ("POST", sandbox_path, {"json": sandbox_payload}),
                ("PATCH", pin_path, {"json": {"text": "Wrong mode", "expected_revision": 1}}),
                ("DELETE", pin_path, {"params": {"expected_revision": 1}}),
            ):
                response = self.client.request(method, path, headers={"X-APEX-Portfolio-Mode": "production"}, **args)
                self.assertEqual(response.status_code, 412, response.text)
                self.assertEqual(response.headers["Cache-Control"], "no-store")
            listing = self.client.get(sandbox_path, headers={"X-APEX-Portfolio-Mode": "sandbox"})
            self.assertEqual(listing.json()["pins"], [sandbox])
            self.assertEqual(sandbox["text"], "Sandbox draft")

        with self._use_mode(demo=True, dev=True):
            self.assertEqual(self.client.get(sandbox_path).json()["pins"], [])
            self.assertEqual(self.client.get(pin_path).status_code, 404)
            self.assertEqual(self.client.get(f"{ROOT}/resume").json(), {"projects": []})
            self.assertEqual(self.client.delete(pin_path, params={"expected_revision": 1}).status_code, 404)
            demo = self.client.post(sandbox_path, json={**sandbox_payload, "text": "Demo draft"})
            self.assertEqual(demo.status_code, 200, demo.text)
        with self._use_mode(dev=True):
            self.assertEqual(self.client.get(sandbox_path).json()["pins"], [sandbox])
        with self._use_mode():
            self.assertEqual(self.client.get(production_path).json()["pins"], [original])
            self.assertEqual(self.client.post(production_path, json={**payload, "item_id": item_id}).status_code, 404)

    def test_resume_and_next_up_pages_follow_local_project_and_pin_state(self) -> None:
        with self._use_mode():
            paths = [self._pin_project(name) for name in ("atlas", "beacon", "echo", "delta")]
            project_ids = [path.split("/")[-2] for path in paths]

            def add(path: str, number: int, status: str) -> dict:
                response = self.client.post(path, json={
                    "id": str(UUID(int=number)), "text": f"Private marker {number}", "status": status,
                })
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()

            older = add(paths[0], 2, "next_up")
            self.anchor += timedelta(minutes=1)
            newer = add(paths[0], 3, "next_up")
            tied = add(paths[0], 1, "next_up")
            note = add(paths[0], 4, "note")
            paused = add(paths[2], 6, "next_up")
            untracked = add(paths[3], 7, "next_up")
            self.client.patch(f"{ROOT}/projects/{project_ids[2]}", json={"focus": "paused"}).raise_for_status()
            self.client.patch(f"{ROOT}/projects/{project_ids[3]}", json={"tracked": False}).raise_for_status()
            self.anchor += timedelta(minutes=1)
            patched = self.client.patch(f"{ROOT}/pins/{older['id']}", json={
                "expected_revision": older["revision"], "text": "Private revised step",
            })
            patched.raise_for_status()
            older = patched.json()
            self.anchor += timedelta(minutes=1)
            second = add(paths[1], 5, "next_up")

            resume = self.client.get(f"{ROOT}/resume")
            self.assertEqual(resume.headers["Cache-Control"], "no-store")
            self.assertEqual(resume.json(), {"projects": [
                {"project_id": project_ids[0], "pin": older, "total": 3},
                {"project_id": project_ids[1], "pin": second, "total": 1},
            ]})
            page = self.client.get(paths[0], params={"status": "next_up", "limit": 2})
            self.assertEqual(page.headers["Cache-Control"], "no-store")
            self.assertEqual(page.json()["pins"], [older, newer])
            cursor = page.json()["next_cursor"]
            self.assertTrue(cursor)
            self.assertEqual(self.client.get(paths[0], params={"status": "next_up", "cursor": cursor}).json(), {
                "pins": [tied], "next_cursor": None,
            })
            self.assertEqual(self.client.get(paths[0], params={"cursor": cursor}).status_code, 422)
            self.assertEqual(self.client.get(paths[1], params={"status": "next_up", "cursor": cursor}).status_code, 422)
            self.assertEqual(self.client.get(paths[0]).json()["pins"], [note, newer, tied, older])

            for pin in (tied, paused, untracked):
                exact = self.client.get(f"{ROOT}/pins/{pin['id']}")
                self.assertEqual(exact.headers["Cache-Control"], "no-store")
                self.assertEqual(exact.json(), pin)
            pin_path = f"{ROOT}/pins/{older['id']}"
            done = self.complete_pin(paths[0], older)
            self.assertEqual(self.client.get(pin_path).json(), done)
            queue = self.client.get(f"{ROOT}/resume").json()["projects"]
            self.assertEqual(queue[0], {"project_id": project_ids[0], "pin": newer, "total": 2})
            reopened = self.client.patch(pin_path, json={
                "text": "Private reopened step", "status": "next_up", "expected_revision": done["revision"],
            })
            reopened.raise_for_status()
            self.assertEqual(reopened.json()["text"], "Private reopened step")
            self.assertEqual(self.client.get(f"{ROOT}/resume").json()["projects"][0]["pin"], reopened.json())

    def test_pin_pagination_uses_stable_creation_order_even_when_the_boundary_is_deleted(self) -> None:
        with self._use_mode():
            path = self._pin_project("atlas")

            def add(number: int) -> dict:
                response = self.client.post(path, json={"id": str(UUID(int=number)), "text": f"Note {number}"})
                self.assertEqual(response.status_code, 200, response.text)
                return response.json()

            older = add(4)
            self.anchor += timedelta(minutes=1)
            first, second, third = (add(number) for number in (3, 2, 1))
            page = self.client.get(path, params={"limit": 2}).json()
            self.assertEqual(page["pins"], [first, second])
            self.assertTrue(page["next_cursor"])
            self.anchor += timedelta(minutes=1)
            newest = add(5)
            deleted = self.client.delete(f"{ROOT}/pins/{second['id']}", params={"expected_revision": 1})
            self.assertEqual(deleted.status_code, 204)
            more = self.client.get(path, params={"limit": 2, "cursor": page["next_cursor"]}).json()
            self.assertEqual(more, {"pins": [third, older], "next_cursor": None})
            untruncated = self.client.get(path, params={"limit": 100}).json()
            self.assertEqual(untruncated["pins"], [newest, first, third, older])

    def test_invalid_pin_requests_never_echo_input(self) -> None:
        with self._use_mode():
            path = self._pin_project("atlas")
            pin_id = str(UUID(int=1))
            pin_path = f"{ROOT}/pins/{pin_id}"
            sample = "PRIVATE_PIN_SENTINEL"
            oversized = sample + "x" * 2000
            payload = {"id": pin_id, "text": sample}
            requests = [
                self.client.post(path, json={**payload, "text": text})
                for text in (oversized, " \t\n", None, {"private": sample}, sample + "\x00")
            ] + [
                self.client.post(path, json={**payload, "id": sample}),
                self.client.post(path, json={**payload, sample: "production"}),
                self.client.post(path, json={**payload, "item_id": [sample]}),
                self.client.post(path, content=f'{{"text":"{sample}"', headers={"Content-Type": "application/json"}),
                self.client.post(path, content=json.dumps({**payload, "text": sample + "\ud800"}),
                                 headers={"Content-Type": "application/json"}),
                self.client.post(path, json=payload, headers={"X-APEX-Portfolio-Mode": sample}),
                self.client.patch(pin_path, json={"text": sample, "expected_revision": "1"}),
                self.client.patch(pin_path, json={"text": sample, "expected_revision": False}),
                self.client.patch(pin_path, json={"text": oversized, "expected_revision": 1}),
                self.client.patch(pin_path, json={"expected_revision": 1}),
                self.client.patch(pin_path, json={"text": None, "status": "next_up", "expected_revision": 1}),
                self.client.patch(pin_path, json={"text": sample, "status": None, "expected_revision": 1}),
                self.client.patch(pin_path, json={"text": "  ", "expected_revision": 1}),
                self.client.post(path, json={**payload, "status": None}),
                self.client.get(path, params={"status": sample}),
                self.client.delete(pin_path, params={"expected_revision": sample}),
                self.client.get(path, params={"cursor": sample}),
                self.client.get(path, params={"limit": 101}),
                self.client.get(path, params={"limit": 0}),
            ]
            for response in requests:
                self.assertEqual(response.status_code, 422, response.text)
                self.assertNotIn(sample, response.text)
                self.assertNotIn('"input"', response.text)
            self.assertEqual(self.client.get(path).json()["pins"], [])
            boundary = self.client.post(path, json={**payload, "text": " " + "x" * 2000 + " "})
            self.assertEqual(boundary.status_code, 200, boundary.text)
            self.assertEqual(len(boundary.json()["text"]), 2000)

    def test_registered_schema_exposes_portfolio_response(self) -> None:
        schema = self.client.get("/openapi.json")
        self.assertEqual(schema.status_code, 200)
        self.assertEqual(
            schema.json()["paths"]["/api/v1/portfolio"]["get"]["responses"]["200"]
                ["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/PortfolioResponse",
        )
        contracts = schema.json()["components"]["schemas"]
        self.assertIn("focus", contracts["PortfolioProject"]["required"])
        focus = contracts["PortfolioProjectPatch"]["properties"]["focus"]
        self.assertEqual((focus["type"], set(focus["enum"])), ("string", {"active", "paused"}))
        self.assertNotIn("focus", contracts["PortfolioProjectPatch"].get("required", []))


if __name__ == "__main__":
    unittest.main()
