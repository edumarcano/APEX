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


class WorkspaceEvidenceTests(unittest.TestCase):
    def test_completed_attachment_and_citation_follow_filing_scope(self):
        from uuid import uuid4
        from core.portfolio import thoughts
        from core.portfolio.lynx import read_attachment, search_thoughts
        from core.portfolio.models import LocalProjectCreate

        store = PortfolioStore(sqlite3.connect(":memory:"))
        self.addCleanup(store.close)
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=False))
        self.enterContext(patch("core.project_scope._agent_settings"))
        pid = store.create_local_project("production", LocalProjectCreate(operation_id=uuid4(), name="Files")).id
        general = admit_project(ProjectScope(kind="general"), store, workspace=True)
        projects = admit_project(ProjectScope(kind="all"), store, workspace=True)
        note, = thoughts.apply(store, "production", thoughts.Save(
            operation_id=uuid4(), project_id=None, text="Renew domain"), NOW).thoughts
        done, = thoughts.apply(store, "production", thoughts.Organize(operation_id=uuid4(), project_id=None,
            action="complete", thoughts=[dict(id=note.id, revision=note.revision)]), NOW).thoughts
        attachment = dict(item_kind="thought", item_id=note.id)
        self.assertFalse(search_thoughts(projects, project_id=pid)["items"])
        self.assertTrue(read_attachment(general, project_id=None, **attachment)["completed"])
        thoughts.apply(store, "production", thoughts.File(operation_id=uuid4(), project_id=pid,
            thoughts=[dict(id=done.id, revision=done.revision)]), NOW)
        with self.assertRaises(ValueError):
            read_attachment(general, project_id=None, **attachment)
        result = search_thoughts(projects, query="domain", project_id=pid)
        item, = result["items"]
        self.assertTrue(item["completed"])
        self.assertFalse(item["active"])
        self.assertEqual(read_attachment(projects, project_id=pid, **attachment), item)
        source, = project_sources("search_thoughts", result)
        self.assertEqual((source.project_id, source.item_id), (pid, note.id))

    def test_shared_memory_works_without_local_projects_and_revocation_blocks_retry(self):
        from core.agent.capabilities import list_agent_capabilities
        from core.settings.models import AgentSettings, NotionMemory
        store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        self.enterContext(patch.dict("os.environ", APEX_NOTION_TOKEN="fixture"))
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=False))
        root = "a" * 32
        settings = self.enterContext(patch("core.project_scope._agent_settings"))
        settings.return_value = AgentSettings(allow_project_cloud=True,
            notion_memory=NotionMemory(root=root, allow_read=True))
        access = admit_project(ProjectScope(kind="general"), store, workspace=True)
        item = dict(kind="notion", available=True, item_id="b" * 32, title="Shared")
        with bind_project(access), patch.object(NotionClient, "memory", return_value=[item]) as memory:
            self.assertIn("notion_memory", {d.name for d in list_agent_capabilities()})
            result = invoke_capability("notion_memory", {"query": "Shared"})
            with patch.object(NotionClient, "verify_titles", return_value=True) as verify:
                access.require_model("cloud")
                verify.assert_called_once_with(root, [item])
            self.assertEqual(memory.call_count, 1)
            source, = project_sources("notion_memory", result)
            self.assertIsNone(source.project_id)
            self.assertEqual(source.item_id, item["item_id"])
            settings.return_value = AgentSettings(allow_project_cloud=True)
            self.assertNotIn("notion_memory", {d.name for d in list_agent_capabilities()})
            with self.assertRaises(PermissionError):
                access.require_model("cloud")

    def test_desktop_read_requires_current_grant_and_live_binding(self):
        from uuid import uuid4
        from core.host.documents import DocumentBridge
        from core.host.protocol import encode_envelope
        from core.portfolio.models import LocalProjectCreate

        conn = sqlite3.connect(":memory:", check_same_thread=False)
        store = PortfolioStore(conn)
        self.addCleanup(store.close)
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=False))
        self.enterContext(patch("core.project_scope._agent_settings")).return_value.allow_project_cloud = True
        pid = store.create_local_project("production", LocalProjectCreate(operation_id=uuid4(), name="Files")).id
        access = admit_project(ProjectScope(kind="project", project_id=pid), store, workspace=True)
        with conn:
            for ref in ("one", "two"):
                source = dict(kind="local_file", filename=ref + ".md", binding_id=str(uuid4()))
                conn.execute("INSERT INTO portfolio_references VALUES ('production',?,?,?,'local_file',?)",
                             (pid, ref, ref, json.dumps(source)))
        args = dict(project_id=pid, kind="reference", item_id="one")
        self.assertNotIn("text", read_item(access, **args))
        permitted = {"one": "private paragraph"}
        instance = str(uuid4())

        def send(body, key):
            encode_envelope(dict(version=1, type="document_request", payload=body, request_id=key))
            bridge.receive(dict(instance_id=str(uuid4()), text="stale"), key)
            result = dict(instance_id=instance, text=permitted.get(body["reference_id"]))
            encode_envelope(dict(version=1, type="document_result", payload=result, request_id=key))
            bridge.receive(result, key)
            return True

        store.document_bridge = bridge = DocumentBridge(instance, send)
        with bind_project(access):
            results = search_library(access, project_id=pid, query="paragraph")
            self.assertEqual([x["item_id"] for x in results["items"]], ["one"])
            self.assertNotIn("text", read_item(access, **{**args, "item_id": "two"}))
            item = invoke_capability("read_item", args)
            self.assertEqual(item["text"], permitted["one"])
            self.assertNotIn("binding_id", json.dumps(item))
            permitted.clear()
            with self.assertRaises(PermissionError):
                access.require_model("cloud")

    def test_empty_activity_refresh_changes_coverage_without_invalidating_evidence(self):
        from core.portfolio.lynx import cited_content
        from core.portfolio.models import LocalProjectCreate, RepositoryAttachment
        from uuid import uuid4
        db = sqlite3.connect(":memory:")
        store = PortfolioStore(db)
        self.addCleanup(store.close)
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=False))
        from core.settings.models import AgentSettings
        self.enterContext(patch("core.project_scope._agent_settings", return_value=AgentSettings()))
        pid = store.create_local_project("production", LocalProjectCreate(operation_id=uuid4(), name="Work")).id
        store.attach_repository("production", pid, RepositoryAttachment(repository="example/work"))
        access = admit_project(ProjectScope(kind="project", project_id=pid), store, workspace=True)
        before = read_activity(access, project_id=pid)
        with db:
            db.execute("UPDATE portfolio_repositories SET last_usable_at=?, status='complete'", (NOW.isoformat(),))
        after = read_activity(access, project_id=pid)
        self.assertNotEqual(before["available"], after["available"])
        self.assertEqual(cited_content(before), cited_content(after))

    def test_saved_scope_and_revalidation_at_transport(self):
        from uuid import uuid4
        import httpx
        from core.agent.capabilities import list_agent_capabilities
        from core.agent.providers.openrouter import OpenRouterModelProfile, OpenRouterProvider
        from core.agent.types import AgentMessage
        from core.api.cortex import _request_context
        from core.portfolio import thoughts
        from core.portfolio.models import LocalProjectCreate

        store = PortfolioStore(sqlite3.connect(":memory:", check_same_thread=False))
        self.addCleanup(store.close)
        self.enterContext(patch("core.config.DEMO_MODE", False))
        self.enterContext(patch("core.config.is_dev_mode", return_value=False))
        settings = self.enterContext(patch("core.project_scope._agent_settings")).return_value
        settings.allow_project_cloud = True
        pid = store.create_local_project("production", LocalProjectCreate(operation_id=uuid4(), name="ProjectOnly")).id
        for target, phrase in [(None, "GeneralOnly"), (pid, "ProjectOnly"), (pid, "ArchiveOnly")]:
            saved = thoughts.apply(store, "production", thoughts.Save(
                operation_id=uuid4(), project_id=target, text=phrase), NOW).thoughts[0]
        def archive(note):
            thoughts.apply(store, "production", thoughts.Organize(
                operation_id=uuid4(), project_id=pid, action="archive",
                thoughts=[thoughts.Target(id=note.id, revision=note.revision)]), NOW)
        archive(saved)
        thoughts.preserve(store, "production", thoughts.Draft(id=uuid4(), revision=1, context="home",
                           origin=None, project_id=None, text="DraftOnly"))
        profile = OpenRouterModelProfile(display_name="Test", api_model="test", max_tool_turns=2,
                    max_tool_calls=2, system_instruction="Test", reasoning_effort=None)
        provider = OpenRouterProvider("fixture")
        self.addCleanup(provider.client.close)
        payloads = []

        def capture(transport, request):
            payloads.append(request.content.decode())
            settings.allow_project_cloud = False
            return httpx.Response(503, json={"error": {"message": "Unavailable"}})

        self.enterContext(patch.object(httpx.HTTPTransport, "handle_request", capture))
        general = admit_project(ProjectScope(kind="general"), store)
        with bind_project(general):
            self.assertNotEqual(general.key, admit_project(ProjectScope(kind="all"), store).key)
            tools = list_agent_capabilities()
            self.assertEqual([tool.name for tool in tools], ["search_thoughts"])
            with self.assertRaises(CapabilityError):
                invoke_capability("search_thoughts", {"project_id": pid})
            result = invoke_capability("search_thoughts", {})
            self.assertIsNone(project_sources("search_thoughts", result)[0].project_id)
            with self.assertRaises(PermissionError):
                provider.generate_turn([AgentMessage(role="user", content=json.dumps(result))],
                                       tools, profile, _request_context(general, "", True))
        self.assertEqual(len(payloads), 1)
        self.assertIn("GeneralOnly", payloads[0])
        for forbidden in ("DraftOnly", "ProjectOnly", "ArchiveOnly", pid, "latest_activity_refresh"):
            self.assertNotIn(forbidden, payloads[0])
        settings.allow_project_cloud = True
        scope = ProjectScope(kind="all")
        with bind_project(admit_project(scope, store, workspace=True, include_archived=True)):
            self.assertIn("ArchiveOnly", json.dumps(invoke_capability("search_thoughts", {"project_id": pid})))
        current = admit_project(scope, store, workspace=True)
        with bind_project(current):
            activity = invoke_capability("read_activity", {"project_id": pid})
            self.assertIn("items", activity)
            result = invoke_capability("search_thoughts", {"project_id": pid})
            self.assertEqual([r["text"] for r in result["items"]], ["ProjectOnly"])
            archive(thoughts.read(store, "production", pid)[0])
            with self.assertRaises(PermissionError):
                provider.generate_turn([AgentMessage(role="user", content=json.dumps(result))], [], profile)
        self.assertEqual(len(payloads), 1)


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
