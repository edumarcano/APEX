"""Exercise Portfolio HTTP refresh against SQLite and a fixture GitHub transport."""

import io
import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import requests
from fastapi.testclient import TestClient
from requests.adapters import BaseAdapter

from clients.github_client import GitHubClient
from core.activity import ActivityService, ActivityStore
from core.api import app
from core.api.routers.portfolio import _portfolio_mode
from core.conversations import ConversationService, ConversationStore
from core.knowledge import KnowledgeService, KnowledgeStore
from core.portfolio.demo import utc_now
from core.portfolio.service import PortfolioRefreshService
from core.portfolio.store import PortfolioStore
from tests.support import LOOPBACK_API_BASE_URL

ROOT = "/api/v1/portfolio"
NOW = datetime(2026, 12, 8, 14, 30, tzinfo=UTC)
EVENT = NOW - timedelta(days=5)


class GitHubFixtureAdapter(BaseAdapter):
    def __init__(self) -> None:
        self.responses = {}
        self.calls = []
        self.sent_requests = []
        self.closed = threading.Event()

    def send(self, request, **kwargs) -> requests.Response:
        url = urlsplit(request.url)
        assert url.scheme == "https" and url.netloc == "api.github.com"
        assert request.method == "GET"
        self.calls.append(url.path)
        self.sent_requests.append(request)
        params = parse_qs(url.query)
        key = (url.path, params.get("state", [""])[0], int(params.get("page", ["1"])[0]))
        output = self.responses[key] if key in self.responses else self.responses[url.path]
        if callable(output):
            output = output()
        status, headers, payload = output
        response = requests.Response()
        response.request, response.url = request, request.url
        response.status_code = status
        response.headers.update(headers)
        response.raw = io.BytesIO(json.dumps(payload).encode())
        return response

    def close(self) -> None:
        self.closed.set()

    def repository(self, name: str, source_id: int) -> str:
        path = f"/repositories/{source_id}"
        metadata = (200, {}, {"id": source_id, "full_name": name})
        self.responses[f"/repos/{name}"] = self.responses[path] = metadata
        self.responses[f"{path}/releases"] = (200, {}, [])
        self.responses[f"{path}/pulls"] = (200, {}, [])
        self.responses[(f"{path}/pulls", "open", 1)] = (200, {}, [])
        self.responses[f"{path}/issues"] = (200, {}, [])
        return path


def release(name: str, slug: str) -> dict:
    return {
        "id": 121, "name": name, "tag_name": "v1", "draft": False, "prerelease": True,
        "html_url": f"https://github.com/{slug}/releases/tag/v1",
        "created_at": EVENT.isoformat(), "published_at": EVENT.isoformat(),
    }


def pull_request(slug: str) -> dict:
    return {
        "id": 205, "number": 5, "title": "Add planning view", "state": "closed",
        "html_url": f"https://github.com/{slug}/pull/5",
        "created_at": EVENT.isoformat(), "updated_at": (EVENT + timedelta(days=1)).isoformat(),
        "merged_at": (EVENT + timedelta(days=1)).isoformat(),
        "closed_at": (EVENT + timedelta(days=1)).isoformat(),
    }


def open_row(number: int, *, age: int, updated: datetime, **fields) -> dict:
    return {
        "id": 2000 + number, "number": number, "title": f"Synthetic work {number}", "state": "open",
        "created_at": (NOW - timedelta(days=age)).isoformat(), "updated_at": updated.isoformat(),
        "html_url": "https://example.invalid/ignored", "body": "SYNTHETIC_IGNORED_BODY",
        **fields,
    }


class PortfolioRefreshTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="apex_portfolio_refresh_")
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "profile.sqlite"
        self.mode = "production"
        self.now = NOW
        self.transport = GitHubFixtureAdapter()
        self.http = TestClient(app, base_url=LOOPBACK_API_BASE_URL)
        self.addCleanup(self.http.close)
        overrides = {**app.dependency_overrides, _portfolio_mode: lambda: self.mode, utc_now: lambda: self.now}
        self.enterContext(patch.object(app, "dependency_overrides", overrides))
        self.enterContext(patch.object(app.state, "portfolio_store", None, create=True))
        self.enterContext(patch.object(app.state, "portfolio_refresh", None, create=True))
        self._open_profile()

    def _open_profile(self) -> None:
        store = PortfolioStore(sqlite3.connect(self.path, check_same_thread=False))
        self.addCleanup(store.close)
        session = requests.Session()
        for adapter in session.adapters.values():
            adapter.close()
        session.adapters.clear()
        session.mount("https://api.github.com/", self.transport)
        service = PortfolioRefreshService(store, GitHubClient(session=session), clock=lambda: self.now)
        self.addCleanup(service.close, timeout=2)
        app.state.portfolio_store, app.state.portfolio_refresh = store, service

    def _enroll(self, name: str) -> dict:
        response = self.http.post(f"{ROOT}/projects", json={"name": name, "repository": f"example/{name}"})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def _refresh(self, project: dict, *, expected=200, mode=None):
        repository_id = project["repositories"][0]["id"]
        response = self.http.post(
            f"{ROOT}/repositories/{repository_id}/refresh",
            headers={"X-APEX-Portfolio-Mode": mode or self.mode, "Origin": "http://127.0.0.1:5500"},
        )
        self.assertEqual(response.status_code, expected, response.text)
        return response

    def _read(self) -> list[dict]:
        response = self.http.get(ROOT)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["projects"]

    def _work(self, project: dict, kind: str, **params) -> dict:
        response = self.http.get(f"{ROOT}/projects/{project['id']}/open-work", params={"kind": kind, **params})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def _issue_fixture(self):
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        issue = open_row(7, age=8, updated=NOW, labels=[{"name": "bug"}], milestone={"title": "Next"},
                         repository_url="https://api.github.com/repos/example/atlas",
                         html_url="https://github.com/example/atlas/issues/7")
        self.transport.responses[f"{path}/issues"] = (200, {}, [issue])
        self.transport.responses[f"{path}/issues/7"] = (200, {}, issue)
        self.transport.responses[f"{path}/pulls"] = (200, {}, [pull_request("example/atlas")])
        self._refresh(project)
        (anchor,) = self._work(project, "issue")["items"]
        return project, anchor, issue, f"{ROOT}/projects/{project['id']}/issues/{anchor['id']}"

    def test_saved_issue_survives_closure_restart_and_repository_rename(self):
        project, anchor, issue, url = self._issue_fixture()
        headers = {"X-APEX-Portfolio-Mode": self.mode}
        self.assertNotIn(issue["body"], json.dumps(self._read()))
        self.assertNotIn("/repositories/50/issues/7", self.transport.calls)
        pins = f"{ROOT}/projects/{project['id']}/pins"
        self.http.post(pins, json={"id": str(uuid4()), "item_id": anchor["id"], "text": "Read later"}).raise_for_status()
        path = self.transport.repository("example/renamed", 50)
        self.transport.responses["/repos/example/atlas"] = (404, {}, {})
        self.assertEqual(self.http.get(url, headers=headers).status_code, 409)
        repository = self._refresh(project).json()
        self.assertEqual(self._work(project, "issue")["items"], [])
        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        body = "# Private Markdown\n" + "Long body " * 6000
        destination = "https://github.com/example/renamed/issues/7"
        self.transport.responses[f"{path}/issues/7"] = (200, {}, {
            **issue, "state": "closed", "title": "Resolved", "body": body, "html_url": destination,
            "repository_url": "https://api.github.com/repos/example/renamed",
        })
        response = self.http.get(url, headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(response.json(), {
            "item_id": anchor["id"], "repository_id": repository["id"], "link_revision": repository["link_revision"],
            "number": 7, "repository": "example/renamed", "title": "Resolved", "state": "closed",
            "body": body, "labels": ["bug"], "milestone": "Next", "url": destination,
        })
        self.assertEqual(self.http.get(pins).json()["pins"][0]["item_id"], anchor["id"])
        self.assertNotIn(b"Private Markdown", self.path.read_bytes())

    def test_issue_access_and_provider_failures_are_private_and_scoped(self):
        project, anchor, issue, url = self._issue_fixture()
        headers = {"X-APEX-Portfolio-Mode": self.mode}
        other = self._enroll("other")
        pull = next(p for p in self._read() if p["id"] == project["id"])["items"][0]
        calls = list(self.transport.calls)
        for target, mode, expected in (
            (url, "sandbox", 412), (url.replace(project["id"], other["id"]), self.mode, 404),
            (url.replace(anchor["id"], pull["id"]), self.mode, 404),
        ):
            response = self.http.get(target, headers={"X-APEX-Portfolio-Mode": mode})
            self.assertEqual(response.status_code, expected)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(self.transport.calls, calls)

        def offline():
            raise requests.ConnectionError("private failure")

        for outcome, expected in (
            (offline, 503), ((403, {}, {"message": "private failure"}), 403), ((404, {}, {}), 404),
            ((200, {}, {**issue, "id": 999}), 409), ((429, {}, {}), 429),
        ):
            self.transport.responses["/repositories/50/issues/7"] = outcome
            response = self.http.get(url, headers=headers)
            self.assertEqual(response.status_code, expected, response.text)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            self.assertNotIn("private", response.text)
        calls = list(self.transport.calls)
        self.assertEqual(self.http.get(url, headers=headers).status_code, 429)
        self._refresh(other, expected=429)
        self.assertEqual(self.transport.calls, calls)

    def test_issue_honors_temporary_outage_retry_after_without_blocking_other_repositories(self):
        _, _, issue, url = self._issue_fixture()
        headers = {"X-APEX-Portfolio-Mode": self.mode}
        path = "/repositories/50/issues/7"
        self.transport.responses[path] = 503, {"Retry-After": "600"}, {}
        with patch("clients.github_client.time.time", return_value=self.now.timestamp()):
            self.assertEqual(self.http.get(url, headers=headers).status_code, 503)
        self.transport.responses[path] = 200, {}, issue
        self.transport.repository("example/other", 51)
        self._refresh(self._enroll("other"))
        calls = list(self.transport.calls)
        self.now += timedelta(minutes=9)
        deferred = self.http.get(url, headers=headers)
        self.assertEqual(deferred.status_code, 503)
        self.assertEqual(deferred.headers["Retry-After"], "60")
        self.assertEqual(self.transport.calls, calls)
        self.now += timedelta(minutes=1)
        self.assertEqual(self.http.get(url, headers=headers).status_code, 200)

    def test_issue_retry_follows_the_failed_github_endpoint(self):
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        rows = [open_row(n, age=8, updated=NOW, labels=[], milestone=None,
                         repository_url="https://api.github.com/repos/example/atlas",
                         html_url=f"https://github.com/example/atlas/issues/{n}") for n in (7, 8)]
        self.transport.responses[f"{path}/issues"] = (200, {}, rows)
        self._refresh(project)
        urls = {row["number"]: f"{ROOT}/projects/{project['id']}/issues/{row['id']}"
                for row in self._work(project, "issue")["items"]}
        headers = {"X-APEX-Portfolio-Mode": self.mode}
        outage = 503, {"Retry-After": "600"}, {}
        metadata = self.transport.responses[path]
        self.transport.responses[path] = outage
        with patch("clients.github_client.time.time", return_value=self.now.timestamp()):
            self.assertEqual(self.http.get(urls[7], headers=headers).status_code, 503)
        self.transport.responses[path] = metadata
        self.transport.responses[f"{path}/issues/8"] = 200, {}, rows[1]
        calls = list(self.transport.calls)
        self.assertEqual(self.http.get(urls[8], headers=headers).status_code, 503)
        self.assertEqual(self.transport.calls, calls)
        self.now += timedelta(minutes=10)
        self.transport.responses[f"{path}/issues/7"] = outage
        with patch("clients.github_client.time.time", return_value=self.now.timestamp()):
            self.assertEqual(self.http.get(urls[7], headers=headers).status_code, 503)
        self.assertEqual(self.http.get(urls[8], headers=headers).status_code, 200)

    def test_issue_read_drains_on_close_and_rechecks_tracking_before_returning_content(self):
        project, _, issue, url = self._issue_fixture()
        entered, release = threading.Event(), threading.Event()

        def wait_for_untrack():
            entered.set()
            if not release.wait(5):
                raise AssertionError("Issue transport was not released")
            return 200, {}, issue

        self.transport.responses["/repositories/50/issues/7"] = wait_for_untrack
        service = app.state.portfolio_refresh
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.http.get, url, headers={"X-APEX-Portfolio-Mode": self.mode})
            try:
                self.assertTrue(entered.wait(3))
                self._refresh(project, expected=409)
                busy = self.http.get(url, headers={"X-APEX-Portfolio-Mode": self.mode})
                self.assertEqual(busy.status_code, 423)
                self.assertFalse(service.close(timeout=0))
                self.assertFalse(self.transport.closed.is_set())
                self.http.patch(f"{ROOT}/projects/{project['id']}", json={"tracked": False}).raise_for_status()
            finally:
                release.set()
            response = pending.result(timeout=5)
        self.assertEqual(response.status_code, 404)
        self.assertNotIn(issue["body"], response.text)
        self.assertTrue(service.close(timeout=2))
        self.assertTrue(self.transport.closed.is_set())

    def test_synthetic_issue_never_uses_github(self):
        app.state.portfolio_store.seed_synthetic(self.now)
        for self.mode in ("sandbox", "demo"):
            project, item = next(
                (project, item) for project in self._read()
                for item in project["repositories"][0]["open_work"]["issue"]["items"]
            )
            response = self.http.get(f"{ROOT}/projects/{project['id']}/issues/{item['id']}",
                                     headers={"X-APEX-Portfolio-Mode": self.mode})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["title"], item["title"])
        self.assertEqual(self.transport.calls, [])

    def _assert_fresh_pr_dispute_recovers(
        self, number: int, history: list[dict], open_pulls: list[dict], *, history_affected: bool = True,
    ) -> None:
        name = f"atlas-{number}"
        slug = f"example/{name}"
        project = self._enroll(name)
        path = self.transport.repository(slug, 50 + number)
        correct = pull_request(slug)
        correct_open = {**correct, "state": "open", "draft": False, "merged_at": None, "closed_at": None}
        other_history = {**correct, "id": 213, "number": 13}
        other_open = {**correct_open, "id": 207, "number": 7}
        self.transport.responses[f"{path}/pulls"] = (200, {}, [*history, other_history])
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (200, {}, [*open_pulls, other_open])

        disputed = self._refresh(project).json()
        with self.subTest(phase="disputed"):
            expected_history = ("partial", "invalid_response") if history_affected else ("complete", "observed")
            self.assertEqual((disputed["status"], disputed["reason_code"]), expected_history)
            open_work = disputed["open_work"]["pull_request"]
            self.assertEqual((open_work["coverage"]["status"], open_work["coverage"]["reason_code"]),
                             ("partial", "invalid_response"))
            self.assertEqual([item["number"] for item in open_work["items"]], [7])
            row = next(row for row in self._read() if row["id"] == project["id"])
            self.assertEqual({item["url"] for item in row["items"]}, {
                f"https://github.com/{slug}/pull/7", f"https://github.com/{slug}/pull/13",
            })

        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        self.now += timedelta(minutes=3)
        self.transport.responses[f"{path}/pulls"] = (200, {}, [correct, other_history])
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (200, {}, [correct_open, other_open])
        recovered = self._refresh(project).json()
        with self.subTest(phase="recovery after restart"):
            self.assertEqual(recovered["status"], "complete")
            self.assertEqual(recovered["open_work"]["pull_request"]["coverage"]["status"], "complete")
            row = next(row for row in self._read() if row["id"] == project["id"])
            history_items = [item for item in row["items"] if item["url"] == f"https://github.com/{slug}/pull/5"]
            current_items = [item for item in recovered["open_work"]["pull_request"]["items"] if item["number"] == 5]
            self.assertEqual(len(history_items), 1)
            self.assertEqual([item["id"] for item in current_items], [history_items[0]["id"]])
            self.assertIsNotNone(history_items[0]["closed_at"])

    def test_first_pull_claims_disputed_across_feeds_recover_after_restart(self) -> None:
        closed = pull_request("example/atlas")
        opened = {**closed, "state": "open", "draft": False, "merged_at": None, "closed_at": None}
        for number, wrong in enumerate((
            {"id": 206}, {"number": 6}, {"created_at": (EVENT - timedelta(days=1)).isoformat()},
        ), start=1):
            with self.subTest(wrong=wrong):
                self._assert_fresh_pr_dispute_recovers(number, [{**closed, **wrong}], [opened])

    def test_first_pull_claims_disputed_within_a_feed_recover_after_restart(self) -> None:
        closed = pull_request("example/atlas")
        opened = {**closed, "state": "open", "draft": False, "merged_at": None, "closed_at": None}
        self._assert_fresh_pr_dispute_recovers(1, [], [{**opened, "id": 206}, opened], history_affected=False)
        self._assert_fresh_pr_dispute_recovers(2, [{**closed, "number": 6}, closed], [opened])
        self._assert_fresh_pr_dispute_recovers(3, [closed], [{**opened, "id": 206}, opened])

    def test_invalid_pull_content_leaves_conflicting_identity_unbound_until_clean_refresh(self) -> None:
        closed = pull_request("example/atlas")
        opened = {**closed, "state": "open", "draft": False, "merged_at": None, "closed_at": None}
        cases = (
            ("open draft", {**closed, "id": 206}, {**opened, "draft": "true"}),
            ("open title", {**closed, "id": 206}, {**opened, "title": None}),
            ("open state", {**closed, "id": 206}, {**opened, "state": "closed"}),
            ("open update time", {**closed, "id": 206}, {**opened, "updated_at": "invalid"}),
            ("historical title", {**closed, "title": None}, {**opened, "id": 206}),
            ("historical state", {**closed, "state": "invalid"}, {**opened, "id": 206}),
            ("historical event", {**closed, "closed_at": "invalid"}, {**opened, "id": 206}),
        )
        for number, (field, historical, current) in enumerate(cases, start=1):
            with self.subTest(field=field):
                self._assert_fresh_pr_dispute_recovers(number, [historical], [current])

    def test_malformed_mixed_issue_row_cannot_establish_an_empty_snapshot(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        self.transport.responses[f"{path}/issues"] = (200, {}, [open_row(11, age=30, updated=EVENT)])
        original = self._refresh(project).json()["open_work"]["issue"]
        self.now += timedelta(minutes=3)

        self.transport.responses[f"{path}/issues"] = (200, {}, [{"pull_request": {}}])
        result = self._refresh(project).json()["open_work"]["issue"]
        self.assertEqual((result["coverage"]["status"], result["coverage"]["reason_code"]), ("failed", "invalid_response"))
        self.assertEqual(result["coverage"]["last_usable_at"], original["coverage"]["last_usable_at"])
        self.assertEqual(result["items"], original["items"])

        self.now += timedelta(minutes=3)
        self.transport.responses[f"{path}/issues"] = (200, {}, [open_row(20, age=30, updated=EVENT, pull_request={})])
        result = self._refresh(project).json()["open_work"]["issue"]
        self.assertEqual((result["coverage"]["status"], result["items"]), ("complete", []))

    def test_paused_synthetic_project_stays_readable_and_refreshable_until_untracked(self) -> None:
        sandbox_store = app.state.portfolio_store
        with closing(PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))) as demo_store:
            demo_service = PortfolioRefreshService(demo_store, None)
            self.addCleanup(demo_service.close, timeout=2)
            for mode, store, service in (
                ("sandbox", sandbox_store, app.state.portfolio_refresh),
                ("demo", demo_store, demo_service),
            ):
                with self.subTest(mode=mode), patch.object(app.state, "portfolio_store", store), patch.object(
                    app.state, "portfolio_refresh", service,
                ):
                    self.mode = mode
                    store.seed_synthetic(self.now)
                    project = next(
                        row for row in self._read()
                        if any(item["draft"] for item in row["repositories"][0]["open_work"]["pull_request"]["items"])
                    )
                    repository = project["repositories"][0]
                    path = f"{ROOT}/projects/{project['id']}"
                    paused = self.http.patch(path, json={"focus": "paused"})
                    paused.raise_for_status()
                    self.assertTrue(paused.json()["tracked"])
                    self.assertEqual(
                        self._work(project, "pull_request")["items"],
                        repository["open_work"]["pull_request"]["items"],
                    )
                    self.assertTrue(self.http.get(f"{path}/routine-merges").raise_for_status().json()["items"])
                    self.assertEqual(self._refresh(project).json()["open_work"], repository["open_work"])
                    self.http.patch(path, json={"tracked": False}).raise_for_status()
                    self._refresh(project, expected=404)
        self.assertEqual(self.transport.calls, [])

    def test_open_pull_cannot_reassign_a_retained_pr_number_after_rename(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        closed = pull_request("example/atlas")
        self.transport.responses[f"{path}/pulls"] = (200, {}, [closed])
        self._refresh(project)
        (anchor,) = self._read()[0]["items"]
        pins = f"{ROOT}/projects/{project['id']}/pins"
        self.http.post(pins, json={"id": str(uuid4()), "item_id": anchor["id"], "text": "Keep this anchor"}).raise_for_status()
        self.transport.responses["/repos/example/atlas"] = (404, {}, {})
        renamed = self.transport.repository("example/renamed", 50)
        opened = {**closed, "state": "open", "draft": False, "merged_at": None, "closed_at": None}
        self.transport.responses[(f"{renamed}/pulls", "open", 1)] = (200, {}, [{**opened, "id": 206}])

        result = self._refresh(project).json()["open_work"]["pull_request"]
        self.assertEqual((result["coverage"]["status"], result["coverage"]["reason_code"]), ("failed", "invalid_response"))
        self.assertEqual(result["items"], [])
        (pin,) = self.http.get(pins).json()["pins"]
        self.assertEqual(pin["item_id"], anchor["id"])

        self.now += timedelta(minutes=3)
        self.transport.responses[(f"{renamed}/pulls", "open", 1)] = (200, {}, [opened])
        (current,) = self._refresh(project).json()["open_work"]["pull_request"]["items"]
        self.assertEqual((current["id"], current["url"]), (anchor["id"], "https://github.com/example/renamed/pull/5"))
        (history,) = self._read()[0]["items"]
        self.assertEqual((history["id"], history["closed_at"]), (anchor["id"], anchor["closed_at"]))

        # Conflicting feeds cannot move the pin or remove the last usable membership.
        self.transport.responses[f"{renamed}/pulls"] = (200, {}, [closed])
        self.transport.responses[(f"{renamed}/pulls", "open", 1)] = (200, {}, [{**opened, "id": 206}])
        result = self._refresh(project).json()["open_work"]["pull_request"]
        self.assertEqual(result["coverage"]["status"], "failed")
        self.assertEqual(result["items"], [current])
        (pin,) = self.http.get(pins).json()["pins"]
        self.assertEqual(pin["item_id"], anchor["id"])

    def test_historical_pull_cannot_reassign_a_number_observed_first_in_open_work(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        closed = pull_request("example/atlas")
        opened = {**closed, "state": "open", "draft": False, "merged_at": None, "closed_at": None}
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (200, {}, [opened])
        (anchor,) = self._refresh(project).json()["open_work"]["pull_request"]["items"]
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (200, {}, [])
        self._refresh(project)

        self.transport.responses[f"{path}/pulls"] = (200, {}, [{**closed, "id": 206}])
        result = self._refresh(project).json()
        self.assertEqual((result["status"], result["reason_code"]), ("partial", "invalid_response"))
        (item,) = self._read()[0]["items"]
        self.assertEqual(item["id"], anchor["id"])
        self.assertIsNone(item["closed_at"])

        self.now += timedelta(minutes=3)
        self.transport.responses[f"{path}/pulls"] = (200, {}, [closed])
        self._refresh(project)
        (item,) = self._read()[0]["items"]
        self.assertEqual(item["id"], anchor["id"])
        self.assertIsNotNone(item["closed_at"])

    def test_open_feed_retry_is_preserved_while_other_feeds_refresh_after_restart(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (503, {"Retry-After": "600"}, {})
        with patch("clients.github_client.time.time", return_value=self.now.timestamp()):
            original = self._refresh(project).json()["open_work"]["pull_request"]
        self.assertEqual(datetime.fromisoformat(original["coverage"]["retry_at"]), NOW + timedelta(minutes=10))

        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        self.now += timedelta(minutes=3)
        self.transport.responses[f"{path}/releases"] = (200, {}, [release("Preview", "example/atlas")])
        self.transport.responses[f"{path}/issues"] = (200, {}, [open_row(11, age=30, updated=EVENT)])

        request_count = len(self.transport.sent_requests)
        with patch("clients.github_client.time.time", return_value=self.now.timestamp()):
            updated = self._refresh(project).json()
        pulls = [
            parse_qs(urlsplit(request.url).query)["state"][0]
            for request in self.transport.sent_requests[request_count:]
            if urlsplit(request.url).path == f"{path}/pulls"
        ]
        self.assertEqual(pulls, ["all"])
        self.assertEqual(updated["open_work"]["pull_request"], original)
        self.assertEqual([item["number"] for item in updated["open_work"]["issue"]["items"]], [11])
        self.assertTrue(any(item["kind"] == "release" for item in self._read()[0]["items"]))

        self.now += timedelta(minutes=3)
        self.transport.responses["/repos/example/atlas"] = (503, {}, {})
        failed = self._refresh(project).json()
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["open_work"]["pull_request"], original)

        self.now = datetime.fromisoformat(original["coverage"]["retry_at"])
        self.transport.responses["/repos/example/atlas"] = (200, {}, {"id": 50, "full_name": "example/atlas"})
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (200, {}, [open_row(6, age=100, updated=EVENT, draft=True)])
        resumed = self._refresh(project).json()["open_work"]["pull_request"]
        self.assertEqual([item["number"] for item in resumed["items"]], [6])
        self.assertIsNone(resumed["coverage"]["retry_at"])

    def test_open_work_pages_distinguish_repeated_link_states_during_feed_cooldown(self) -> None:
        project = self._enroll("atlas")
        repo_id = project["repositories"][0]["id"]
        path = self.transport.repository("example/atlas", 50)
        pulls = (f"{path}/pulls", "open", 1)
        self.transport.responses[pulls] = (200, {}, [open_row(6, age=100, updated=EVENT, draft=True)])
        self._refresh(project)

        self.now += timedelta(minutes=1)
        unavailable = (503, {"Retry-After": "3600"}, {})
        self.transport.responses[pulls] = self.transport.responses[f"{path}/issues"] = unavailable
        with patch("clients.github_client.time.time", return_value=self.now.timestamp()):
            original = self._refresh(project).json()
        before = {kind: self._work(project, kind) for kind in ("pull_request", "issue")}
        url = "https://github.com/example/atlas"
        observations = [(0, url, original, before)]

        for step, (github_id, revision, expected_url) in enumerate((
            (51, 1, None), (51, 1, None), (50, 2, url), (51, 3, None), (50, 4, url),
        )):
            self.now += timedelta(minutes=3)
            self.transport.responses["/repos/example/atlas"] = (
                200, {}, {"id": github_id, "full_name": "example/atlas"},
            )
            repository = self._refresh(project).json()
            if step == 0:
                app.state.portfolio_refresh.close(timeout=2)
                app.state.portfolio_store.close()
                self._open_profile()
            pages = {kind: self._work(project, kind) for kind in before}
            observations.append((revision, expected_url, repository, pages))

        for revision, url, repository, pages in observations:
            (pull,) = pages["pull_request"]["items"]
            self.assertEqual(repository["url"], url)
            self.assertEqual(pull["url"], f"{url}/pull/6" if url is not None else None)
            self.assertEqual(pages["issue"]["items"], [])
            with self.subTest(revision=revision, response="refresh"):
                self.assertEqual(repository.get("link_revision"), revision)
            for kind, page in pages.items():
                with self.subTest(revision=revision, kind=kind, url=url):
                    self.assertEqual(page["coverage"], before[kind]["coverage"])
                    self.assertGreater(datetime.fromisoformat(page["coverage"][repo_id]["retry_at"]), self.now)
                    self.assertEqual(page.get("repository_links"), {repo_id: {"url": url, "revision": revision}})
        self.assertEqual(self._read()[0]["repositories"][0]["link_revision"], 4)

    def test_current_work_reuses_historical_anchors_and_survives_an_offline_restart(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        repo_id = project["repositories"][0]["id"]
        self.assertEqual(self._work(project, "issue")["coverage"][repo_id]["status"], "never_checked")
        closed = pull_request("example/atlas")
        reopened = open_row(6, age=100, updated=EVENT, draft=False, merged_at=None, closed_at=None)
        self.transport.responses[f"{path}/pulls"] = (200, {}, [
            {**reopened, "state": "closed", "closed_at": EVENT.isoformat()}, closed,
        ])
        self._refresh(project)
        original = next(item for item in self._read()[0]["items"] if item["title"] == reopened["title"])
        pins = f"{ROOT}/projects/{project['id']}/pins"
        private = "PRIVATE_SYNTHETIC_TEST_PIN"
        self.http.post(pins, json={"id": str(uuid4()), "item_id": original["id"], "text": private}).raise_for_status()

        self.now += timedelta(days=1)
        self.transport.responses["/repos/example/atlas"] = (404, {}, {})
        renamed = self.transport.repository("example/renamed", 50)
        old = open_row(7, age=90, updated=NOW - timedelta(days=89), draft=True)
        self.transport.responses[f"{renamed}/pulls"] = (200, {}, [closed, reopened])
        self.transport.responses[(f"{renamed}/pulls", "open", 1)] = (200, {}, [reopened, old])
        self.transport.responses[f"{renamed}/issues"] = (200, {}, [
            open_row(8, age=11, updated=NOW, pull_request={"url": "https://example.invalid/ignored"}),
            open_row(9, age=10, updated=NOW),
            open_row(10, age=10, updated=NOW),
        ])
        self._refresh(project)
        row = self._read()[0]
        pulls = self._work(project, "pull_request")
        self.assertEqual([item["number"] for item in pulls["items"]], [6, 7])
        self.assertEqual(pulls["items"][0]["id"], original["id"])
        self.assertEqual(pulls["items"][0]["url"], "https://github.com/example/renamed/pull/6")
        self.assertTrue(pulls["items"][1]["draft"])
        self.assertEqual(row["repositories"][0]["open_work"]["pull_request"]["coverage"]["confirmed_count"], 2)
        self.assertEqual([item["closed_at"] for item in row["items"] if item["id"] == original["id"]], [original["closed_at"]])
        self.assertNotIn(pulls["items"][1]["id"], {item["id"] for item in row["items"]})
        issues = self._work(project, "issue")
        head = self._work(project, "issue", limit=1)
        tail = self._work(project, "issue", limit=1, cursor=head["next_cursor"])
        self.assertEqual(head["items"] + tail["items"], issues["items"])
        self.assertGreater(head["items"][0]["id"], tail["items"][0]["id"])
        self.assertIsNone(tail["next_cursor"])
        self.assertEqual({item["number"] for item in issues["items"]}, {9, 10})
        self.assertEqual(row["repositories"][0]["open_work"]["issue"]["items"], issues["items"])
        self.assertTrue(all(item["kind"] == "pull_request" for item in row["items"]))
        self.assertNotIn(private, json.dumps([row, pulls, issues]))
        self.assertNotIn("SYNTHETIC_IGNORED_BODY", json.dumps([row, pulls, issues]))
        issue = issues["items"][0]
        self.now += timedelta(minutes=1)
        draft_pin, issue_pin = (
            self.http.post(pins, json={
                "id": str(uuid4()), "item_id": item["id"], "text": private, "status": "next_up",
            })
            for item in (pulls["items"][1], issue)
        )
        for pin in (draft_pin, issue_pin):
            pin.raise_for_status()

        self.transport.responses[f"{renamed}/issues"] = (403, {}, {"message": "PRIVATE_PROVIDER_FAILURE"})
        self.now += timedelta(days=1)
        refresh = self._refresh(project).json()
        self.assertEqual(refresh["status"], "complete")
        self.assertEqual(refresh["open_work"]["issue"]["coverage"]["reason_code"], "forbidden")
        self.assertEqual(refresh["open_work"]["issue"]["coverage"]["last_usable_at"], issues["coverage"][repo_id]["last_usable_at"])
        self.assertEqual(refresh["open_work"]["issue"]["items"], issues["items"])
        self.now += timedelta(days=1)
        # A later complete snapshot may drop the item while the pin keeps its local anchor.
        self.transport.responses[f"{renamed}/issues"] = (200, {}, [])
        self.transport.responses[(f"{renamed}/pulls", "open", 1)] = (200, {}, [reopened])
        self._refresh(project)
        before = self._work(project, "issue")
        self.assertEqual(before["items"], [])
        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self.transport.responses.clear()
        self._open_profile()
        calls = len(self.transport.calls)
        self.assertEqual(self._work(project, "issue"), before)
        self.assertEqual(
            {pin["item_id"] for pin in self.http.get(pins).json()["pins"]},
            {issue["id"], pulls["items"][1]["id"], original["id"]},
        )
        page = self.http.get(pins, params={"status": "next_up", "limit": 1}).json()
        resume = self.http.get(f"{ROOT}/resume").json()["projects"]
        self.assertEqual(resume, [{"project_id": project["id"], "pin": page["pins"][0], "total": 2}])
        for pin, source in ((draft_pin.json(), pulls["items"][1]), (issue_pin.json(), issue)):
            exact = self.http.get(f"{ROOT}/pins/{pin['id']}").json()
            self.assertEqual(exact, pin)
            self.assertEqual(exact["source_url"], source["url"])
        self.assertNotIn(private, json.dumps([self._read(), before, self._work(project, "pull_request")]))
        self.assertEqual(len(self.transport.calls), calls)
        for request in self.transport.sent_requests:
            self.assertNotIn(private, f"{request.url}\n{request.headers}\n{request.body}")

    def test_partial_open_snapshot_retains_unconfirmed_cache_until_a_complete_empty_check(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        repo_id = project["repositories"][0]["id"]
        self.transport.responses[f"{path}/issues"] = (200, {}, [open_row(11, age=30, updated=EVENT)])
        self._refresh(project)
        original = self._work(project, "issue")["items"][0]

        self.now += timedelta(days=1)
        excluded = [open_row(n, age=30, updated=EVENT, pull_request={}) for n in range(50, 149)]
        self.transport.responses[f"{path}/issues"] = (
            200, {"Link": '<https://irrelevant.invalid/next>; rel="next"'},
            [open_row(12, age=10, updated=NOW), *excluded[:49]],
        )
        self.transport.responses[(f"{path}/issues", "open", 2)] = (
            200, {"Link": '<https://irrelevant.invalid/next>; rel="next"'}, excluded[49:],
        )
        refreshed = self._refresh(project).json()
        page = self._work(project, "issue")
        coverage = page["coverage"][repo_id]
        self.assertEqual((coverage["status"], coverage["reason_code"]), ("partial", "page_limit"))
        self.assertEqual((coverage["cached_count"], coverage["confirmed_count"]), (2, 1))
        self.assertEqual(page["items"][1], {**original, "confirmed": False})
        self.assertEqual(refreshed["open_work"]["issue"]["items"], page["items"])
        requests_for_issues = [req for req in self.transport.sent_requests if urlsplit(req.url).path == f"{path}/issues"]
        self.assertEqual([parse_qs(urlsplit(req.url).query)["page"] for req in requests_for_issues], [["1"], ["1"], ["2"]])

        self.transport.responses[f"{path}/issues"] = (200, {}, [])
        empty = self._refresh(project).json()["open_work"]["issue"]
        self.assertEqual((empty["coverage"]["status"], empty["coverage"]["cached_count"], empty["items"]), ("complete", 0, []))
        pins = f"{ROOT}/projects/{project['id']}/pins"
        pin = self.http.post(pins, json={"id": str(uuid4()), "item_id": original["id"], "text": "Open issue context"})
        self.assertEqual(pin.status_code, 200, pin.text)
        self.assertEqual(pin.json()["anchor_title"], original["title"])

    def test_routine_merges_require_exact_historical_labels_and_exclude_pinned_and_unknown(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        base = pull_request("example/atlas")
        self.transport.responses[f"{path}/pulls"] = (200, {}, [
            {**base, "id": 210, "number": 10, "labels": [{"name": "DePeNdEnCiEs"}]},
            {**base, "id": 211, "number": 11, "labels": [{"name": "MAINTENANCE"}]},
            {**base, "id": 212, "number": 12, "labels": [{"name": "maintenance urgent"}]},
            {**base, "id": 213, "number": 13},
        ])
        self._refresh(project)
        items = {item["url"].rsplit("/", 1)[1]: item for item in self._read()[0]["items"]}
        self.assertIs(items["12"]["routine"], False)
        self.assertIsNone(items["13"]["routine"])
        self.http.post(f"{ROOT}/projects/{project['id']}/pins", json={
            "id": str(uuid4()), "item_id": items["10"]["id"], "text": "Inspect work",
        }).raise_for_status()
        calls = len(self.transport.calls)
        detail = self.http.get(f"{ROOT}/projects/{project['id']}/routine-merges")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual([item["id"] for item in detail.json()["items"]], [items["11"]["id"]])
        self.assertFalse(next(item["routine"] for item in self._read()[0]["items"] if item["id"] == items["10"]["id"]))
        self.assertEqual(len(self.transport.calls), calls)

    def test_catch_up_saves_the_displayed_shipping_while_a_refresh_is_in_flight(self) -> None:
        project, other = self._enroll("atlas"), self._enroll("other")
        project_url = f"{ROOT}/projects/{project['id']}"
        slug = "example/atlas"
        path = self.transport.repository(slug, 50)
        other_path = self.transport.repository("example/other", 51)
        initial_release = release("Synthetic release", slug)
        merged = {**pull_request(slug), "labels": [{"name": "maintenance"}]}
        closed = {**merged, "id": 211, "number": 11, "title": "Closed without a merge", "merged_at": None}
        draft = open_row(7, age=90, updated=EVENT, draft=True)
        self.transport.responses[f"{path}/releases"] = (200, {}, [initial_release])
        self.transport.responses[f"{path}/pulls"] = (200, {}, [merged, closed])
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (200, {}, [draft])
        self.transport.responses[f"{path}/issues"] = (200, {}, [open_row(8, age=10, updated=NOW)])
        self.transport.responses[f"{other_path}/releases"] = (200, {}, [release("Other release", "example/other")])
        self._refresh(project)
        self._refresh(other)
        original, other_row = self._read()
        shown = [item["id"] for item in original["items"] if item["published_at"] or item["merged_at"]]
        self.assertEqual(len(shown), 2)
        self.assertFalse(original["has_caught_up"])
        self.assertTrue(all(not item["acknowledged"] for item in original["items"]))
        (draft_item,) = self._work(project, "pull_request")["items"]
        (issue_item,) = self._work(project, "issue")["items"]
        pin_response = self.http.post(f"{project_url}/pins", json={
            "id": str(uuid4()), "item_id": draft_item["id"], "text": "Inspect synthetic draft", "status": "next_up",
        })
        pin_response.raise_for_status()

        self.now += timedelta(days=1)
        older_created, older_merged = NOW - timedelta(days=30), NOW - timedelta(days=29)
        late = {
            **merged, "id": 210, "number": 10, "title": "Late-discovered merge",
            "created_at": older_created.isoformat(), "updated_at": older_merged.isoformat(),
            "merged_at": older_merged.isoformat(), "closed_at": older_merged.isoformat(),
        }
        entered, finish = threading.Event(), threading.Event()

        def delayed_history():
            entered.set()
            if not finish.wait(5):
                raise AssertionError("test did not release transport")
            return 200, {}, [merged, closed, late]

        self.transport.responses[f"{path}/pulls"] = delayed_history
        headers = {"X-APEX-Portfolio-Mode": "production"}
        batch = {"item_ids": shown}
        saved_ids = {"acknowledged_item_ids": shown}
        with ThreadPoolExecutor(max_workers=1) as pool:
            refresh = pool.submit(self._refresh, project)
            try:
                self.assertTrue(entered.wait(3))
                calls = len(self.transport.calls)
                saved = self.http.post(f"{project_url}/catch-up", json=batch, headers=headers)
                self.assertEqual(saved.status_code, 200, saved.text)
                self.assertEqual(saved.json(), saved_ids)
                self.assertEqual(len(self.transport.calls), calls)
            finally:
                finish.set()
            refresh.result(timeout=5)

        updated = self._read()[0]
        self.assertTrue(updated["has_caught_up"])
        self.assertEqual({item["id"] for item in updated["items"] if item["acknowledged"]}, set(shown))
        older_item = next(item for item in updated["items"] if item["title"] == late["title"])
        closed_item = next(item for item in updated["items"] if item["title"] == closed["title"])
        self.assertFalse(older_item["acknowledged"])
        details = self.http.get(f"{project_url}/routine-merges").json()["items"]
        self.assertEqual({item["id"]: item["acknowledged"] for item in details}, {
            older_item["id"]: False, next(item["id"] for item in updated["items"] if item["title"] == merged["title"]): True,
        })
        for invalid in (closed_item, draft_item, issue_item, other_row["items"][0], {"id": "unknown"}):
            with self.subTest(invalid=invalid["id"]):
                rejected = self.http.post(f"{project_url}/catch-up", json={
                    "item_ids": [older_item["id"], invalid["id"]],
                }, headers=headers)
                self.assertEqual(rejected.status_code, 422, rejected.text)
                self.assertEqual(rejected.headers["Cache-Control"], "no-store")
                self.assertEqual(self._read()[0], updated)
        self.assertEqual(self.http.post(f"{project_url}/catch-up", json=batch, headers=headers).json(), saved_ids)

        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self.transport.responses.clear()
        self._open_profile()
        calls = len(self.transport.calls)
        self.assertEqual(self._read()[0], updated)
        self.now += timedelta(weeks=10)
        expired = self.http.get(ROOT).json()
        self.assertEqual(datetime.fromisoformat(expired["window_start"]), self.now - timedelta(days=56))
        self.assertEqual(expired["projects"][0]["items"], [])
        self.assertTrue(expired["projects"][0]["has_caught_up"])
        self.assertEqual(self._work(project, "pull_request")["items"], [draft_item])
        self.assertEqual(self.http.get(f"{ROOT}/resume").json()["projects"][0]["pin"], pin_response.json())
        self.assertEqual(self.http.post(f"{project_url}/catch-up", json=batch, headers=headers).json(), saved_ids)
        self.assertEqual(len(self.transport.calls), calls)

    def test_open_feed_rate_limit_is_shared_and_persists_across_restart(self) -> None:
        first, second = self._enroll("first"), self._enroll("second")
        path = self.transport.repository("example/first", 50)
        self.transport.responses[(f"{path}/pulls", "open", 1)] = (429, {"Retry-After": "120"}, {})
        outcome = self._refresh(first).json()
        self.assertEqual(outcome["status"], "complete")
        self.assertEqual(outcome["open_work"]["pull_request"]["coverage"]["reason_code"], "rate_limited")
        self.assertEqual(outcome["open_work"]["issue"]["coverage"]["status"], "never_checked")
        self.assertNotIn(f"{path}/issues", self.transport.calls)
        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        calls = list(self.transport.calls)
        rejected = self._refresh(second, expected=429)
        self.assertEqual(rejected.json()["scope"], "provider")
        self.assertEqual(self.transport.calls, calls)

    def test_empty_partial_and_failed_repositories_keep_their_rows(self) -> None:
        empty, partial, inaccessible = (self._enroll(name) for name in ("quiet", "partial", "inaccessible"))
        self.assertEqual(self.transport.calls, [])
        self.transport.repository("example/quiet", 30)
        path = self.transport.repository("example/partial", 40)
        self.transport.responses[f"{path}/releases"] = (200, {}, [release("Preview", "example/partial")])
        self.transport.responses[f"{path}/pulls"] = (200, {}, {"raw": "PRIVATE_PROVIDER_DETAIL"})
        self.transport.responses["/repos/example/inaccessible"] = (404, {}, {"message": "PRIVATE_PROVIDER_DETAIL"})

        results = [self._refresh(project).json() for project in (empty, partial, inaccessible)]
        self.assertEqual([repo["status"] for repo in results], ["complete", "partial", "failed"])
        self.assertIsNotNone(results[0]["last_complete_at"])
        self.assertIsNotNone(results[1]["last_usable_at"])
        self.assertIsNone(results[1]["last_complete_at"])
        self.assertIsNone(results[2]["last_usable_at"])
        calls = list(self.transport.calls)
        rows = self._read()
        self.assertEqual(self.transport.calls, calls)
        self.assertEqual([p["id"] for p in rows], [empty["id"], partial["id"], inaccessible["id"]])
        self.assertEqual(rows[0]["items"], [])
        self.assertTrue(rows[1]["items"][0]["prerelease"])
        self.assertEqual(rows[2]["items"], [])
        self.assertNotIn("PRIVATE_PROVIDER_DETAIL", json.dumps(rows + results))

    def test_rename_repeat_restart_and_outage_preserve_the_last_known_observations(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        self.transport.responses[f"{path}/releases"] = (200, {}, [release("Preview", "example/atlas")])
        self.transport.responses[f"{path}/pulls"] = (200, {}, [pull_request("example/atlas")])
        self._refresh(project)
        (before,) = self._read()
        self.assertEqual(len(before["items"]), 2)
        ids = {item["kind"]: item["id"] for item in before["items"]}
        pins_path = f"{ROOT}/projects/{project['id']}/pins"
        pin_id = str(uuid4())
        pin_path = f"{ROOT}/pins/{pin_id}"
        initial_text, edited_text, project_text = "PRIVATE_INITIAL_PIN", "PRIVATE_EDITED_PIN", "PRIVATE_PROJECT_PIN"
        request_count = len(self.transport.sent_requests)
        created = self.http.post(pins_path, json={"id": pin_id, "item_id": ids["release"], "text": initial_text})
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.json()["anchor_title"], "Preview")
        project_pin = self.http.post(pins_path, json={"id": str(uuid4()), "text": project_text})
        self.assertEqual(project_pin.status_code, 200, project_pin.text)
        revised = self.http.patch(pin_path, json={"text": edited_text, "expected_revision": 1})
        self.assertEqual(revised.status_code, 200, revised.text)
        self.assertEqual(len(self.transport.sent_requests), request_count)

        self.now += timedelta(days=1)
        self.transport.responses["/repos/example/atlas"] = (404, {}, {})
        renamed = self.transport.repository("example/renamed", 50)
        renamed_repository = self._refresh(project).json()
        self.assertEqual((renamed_repository["full_name"], renamed_repository["link_revision"]), ("example/renamed", 1))
        (after_empty_feed,) = self._read()
        self.assertEqual({item["kind"]: item["id"] for item in after_empty_feed["items"]}, ids)
        self.assertTrue(all(
            item["url"].startswith("https://github.com/example/renamed/") for item in after_empty_feed["items"]
        ))
        self.transport.responses[f"{renamed}/releases"] = (200, {}, [release("Preview updated", "example/renamed")])
        self.transport.responses[f"{renamed}/pulls"] = (200, {}, [pull_request("example/renamed")])
        self.assertEqual(self._refresh(project).json()["full_name"], "example/renamed")
        self._refresh(project)
        (after,) = self._read()
        self.assertEqual(after["repositories"][0]["link_revision"], 1)
        self.assertEqual({item["kind"]: item["id"] for item in after["items"]}, ids)
        self.assertEqual(after["pin_count"], 2)
        self.assertEqual(
            {marker["id"]: marker["item_id"] for marker in after["pin_markers"]},
            {pin_id: ids["release"], project_pin.json()["id"]: None},
        )
        for marker in after["pin_markers"]:
            self.assertEqual(set(marker), {"id", "item_id", "created_at"})
        expected = {
            pin_id: {
                **revised.json(), "anchor_title": "Preview updated",
                "source_url": "https://github.com/example/renamed/releases/tag/v1",
            },
            project_pin.json()["id"]: project_pin.json(),
        }

        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        self.assertEqual(self._read(), [after])

        def unreachable():
            raise requests.ConnectionError("PRIVATE_PROVIDER_DETAIL")

        self.now += timedelta(days=70)
        self.transport.responses["/repos/example/renamed"] = unreachable
        failure = self._refresh(project).json()
        self.assertEqual(failure["status"], "failed")
        self.assertEqual(failure["link_revision"], 1)
        self.assertEqual(failure["last_usable_at"], after["repositories"][0]["last_usable_at"])
        (cached,) = self._read()
        self.assertEqual(cached["items"], [])
        repository = cached["repositories"][0]
        self.assertEqual(repository["latest_event_title"], "Add planning view")
        self.assertEqual(repository["latest_event_at"], (EVENT + timedelta(days=1)).isoformat().replace("+00:00", "Z"))
        self.assertEqual(cached["pin_markers"], after["pin_markers"])
        page = self.http.get(pins_path)
        self.assertEqual(page.status_code, 200, page.text)
        self.assertEqual({pin["id"]: pin for pin in page.json()["pins"]}, expected)
        for private_text in (initial_text, edited_text, project_text):
            self.assertNotIn(private_text, json.dumps([after, cached]))
            for request in self.transport.sent_requests:
                self.assertNotIn(private_text, f"{request.url}\n{request.headers}\n{request.body}")

        deleted = self.http.delete(pin_path, params={"expected_revision": revised.json()["revision"]})
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual(self.http.get(pins_path).json()["pins"], [project_pin.json()])
        with closing(sqlite3.connect(self.path)) as conn:
            item = conn.execute("SELECT 1 FROM portfolio_items WHERE id = ?", (ids["release"],)).fetchone()
            self.assertIsNotNone(item)

    def test_portfolio_pin_is_excluded_from_classic_reads_of_the_same_profile(self) -> None:
        activity = ActivityStore(self.path)
        conversations = ConversationStore(self.path)
        knowledge = KnowledgeStore(self.path, retrieval_enabled=False)
        for store in (activity, conversations, knowledge):
            self.addCleanup(store.close)
            store.initialize()

        conversation_service = ConversationService(conversations, history_limit=10)
        self.enterContext(patch("core.conversations.service._service", conversation_service))
        self.enterContext(patch("core.conversations.service.is_dev_mode", return_value=False))
        self.enterContext(patch("core.activity.service._service", ActivityService(activity)))
        self.enterContext(patch("core.knowledge.service._service", KnowledgeService(knowledge)))

        project = self._enroll("atlas")
        note = "PRIVATE_PORTFOLIO_PIN"
        response = self.http.post(f"{ROOT}/projects/{project['id']}/pins", json={"id": str(uuid4()), "text": note})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["text"], note)
        for path in ("/api/v1/cortex/context", "/api/v1/activity/reports", "/api/v1/cortex/conversations"):
            with self.subTest(path=path):
                response = self.http.get(path)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json(), [])

    def test_recycled_slug_keeps_original_repository_binding(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        self.transport.responses[f"{path}/releases"] = (200, {}, [release("Original", "example/atlas")])
        self._refresh(project)
        (original,) = self._read()[0]["items"]
        pin = self.http.post(f"{ROOT}/projects/{project['id']}/pins", json={
            "id": str(uuid4()), "text": "Keep this anchor", "item_id": original["id"], "status": "next_up",
        })
        self.assertEqual(pin.status_code, 200, pin.text)
        pin_path = f"{ROOT}/pins/{pin.json()['id']}"
        self.transport.repository("example/atlas", 51)
        self.transport.calls.clear()
        result = self._refresh(project).json()
        self.assertEqual((result["status"], result["reason_code"]), ("failed", "identity_conflict"))
        self.assertIsNone(result["url"])
        self.assertEqual(self.transport.calls, ["/repos/example/atlas"])
        self.assertEqual(self._read()[0]["items"], [{**original, "url": None}])

        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        self.now += timedelta(days=70)
        self.transport.responses["/repos/example/atlas"] = (503, {}, {})
        outage = self._refresh(project).json()
        self.assertEqual(outage["reason_code"], "upstream_error")
        self.assertIsNone(outage["url"])
        row = self._read()[0]["repositories"][0]
        self.assertEqual(row["latest_event_title"], original["title"])
        self.assertIsNone(row["latest_event_url"])
        pins = self.http.get(f"{ROOT}/projects/{project['id']}/pins").json()["pins"]
        self.assertEqual([p["item_id"] for p in pins], [original["id"]])
        self.assertIsNone(pins[0]["source_url"])
        self.assertEqual(self.http.get(pin_path).json(), pins[0])
        self.assertEqual(self.http.get(f"{ROOT}/resume").json()["projects"][0]["pin"], pins[0])

        self.now += timedelta(minutes=3)
        self.transport.repository("example/renamed", 50)
        self.transport.responses["/repos/example/atlas"] = (404, {}, {})
        recovered = self._refresh(project).json()
        self.assertEqual(recovered["url"], "https://github.com/example/renamed")
        self.now = NOW
        self.assertEqual(self._read()[0]["items"], [{
            **original, "url": "https://github.com/example/renamed/releases/tag/v1",
        }])
        self.assertEqual(self.http.get(pin_path).json()["source_url"], "https://github.com/example/renamed/releases/tag/v1")

    def test_private_pin_reads_reject_invalid_cached_source_links(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        source = release("Original", "example/atlas")
        source["tag_name"] = "releases/v1"
        self.transport.responses[f"{path}/releases"] = (200, {}, [source])
        self._refresh(project)
        (item,) = self._read()[0]["items"]
        pin = self.http.post(f"{ROOT}/projects/{project['id']}/pins", json={
            "id": str(uuid4()), "text": "Check this release", "item_id": item["id"], "status": "next_up",
        })
        pin.raise_for_status()
        self.assertEqual(pin.json()["source_url"], "https://github.com/example/atlas/releases/tag/releases%2Fv1")
        pin_path = f"{ROOT}/pins/{pin.json()['id']}"
        for unsafe_url in (
            "https://example.invalid/example/atlas/releases/tag/v1",
            "https://github.com/example/other/releases/tag/v1",
            "https://github.com/example/atlas/releases/tag/%2e%2e",
            "https://github.com/example/atlas/releases/tag/v1?redirect=other",
            b"https://github.com/example/atlas/releases/tag/v1",
        ):
            with self.subTest(unsafe_url=unsafe_url):
                with closing(sqlite3.connect(self.path)) as conn, conn:
                    conn.execute("UPDATE portfolio_items SET url = ? WHERE id = ?", (unsafe_url, item["id"]))
                response = self.http.get(pin_path)
                self.assertEqual(response.json(), {**pin.json(), "source_url": None})

    def test_feeds_keep_the_verified_identity_and_reject_impossible_pr_dates(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        valid_pr = pull_request("example/atlas")
        self.transport.responses[f"{path}/pulls"] = (200, {}, [valid_pr])
        self._refresh(project)
        original = self._read()[0]["items"]

        # A mutable feed URL would now serve another repository's activity.
        self.transport.responses["/repos/example/atlas/releases"] = (
            200, {}, [release("Replacement release", "example/atlas")],
        )
        self.transport.responses[f"{path}/pulls"] = (200, {}, [
            {**valid_pr, "merged_at": (EVENT - timedelta(days=1)).isoformat()},
        ])
        self.transport.calls.clear()
        self.assertEqual(self._refresh(project).json()["status"], "partial")
        self.assertEqual(
            self.transport.calls,
            ["/repos/example/atlas", f"{path}/releases", f"{path}/pulls", f"{path}/pulls", f"{path}/issues"],
        )
        self.assertEqual(self._read()[0]["items"], original)

        self.now += timedelta(minutes=3)
        self.transport.responses[f"{path}/pulls"] = (200, {}, [{
            **valid_pr, "created_at": (EVENT + timedelta(days=2)).isoformat(),
            "updated_at": (EVENT + timedelta(days=2)).isoformat(), "merged_at": None, "closed_at": None,
        }])
        result = self._refresh(project).json()
        self.assertEqual((result["status"], result["reason_code"]), ("partial", "invalid_response"))
        self.assertEqual(self._read()[0]["items"], original)

    def test_rejected_observations_do_not_advance_refresh_freshness(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        valid_pr = pull_request("example/atlas")
        self.transport.responses[f"{path}/pulls"] = (200, {}, [valid_pr])
        initial = self._refresh(project).json()
        (original,) = self._read()[0]["items"]

        self.now += timedelta(days=2)
        conflicting_pr = {**valid_pr, "created_at": (EVENT - timedelta(days=1)).isoformat(), "title": "Conflicting"}
        self.transport.responses[f"{path}/releases"] = (503, {}, {})
        self.transport.responses[f"{path}/pulls"] = (200, {}, [conflicting_pr])
        failed = self._refresh(project).json()
        self.assertEqual((failed["status"], failed["reason_code"]), ("failed", "upstream_error"))
        self.assertEqual(datetime.fromisoformat(failed["last_attempt_at"]), self.now)
        self.assertEqual(failed["last_usable_at"], initial["last_usable_at"])
        self.assertEqual(failed["last_complete_at"], initial["last_complete_at"])
        self.assertEqual(self._read()[0]["items"], [original])

        self.now += timedelta(minutes=2)
        new_pr = {**valid_pr, "id": 206, "number": 6, "title": "New observation"}
        self.transport.responses[f"{path}/pulls"] = (200, {}, [conflicting_pr, new_pr])
        partial = self._refresh(project).json()
        self.assertEqual((partial["status"], partial["reason_code"]), ("partial", "upstream_error"))
        self.assertEqual(datetime.fromisoformat(partial["last_usable_at"]), self.now)
        self.assertEqual(partial["last_complete_at"], initial["last_complete_at"])
        items = {item["title"]: item for item in self._read()[0]["items"]}
        self.assertEqual(set(items), {original["title"], "New observation"})
        self.assertEqual(items[original["title"]], original)

    def test_usable_empty_feed_advances_partial_freshness(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        valid_pr = pull_request("example/atlas")
        self.transport.responses[f"{path}/pulls"] = (200, {}, [valid_pr])
        initial = self._refresh(project).json()
        original = self._read()[0]["items"]

        self.now += timedelta(days=2)
        self.transport.responses[f"{path}/releases"] = (503, {}, {})
        self.transport.responses[f"{path}/pulls"] = (200, {}, [])
        partial = self._refresh(project).json()
        self.assertEqual((partial["status"], partial["reason_code"]), ("partial", "upstream_error"))
        self.assertEqual(datetime.fromisoformat(partial["last_usable_at"]), self.now)
        self.assertEqual(partial["last_complete_at"], initial["last_complete_at"])
        self.assertEqual(self._read()[0]["items"], original)

        self.now += timedelta(minutes=2)
        self.transport.responses[f"{path}/releases"] = (200, {}, [])
        self.transport.responses[f"{path}/pulls"] = (200, {}, [
            {**valid_pr, "created_at": (EVENT - timedelta(days=1)).isoformat()},
        ])
        partial = self._refresh(project).json()
        self.assertEqual((partial["status"], partial["reason_code"]), ("partial", "invalid_response"))
        self.assertEqual(datetime.fromisoformat(partial["last_usable_at"]), self.now)
        self.assertEqual(partial["last_complete_at"], initial["last_complete_at"])
        self.assertEqual(self._read()[0]["items"], original)

    def test_verified_rename_keeps_cached_release_when_the_direct_link_would_exceed_the_limit(self) -> None:
        project = self._enroll("atlas")
        feed = self.transport.repository("example/atlas", 50)
        self.transport.responses[f"{feed}/releases"] = (200, {}, [
            {**release("Wide name", "example/atlas"), "tag_name": "\u754c" * 220},
        ])
        self.assertEqual(self._refresh(project).json()["status"], "complete")
        (original,) = self._read()[0]["items"]
        self.assertIn("/releases/tag/", original["url"])

        name = f"example/{'x' * 100}"
        self.transport.repository(name, 50)
        self.transport.responses["/repos/example/atlas"] = (404, {}, {})
        self.assertEqual(self._refresh(project).json()["status"], "complete")
        (renamed,) = self._read()[0]["items"]
        self.assertEqual(renamed["id"], original["id"])
        self.assertEqual(renamed["url"], f"https://github.com/{name}/releases")

    def test_rate_limit_suppresses_other_repositories_after_restart(self) -> None:
        self.now = datetime.now(UTC).replace(microsecond=0)
        first, second = self._enroll("first"), self._enroll("second")
        path = self.transport.repository("example/first", 60)
        self.transport.repository("example/second", 70)
        self.transport.responses["/repos/example/second"] = (404, {}, {})
        self.assertEqual(self._refresh(second).json()["reason_code"], "not_found")
        self.transport.calls.clear()
        deadline = format_datetime(self.now + timedelta(seconds=90), usegmt=True)
        self.transport.responses[f"{path}/releases"] = (429, {"Retry-After": deadline}, {})
        limited = self._refresh(first).json()
        self.assertEqual((limited["status"], limited["reason_code"]), ("failed", "rate_limited"))
        self.assertEqual(self.transport.calls, ["/repos/example/first", f"{path}/releases"])

        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        rejected = self._refresh(second, expected=429)
        self.assertEqual(rejected.json(), {"detail": "Portfolio refresh is on cooldown.", "scope": "provider"})
        self.assertIn("retry-after", rejected.headers["Access-Control-Expose-Headers"].lower())
        self.assertEqual(rejected.headers["Retry-After"], "120")
        self.assertEqual(self.transport.calls, ["/repos/example/first", f"{path}/releases"])
        self.now = datetime.fromisoformat(limited["retry_at"]) + timedelta(seconds=1)
        local = self._refresh(second, expected=429)
        self.assertEqual(local.json(), {"detail": "Portfolio refresh is on cooldown.", "scope": "repository"})
        self.assertEqual(local.headers["Retry-After"], "29")
        self.assertEqual(self.transport.calls, ["/repos/example/first", f"{path}/releases"])
        self.now += timedelta(seconds=29)
        self.transport.repository("example/second", 70)
        self.assertEqual(self._refresh(second).json()["status"], "complete")

    def test_repository_cooldown_does_not_defer_an_independent_refresh(self) -> None:
        first, second = self._enroll("first"), self._enroll("second")
        self.transport.responses["/repos/example/first"] = (404, {}, {})
        path = self.transport.repository("example/second", 70)
        self.assertEqual(self._refresh(first).json()["reason_code"], "not_found")
        rejected = self._refresh(first, expected=429)
        self.assertEqual(rejected.json(), {"detail": "Portfolio refresh is on cooldown.", "scope": "repository"})
        self.assertEqual(rejected.headers["Retry-After"], "120")
        self.assertEqual(self._refresh(second).json()["status"], "complete")
        self.assertEqual(
            self.transport.calls,
            ["/repos/example/first", "/repos/example/second", f"{path}/releases", f"{path}/pulls",
             f"{path}/pulls", f"{path}/issues"],
        )

    def test_provider_cooldown_exposes_old_evidence_without_changing_previous_check(self) -> None:
        saved, blocked = self._enroll("saved"), self._enroll("blocked")
        saved_path = self.transport.repository("example/saved", 60)
        self.transport.responses[f"{saved_path}/releases"] = (200, {}, [release("Saved release", "example/saved")])
        previous = self._refresh(saved).json()
        self.assertEqual(previous["status"], "complete")

        self.now += timedelta(days=70)
        self.assertIsNone(self._read()[0]["repositories"][0]["latest_event_at"])
        blocked_path = self.transport.repository("example/blocked", 70)
        self.transport.responses[f"{blocked_path}/releases"] = (429, {}, {})
        limited = self._refresh(blocked).json()
        self.assertEqual(limited["reason_code"], "rate_limited")

        app.state.portfolio_refresh.close(timeout=2)
        app.state.portfolio_store.close()
        self._open_profile()
        calls = list(self.transport.calls)
        row = self._read()[0]
        self.assertEqual(row["items"], [])
        projected = row["repositories"][0]
        self.assertEqual(projected["latest_event_title"], "Saved release")
        self.assertEqual(projected["latest_event_url"], "https://github.com/example/saved/releases/tag/v1")
        self.assertEqual(datetime.fromisoformat(projected["latest_event_at"]), EVENT)
        for field in ("status", "reason_code", "last_attempt_at", "last_usable_at", "last_complete_at", "retry_at"):
            self.assertEqual(projected[field], previous[field], field)
        self._refresh(saved, expected=429)
        self.assertEqual(self._read()[0], row)
        self.assertEqual(self.transport.calls, calls)

        self.now = datetime.fromisoformat(limited["retry_at"])
        self.assertEqual(self._read()[0]["repositories"][0], previous)

    def test_duplicate_returns_while_first_refresh_is_in_flight_and_close_drains_it(self) -> None:
        project = self._enroll("atlas")
        path = self.transport.repository("example/atlas", 50)
        entered, release_response = threading.Event(), threading.Event()

        def blocked_response():
            entered.set()
            if not release_response.wait(5):
                raise AssertionError("test did not release transport")
            return 200, {}, []

        self.transport.responses[f"{path}/issues"] = blocked_response
        service = app.state.portfolio_refresh
        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(self._refresh, project)
            try:
                self.assertTrue(entered.wait(3))
                self.assertEqual(self._read()[0]["items"], [])
                self._refresh(project, expected=409)
                self.mode = "sandbox"
                self.assertEqual(self._read(), [])
                self.assertFalse(service.close(timeout=0))
                self.assertFalse(self.transport.closed.is_set())
                self.mode = "production"
                self._refresh(project, expected=503)
            finally:
                release_response.set()
            self.assertEqual(first.result(timeout=5).json()["open_work"]["issue"]["coverage"]["status"], "complete")
        self.assertTrue(service.close(timeout=2))
        self.assertTrue(self.transport.closed.is_set())

    def test_synthetic_untracked_and_stale_mode_do_not_request_github(self) -> None:
        production = self._enroll("atlas")
        self.mode = "sandbox"
        synthetic = self._enroll("atlas")
        self._refresh(production, expected=412, mode="production")
        self._refresh(production, expected=404)
        self.assertEqual(self._refresh(synthetic).json()["status"], "never_checked")
        self.mode = "demo"
        # Demo uses a different in-memory store even though it shares the sandbox partition name.
        demo_store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(demo_store.close)
        demo_service = PortfolioRefreshService(demo_store, None)
        self.addCleanup(demo_service.close, timeout=2)
        with (
            patch.object(app.state, "portfolio_store", demo_store),
            patch.object(app.state, "portfolio_refresh", demo_service),
        ):
            self._refresh(synthetic, expected=404)
            self.assertEqual(self._refresh(self._enroll("atlas")).json()["status"], "never_checked")
        self.mode = "production"
        self.http.patch(f"{ROOT}/projects/{production['id']}", json={"tracked": False}).raise_for_status()
        self._refresh(production, expected=404)
        self.assertEqual(self.transport.calls, [])
