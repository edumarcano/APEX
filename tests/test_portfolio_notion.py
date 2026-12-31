"""Notion intake through the registered private Portfolio routes and real SQLite store."""

import sqlite3
import unittest
from datetime import UTC, datetime
from unittest.mock import patch

from fastapi.testclient import TestClient

from core.api import app
from core.api.routers import portfolio
from core.portfolio.models import PortfolioProjectPatch
from core.portfolio.notion import NotionService
from core.portfolio.notion_client import NotionClient, NotionError, NotionNote, NotionPage, PageText
from core.portfolio.project_choices import LinkSource, ReferenceWrite
from core.portfolio.store import PortfolioConflictError, PortfolioStore
from tests.support import LOOPBACK_API_BASE_URL
from tests.support.portfolio import add_version_nine_project_choices, seed_version_eight_projects

PAGE = "a" * 32
NOTE = "b" * 32
OTHER = "c" * 32
URL = f"https://www.notion.so/Notebook-{PAGE}?private=query"
KEYS = ("production", "beacon")
ROOT = "/api/v1/portfolio/projects/beacon/notion"
GENERATION = "X-APEX-Notion-Generation"
HEADERS = {"X-APEX-Portfolio-Mode": "production"}


def page(version="original"):
    return NotionPage(PAGE, "Notebook", (
        NotionNote(NOTE, "First", "Private preview", version),
        NotionNote(OTHER, "Second", "Another preview", version),
    ), True)


class NotionTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        with self.conn:
            seed_version_eight_projects(self.conn, datetime.now(UTC))
            add_version_nine_project_choices(self.conn)
            PortfolioStore._migrate_attachment_references(self.conn)
            self.conn.execute("UPDATE schema_versions SET version = 10 WHERE domain = 'portfolio'")
        self.assertEqual(PortfolioStore.validate_schema(self.conn), 10)
        self.store = PortfolioStore(self.conn)
        self.addCleanup(self.store.close)
        self.service = NotionService(self.store, "fixture-token")
        self.enterContext(patch.object(app.state, "portfolio_notion", self.service, create=True))
        self.enterContext(patch.object(portfolio, "DEMO_MODE", False))
        self.enterContext(patch.object(portfolio, "is_dev_mode", return_value=False))
        self.client = TestClient(app, base_url=LOOPBACK_API_BASE_URL, headers=HEADERS)
        self.addCleanup(self.client.close)
        self.read = self.enterContext(patch.object(NotionClient, "read", return_value=page()))

    def request(self, method, path="", code=200, **kwargs):
        if method == "DELETE" or path == "/refresh":
            kwargs.setdefault("headers", {GENERATION: self.generation})
        result = self.client.request(method, ROOT + path, **kwargs)
        self.assertEqual(result.status_code, code, result.text)
        self.assertEqual(result.headers["cache-control"], "no-store")
        self.assertNotIn("fixture-token", result.text)
        self.assertNotIn("private=query", result.text)
        return result.json()

    def mapped(self):
        snapshot = self.request("PUT", json={"page_url": URL})
        self.generation = snapshot["source"]["generation"]
        return snapshot

    def test_preview_is_bound_to_saved_page_and_discards_late_content(self):
        def attach(url):
            return self.store.save_reference(*KEYS, ReferenceWrite(
                expected_revision=self.store.read_references(*KEYS).revision,
                source=LinkSource(kind="link", locator=url)))

        first = attach(URL)
        other = attach(URL.replace(PAGE, OTHER))
        revision = self.store.read_references(*KEYS).revision
        path = f"/preview/{other.id}?expected_revision={revision}"
        preview = PageText("Second", (("paragraph", "Private text"),), False)
        self.read.return_value = preview
        result = self.request("POST", path)
        self.read.assert_called_once_with(OTHER, text_only=True)
        self.assertEqual(result["blocks"], [["paragraph", "Private text"]])
        self.assertIsNone(self.request("GET")["source"])
        self.read.side_effect = NotionError("denied")
        self.request("POST", path, code=403)

        def remove(*args, **kwargs):
            self.store.delete_reference(*KEYS, other.id, revision)
            return preview

        self.read.side_effect = remove
        self.request("POST", path, code=409)
        self.read.reset_mock()
        self.request("POST", path.replace(other.id, first.id), code=409)
        self.read.assert_not_called()

    def test_stale_tab_cannot_refresh_disconnect_or_replace_a_reconnected_page(self):
        for page_id in (OTHER, PAGE):
            with self.subTest(page_id=page_id):
                self.mapped()
                self.request("DELETE")
                self.request("POST", "/refresh", code=409)
                current = self.request("PUT", json={"page_url": URL.replace(PAGE, page_id)})
                generation = current["source"]["generation"]
                self.assertNotEqual(generation, self.generation)
                self.request("PUT", code=409, json={"page_url": URL})
                for method, path in (("POST", "/refresh"), ("DELETE", "")):
                    self.request(method, path, code=422, headers={})
                    self.request(method, path, code=409)
                self.read.assert_not_called()
                self.assertEqual(self.request("GET"), current)
                self.request("DELETE", headers={GENERATION: generation})

    def test_populated_upgrade_local_reads_and_private_mode_fence(self):
        self.assertEqual(PortfolioStore.validate_schema(self.conn), 13)
        self.assertEqual(self.conn.execute("PRAGMA foreign_key_check").fetchall(), [])
        home = self.store.read_home("production", "production")
        self.assertEqual((home.revision, home.projects[0].start_here.id), (12, "saved-plan"))
        self.assertEqual(self.request("GET")["status"], "unlinked")
        self.request("PUT", code=422, json={"page_url": "https://example.org/?private=query"})
        self.request("GET", code=412, headers={"X-APEX-Portfolio-Mode": "sandbox"})
        snapshot = self.mapped()
        self.assertEqual(snapshot["source"]["url"], "https://www.notion.so/" + PAGE)
        self.assertEqual(self.request("GET"), snapshot)
        self.read.assert_not_called()
        refreshed = self.request("POST", "/refresh")
        self.assertTrue(refreshed["truncated"])
        self.assertTrue(refreshed["last_success_at"])
        self.assertEqual(refreshed["notes"][0]["preview"], "Private preview")
        self.request("PUT", code=409, json={"page_url": URL})
        self.assertEqual(self.request("GET"), refreshed)
        self.read.assert_called_once_with(PAGE)
        self.assertEqual(self.store.read_home("production", "production"), home)

    def test_decisions_reject_stale_actions_resurface_edits_and_preserve_kept_link(self):
        self.mapped()
        first, second = self.request("POST", "/refresh")["notes"]
        keep = f"/notes/{NOTE}/keep"
        dismiss = f"/notes/{OTHER}/dismiss"
        self.request("POST", keep, json={"version": first["version"]})
        self.request("POST", keep, code=409, json={"version": first["version"]})
        self.request("POST", dismiss, json={"version": second["version"]})
        self.assertEqual(self.request("POST", "/refresh")["notes"], [])
        self.read.return_value = page("edited")
        notes = self.request("POST", "/refresh")["notes"]
        self.assertEqual([n["id"] for n in notes], [OTHER])
        self.request("POST", dismiss, code=409, json={"version": second["version"]})
        self.assertEqual(self.request("DELETE")["status"], "unlinked")
        self.assertIsNone(self.conn.execute("SELECT 1 FROM portfolio_notion_notes").fetchone())
        refs = self.store.read_references(*KEYS).references
        self.assertEqual([ref.url for ref in refs if ref.title == "First"], [first["url"]])
        home = self.store.read_home("production", "production")
        self.assertEqual((home.revision, home.projects[0].shortlist_position, home.projects[0].start_here.id),
                         (13, 0, "saved-plan"))

    def test_existing_shared_page_link_is_reused_without_rewriting_it(self):
        self.store.save_reference(*KEYS, ReferenceWrite(
            expected_revision=12, title="Custom", source=LinkSource(kind="link", locator=URL.replace(PAGE, NOTE)),
        ))
        before = self.store.read_references(*KEYS)
        self.mapped()
        note = self.service.refresh(KEYS, self.generation).notes[0]
        self.service.decide(KEYS, note.id, note.version, "keep")
        self.assertEqual(self.store.read_references(*KEYS), before)

    def test_library_loses_pending_matches_after_denial_without_a_choice_change(self):
        self.enterContext(patch.object(app.state, "portfolio_store", self.store, create=True))
        self.mapped()
        note = self.service.refresh(KEYS, self.generation).notes[0]

        def search():
            response = self.client.post(ROOT.removesuffix("/notion") + "/library/query",
                                        json={"source": "notion", "query": note.title})
            self.assertEqual(response.status_code, 200, response.text)
            return response.json()

        before = search()
        self.assertEqual([row["review_version"] for row in before["rows"]], [note.version])
        self.read.side_effect = NotionError("denied")
        self.service.refresh(KEYS, self.generation)
        after = search()
        self.assertEqual(after["revision"], before["revision"])
        self.assertEqual((after["total"], after["rows"]), (0, []))
        self.assertEqual(self.read.call_count, 2)

    def test_transient_failure_keeps_snapshot_denial_and_credential_removal_purge_it(self):
        self.mapped()
        snapshot = self.service.refresh(KEYS, self.generation)
        for status in ("offline", "limited", "error"):
            self.read.side_effect = NotionError(status)
            failed = self.service.refresh(KEYS, self.generation)
            self.assertEqual((failed.status, failed.notes, failed.last_success_at),
                             (status, snapshot.notes, snapshot.last_success_at))
        self.read.side_effect = NotionError("denied")
        denied = self.service.refresh(KEYS, self.generation)
        self.assertEqual((denied.status, denied.notes, denied.source.title), ("denied", [], ""))
        self.read.side_effect = None
        self.service.refresh(KEYS, self.generation)
        removed = NotionService(self.store, None).read(KEYS)
        self.assertEqual((removed.configured, removed.status, removed.notes), (False, "unconfigured", []))
        self.assertIsNone(self.conn.execute("SELECT 1 FROM portfolio_notion_notes").fetchone())

    def test_disconnect_and_relink_during_network_read_rejects_old_result_and_old_decision(self):
        self.mapped()
        old = self.service.refresh(KEYS, self.generation).notes[0]

        def relink(page_id):
            self.service.disconnect(KEYS, self.generation)
            self.generation = self.service.map_page(KEYS, URL).source.generation
            return page()

        self.read.side_effect = relink
        with self.assertRaises(PortfolioConflictError):
            self.service.refresh(KEYS, self.generation)
        self.assertEqual(self.service.read(KEYS).notes, [])
        self.read.side_effect = None
        self.service.refresh(KEYS, self.generation)
        with self.assertRaises(PortfolioConflictError):
            self.service.decide(KEYS, NOTE, old.version, "keep")

    def test_untrack_then_restore_while_refreshing_invalidates_inflight_result(self):
        self.mapped()

        def restore(page_id):
            self.store.update(*KEYS, PortfolioProjectPatch(tracked=False))
            self.store.update(*KEYS, PortfolioProjectPatch(tracked=True))
            return page()

        self.read.side_effect = restore
        with self.assertRaises(PortfolioConflictError):
            self.service.refresh(KEYS, self.generation)
        self.assertIsNone(self.service.read(KEYS).last_success_at)

    def test_preview_replacement_and_bounded_decisions(self):
        self.mapped()
        with patch("core.portfolio.notion._MAX_DECISIONS", 2):
            for number in range(4):
                child = NotionNote(f"{number:032x}", "Title", "Preview", "v1")
                self.read.return_value = NotionPage(PAGE, "Source", (child,), False)
                note, = self.service.refresh(KEYS, self.generation).notes
                self.service.decide(KEYS, note.id, note.version, "dismiss")
        rows = self.conn.execute("SELECT id, title, preview FROM portfolio_notion_notes ORDER BY id")
        self.assertEqual([tuple(row) for row in rows], [(f"{n:032x}", None, None) for n in (2, 3)])

    def test_denial_during_untrack_clears_previews_before_restore(self):
        self.mapped()
        self.assertTrue(self.request("POST", "/refresh")["notes"])

        def untrack(page_id):
            self.store.update(*KEYS, PortfolioProjectPatch(tracked=False))
            raise NotionError("denied")

        self.read.side_effect = untrack
        self.request("POST", "/refresh", code=404)
        self.store.update(*KEYS, PortfolioProjectPatch(tracked=True))
        restored = self.request("GET")
        self.assertEqual((restored["status"], restored["notes"], restored["source"]["title"]), ("denied", [], ""))

    def test_denial_purges_previews_even_when_an_overlapping_refresh_was_offline(self):
        self.mapped()
        self.request("POST", "/refresh")

        def denied_after_offline(page_id):
            self.read.side_effect = NotionError("offline")
            self.assertEqual(self.request("POST", "/refresh")["status"], "offline")
            raise NotionError("denied")

        self.read.side_effect = denied_after_offline
        self.request("POST", "/refresh")
        snapshot = self.request("GET")
        self.assertEqual((snapshot["status"], snapshot["notes"], snapshot["source"]["title"]), ("denied", [], ""))

    def test_latest_dismissal_survives_pruning_even_for_an_old_edited_note(self):
        self.mapped()
        with patch("core.portfolio.notion._MAX_DECISIONS", 2):
            def dismiss(note):
                self.request("POST", f"/notes/{note['id']}/dismiss", json={"version": note["version"]})

            for note in self.request("POST", "/refresh")["notes"]:
                dismiss(note)
            edited = page("edited").notes[0]
            new = NotionNote("d" * 32, "New", "Text", "v1")
            self.read.return_value = NotionPage(PAGE, "Notebook", (edited, new), False)
            old_note, new_note = self.request("POST", "/refresh")["notes"]
            dismiss(new_note)
            dismiss(old_note)
            self.assertEqual(self.request("POST", "/refresh")["notes"], [])

    def test_sandbox_uses_synthetic_page_without_production_credentials(self):
        self.store.seed_synthetic(datetime.now(UTC))
        keys = ("sandbox", self.store.read_home("sandbox", "sandbox").projects[0].id)
        mapped = self.service.map_page(keys, URL)
        self.assertTrue(self.service.refresh(keys, mapped.source.generation).notes)
        self.read.assert_not_called()
        self.assertEqual(self.service.read(KEYS).status, "unlinked")
