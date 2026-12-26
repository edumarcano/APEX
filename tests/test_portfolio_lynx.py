"""Exercise Lynx against the same SQLite cache used by Projects."""

import json
import sqlite3
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from core.agent.capabilities import CapabilityError, invoke_capability
from core.portfolio.lynx import (
    PROJECT_TOOLS,
    list_projects,
    merge_sources,
    project_sources,
    read_activity,
    read_desk,
    read_item,
    search_library,
)
from core.portfolio.notion import NotionService
from core.portfolio.notion_client import NotionClient, NotionNote, NotionPage
from core.portfolio.store import PortfolioStore
from core.project_scope import ProjectAccess, ProjectScope, admit_project, bind_project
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
        return search_library(self.access, project_id="beacon", query=query)["items"]

    def test_registry_worker_preserves_scope_and_uses_read_only_storage(self):
        self.conn.execute("PRAGMA query_only=ON")
        settings = self.enterContext(patch("core.project_scope._agent_settings"))
        settings.return_value.allow_project_cloud = True
        with bind_project(admit_project(self.access.scope, self.store)):
            for name, args, field in (
                ("list_projects", {}, "projects"),
                ("read_desk", {"project_id": "beacon"}, "queue"),
                ("read_item", {"project_id": "beacon", "kind": "pin", "item_id": "beacon-pin"}, "text"),
                ("search_library", {"project_id": "beacon", "query": "plan"}, "items"),
                ("read_activity", {"project_id": "beacon"}, "items"),
            ):
                with self.subTest(name=name):
                    result = invoke_capability(name, args)
                    self.assertIn(field, result)
                    self.assertNotIn("cedar", json.dumps(result))
            with self.assertRaises(CapabilityError):
                invoke_capability("read_desk", {"project_id": "cedar"})

    def test_scope_and_tracking_checked_on_each_read(self):
        project, = list_projects(self.access)["projects"]
        self.assertEqual(project["project_id"], "beacon")
        for tool, extra in (
            (read_desk, {}), (read_activity, {}), (search_library, {"query": ""}),
            (read_item, {"kind": "pin", "item_id": "atlas-pin"}),
        ):
            with self.subTest(tool=tool), self.assertRaises(PermissionError):
                tool(self.access, project_id="atlas", **extra)
        self.assertFalse(read_item(
            self.access, project_id="beacon", kind="pin", item_id="atlas-pin",
        )["available"])
        with self.conn:
            self.conn.execute("UPDATE portfolio_projects SET tracked=0 WHERE id='beacon'")
        with self.assertRaises(PermissionError):
            list_projects(self.access)
        with self.assertRaises(PermissionError):
            read_desk(self.all, project_id="beacon")
        self.assertNotIn("beacon", json.dumps(list_projects(self.all)))

    def test_mode_change_and_demo_partition(self):
        self.store.seed_synthetic(NOW)
        self.enterContext(patch("core.config.DEMO_MODE", True))
        with self.assertRaises(PermissionError):
            list_projects(self.all)
        projects = list_projects(ProjectAccess(self.all.scope, "demo", self.store))["projects"]
        self.assertTrue(projects)
        self.assertNotIn("beacon", json.dumps(projects))

    def test_list_uses_scoped_roles_focus_order_and_only_confirmed_open_work(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_projects SET focus='paused' WHERE id='atlas'")
            self.conn.execute("INSERT INTO portfolio_references VALUES "
                              "('production','cedar','saved-plan','Other role','link','codex://private')")
            self.conn.execute("INSERT INTO portfolio_project_choices VALUES "
                              "('production','cedar',NULL,'saved-plan',NULL,NULL)")
        beacon, cedar, atlas = list_projects(self.all)["projects"]
        self.assertEqual([beacon["bucket"], cedar["bucket"], atlas["bucket"]], ["in_focus", "on_deck", "paused"])
        self.assertTrue(atlas["paused"])
        self.assertEqual(beacon["start_here"]["project_id"], "beacon")
        self.assertEqual(cedar["start_here"]["project_id"], "cedar")
        self.assertEqual(beacon["waiting"]["item_id"], "saved-review")
        self.assertEqual(beacon["confirmed_open_issues"], 1)
        with self.conn:
            self.conn.execute("UPDATE portfolio_open_work SET confirmed=0")
        self.assertEqual(list_projects(self.access)["projects"][0]["confirmed_open_issues"], 0)

    def test_desk_orders_roles_and_deduplicates_private_pins(self):
        with self.conn:
            self.conn.execute("""INSERT INTO portfolio_pins
                (partition,id,project_id,text,created_at,updated_at,revision,status)
                VALUES ('production','another','beacon','Unplaced',?,?,1,'note')""", (NOW.isoformat(), NOW.isoformat()))
        desk = read_desk(self.access, project_id="beacon")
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
        before = self.search("Keep this")
        saved = [read_item(self.access, project_id="beacon", kind="reference", item_id=ref)
                 for ref in ("thread", "file", "saved-plan")]
        self.assertEqual([item["title"] for item in saved], ["Discussion", "Plan.md", "Original plan"])
        note = next(note for note in notes if note.title == "Keep this")
        service.decide(KEYS, note.id, note.version, "keep")
        after = self.search("Keep this")
        self.assertEqual(len(after), len(before) + 1)
        kept, = self.search("KEEP THIS")
        self.assertEqual(kept["url"], note.url)
        for secret in ("hidden-locator", "feeebbbb", "example.test", "Hidden preview", "Pending", "Notebook"):
            self.assertEqual(self.search(secret), [])
            self.assertNotIn(secret, json.dumps([before, after, saved, list_projects(self.access)]))
        for item in after:
            citation = {key: item[key] for key in ("project_id", "kind", "item_id")}
            self.assertEqual(read_item(self.access, **citation)["url"], item["url"])
        issue, = self.search("example/beacon#11")
        self.assertEqual(issue["state"], "open")

    def test_activity_separates_events_and_supports_typed_lookup(self):
        with self.conn:
            for number in (1, 90):
                created = NOW - timedelta(days=number)
                self.conn.execute("""INSERT INTO portfolio_items
                    (partition,project_id,id,repository_id,kind,source_id,title,url,created_at,merged_at)
                    VALUES ('production','beacon',?,'beacon-repo','pull_request',?,'Merged',?,?,?)""",
                    (f"pr-{number}", str(number), f"https://github.com/example/beacon/pull/{number}",
                     created.isoformat(), (created + timedelta(hours=1)).isoformat()))
        with patch("core.portfolio.lynx.utc_now", return_value=NOW):
            items = read_activity(self.access, project_id="beacon")["items"]
        self.assertEqual([item["event"] for item in items], ["merged", "created", "published"])
        for item in items:
            detail = read_item(self.access, project_id="beacon", kind=item["kind"], item_id=item["item_id"])
            self.assertEqual(detail["title"], item["title"])

    def test_bounded_results_filter_before_limiting(self):
        with self.conn:
            self.conn.executemany("INSERT INTO portfolio_references VALUES ('production','beacon',?,?,'link',?)", [
                (f"link-{i}", f"Link {i}", f"https://example.test/{i}") for i in range(50)
            ])
        result = search_library(self.access, project_id="beacon", query="Link")
        self.assertTrue(result["truncated"])
        self.assertLess(len(result["items"]), 50)
        self.assertEqual(self.search("Link 49")[0]["item_id"], "link-49")

    def test_placed_pin_preview_discloses_omitted_text_and_supports_full_lookup(self):
        text = "a" * 512 + " Do not deploy"
        with self.conn:
            self.conn.execute("UPDATE portfolio_pins SET text=? WHERE id='beacon-pin'", (text,))
        desk = read_desk(self.access, project_id="beacon")
        preview = next(item for item in desk["queue"] if item.get("pin_id") == "beacon-pin")
        self.assertTrue(preview["truncated"])
        full = read_item(self.access, project_id="beacon", kind="pin", item_id=preview["pin_id"])
        self.assertEqual(full["text"], text)

    def test_escaped_pin_text_fits_the_native_tool_budget_without_losing_identity(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_pins SET text=? WHERE id='beacon-pin'", ("\U0001f4dd" * 2000,))
        item = read_item(self.access, project_id="beacon", kind="pin", item_id="beacon-pin")
        self.assertLessEqual(len(json.dumps(item)), 8000)
        self.assertTrue(item["truncated"])
        self.assertEqual(item["item_id"], "beacon-pin")

    def test_activity_filters_each_event_before_limiting_and_clips_to_cache(self):
        with self.conn:
            self.conn.executemany("""INSERT INTO portfolio_items
                (partition,project_id,id,repository_id,kind,source_id,title,url,created_at,merged_at)
                VALUES ('production','beacon',?,'beacon-repo','pull_request',?,'Title',?,?,?)""", [
                (f"pr-{i}", str(i), f"https://github.com/example/beacon/pull/{i}",
                 (NOW - timedelta(days=70)).isoformat(), (NOW - timedelta(hours=i)).isoformat())
                for i in range(1, 51)
            ])
        with patch("core.portfolio.lynx.utc_now", return_value=NOW):
            result = read_activity(self.access, project_id="beacon", since="2026-11-28", until="2026-11-28")
            outside = read_activity(self.access, project_id="beacon", until="2025-01-01")
        self.assertEqual([(e["item_id"], e["event"]) for e in result["items"]],
                         [("pr-49", "merged"), ("pr-50", "merged")])
        self.assertFalse(outside["available"])
        self.assertIsNone(outside["window_start"])

    def test_search_subtypes_and_late_pin_match_round_trip(self):
        text = "x" * 1500 + " Needle"
        with self.conn:
            self.conn.execute("""INSERT INTO portfolio_pins
                (partition,id,project_id,text,created_at,updated_at,revision,status)
                VALUES ('production','standalone','beacon',?,?,?,1,'note')""",
                (text, NOW.isoformat(), NOW.isoformat()))
        for kind, term, identity in (("pin", "Needle", "pin"), ("issue", "approval", "github"),
                                    ("release", "v1", "github"), ("reference", "plan", "reference")):
            with self.subTest(kind=kind):
                hit, = search_library(self.access, project_id="beacon", query=f" {term} ", kind=kind)["items"]
                self.assertEqual(hit["kind"], identity)
                self.assertIn(term, hit["excerpt"])
                detail = read_item(self.access, **{key: hit[key] for key in ("project_id", "kind", "item_id")})
                self.assertTrue(detail["available"])
                if kind == "pin":
                    self.assertEqual(detail["text"], text)
                    self.assertTrue(hit["truncated"])

    def test_sources_use_only_returned_identities_and_safe_labels(self):
        for kind, term in (("issue", "approval"), ("reference", "plan")):
            results = search_library(self.access, project_id="beacon", query=term, kind=kind)
            hit, = results["items"]
            detail = read_item(self.access, **{key: hit[key] for key in ("project_id", "kind", "item_id")})
            source, = merge_sources(project_sources("search_library", results), project_sources("read_item", detail))
            self.assertEqual((source.project_id, source.item_kind, source.item_id),
                             (hit["project_id"], hit["kind"], hit["item_id"]))
            self.assertNotIn(term, source.label)
        for result in ({"available": False}, {"error": "Too long", "preview": "private"}, {}):
            self.assertEqual(project_sources("read_item", result), [])
        rows = [{"project_id": str(i), "name": "<img src=https://example.org>"} for i in range(40)]
        summaries = merge_sources(project_sources("list_projects", {"projects": rows[:20]}),
                                  project_sources("list_projects", {"projects": rows[20:]}))
        self.assertLess(len(summaries), len(rows))
        self.assertTrue(summaries)
        self.assertTrue(all(s.item_kind == "project" and s.item_id == s.project_id
                            and "example.org" not in s.label for s in summaries))

    def test_strict_arguments(self):
        for tool, args in (
            (read_activity, {"since": "2026-02-29"}), (read_activity, {"until": "20260101"}),
            (read_activity, {"since": "2026-02-01", "until": "2026-01-01"}),
            (read_activity, {"since": None}), (search_library, {"query": " "}),
            (search_library, {"query": "x"*501}), (search_library, {"query": 1}),
            (search_library, {"query": "test", "kind": "github"}),
            (read_item, {"kind": "issue", "item_id": "beacon-issue"}),
            (read_item, {"kind": "pin", "item_id": "x"*513}),
        ):
            with self.subTest(args=args), self.assertRaises(ValueError):
                tool(self.access, project_id="beacon", **args)
        with self.assertRaises(ValueError):
            read_desk(self.all, project_id="x"*129)

    def test_mapping_runs_minimal_arguments_under_sqlite_query_only(self):
        self.conn.execute("PRAGMA query_only=ON")
        for name, args in (
            ("list_projects", {}), ("read_desk", {"project_id": "beacon"}),
            ("search_library", {"project_id": "beacon", "query": "plan"}),
            ("read_item", {"project_id": "beacon", "kind": "pin", "item_id": "beacon-pin"}),
            ("read_activity", {"project_id": "beacon"}),
        ):
            tool = PROJECT_TOOLS[name]
            self.assertEqual(set(tool.input_schema["required"]), set(args))
            self.assertFalse(tool.input_schema["additionalProperties"])
            result = tool.handler(self.access, **args)
            self.assertIn("beacon", json.dumps(result))
            self.assertNotIn("atlas", json.dumps(result))

    def test_stale_partial_and_unavailable_coverage_are_distinct(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_repositories SET status='partial' WHERE id='beacon-repo'")
        with patch("core.portfolio.lynx.utc_now", return_value=NOW):
            project, = list_projects(self.access)["projects"]
            activity = read_activity(self.access, project_id="beacon")
        self.assertEqual(project["latest_activity_at"], activity["items"][0]["occurred_at"])
        self.assertEqual(project["coverage"]["activity"], activity["coverage"])
        self.assertEqual(activity["coverage"]["status"], "partial")
        self.assertTrue(activity["coverage"]["stale"])
        self.assertEqual(project["coverage"]["pull_request"]["status"], "unavailable")

    def test_invalidated_repository_hides_saved_title_and_link(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_repositories SET links_blocked=1 WHERE id='beacon-repo'")
        unavailable = read_item(self.access, project_id="beacon", kind="reference", item_id="saved-review")
        self.assertFalse(unavailable["available"])
        self.assertFalse(read_item(self.access, project_id="beacon", kind="github", item_id="beacon-issue")["available"])
        desk = read_desk(self.access, project_id="beacon")
        self.assertEqual(desk["waiting"], unavailable)
        for private in ("Issue for review", "Waiting for approval", "example/beacon"):
            self.assertEqual(self.search(private), [])
            self.assertNotIn(private, json.dumps(desk))

    def test_long_queue_preserves_roles_and_marks_shortened_unicode(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_desk_items SET position=position+50 WHERE project_id='beacon'")
            self.conn.execute("UPDATE portfolio_references SET title=? WHERE id IN ('saved-plan','saved-review')",
                              ("\U0001f4dd" * 512,))
            for i in range(30):
                self.conn.execute("INSERT INTO portfolio_references VALUES ('production','beacon',?,?,'link',?)",
                                  (f"link-{i}", f"Link {i}", f"https://example.test/{i}"))
                self.conn.execute("INSERT INTO portfolio_desk_items VALUES ('production','beacon',?,?)",
                                  (f"link-{i}", i))
        desk = read_desk(self.access, project_id="beacon")
        self.assertLessEqual(len(json.dumps(desk)), 8000)
        self.assertTrue(desk["truncated"])
        self.assertLessEqual(len(desk["queue"]), 25)
        self.assertTrue(desk["start_here"]["truncated"])
        self.assertEqual(desk["start_here"]["item_id"], "saved-plan")
        self.assertEqual(desk["waiting"]["item_id"], "saved-review")
        self.assertEqual(desk["waiting_reason"], "Review pending")
