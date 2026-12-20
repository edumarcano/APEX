"""Exercise Lynx against the same SQLite cache used by Projects."""

import json
import sqlite3
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from core.agent.capabilities import CapabilityError, invoke_capability
from core.portfolio.lynx import (
    get_project_activity,
    get_project_desk,
    get_project_item,
    list_portfolio_projects,
    search_project_library,
)
from core.portfolio.notion import NotionService
from core.portfolio.notion_client import NotionClient, NotionNote, NotionPage
from core.portfolio.store import PortfolioStore
from core.project_scope import ProjectAccess, ProjectScope, bind_project
from tests.support.portfolio import add_version_nine_project_choices, seed_version_eight_projects

NOW = datetime(2026, 12, 1, tzinfo=UTC)
KEYS = ("production", "beacon")


class PortfolioEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        with self.conn:
            seed_version_eight_projects(self.conn, NOW)
            add_version_nine_project_choices(self.conn)
        self.store = PortfolioStore(self.conn)
        self.addCleanup(self.store.close)
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=False))
        self.access = ProjectAccess(ProjectScope(kind="project", project_id="beacon"), "production", self.store)
        self.all = ProjectAccess(ProjectScope(kind="all"), "production", self.store)

    def search(self, query):
        return search_project_library(self.access, project_id="beacon", query=query)["items"]

    def test_registry_worker_preserves_scope_and_uses_read_only_storage(self):
        self.conn.execute("PRAGMA query_only=ON")
        with bind_project(self.access):
            for name, args, field in (
                ("list_portfolio_projects", {}, "projects"),
                ("get_project_desk", {"project_id": "beacon"}, "queue"),
                ("get_project_item", {"project_id": "beacon", "kind": "pin", "item_id": "beacon-pin"}, "text"),
                ("search_project_library", {"project_id": "beacon", "query": "plan"}, "items"),
                ("get_project_activity", {"project_id": "beacon"}, "items"),
            ):
                with self.subTest(name=name):
                    result = invoke_capability(name, args)
                    self.assertIn(field, result)
                    self.assertNotIn("cedar", json.dumps(result))
            with self.assertRaises(CapabilityError):
                invoke_capability("get_project_desk", {"project_id": "cedar"})

    def test_scope_and_tracking_checked_on_each_read(self):
        project, = list_portfolio_projects(self.access)["projects"]
        self.assertEqual(project["project_id"], "beacon")
        for tool, extra in (
            (get_project_desk, {}), (get_project_activity, {}), (search_project_library, {"query": ""}),
            (get_project_item, {"kind": "pin", "item_id": "atlas-pin"}),
        ):
            with self.subTest(tool=tool), self.assertRaises(PermissionError):
                tool(self.access, project_id="atlas", **extra)
        self.assertFalse(get_project_item(
            self.access, project_id="beacon", kind="pin", item_id="atlas-pin",
        )["available"])
        with self.conn:
            self.conn.execute("UPDATE portfolio_projects SET tracked=0 WHERE id='beacon'")
        with self.assertRaises(PermissionError):
            list_portfolio_projects(self.access)
        with self.assertRaises(PermissionError):
            get_project_desk(self.all, project_id="beacon")
        self.assertNotIn("beacon", json.dumps(list_portfolio_projects(self.all)))

    def test_mode_change_and_demo_partition(self):
        self.store.seed_synthetic(NOW)
        self.enterContext(patch("core.config.DEMO_MODE", True))
        with self.assertRaises(PermissionError):
            list_portfolio_projects(self.all)
        projects = list_portfolio_projects(ProjectAccess(self.all.scope, "demo", self.store))["projects"]
        self.assertTrue(projects)
        self.assertNotIn("beacon", json.dumps(projects))

    def test_list_uses_scoped_roles_focus_order_and_only_confirmed_open_work(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_projects SET focus='paused' WHERE id='atlas'")
            self.conn.execute("INSERT INTO portfolio_references VALUES "
                              "('production','cedar','saved-plan','Other role','link','codex://private')")
            self.conn.execute("INSERT INTO portfolio_project_choices VALUES "
                              "('production','cedar',NULL,'saved-plan',NULL,NULL)")
        beacon, cedar, atlas = list_portfolio_projects(self.all)["projects"]
        self.assertEqual([beacon["bucket"], cedar["bucket"], atlas["bucket"]], ["in_focus", "on_deck", "paused"])
        self.assertTrue(atlas["paused"])
        self.assertEqual(beacon["start_here"]["project_id"], "beacon")
        self.assertEqual(cedar["start_here"]["project_id"], "cedar")
        self.assertEqual(beacon["waiting"]["item_id"], "saved-review")
        self.assertEqual(beacon["confirmed_open_issues"], 1)
        with self.conn:
            self.conn.execute("UPDATE portfolio_open_work SET confirmed=0")
        self.assertEqual(list_portfolio_projects(self.access)["projects"][0]["confirmed_open_issues"], 0)

    def test_desk_orders_roles_and_deduplicates_private_pins(self):
        with self.conn:
            self.conn.execute("""INSERT INTO portfolio_pins
                (partition,id,project_id,text,created_at,updated_at,revision,status)
                VALUES ('production','another','beacon','Unplaced',?,?,1,'note')""", (NOW.isoformat(), NOW.isoformat()))
        desk = get_project_desk(self.access, project_id="beacon")
        self.assertEqual(desk["queue"][:2], [desk["start_here"], desk["waiting"]])
        self.assertEqual(desk["queue"][2]["pin_id"], "beacon-pin")
        self.assertEqual([pin["text"] for pin in desk["pins"]], ["Unplaced"])
        self.assertNotIn("https://example.test/plan", json.dumps(desk))

    def test_search_and_lookup_never_use_private_locators_or_pending_notes(self):
        with self.conn:
            self.conn.executemany("INSERT INTO portfolio_references VALUES ('production','beacon',?,?,?,?)", [
                ("thread", "Discussion", "link", "codex://hidden-locator"),
                ("file", "Plan.md", "local_file", json.dumps({
                    "kind": "local_file", "filename": "Plan.md", "binding_id": "feeebbbb-aaaa-4444-8888-aaaaaaaaaaaa",
                })),
            ])
        service = NotionService(self.store, "fixture")
        page = NotionPage("a" * 32, "Notebook", (
            NotionNote("b" * 32, "Keep this", "Hidden preview", "v1"),
            NotionNote("c" * 32, "Pending", "Hidden preview", "v2"),
        ), False)
        generation = service.map_page(KEYS, f"https://www.notion.so/{page.id}").source.generation
        with patch.object(NotionClient, "read", return_value=page):
            notes = service.refresh(KEYS, generation).notes
        before = self.search("")
        note = next(note for note in notes if note.title == "Keep this")
        service.decide(KEYS, note.id, note.version, "keep")
        after = self.search("")
        self.assertEqual(len(after), len(before) + 1)
        kept, = self.search("KEEP THIS")
        self.assertEqual(kept["url"], note.url)
        for secret in ("hidden-locator", "feeebbbb", "example.test", "Hidden preview", "Pending", "Notebook"):
            self.assertEqual(self.search(secret), [])
            self.assertNotIn(secret, json.dumps([before, after, list_portfolio_projects(self.access)]))
        for item in after:
            citation = {key: item[key] for key in ("project_id", "kind", "item_id")}
            self.assertEqual(get_project_item(self.access, **citation), item)
        issue, = self.search("example/beacon#11")
        self.assertEqual(issue["state"], "open")

    def test_activity_deduplicates_events_and_supports_typed_lookup(self):
        with self.conn:
            for number in (1, 90):
                created = NOW - timedelta(days=number)
                self.conn.execute("""INSERT INTO portfolio_items
                    (partition,project_id,id,repository_id,kind,source_id,title,url,created_at,merged_at)
                    VALUES ('production','beacon',?,'beacon-repo','pull_request',?,'Merged',?,?,?)""",
                    (f"pr-{number}", str(number), f"https://github.com/example/beacon/pull/{number}",
                     created.isoformat(), (created + timedelta(hours=1)).isoformat()))
        with patch("core.portfolio.lynx.utc_now", return_value=NOW):
            items = get_project_activity(self.access, project_id="beacon")["items"]
        self.assertEqual([item["item_kind"] for item in items], ["pull_request", "release"])
        for item in items:
            detail = get_project_item(self.access, project_id="beacon", kind=item["kind"], item_id=item["item_id"])
            self.assertEqual(detail["title"], item["title"])

    def test_bounded_results_filter_before_limiting(self):
        with self.conn:
            self.conn.executemany("INSERT INTO portfolio_references VALUES ('production','beacon',?,?,'link',?)", [
                (f"link-{i}", f"Link {i}", f"https://example.test/{i}") for i in range(50)
            ])
        result = search_project_library(self.access, project_id="beacon", query="Link")
        self.assertTrue(result["truncated"])
        self.assertLess(len(result["items"]), 50)
        self.assertEqual(self.search("Link 49")[0]["item_id"], "link-49")

    def test_placed_pin_preview_discloses_omitted_text_and_supports_full_lookup(self):
        text = "a" * 512 + " Do not deploy"
        with self.conn:
            self.conn.execute("UPDATE portfolio_pins SET text=? WHERE id='beacon-pin'", (text,))
        desk = get_project_desk(self.access, project_id="beacon")
        preview = next(item for item in desk["queue"] if item.get("pin_id") == "beacon-pin")
        self.assertTrue(preview["truncated"])
        full = get_project_item(self.access, project_id="beacon", kind="pin", item_id=preview["pin_id"])
        self.assertEqual(full["text"], text)

    def test_escaped_pin_text_fits_the_native_tool_budget_without_losing_identity(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_pins SET text=? WHERE id='beacon-pin'", ("\U0001f4dd" * 2000,))
        item = get_project_item(self.access, project_id="beacon", kind="pin", item_id="beacon-pin")
        self.assertLessEqual(len(json.dumps(item)), 8000)
        self.assertTrue(item["truncated"])
        self.assertEqual(item["item_id"], "beacon-pin")
