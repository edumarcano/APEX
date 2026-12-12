"""Exercise preview admission and cancellation through the private Portfolio API."""

import asyncio
import json
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Event
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from core.api import app
from core.api.routers import portfolio
from core.briefings import project
from core.portfolio.models import PortfolioPinCreate, PortfolioPinPatch
from core.portfolio.notion import NotionService
from core.portfolio.project_choices import LinkSource, ReferenceWrite
from core.portfolio.project_briefing import ProjectBriefings
from core.portfolio.service import PortfolioRefreshService
from core.portfolio.store import PortfolioStore
from tests.support import LOOPBACK_API_BASE_URL


class ProjectBriefingTests(unittest.TestCase):
    def setUp(self):
        self.store = store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        now = datetime.now(UTC)
        store.seed_synthetic(now)
        home = store.read_home("sandbox", "demo")
        project_id = home.projects[0].id
        self.root = f"/api/v1/portfolio/projects/{project_id}/briefing"
        self.other = f"/api/v1/portfolio/projects/{home.projects[1].id}/briefing"
        self.pin = store.create_pin("sandbox", project_id, PortfolioPinCreate(
            id=uuid4(), text="Wait for Friday approval", status="next_up",
        ), now=now)
        store.create_pin("sandbox", project_id, PortfolioPinCreate(
            id=uuid4(), text="Excluded private material",
        ), now=now)
        service = ProjectBriefings()
        self.addCleanup(service.close)
        for name, value in {
            "portfolio_store": store, "project_briefings": service,
            "portfolio_refresh": PortfolioRefreshService(store, None),
            "portfolio_notion": NotionService(store, None),
        }.items():
            self.enterContext(patch.object(app.state, name, value, create=True))
        self.enterContext(patch.object(portfolio, "DEMO_MODE", True))
        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL, headers={"X-APEX-Portfolio-Mode": "demo"})
        self.addCleanup(self.client.close)

    def preview(self):
        listing = self.client.get(self.root + "/sources")
        self.assertEqual(listing.status_code, 200, listing.text)
        key = next(s["key"] for s in listing.json()["sources"] if "Friday" in s["title"])
        result = self.client.post(self.root + "/preview", json={"keys": [key]})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.headers["cache-control"], "no-store")
        self.assertNotIn("Excluded private material", result.text)
        return result.json()

    def test_disconnect_during_preview_stops_before_next_page_and_discards_result(self):
        project_id = self.pin.project_id
        for char in "ab":
            self.store.save_reference("sandbox", project_id, ReferenceWrite(
                expected_revision=self.store.read_references("sandbox", project_id).revision,
                source=LinkSource(kind="link", locator=f"https://www.notion.so/{char * 32}"),
            ))
        listing = self.client.get(self.root + "/sources").json()
        keys = [s["key"] for s in listing["sources"] if s["kind"] == "notion"]
        self.assertEqual(len(keys), 2)
        started, release = Event(), Event()
        sent = []

        def read(scope, page):
            started.set()
            self.assertTrue(release.wait(5))
            return "Private preview", False

        async def exercise():
            body = json.dumps({"keys": keys}).encode()
            messages = asyncio.Queue()
            messages.put_nowait({"type": "http.request", "body": body})

            async def receive():
                message = await messages.get()
                if message["type"] == "http.disconnect":
                    asyncio.get_running_loop().call_soon(release.set)
                return message

            async def send(message):
                sent.append(message)

            scope = dict(type="http", method="POST", path=self.root + "/preview", query_string=b"",
                         scheme="http", http_version="1.1", headers=[(b"host", b"localhost"),
                         (b"content-type", b"application/json"), (b"x-apex-portfolio-mode", b"demo")])
            request = asyncio.create_task(app(scope, receive, send))
            self.assertTrue(await asyncio.to_thread(started.wait, 5))
            messages.put_nowait({"type": "http.disconnect"})
            await asyncio.wait_for(request, 7)

        with patch.object(app.state.portfolio_notion, "read_text", side_effect=read) as reader, \
                patch.object(app.state.project_briefings, "preview", wraps=app.state.project_briefings.preview) as register:
            asyncio.run(exercise())
            reader.assert_called_once()
            register.assert_not_called()
            self.assertEqual(sent[0]["status"], 409)

    def test_demo_recap_is_scoped_single_use_and_does_not_change_choices(self):
        before = self.store.read_home("sandbox", "demo")
        preview = self.preview()
        handle = {"token": preview["token"]}
        self.assertEqual(self.client.post(self.other + "/generate", json=handle).status_code, 409)
        self.assertEqual(self.client.post(self.root + "/generate", json=handle,
                         headers={"X-APEX-Portfolio-Mode": "production"}).status_code, 412)
        injected = self.client.post(self.root + "/generate", json={**handle, "sources": ["secret"]})
        self.assertEqual(injected.status_code, 422)
        self.assertNotIn("secret", injected.text)
        result = self.client.post(self.root + "/generate", json=handle)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.headers["cache-control"], "no-store")
        self.assertNotIn("Excluded private material", result.text)
        self.assertTrue(result.json()["claims"])
        for claim in result.json()["claims"]:
            self.assertEqual(claim["citations"], [preview["sources"][0]["id"]])
        self.assertEqual(self.client.post(self.root + "/generate", json=handle).status_code, 409)
        self.assertEqual(before, self.store.read_home("sandbox", "demo"))

    def test_source_edit_expiry_cancel_and_model_change_prevent_dispatch(self):
        dispatch = self.enterContext(patch.object(project, "generate"))
        handle = {"token": self.preview()["token"]}
        self.store.update_pin("sandbox", self.pin.id, PortfolioPinPatch(
            expected_revision=self.pin.revision, text="Friday approval received",
        ), now=datetime.now(UTC))
        self.assertEqual(self.client.post(self.root + "/generate", json=handle).status_code, 409)
        handle = {"token": self.preview()["token"]}
        with patch("core.portfolio.project_briefing.monotonic", return_value=float("inf")):
            self.assertEqual(self.client.post(self.root + "/generate", json=handle).status_code, 409)
        handle = {"token": self.preview()["token"]}
        self.assertEqual(self.client.post(self.root + "/cancel", json=handle).status_code, 204)
        self.assertEqual(self.client.post(self.root + "/generate", json=handle).status_code, 409)
        handle = {"token": self.preview()["token"]}
        changed = project.describe_model("demo").model_copy(update={"model_id": "different"})
        with patch.object(project, "describe_model", return_value=changed):
            self.assertEqual(self.client.post(self.root + "/generate", json=handle).status_code, 409)
        dispatch.assert_not_called()

    def test_active_cancel_signals_the_provider_and_discards_late_output(self):
        started = Event()

        def blocked(mode, model, sources, cancel):
            started.set()
            self.assertTrue(cancel.wait(5))
            return [project.Claim(kind="recorded", text="Late output", citations=["S1"])]

        handle = {"token": self.preview()["token"]}
        with patch.object(project, "generate", side_effect=blocked), ThreadPoolExecutor(1) as executor:
            future = executor.submit(self.client.post, self.root + "/generate", json=handle)
            self.assertTrue(started.wait(5))
            self.assertEqual(self.client.post(self.root + "/cancel", json=handle).status_code, 204)
            self.assertEqual(future.result(timeout=5).status_code, 409)
