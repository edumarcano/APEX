"""Project choices against a populated Portfolio v8 profile."""

import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from threading import Barrier
from uuid import uuid4

from pydantic import TypeAdapter, ValidationError

from core.portfolio.models import PortfolioEnrollment, PortfolioPinCreate, PortfolioPinPatch, PortfolioProjectPatch
from core.portfolio.project_choices import (
    FocusAction, GitHubSource, LinkSource, LocalFileSource, PinLifecycleRequest, PinSource, PlacementAction, ProjectChoiceAction,
    ProjectDeskPlacementRequest, ReferenceWrite, ShortlistAction, StartHereAction,
    WaitingAction, WaitingChoice,
)
from core.portfolio.store import _V11_NOTION, PortfolioConflictError, PortfolioReferenceNotFoundError, PortfolioStore
from tests.support.portfolio import add_version_nine_project_choices, seed_version_eight_projects


class PortfolioProjectsTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.now = datetime.now(UTC)
        self.path = Path(temp.name) / "portfolio.db"
        with closing(sqlite3.connect(self.path)) as connection, connection:
            seed_version_eight_projects(connection, self.now)
            self.assertEqual(PortfolioStore.validate_schema(connection), 8)
        self.store = PortfolioStore(sqlite3.connect(self.path))
        self.addCleanup(self.store.close)

    def home(self):
        return self.store.read_home("production", "production")

    def choose(self, project_id, action, **fields):
        change = TypeAdapter(ProjectChoiceAction).validate_python({
            "action": action, "expected_revision": self.home().revision, **fields,
        })
        return self.store.change_project_choice("production", project_id, change)

    def test_seed_paused_project_with_shared_roles_and_tied_next_up_pins(self) -> None:
        path = self.path.with_name("choices.db")
        with closing(sqlite3.connect(path)) as conn, conn:
            seed_version_eight_projects(conn, self.now)
            add_version_nine_project_choices(conn)
            conn.execute("UPDATE portfolio_projects SET focus = 'paused' WHERE id = 'beacon'")
            conn.execute("UPDATE portfolio_project_choices SET waiting_reference_id = start_here_id")
            conn.execute("INSERT INTO portfolio_references VALUES ('production','beacon','saved','Pin','pin','beacon-pin')")
            conn.executemany(
                """INSERT INTO portfolio_pins
                   SELECT partition, ?, project_id, NULL, text, created_at, ?, revision, status
                   FROM portfolio_pins WHERE id = 'beacon-pin'""", [(pin, self.now.isoformat()) for pin in ("a", "b")],
            )
        with closing(PortfolioStore(sqlite3.connect(path))) as store:
            desk = store.project_desk("production", "beacon")
            plan, newest, next_pin, saved = desk["items"]
            self.assertEqual((plan.id, saved.id), ("saved-plan", "saved"))
            self.assertEqual((newest.source.pin_id, next_pin.source.pin_id), ("b", "a"))
            self.assertEqual(desk["start_here_id"], plan.id)
            self.assertEqual(desk["waiting"], WaitingChoice(reference_id=plan.id, reason="Review pending"))

    def test_v11_upgrade_keeps_unbound_file_and_deduplicates_assigned_pin(self) -> None:
        conn = sqlite3.connect(":memory:")
        file = LocalFileSource(kind="local_file", binding_id=str(uuid4()), filename="Missing.md")
        with conn:
            seed_version_eight_projects(conn, self.now)
            add_version_nine_project_choices(conn)
            PortfolioStore._migrate_attachment_references(conn)
            for statement in _V11_NOTION.values():
                conn.execute(statement)
            conn.execute("UPDATE schema_versions SET version = 11 WHERE domain = 'portfolio'")
            conn.execute(
                "UPDATE portfolio_references SET source_kind='local_file', source_value=? WHERE id='saved-plan'",
                (file.model_dump_json(),),
            )
            conn.execute("UPDATE portfolio_references SET source_kind='pin', source_value='beacon-pin' WHERE id='saved-review'")
            conn.execute("INSERT INTO portfolio_references VALUES ('production','beacon','alias','Other','pin','beacon-pin')")
        self.assertEqual(PortfolioStore.validate_schema(conn), 11)
        with closing(PortfolioStore(conn)) as store:
            keys = "production", "beacon"
            desk = store.project_desk(*keys)
            plan, pin = desk["items"]
            self.assertEqual((plan.source, pin.id), (file, "saved-review"))
            self.assertEqual(desk["waiting"].reference_id, pin.id)
            with self.assertRaises(PortfolioConflictError):
                store.update_project_desk(
                    *keys, revision=desk["revision"], desk_revision=desk["desk_revision"],
                    items=[pin.id, "alias"], start_here_id=None, waiting_id=None, pin_id=None,
                )
            emptied = store.update_project_desk(
                *keys, revision=desk["revision"], desk_revision=desk["desk_revision"],
                items=[], start_here_id=None, waiting_id=None, pin_id=None,
            )
            self.assertEqual(emptied["waiting"], WaitingChoice(reason="Review pending"))
            self.assertIsNone(store.read_home("production", "production").projects[0].start_here)
            self.assertEqual(store.attachment_context(*keys, plan.id).source, file)

    def test_desk_reorder_stale_writes_and_independent_reason(self) -> None:
        keys = "production", "beacon"
        pin = self.store.project_desk(*keys)["items"][0]
        plan = self.store.save_reference(*keys, ReferenceWrite(
            expected_revision=self.home().revision, source=LinkSource(kind="link", locator="https://example.org/plan"),
        ))
        self.choose("beacon", "waiting", waiting={"reference_id": plan.id, "reason": "Approval"})
        initial = self.store.project_desk(*keys)
        self.assertEqual(initial["items"], [pin, plan])
        change = dict(revision=initial["revision"], desk_revision=initial["desk_revision"],
                      items=[plan.id, pin.id], start_here_id=pin.id, waiting_id=pin.id, pin_id=None)
        result = self.store.update_project_desk(*keys, **change)
        self.assertEqual(result["items"], [plan, pin])
        self.assertEqual(result["waiting"], WaitingChoice(reference_id=pin.id, reason="Approval"))
        current = self.store.get_pin("production", pin.source.pin_id)
        self.assertEqual(self.home().projects[0].start_here, pin.model_copy(update={"title": current.text}))
        with closing(PortfolioStore(sqlite3.connect(self.path))) as second:
            self.assertEqual(second.project_desk(*keys), result)
            for field in ("revision", "desk_revision"):
                with self.subTest(field=field), self.assertRaises(PortfolioConflictError):
                    second.update_project_desk(*keys, **{**change, field: result[field]})
            self.assertEqual(second.project_desk(*keys), result)
        self.store.delete_reference(*keys, pin.id, result["revision"])
        after = self.store.project_desk(*keys)
        self.assertEqual(after["items"], [plan])
        self.assertIsNone(after["start_here_id"])
        self.assertEqual(after["waiting"], WaitingChoice(reason="Approval"))
        self.assertGreater(after["desk_revision"], result["desk_revision"])

    @staticmethod
    def placement(desk, *sources, **options):
        return ProjectDeskPlacementRequest(
            revision=desk["revision"], desk_revision=desk["desk_revision"],
            sources=[{"kind": kind, "id": value} for kind, value in sources], **options,
        )

    def test_batch_insertion_reuses_placed_and_saved_sources_and_preserves_waiting_text(self) -> None:
        keys = "production", "beacon"
        saved = self.store.save_reference(*keys, ReferenceWrite(
            expected_revision=self.home().revision, source=GitHubSource(kind="github", item_id="beacon-issue"),
        ))
        pin = self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text="New pin"), now=self.now)
        self.choose("beacon", "waiting", waiting={"reason": "Approval"})
        initial = self.store.project_desk(*keys)
        existing, = initial["items"]
        request = self.placement(
            initial, ("github", "beacon-issue"), ("pin", existing.source.pin_id), ("pin", pin.id),
            ("github", "beacon-release"), before_reference_id=existing.id,
        )
        result = self.store.place_project_desk(*keys, request)
        issue, new_pin, release, retained = result["items"]
        self.assertEqual((issue, new_pin.source.pin_id, release.source.item_id, retained),
                         (saved, pin.id, "beacon-release", existing))
        self.assertEqual(result["revision"], initial["revision"] + 1)
        self.assertEqual(result["desk_revision"], initial["desk_revision"] + 1)
        assign = self.placement(result, ("reference", saved.id), role="waiting")
        assigned = self.store.place_project_desk(*keys, assign)
        self.assertEqual(assigned["waiting"], WaitingChoice(reference_id=saved.id, reason="Approval"))
        self.assertEqual(assigned["items"], result["items"])
        self.assertEqual(assigned["revision"], result["revision"] + 1)
        self.assertEqual(assigned["desk_revision"], result["desk_revision"] + 1)
        with closing(PortfolioStore(sqlite3.connect(self.path))) as reopened:
            self.assertEqual(reopened.project_desk(*keys), assigned)
            noop = self.placement(assigned, ("github", "beacon-issue"), role="waiting")
            self.assertEqual(reopened.place_project_desk(*keys, noop), assigned)

    def test_placement_alias_priority_and_duplicate_rejection(self) -> None:
        keys = "production", "beacon"
        source = GitHubSource(kind="github", item_id="beacon-issue")
        first, second = sorted([
            self.store.save_reference(*keys, ReferenceWrite(
                expected_revision=self.home().revision, source=source, title=title,
            )) for title in ("Review", "Follow up")
        ], key=lambda ref: ref.id)
        desk = self.store.project_desk(*keys)
        pin, = desk["items"]
        for left, right in (
            (("pin", pin.source.pin_id), ("reference", pin.id)),
            (("github", source.item_id), ("reference", first.id)),
            (("reference", first.id), ("reference", second.id)),
        ):
            with self.assertRaises(PortfolioConflictError):
                self.store.place_project_desk(*keys, self.placement(desk, left, right))
        explicit = self.store.place_project_desk(*keys, self.placement(desk, ("reference", second.id)))
        self.assertEqual(explicit["items"], [pin, second])
        self.assertEqual(explicit["revision"], desk["revision"])
        self.assertEqual(explicit["desk_revision"], desk["desk_revision"] + 1)
        assign = self.placement(explicit, ("reference", first.id), role="start_here")
        active = self.store.place_project_desk(*keys, assign)
        self.assertEqual(active["start_here_id"], second.id)
        self.assertEqual(active["items"], explicit["items"])
        removed = self.store.update_project_desk(
            *keys, revision=active["revision"], desk_revision=active["desk_revision"],
            items=[pin.id], start_here_id=None, waiting_id=None,
        )
        implicit = self.placement(removed, ("github", source.item_id))
        self.assertEqual(self.store.place_project_desk(*keys, implicit)["items"], [pin, first])

    def test_role_targets_the_selected_card_when_both_github_aliases_are_placed(self) -> None:
        keys = "production", "beacon"
        source = GitHubSource(kind="github", item_id="beacon-issue")
        aliases = sorted(self.store.save_reference(*keys, ReferenceWrite(
            expected_revision=self.home().revision, source=source, title=title,
        )).id for title in ("Review", "Follow up"))
        desk = self.store.project_desk(*keys)
        desk = self.store.update_project_desk(
            *keys, revision=desk["revision"], desk_revision=desk["desk_revision"],
            items=aliases, start_here_id=None, waiting_id=None,
        )
        for role in ("start_here", "waiting"):
            desk = self.store.place_project_desk(*keys, self.placement(desk, ("reference", aliases[1]), role=role))
        self.assertEqual(desk["start_here_id"], aliases[1])
        self.assertEqual(desk["waiting"].reference_id, aliases[1])
        self.assertEqual([item.id for item in desk["items"]], aliases)

    def test_placement_checks_target_scope_and_saved_source_eligibility_before_writing(self) -> None:
        keys = "production", "beacon"
        saved = self.store.save_reference(*keys, ReferenceWrite(
            expected_revision=self.home().revision, source=GitHubSource(kind="github", item_id="beacon-issue"),
        ))
        pin = self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text="Pending"), now=self.now)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE portfolio_repositories SET links_blocked = 1 WHERE id = 'beacon-repo'")
        desk = self.store.project_desk(*keys)
        refs = self.store.read_references(*keys)
        for request, error in (
            (self.placement(desk, ("pin", pin.id), before_reference_id=saved.id), PortfolioReferenceNotFoundError),
            (self.placement(desk, ("pin", pin.id), ("pin", "atlas-pin")), PortfolioReferenceNotFoundError),
            (self.placement(desk, ("pin", pin.id), ("reference", saved.id)), PortfolioConflictError),
            (self.placement(desk, ("pin", pin.id), ("github", "beacon-issue")), PortfolioConflictError),
        ):
            with self.assertRaises(error):
                self.store.place_project_desk(*keys, request)
        self.assertEqual(self.store.project_desk(*keys), desk)
        self.assertEqual(self.store.read_references(*keys), refs)

    def test_placement_rolls_back_references_roles_and_layout_on_final_revision_failure(self) -> None:
        keys = "production", "beacon"
        desk = self.store.project_desk(*keys)
        refs = self.store.read_references(*keys)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("""CREATE TRIGGER reject_revision AFTER UPDATE OF revision ON portfolio_desks
                            BEGIN SELECT RAISE(ABORT, 'revision rejected'); END""")
        request = self.placement(desk, ("github", "beacon-issue"), role="start_here")
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.place_project_desk(*keys, request)
        self.assertEqual(self.store.project_desk(*keys), desk)
        self.assertEqual(self.store.read_references(*keys), refs)

    def test_concurrent_placements_with_same_revisions_commit_only_one_layout(self) -> None:
        keys = "production", "beacon"
        desk = self.store.project_desk(*keys)
        start = Barrier(2, timeout=10)

        def place(item):
            with closing(PortfolioStore(sqlite3.connect(self.path))) as client:
                request = self.placement(desk, ("github", item), role="start_here")
                start.wait()
                try:
                    return client.place_project_desk(*keys, request)
                except PortfolioConflictError:
                    return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(place, ["beacon-issue", "beacon-release"]))
        self.assertEqual(results.count(None), 1)
        winner = next(result for result in results if result)
        self.assertEqual(self.store.project_desk(*keys), winner)
        self.assertEqual(winner["start_here_id"], winner["items"][-1].id)
        self.assertCountEqual(self.store.read_references(*keys).references, winner["items"])
        self.assertEqual(winner["revision"], desk["revision"] + 1)
        self.assertEqual(winner["desk_revision"], desk["desk_revision"] + 1)

    def test_github_placement_is_atomic_and_reuses_the_saved_reference(self) -> None:
        keys = "production", "beacon"
        desk = self.store.project_desk(*keys)
        pin, = desk["items"]
        issue = "beacon-issue"
        change = dict(revision=desk["revision"], desk_revision=desk["desk_revision"], items=[pin.id],
                      start_here_id=None, waiting_id=None, github_item_id=issue)
        with self.assertRaises(PortfolioConflictError):
            self.store.update_project_desk(*keys, **{**change, "waiting_id": "invalid"})
        self.assertEqual(self.store.read_references(*keys).references, [pin])
        atlas = self.store.project_desk("production", "atlas")
        with self.assertRaises(PortfolioReferenceNotFoundError):
            self.store.update_project_desk("production", "atlas", **{
                **change, "items": [], "desk_revision": atlas["desk_revision"],
            })
        placed = self.store.update_project_desk(*keys, **change)
        pinned, ref = placed["items"]
        self.assertEqual(pinned, pin)
        self.assertEqual((ref.number, ref.state, ref.item_kind), (11, "open", "issue"))
        self.assertGreater(placed["revision"], desk["revision"])
        candidate, = self.store.reference_candidates(*keys, "github", "EXAMPLE/Beacon#11", 0).candidates
        self.assertEqual(candidate.reference_id, ref.id)
        again = self.store.update_project_desk(*keys, **{
            **change, "revision": placed["revision"], "desk_revision": placed["desk_revision"],
        })
        self.assertEqual(again["items"], [pin, ref])
        self.assertEqual(again["revision"], placed["revision"])
        self.store.update_project_desk(*keys, **{
            **change, "items": [pin.id, ref.id], "revision": again["revision"],
            "desk_revision": again["desk_revision"], "waiting_id": ref.id,
        })
        self.assertEqual(self.home().projects[0].waiting_reference, ref)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("DELETE FROM portfolio_open_work WHERE item_id = ?", (issue,))
        retained = self.home().projects[0].waiting_reference
        self.assertEqual((retained.id, retained.number, retained.state), (ref.id, 11, None))
        self.assertEqual(self.store.project_desk(*keys)["items"], [pin, retained])

    def test_library_reconciles_reopened_pull_requests_with_partial_coverage(self) -> None:
        def state():
            item, = self.store.reference_candidates("production", "beacon", "github", "#909", 0).candidates
            return item.state

        with closing(sqlite3.connect(self.path)) as conn:
            with conn:
                conn.execute("""INSERT INTO portfolio_items
                    (partition, id, project_id, repository_id, kind, source_id, title, url, created_at, closed_at)
                    VALUES ('production','pr','beacon','beacon-repo','pull_request','909','Review docs',
                    'https://github.com/example/beacon/pull/909','2026-12-01T00:00:00Z','2026-12-02T00:00:00Z')""")
                conn.execute("""INSERT INTO portfolio_open_work VALUES
                    ('production','beacon','beacon-repo','pull_request','pr',909,'2026-12-03T00:00:00Z',0,1)""")
            self.assertEqual(state(), "open")
            with conn:
                conn.execute("UPDATE portfolio_open_work SET confirmed = 0 WHERE item_id = 'pr'")
            self.assertIsNone(state())
            with conn:
                conn.execute("UPDATE portfolio_open_work SET confirmed = 1 WHERE item_id = 'pr'")
                conn.execute("UPDATE portfolio_items SET closed_at = '2026-12-04T00:00:00Z' WHERE id = 'pr'")
            self.assertEqual(state(), "closed")

    def test_library_search_pages_scoped_sources_and_hides_disputed_links(self) -> None:
        keys = "production", "beacon"
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.executemany(
                """INSERT INTO portfolio_items(partition, id, project_id, repository_id, kind, source_id, title, url,
                        created_at, merged_at)
                    VALUES ('production', ?, 'beacon', 'beacon-repo', 'pull_request', ?, 'Review', ?, ?, ?)""",
                [(f"review-{i}", str(i), f"https://github.com/example/beacon/pull/{i}",
                  self.now.isoformat(), self.now.isoformat()) for i in range(20, 46)],
            )
        first = self.store.reference_candidates(*keys, "github", "review", 0)
        last = self.store.reference_candidates(*keys, "github", "review", 25)
        self.assertTrue(first.has_more)
        self.assertFalse(last.has_more)
        self.assertEqual({item.number for item in first.candidates + last.candidates}, set(range(20, 46)))
        self.assertTrue(all(item.state == "merged" for item in first.candidates))
        self.assertEqual(first.coverage["beacon-repo"]["pull_request"].status, "never_checked")
        self.assertFalse(self.store.reference_candidates("production", "atlas", "github", "review", 0).candidates)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE portfolio_repositories SET links_blocked = 1 WHERE id = 'beacon-repo'")
        self.assertFalse(self.store.reference_candidates(*keys, "github", "review", 0).candidates)
        unavailable = self.store.reference_candidates(*keys, "github", "", 0).candidates[0]
        self.assertFalse(unavailable.available)
        self.assertIsNone(unavailable.repository.link.url)
        self.assertIsNone(unavailable.url)
        self.assertIsNone(unavailable.number)
        self.assertNotEqual(unavailable.title, "Review")
        before = self.store.project_desk(*keys)
        for target in (None, before["items"][0].id):
            with self.assertRaises(PortfolioConflictError):
                self.store.save_reference(*keys, ReferenceWrite(
                    expected_revision=before["revision"], source=unavailable.source,
                ), target)
            self.assertEqual(self.store.project_desk(*keys), before)

    def test_home_roles_follow_edits_without_rewriting_saved_pin_labels(self):
        keys = "production", "beacon"
        pin = self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text="Ship Friday"), now=self.now)
        desk = self.store.project_desk(*keys)
        for role in ("start_here", "waiting"):
            desk = self.store.place_project_desk(*keys, self.placement(desk, ("pin", pin.id), role=role))
        self.store.update_pin("production", pin.id, PortfolioPinPatch(
            expected_revision=1, text="Ship Monday"), now=self.now)
        home = self.home().projects[0]
        self.assertEqual(home.start_here.title, "Ship Monday")
        self.assertEqual(home.waiting_reference.title, "Ship Monday")
        self.assertIn("Ship Friday", [ref.title for ref in self.store.read_references(*keys).references])
        self.store.delete_pin("production", pin.id, 2)
        missing = self.home().projects[0].start_here
        self.assertFalse(missing.available)
        self.assertNotIn("Ship", missing.title)

    def test_blocked_pin_anchor_stays_hidden_when_placed_or_previewed(self) -> None:
        keys = "production", "beacon"
        pin = self.store.create_pin(*keys, PortfolioPinCreate(
            id=uuid4(), text="Private reminder", item_id="beacon-issue",
        ), now=self.now)
        self.assertTrue(pin.anchor_title)
        existing, = self.store.project_desk(*keys)["items"]
        self.assertEqual(existing.title, pin.anchor_title)
        custom = self.store.save_reference(*keys, ReferenceWrite(
            expected_revision=self.home().revision, source=existing.source, title="Custom label",
        ), existing.id)
        self.choose("beacon", "start_here", reference_id=custom.id)
        self.assertIn(custom, self.store.read_references(*keys).references)
        current = self.store.get_pin("production", existing.source.pin_id)
        self.assertEqual(self.home().projects[0].start_here.title, current.text)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE portfolio_repositories SET links_blocked = 1 WHERE id = 'beacon-repo'")
        preview = self.store.get_pin("production", pin.id)
        self.assertIsNone(preview.anchor_title)
        self.assertEqual(preview.text, pin.text)
        desk = self.store.project_desk(*keys)
        self.assertEqual(desk["items"][0].id, existing.id)
        self.assertEqual(desk["items"][0].title, current.text)
        self.assertEqual(self.home().projects[0].start_here.title, current.text)
        placed = self.store.update_project_desk(
            *keys, revision=desk["revision"], desk_revision=desk["desk_revision"],
            items=[ref.id for ref in desk["items"]], start_here_id=None, waiting_id=None, pin_id=pin.id,
        )
        self.assertEqual(placed["items"][-1].title, pin.text)
        self.assertNotIn(pin.anchor_title, [ref.title for ref in placed["items"]])

    def test_pin_candidates_search_note_and_anchor_and_prioritize_next_up(self) -> None:
        keys = "production", "beacon"
        self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text="Another note"), now=self.now)
        pin, = self.store.reference_candidates(*keys, "pin", "", 0, next_up_only=True).candidates
        self.assertEqual(pin.pin_status, "next_up")
        self.assertEqual(pin.reference_id, self.store.project_desk(*keys)["items"][0].id)
        self.assertEqual(self.store.reference_candidates(*keys, "pin", "", 0).candidates[0], pin)
        self.assertNotEqual(pin.title, pin.anchor_title)
        for query in (pin.title, pin.anchor_title):
            self.assertEqual(self.store.reference_candidates(*keys, "pin", query, 0).candidates, [pin])
        self.assertFalse(self.store.reference_candidates(*keys, "pin", "Atlas", 0).candidates)

    def test_pin_placement_rollback_ownership_and_source_lifecycle(self) -> None:
        project = self.store.enroll("production", PortfolioEnrollment(name="New", repository="example/new"))
        keys = "production", project.id
        pin = self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text="Later", status="next_up"), now=self.now)
        desk = self.store.project_desk(*keys)
        self.assertEqual(desk["items"], [])
        change = dict(revision=desk["revision"], desk_revision=desk["desk_revision"], items=[],
                      start_here_id=None, waiting_id=None, pin_id=pin.id)
        foreign = self.store.project_desk("production", "atlas")["items"][0]
        for invalid in ({"pin_id": "atlas-pin"}, {"items": [foreign.id]}):
            with self.assertRaises(PortfolioReferenceNotFoundError):
                self.store.update_project_desk(*keys, **{**change, **invalid})
        with self.assertRaises(PortfolioConflictError):
            self.store.update_project_desk(*keys, **{**change, "waiting_id": foreign.id})
        self.assertEqual(self.store.read_references(*keys).references, [])
        placed = self.store.update_project_desk(*keys, **change)
        ref, = placed["items"]
        done = self.store.change_pin_lifecycle(*keys, pin.id, PinLifecycleRequest(
            action="complete", expected_revision=1, revision=placed["revision"], desk_revision=placed["desk_revision"],
        ), now=self.now)
        self.assertEqual(done.desk.items, [])
        self.assertTrue(self.store.read_references(*keys).references[0].pin_completed)
        empty = self.store.project_desk(*keys)
        change.update(revision=empty["revision"], desk_revision=empty["desk_revision"])
        for source in (("pin", pin.id), ("reference", ref.id)):
            with self.assertRaises(PortfolioConflictError):
                self.store.place_project_desk(*keys, self.placement(empty, source))
        for items in ([], [ref.id]):
            with self.assertRaises(PortfolioConflictError):
                self.store.update_project_desk(*keys, **{**change, "items": items})
        with self.assertRaises(PortfolioConflictError):
            self.choose(project.id, "start_here", reference_id=ref.id)
        self.store.update_pin("production", pin.id, PortfolioPinPatch(expected_revision=2, status="note"), now=self.now)
        self.assertEqual(self.store.project_desk(*keys), empty)
        again = self.store.update_project_desk(*keys, **change)
        self.assertEqual(again["items"], [ref])
        self.store.delete_pin("production", pin.id, 3)
        missing, = self.store.project_desk(*keys)["items"]
        self.assertEqual(missing.id, ref.id)
        self.assertFalse(missing.available)
        self.assertNotIn(pin.text, missing.title)

    def test_complete_and_undo_guard_all_revisions_and_restore_shared_roles_at_exact_rank(self):
        keys = "production", "beacon"
        pin = self.store.get_pin("production", "beacon-pin")
        ref, = self.store.project_desk(*keys)["items"]
        self.choose("beacon", "waiting", waiting={"reference_id": ref.id, "reason": "Approval"})
        neighbors = [self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text=t), now=self.now)
                     for t in ("Before", "After")]
        for other, before in zip(neighbors, (ref.id, None)):
            desk = self.store.project_desk(*keys)
            self.store.place_project_desk(*keys, self.placement(desk, ("pin", other.id), before_reference_id=before))
        self.choose("beacon", "start_here", reference_id=ref.id)
        original = self.store.project_desk(*keys)
        self.assertEqual(original["items"][1].id, ref.id)
        for action in ("complete", "undo"):
            before = self.store.project_desk(*keys)
            current = self.store.get_pin(keys[0], pin.id)
            revisions = dict(expected_revision=current.revision, revision=before["revision"],
                             desk_revision=before["desk_revision"])
            for field in revisions:
                stale = PinLifecycleRequest(action=action, **{**revisions, field: revisions[field] + 1})
                with self.subTest(action=action, field=field), self.assertRaises(PortfolioConflictError):
                    self.store.change_pin_lifecycle(*keys, pin.id, stale, now=self.now)
                self.assertEqual(self.store.project_desk(*keys), before)
                self.assertEqual(self.store.get_pin(keys[0], pin.id), current)
            result = self.store.change_pin_lifecycle(
                *keys, pin.id, PinLifecycleRequest(action=action, **revisions), now=self.now,
            )
            if action == "complete":
                self.assertEqual(result.pin.status, "done")
                self.assertEqual(result.desk.items, original["items"][::2])
                self.assertIsNone(result.desk.start_here_id)
                self.assertEqual(result.desk.waiting, WaitingChoice(reason="Approval"))
            else:
                self.assertEqual(result.pin.status, pin.status)
                self.assertEqual(result.desk.items, original["items"])
                self.assertEqual(result.desk.start_here_id, ref.id)
                self.assertEqual(result.desk.waiting, original["waiting"])

    def test_undo_rolls_back_placement_roles_and_receipt_on_pin_write_failure(self):
        keys = "production", "beacon"
        ref, = self.store.project_desk(*keys)["items"]
        self.choose("beacon", "start_here", reference_id=ref.id)
        desk = self.store.project_desk(*keys)
        done = self.store.change_pin_lifecycle(*keys, "beacon-pin", PinLifecycleRequest(
            action="complete", expected_revision=1, revision=desk["revision"], desk_revision=desk["desk_revision"],
        ), now=self.now)
        undo = PinLifecycleRequest(action="undo", expected_revision=done.pin.revision,
                                   revision=done.desk.revision, desk_revision=done.desk.desk_revision)
        empty = self.store.project_desk(*keys)
        with closing(sqlite3.connect(self.path)) as conn:
            conn.execute("""CREATE TRIGGER fail_status BEFORE UPDATE OF status ON portfolio_pins
                            BEGIN SELECT RAISE(ABORT, 'pin write failed'); END""")
            with self.assertRaises(sqlite3.IntegrityError):
                self.store.change_pin_lifecycle(*keys, done.pin.id, undo, now=self.now)
            conn.execute("DROP TRIGGER fail_status")
        self.assertEqual(self.store.get_pin(keys[0], done.pin.id), done.pin)
        self.assertEqual(self.store.project_desk(*keys), empty)
        restored = self.store.change_pin_lifecycle(*keys, done.pin.id, undo, now=self.now)
        self.assertEqual(restored.desk.start_here_id, ref.id)

    def test_completed_pin_cannot_replace_placed_reference_or_undo_after_new_choices(self):
        keys = "production", "beacon"
        ref, = self.store.project_desk(*keys)["items"]
        other = self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text="Other"), now=self.now)
        desk = self.store.project_desk(*keys)
        done = self.store.change_pin_lifecycle(*keys, other.id, PinLifecycleRequest(
            action="complete", expected_revision=1, revision=desk["revision"], desk_revision=desk["desk_revision"],
        ), now=self.now)
        with self.assertRaises(PortfolioConflictError):
            self.store.save_reference(*keys, ReferenceWrite(
                expected_revision=done.desk.revision, source=PinSource(kind="pin", pin_id=other.id),
            ), ref.id)
        self.choose("beacon", "start_here", reference_id=ref.id)
        changed = self.store.project_desk(*keys)
        with self.assertRaises(PortfolioConflictError):
            self.store.change_pin_lifecycle(*keys, other.id, PinLifecycleRequest(
                action="undo", expected_revision=done.pin.revision, revision=changed["revision"],
                desk_revision=changed["desk_revision"],
            ), now=self.now)
        self.assertEqual(self.store.get_pin(keys[0], other.id), done.pin)
        self.assertEqual(self.store.project_desk(*keys), changed)

    def test_v12_completed_pin_migration_keeps_reason_and_does_not_reseed_empty_desk(self):
        keys = "production", "beacon"
        ref, = self.store.project_desk(*keys)["items"]
        self.choose("beacon", "waiting", waiting={"reference_id": ref.id, "reason": "Approval"})
        self.choose("beacon", "start_here", reference_id=ref.id)
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE portfolio_pins SET status='done' WHERE id='beacon-pin'")
            conn.execute("DELETE FROM portfolio_desk_items WHERE project_id='atlas'")
            conn.execute("UPDATE schema_versions SET version=12 WHERE domain='portfolio'")
        with closing(PortfolioStore(sqlite3.connect(self.path))) as store:
            desk = store.project_desk(*keys)
            self.assertEqual(desk["items"], [])
            self.assertIsNone(desk["start_here_id"])
            self.assertEqual(desk["waiting"], WaitingChoice(reason="Approval"))
            self.assertEqual(store.get_pin("production", "beacon-pin").status, "done")
            self.assertEqual(store.project_desk("production", "atlas")["items"], [])

    def test_repair_uses_an_off_desk_pin_without_moving_the_assigned_object(self) -> None:
        keys = "production", "atlas"
        original = self.store.project_desk(*keys)["items"][0]
        pin = self.store.create_pin(*keys, PortfolioPinCreate(id=uuid4(), text="Replacement"), now=self.now)
        source = PinSource(kind="pin", pin_id=pin.id)
        self.store.save_reference(*keys, ReferenceWrite(expected_revision=self.home().revision, source=source))
        self.store.change_project_choice(*keys, StartHereAction(
            action="start_here", expected_revision=self.home().revision, reference_id=original.id,
        ))
        self.store.delete_pin("production", original.source.pin_id, 1)
        repaired = self.store.save_reference(*keys, ReferenceWrite(
            expected_revision=self.home().revision, source=source,
        ), original.id)
        desk = self.store.project_desk(*keys)
        self.assertEqual(desk["items"], [repaired])
        self.assertEqual(desk["start_here_id"], original.id)

    def test_exchange_insert_and_undo_preserve_hidden_order_after_restart(self) -> None:
        extra = self.store.enroll("production", PortfolioEnrollment(name="Delta", repository="example/delta")).id
        for project in ("beacon", "atlas", "cedar"):
            self.choose(project, "enter")
        self.choose("cedar", "exchange", target_id="beacon")
        self.assertEqual([p.shortlist_position for p in self.home().projects], [2, 1, 0, None])
        self.choose(extra, "exchange", target_id="cedar")
        self.assertEqual([p.shortlist_position for p in self.home().projects], [2, 1, None, 0])
        self.choose("atlas", "focus", focus="paused")
        self.store.update("production", "beacon", PortfolioProjectPatch(tracked=False))
        self.choose("cedar", "insert", target_id=extra)
        self.assertEqual([p.shortlist_position for p in self.home().projects], [2, 0, 1])
        self.choose("cedar", "undo_insert", target_id=extra)
        self.assertEqual([p.shortlist_position for p in self.home().projects], [1, None, 0])
        self.choose(extra, "leave")
        self.choose(extra, "restore", position=0)
        self.choose("atlas", "focus", focus="active")
        self.store.update("production", "beacon", PortfolioProjectPatch(tracked=True))
        self.store.close()
        with closing(PortfolioStore(sqlite3.connect(self.path))) as reopened:
            home = reopened.read_home("production", "production")
            self.assertEqual([(p.id, p.shortlist_position) for p in home.projects],
                             [("beacon", 2), ("atlas", 1), ("cedar", None), (extra, 0)])
            self.assertEqual(home.projects[1].focus, "active")

    def test_insert_uses_saved_target_slot_and_leaves_earlier_slots_untouched(self) -> None:
        self.choose("atlas", "restore", position=4)
        self.choose("beacon", "enter")
        self.choose("cedar", "insert", target_id="beacon")
        self.assertEqual([p.shortlist_position for p in self.home().projects], [6, 4, 5])

    def test_undo_insert_restores_the_last_available_slot(self) -> None:
        last = (1 << 53) - 1
        self.choose("atlas", "restore", position=last - 1)
        self.choose("beacon", "insert", target_id="atlas")
        self.choose("beacon", "undo_insert", target_id="atlas")
        self.choose("cedar", "enter")
        self.assertEqual([p.shortlist_position for p in self.home().projects], [None, last - 1, last])

    def test_invalid_placements_leave_revision_and_saved_positions_intact(self) -> None:
        self.choose("beacon", "enter")
        self.choose("atlas", "enter")
        self.choose("atlas", "focus", focus="paused")
        before = self.home()
        for project, action, fields in [
            ("beacon", "exchange", {"target_id": "beacon"}),
            ("cedar", "exchange", {"target_id": "atlas"}),
            ("atlas", "exchange", {"target_id": "beacon"}),
            ("beacon", "exchange", {"target_id": "cedar"}),
            ("cedar", "restore", {"position": 1}),
            ("beacon", "restore", {"position": 2}),
        ]:
            with self.subTest(project=project, action=action, fields=fields), self.assertRaises(PortfolioConflictError):
                self.choose(project, action, **fields)
        self.assertEqual(self.home(), before)
        self.choose("atlas", "focus", focus="active")
        with self.assertRaises(PortfolioConflictError):
            self.choose("atlas", "insert", target_id="beacon")
        self.store.update("production", "atlas", PortfolioProjectPatch(tracked=False))
        with self.assertRaises(PortfolioConflictError):
            self.choose("cedar", "insert", target_id="atlas")
        with self.assertRaises(PortfolioConflictError):
            self.choose("cedar", "restore", position=1)

    def test_only_one_concurrent_exchange_commits(self) -> None:
        revision = self.choose("beacon", "enter")
        start = Barrier(2, timeout=10)

        def exchange(project):
            with closing(PortfolioStore(sqlite3.connect(self.path))) as client:
                change = PlacementAction(action="exchange", expected_revision=revision, target_id="beacon")
                start.wait()
                try:
                    client.change_project_choice("production", project, change)
                except PortfolioConflictError:
                    return None
                return project

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(exchange, ["atlas", "cedar"]))
        self.assertEqual(results.count(None), 1)
        home = self.home()
        self.assertEqual(home.revision, revision + 1)
        self.assertEqual([p.id for p in home.projects if p.shortlist_position is not None],
                         [winner for winner in results if winner])

    def test_shortlist_conflict_and_restore_keeps_saved_choices_and_legacy_order(self) -> None:
        original = self.home()
        self.assertEqual([p.id for p in original.projects], ["beacon", "atlas", "cedar"])
        self.assertTrue(all(p.shortlist_position is None for p in original.projects))

        for id in ("beacon", "atlas"):
            self.store.change_project_choice("production", id, ShortlistAction(action="enter", expected_revision=self.home().revision))
        before_move = self.home()
        with closing(PortfolioStore(sqlite3.connect(self.path))) as other_client:
            self.store.change_project_choice("production", "atlas", ShortlistAction(action="move_up", expected_revision=before_move.revision))
            with self.assertRaises(PortfolioConflictError):
                other_client.change_project_choice(
                    "production", "beacon", ShortlistAction(action="move_down", expected_revision=before_move.revision),
                )
        self.assertEqual([p.shortlist_position for p in self.home().projects], [1, 0, None])

        locator = "t3-thread://v2/fixture-environment/thread%3Aatlas-1"
        ref = self.store.save_reference("production", "atlas", ReferenceWrite(
            expected_revision=self.home().revision, source=LinkSource(kind="link", locator=locator),
        ))
        self.assertEqual(ref.source.locator, locator)
        self.assertIsNone(ref.url)
        self.store.change_project_choice("production", "atlas", WaitingAction(
            action="waiting", expected_revision=self.home().revision,
            waiting=WaitingChoice(reference_id=ref.id, reason="Review pending"),
        ))
        self.store.change_project_choice("production", "atlas", FocusAction(
            action="focus", expected_revision=self.home().revision, focus="paused",
        ))
        before_untrack = self.home()
        self.store.update("production", "atlas", PortfolioProjectPatch(tracked=False))
        self.assertEqual([p.id for p in self.home().projects], ["beacon", "cedar"])
        with self.assertRaises(PortfolioConflictError):
            self.store.change_project_choice(
                "production", "beacon", ShortlistAction(action="leave", expected_revision=before_untrack.revision),
            )
        self.store.update("production", "atlas", PortfolioProjectPatch(tracked=True))
        with closing(PortfolioStore(sqlite3.connect(self.path))) as reopened:
            restored = reopened.read_home("production", "production").projects[1]
            self.assertEqual((restored.id, restored.focus, restored.shortlist_position), ("atlas", "paused", 0))
            self.assertEqual(restored.waiting_reference, ref)
            self.assertEqual(restored.waiting.reason, "Review pending")
            self.assertEqual(restored.next_up.id, "atlas-pin")
            self.assertEqual(reopened.read_home("sandbox", "sandbox").projects, [])
            self.assertEqual([p.id for p in reopened.read("production", mode="production", now=self.now).projects],
                             ["beacon", "atlas", "cedar"])

    def test_reference_ownership_missing_target_repair_and_remove(self) -> None:
        issue = GitHubSource(kind="github", item_id="beacon-issue")
        with self.assertRaises(PortfolioReferenceNotFoundError):
            self.store.save_reference("production", "atlas", ReferenceWrite(expected_revision=self.home().revision, source=issue))
        source = PinSource(kind="pin", pin_id="beacon-pin")
        pin_ref = self.store.save_reference("production", "beacon", ReferenceWrite(expected_revision=self.home().revision, source=source))
        self.assertEqual((pin_ref.title, pin_ref.source), ("Waiting for approval", source))
        issue_ref = self.store.save_reference("production", "beacon", ReferenceWrite(expected_revision=self.home().revision, source=issue))
        self.assertEqual(issue_ref.url, "https://github.com/example/beacon/issues/11")
        with self.assertRaises(PortfolioReferenceNotFoundError):
            self.store.change_project_choice("production", "atlas", StartHereAction(
                action="start_here", expected_revision=self.home().revision, reference_id=issue_ref.id,
            ))
        self.store.change_project_choice("production", "beacon", StartHereAction(
            action="start_here", expected_revision=self.home().revision, reference_id=issue_ref.id,
        ))
        self.store.change_project_choice("production", "beacon", StartHereAction(
            action="start_here", expected_revision=self.home().revision, reference_id=pin_ref.id,
        ))
        self.assertIsNone(self.home().projects[0].next_up)
        self.store.delete_pin("production", source.pin_id, 1)
        missing = self.home().projects[0].start_here
        self.assertEqual((missing.id, missing.source, missing.available), (pin_ref.id, source, False))
        self.assertNotIn(pin_ref.title, missing.title)
        references = self.store.read_references("production", "beacon").references
        self.assertEqual(next(ref for ref in references if ref.id == missing.id), missing)
        self.assertIn(missing, self.store.project_desk("production", "beacon")["items"])
        repaired = self.store.save_reference("production", "beacon", ReferenceWrite(
            expected_revision=self.home().revision, source=issue, title=missing.title,
        ), missing.id)
        self.assertEqual(self.home().projects[0].start_here, repaired)
        self.store.change_project_choice("production", "beacon", WaitingAction(
            action="waiting", expected_revision=self.home().revision,
            waiting=WaitingChoice(reference_id=repaired.id, reason="Keep the reason"),
        ))
        self.store.delete_reference("production", "beacon", repaired.id, self.home().revision)
        beacon = self.home().projects[0]
        self.assertIsNone(beacon.start_here)
        self.assertEqual(beacon.waiting, WaitingChoice(reason="Keep the reason"))
        self.assertEqual(self.store.read_references("production", "beacon").references, [issue_ref])
        self.assertEqual(self.store.list_open_work("production", "beacon", "issue", cursor=None, limit=25).items[0].id, issue.item_id)
        with closing(sqlite3.connect(self.path)) as connection:
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_link_validation_and_default_title_keep_private_url_parts_out_of_label(self) -> None:
        for invalid in ("javascript://alert", "file:///test", "vscode://file/C:/local/plan.md", "https://secret@host.test",
                        "https://host.test\\bad", "https:///bad.test", "https://host.test/a\nb"):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                LinkSource(kind="link", locator=invalid)
        link = self.store.save_reference("production", "atlas", ReferenceWrite(
            expected_revision=self.home().revision,
            source=LinkSource(kind="link", locator="https://example.test/private?token=synthetic#plan"),
        ))
        self.assertEqual(link.title, "example.test")
        self.assertEqual(link.url, "https://example.test/private?token=synthetic#plan")

    def test_attachment_revision_retry_and_relink_keep_original_id_and_choices(self) -> None:
        project = "beacon"
        scope = "production"
        original = self.store.read_references(scope, project).references
        source = LocalFileSource(kind="local_file", binding_id=str(uuid4()), filename="Plan résumé.md")
        write = ReferenceWrite(expected_revision=self.home().revision, source=source)
        saved = self.store.save_reference(scope, project, write)
        with self.assertRaises(PortfolioConflictError):
            self.store.save_reference(scope, project, write)
        with self.assertRaises(PortfolioReferenceNotFoundError):
            self.store.attachment_context(scope, "atlas", saved.id)
        revision = self.home().revision
        self.assertEqual(self.store.save_reference(scope, project, write.model_copy(update={"expected_revision": revision})), saved)
        self.assertEqual(self.home().revision, revision)
        for action in (StartHereAction(action="start_here", expected_revision=revision, reference_id=saved.id),
                       WaitingAction(action="waiting", expected_revision=revision + 1,
                                     waiting=WaitingChoice(reference_id=saved.id))):
            self.store.change_project_choice(scope, project, action)
        from core.host.documents import DocumentBridge
        retired = []
        self.store.document_bridge = DocumentBridge(str(uuid4()), None, lambda p, b: retired.append((p, b)))
        replacement = LocalFileSource(kind="local_file", binding_id=str(uuid4()), filename="Moved plan.txt")
        saved_again = self.store.save_reference(scope, project, ReferenceWrite(
            expected_revision=self.home().revision, source=replacement,
        ), saved.id)
        beacon = self.home().projects[0]
        self.assertEqual((saved_again.id, saved_again.title), (saved.id, saved.title))
        self.assertEqual(beacon.start_here, saved_again)
        self.assertEqual(beacon.waiting_reference, saved_again)
        self.assertEqual(self.store.attachment_context(scope, project, saved.id).source, replacement)
        self.assertCountEqual(self.store.read_references(scope, project).references, [*original, saved_again])
        self.assertEqual(retired, [(project, source.binding_id)])
        self.store.delete_reference(scope, project, saved.id, self.home().revision)
        self.assertEqual(retired[-1], (project, replacement.binding_id))

    def test_attachment_migration_preserves_populated_v9_choices_and_references(self) -> None:
        path = self.path.with_name("version-nine.db")
        tables = ("portfolio_references", "portfolio_project_choices", "portfolio_home_revisions")
        with closing(sqlite3.connect(path)) as conn, conn:
            seed_version_eight_projects(conn, self.now)
            add_version_nine_project_choices(conn)
            self.assertEqual(PortfolioStore.validate_schema(conn), 9)
            before = [conn.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall() for table in tables]
        with closing(PortfolioStore(sqlite3.connect(path))) as store:
            home = store.read_home("production", "production")
            beacon = home.projects[0]
            self.assertEqual((home.revision, beacon.shortlist_position), (12, 0))
            self.assertEqual((beacon.start_here.id, beacon.waiting_reference.id), ("saved-plan", "saved-review"))
        with closing(sqlite3.connect(path)) as conn:
            self.assertEqual(PortfolioStore.validate_schema(conn), 13)
            after = [conn.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall() for table in tables]
            self.assertEqual(after[1:], before[1:])
            self.assertEqual(after[0][:len(before[0])], before[0])
            self.assertCountEqual([row[4:] for row in after[0][len(before[0]):]],
                                  [("pin", "beacon-pin"), ("pin", "atlas-pin")])
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
