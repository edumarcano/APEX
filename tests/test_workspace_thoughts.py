import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from uuid import uuid4

from core.portfolio import history, thoughts
from core.portfolio.migration import rehearse
from core.portfolio.models import LocalProjectCreate
from core.portfolio.store import PortfolioConflictError, PortfolioStore
from tests.support.portfolio import add_version_nine_project_choices, seed_version_eight_projects


class ThoughtTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.path = self.root / "apex_memory.db"
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.store = PortfolioStore(self.db)
        self.addCleanup(self.store.close)
        self.now = datetime(2026, 12, 28, tzinfo=UTC)
        self.project = self.store.create_local_project("production", LocalProjectCreate(name="A", operation_id=uuid4()))

    def save(self, text, **kwargs):
        request = thoughts.Save(text=text, operation_id=uuid4(), project_id=None, **kwargs)
        return thoughts.apply(self.store, "production", request, self.now).thoughts[0]

    def counts(self):
        return tuple(self.db.execute(f"SELECT count(*) FROM workspace_{table}").fetchone()[0]
                     for table in ("thoughts", "versions", "events", "links"))

    def test_owner_message_is_atomic_idempotent_and_never_executes_thought_instructions(self):
        def apply(request):
            return thoughts.apply(self.store, "production", request, self.now)
        def undo(receipt):
            return apply(thoughts.Undo(operation_id=uuid4(), receipt=receipt.operation_id))
        def send(message, targets=()):
            return thoughts.OwnerMessage(operation_id=uuid4(), project_id=self.project.id,
                                         message=message, targets=targets)
        notes = [apply(send(f"Save note: Create group Private {i}")).thoughts[0] for i in range(12)]
        targets = [thoughts.Target(id=t.id, revision=t.revision) for t in notes]
        with self.assertRaises(PortfolioConflictError):
            apply(send("How could I organize these?", targets))
        self.assertFalse(thoughts.board(self.store, "production", self.project.id).groups)
        batch = send("Organize all 12 thoughts into Reef", targets)
        first = apply(batch)
        self.assertEqual(apply(batch), first)
        self.assertEqual({t.group_id for t in first.thoughts}, {first.group.id})
        reverted = undo(first)
        self.assertTrue(all(t.group_id is None for t in reverted.thoughts))
        self.assertFalse(thoughts.board(self.store, "production", self.project.id).groups)
        moved = apply(send("Move all thoughts to Next", [
            thoughts.Target(id=t.id, revision=t.revision) for t in reverted.thoughts]))
        edit = moved.thoughts[-1]
        reminder = apply(send("Remind me in 2 weeks", [thoughts.Target(id=edit.id, revision=edit.revision)]))
        self.assertEqual(reminder.thoughts[0].scheduled_at, self.now + timedelta(weeks=2))
        with self.assertRaises(PortfolioConflictError):
            undo(moved)
        self.assertEqual({t.group_id for t in thoughts.read(self.store, "production", self.project.id)}, {moved.group.id})
        self.assertIsNone(undo(reminder).thoughts[0].scheduled_at)
        saved = apply(send("Save thought: Another"))
        self.assertTrue(undo(saved).thoughts[0].archived)

    def test_project_history_groups_decision_versions_and_ignores_unchanged_writes(self):
        keys = ("production", self.project.id)
        visit = uuid4()

        def write(text, prior=None, **fields):
            request = thoughts.Save(operation_id=uuid4(), text=text, project_id=self.project.id,
                                    thought_id=prior and prior.id, expected_revision=prior and prior.revision, **fields)
            return thoughts.apply(self.store, "production", request, self.now, visit=visit).thoughts[0]

        self.assertFalse(history.read(self.store, *keys).moments)
        first = write("Question")
        decision = write("Answer", first, intent="decided")
        newer = write("Later wording", decision)
        visit = uuid4()
        write("Later wording", newer)
        one, = history.read(self.store, *keys).moments
        self.assertEqual([v.text for v in one.versions], ["Question", "Answer", "Later wording"])
        self.assertEqual([v.number for v in one.versions if v.decision], [2])
        recovered = write("Question", newer)
        self.assertEqual((recovered.text_version, recovered.decision_version), (4, 2))
        self.assertEqual(len(history.read(self.store, *keys).moments), 2)

    def test_history_reference_change_is_atomic_and_removed_material_is_not_replayed(self):
        from core.portfolio.project_choices import ReferenceWrite

        keys = "production", self.project.id
        visit = uuid4()
        change = ReferenceWrite(expected_revision=self.store.read_references(*keys).revision,
                                source={"kind": "link", "locator": "https://example.org/private"}, title="Private")
        ref = self.store.save_reference(*keys, change, visit=visit)
        with self.assertRaises(PortfolioConflictError):
            self.store.save_reference(*keys, change, visit=visit)
        moment, = history.read(self.store, *keys).moments
        self.assertEqual((moment.title, moment.visit), ("Private", str(visit)))
        self.store.delete_reference(*keys, ref.id, self.store.read_references(*keys).revision, visit=visit)
        self.assertNotIn("Private", history.read(self.store, *keys).model_dump_json())
        self.assertIsNone(self.store.project_logo(*keys))

    def test_changed_text_only_gets_a_version_and_competing_save_loses(self):
        first = self.save("first")
        self.save("first", thought_id=first.id, expected_revision=1)
        self.assertEqual(self.counts(), (1, 1, 1, 0))
        decision = self.save("first", thought_id=first.id, expected_revision=1, intent="decided")
        self.assertEqual(self.counts(), (1, 1, 2, 0))
        barrier = Barrier(2)

        def edit(text):
            with closing(PortfolioStore(sqlite3.connect(self.path))) as store:
                request = thoughts.Save(text=text, thought_id=first.id, operation_id=uuid4(),
                                        expected_revision=decision.revision, project_id=None)
                barrier.wait(timeout=10)
                try:
                    return thoughts.apply(store, "production", request, self.now).thoughts[0]
                except PortfolioConflictError:
                    return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(edit, ["left", "right"]))
        self.assertEqual(outcomes.count(None), 1)
        saved = next(item for item in outcomes if item)
        self.assertEqual(saved.intent, "decided")
        self.assertEqual(self.counts(), (1, 2, 3, 0))
        self.assertEqual([r[0] for r in self.db.execute("SELECT text FROM workspace_versions ORDER BY version")],
                         ["first", saved.text])

    def test_failed_event_rolls_back_text_links_and_receipt(self):
        target = self.save("target")
        request = thoughts.Save(text="linked", operation_id=uuid4(), project_id=None,
                                links=[thoughts.Link(kind="thought", target=target.id)])
        self.db.execute("""CREATE TRIGGER fail BEFORE INSERT ON workspace_events
                           BEGIN SELECT RAISE(ABORT,'event failed'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            thoughts.apply(self.store, "production", request, self.now)
        self.assertEqual(self.counts(), (1, 1, 1, 0))
        self.db.execute("DROP TRIGGER fail")
        thoughts.apply(self.store, "production", request, self.now)
        self.assertEqual(self.counts(), (2, 2, 2, 1))

    def test_batch_rollback_retry_and_stale_undo(self):
        first = self.save("one", scheduled_at=self.now + timedelta(days=2))
        second = self.save("two")
        move = thoughts.File(operation_id=uuid4(), project_id=self.project.id,
                             thoughts=[thoughts.Target(id=t.id, revision=1) for t in (first, second)])
        bad = move.model_copy(update={"thoughts": (move.thoughts[0], thoughts.Target(id=second.id, revision=2))})
        with self.assertRaises(PortfolioConflictError):
            thoughts.apply(self.store, "production", bad, self.now)
        self.assertEqual(len(thoughts.read(self.store, "production", None)), 2)
        filed = thoughts.apply(self.store, "production", move, self.now)
        self.assertEqual(filed, thoughts.apply(self.store, "production", move, self.now))
        self.assertEqual(filed.thoughts[0], first.model_copy(update={"project_id": self.project.id, "revision": 2}))
        self.assertEqual(self.counts(), (2, 2, 4, 0))
        edit = thoughts.Save(operation_id=uuid4(), project_id=self.project.id, thought_id=second.id,
                             expected_revision=2, text="updated")
        thoughts.apply(self.store, "production", edit, self.now)
        with self.assertRaises(PortfolioConflictError):
            thoughts.apply(self.store, "production", thoughts.Undo(operation_id=uuid4(), receipt=move.operation_id), self.now)
        self.assertEqual(thoughts.read(self.store, "production", None), [])
        self.assertEqual(self.counts(), (2, 3, 5, 0))

    def test_drafts_recover_independently_and_late_writes_cannot_revive_them(self):
        first = thoughts.Draft(id=uuid4(), revision=2, text="older", context="home", origin=None,
                               project_id=None, scheduled_at=self.now)
        second = thoughts.Draft(id=uuid4(), revision=1, text="other", context="home", origin=None,
                                project_id=self.project.id, group_id="gone")
        for draft in (first, second):
            thoughts.preserve(self.store, "production", draft)
        with self.assertRaises(PortfolioConflictError):
            thoughts.preserve(self.store, "production", first.model_copy(update={"revision": 1}))
        self.assertEqual(self.counts(), (0, 0, 0, 0))
        self.store.close()
        with closing(PortfolioStore(sqlite3.connect(self.path))) as store:
            self.assertEqual(thoughts.drafts(store, "sandbox"), [])
            self.assertEqual(thoughts.drafts(store, "production"), [second, first])
            for draft in (first, second):
                key = thoughts.DraftKey(id=draft.id, revision=draft.revision)
                save = thoughts.Save(operation_id=uuid4(), text=draft.text, project_id=draft.project_id,
                                     scheduled_at=draft.scheduled_at, draft=key)
                if draft == first:
                    result = thoughts.apply(store, "production", save, self.now)
                    self.assertEqual(result, thoughts.apply(store, "production", save, self.now))
                else:
                    with self.assertRaises(PortfolioConflictError):
                        thoughts.apply(store, "production", save, self.now)
                    self.assertEqual(thoughts.drafts(store, "production"), [second])
                    thoughts.discard(store, "production", key)
                with self.assertRaises(PortfolioConflictError):
                    thoughts.preserve(store, "production", draft.model_copy(update={"revision": 8}))
            self.assertEqual(thoughts.drafts(store, "production"), [])
            self.assertEqual([t.text for t in thoughts.read(store, "production", None)], ["older"])

    def test_edit_follows_filing_late_write_and_undo_without_hiding_a_conflict(self):
        note = self.save("original")
        draft = thoughts.Draft(id=uuid4(), revision=1, context="edit", origin=None, project_id=None,
                               thought_id=note.id, expected_revision=1, text="in progress")
        thoughts.preserve(self.store, "production", draft)
        changed = self.save("new text", thought_id=note.id, expected_revision=1)
        stale = draft.model_copy(update={"id": uuid4(), "expected_revision": changed.revision})
        thoughts.preserve(self.store, "production", stale)
        move = thoughts.File(operation_id=uuid4(), project_id=self.project.id,
                             thoughts=[thoughts.Target(id=note.id, revision=2)])
        thoughts.apply(self.store, "production", move, self.now)
        with closing(PortfolioStore(sqlite3.connect(self.path))) as reopened:
            edits = {d.id: d for d in thoughts.drafts(reopened, "production")}
            self.assertEqual(edits[draft.id].origin, self.project.id)
            self.assertEqual(edits[draft.id].expected_revision, 1)
            self.assertEqual(edits[stale.id].expected_revision, 3)
            late = stale.model_copy(update={"text": "last keystroke", "revision": 2})
            key = thoughts.preserve(reopened, "production", late)
            thoughts.apply(reopened, "production", thoughts.Undo(operation_id=uuid4(), receipt=move.operation_id), self.now)
            restored = {d.id: d for d in thoughts.drafts(reopened, "production")}
            self.assertEqual(restored[stale.id], late.model_copy(update={"expected_revision": 4}))
            self.assertEqual(restored[draft.id], draft)
        self.assertEqual(self.save(late.text, draft=key, thought_id=note.id, expected_revision=4).text, late.text)

    def test_stale_edit_keeps_recovery_copy_beside_changed_original(self):
        saved = self.save("start")
        draft = thoughts.Draft(id=uuid4(), revision=1, text="unfinished", context="edit", origin=None,
                               project_id=None, thought_id=saved.id, expected_revision=1)
        key = thoughts.preserve(self.store, "production", draft)
        latest = self.save("other edit", thought_id=saved.id, expected_revision=1)
        with self.assertRaises(PortfolioConflictError):
            self.save(draft.text, draft=key, thought_id=saved.id, expected_revision=1)
        self.assertEqual(thoughts.read(self.store, "production", None), [latest])
        self.assertEqual(thoughts.drafts(self.store, "production"), [draft])


    def test_repeated_rehearsal_preserves_generated_pin_aliases_and_placement_relationships(self):
        legacy = self.root / "legacy"
        legacy.mkdir()
        with closing(sqlite3.connect(legacy / "apex_memory.db")) as source:
            seed_version_eight_projects(source, self.now)
            source.commit()

        def placements():
            with rehearse(legacy, focus={"production": "beacon"}) as preview:
                return {tuple(row) for row in preview.scratch.execute(
                    """SELECT project_id,thought_id,reference_id,position FROM workspace_pin_aliases
                       JOIN portfolio_desk_items USING(partition,project_id,reference_id)"""
                )}

        original = placements()
        self.assertIn("beacon-pin", {row[1] for row in original})
        self.assertEqual(placements(), original)

    def test_legacy_pin_aliases_and_waiting_do_not_duplicate_thoughts(self):
        self.store.close()
        with closing(sqlite3.connect(":memory:")) as source, closing(sqlite3.connect(self.path)) as dest:
            seed_version_eight_projects(source, self.now)
            add_version_nine_project_choices(source)
            source.execute("UPDATE portfolio_pins SET status='done' WHERE id='atlas-pin'")
            source.executemany(
                "INSERT INTO portfolio_references VALUES ('production','beacon',?,'Alias','pin','beacon-pin')",
                [("start",), ("wait",)],
            )
            source.execute("""UPDATE portfolio_project_choices SET start_here_id='start',waiting_reference_id='wait'
                              WHERE project_id='beacon'""")
            source.commit()
            source.backup(dest)
        with rehearse(self.root) as preview:
            db = preview.scratch
            self.assertEqual(db.execute("SELECT count(*) FROM workspace_thoughts").fetchone()[0], 3)
            self.assertEqual(db.execute("SELECT archived FROM workspace_thoughts WHERE id='atlas-pin'").fetchone()[0], 1)
            self.assertEqual({tuple(r) for r in db.execute("SELECT reference_id,thought_id FROM workspace_pin_aliases")},
                             {("start","beacon-pin"), ("wait","beacon-pin")})
            self.assertEqual({tuple(r) for r in db.execute("SELECT kind,target FROM workspace_links")},
                             {("item","beacon-issue"), ("thought","beacon-pin")})
            self.assertEqual(db.execute("SELECT count(*) FROM workspace_events").fetchone()[0], 0)

    def run_change(self, command):
        return thoughts.apply(self.store, "production", command, self.now)

    def organize(self, action, *items, **kwargs):
        return self.run_change(thoughts.Organize(
            action=action, operation_id=uuid4(), project_id=self.project.id,
            thoughts=[thoughts.Target(id=t.id, revision=t.revision) for t in items], **kwargs))

    def undo(self, receipt):
        return self.run_change(thoughts.Undo(operation_id=uuid4(), receipt=receipt.operation_id))

    def write_project(self, text, **kwargs):
        return self.run_change(thoughts.Save(operation_id=uuid4(), project_id=self.project.id,
                                             text=text, **kwargs)).thoughts[0]

    def board(self):
        return thoughts.board(self.store, "production", self.project.id)

    def test_completion_preserves_writing_and_undo_restores_bookmark_and_reminder(self):
        def home():
            return self.store.workspace_projects("production", self.now)[1][0]

        group = self.organize("group", name="Design").group
        source = self.write_project("Earlier")
        note = self.write_project("Review", scheduled_at=self.now, group_id=group.id, intent="decided",
                                  links=[thoughts.Link(kind="thought", target=source.id)])
        self.now += timedelta(hours=1)
        self.write_project("Latest\nDetails", thought_id=source.id, expected_revision=source.revision)
        marked, = self.organize("bookmark", note).thoughts
        self.assertEqual(home().bookmark, "Review")
        command = thoughts.Organize(operation_id=uuid4(), project_id=self.project.id, action="complete",
                                    thoughts=[dict(id=marked.id, revision=marked.revision)])
        receipt = self.run_change(command)
        self.assertEqual(self.run_change(command), receipt)
        done, = receipt.thoughts
        self.assertEqual(done, marked.model_copy(update=dict(completed=True, bookmarked=False, scheduled_at=None,
                                                             revision=marked.revision + 1)))
        self.assertEqual((home().bookmark, home().activity.saved, home().activity.active), ("Latest", 2, 1))
        self.assertFalse(thoughts.scheduled(self.store, "production"))
        with self.assertRaises(PortfolioConflictError):
            self.organize("bookmark", done)
        with self.assertRaises(PortfolioConflictError):
            self.run_change(thoughts.OwnerMessage(operation_id=uuid4(), project_id=self.project.id,
                message="Remind me in 2 hours", targets=[dict(id=done.id, revision=done.revision)]))
        restored, = self.undo(receipt).thoughts
        self.assertEqual(restored, marked.model_copy(update=dict(revision=done.revision + 1)))
        self.assertEqual(thoughts.scheduled(self.store, "production"), [restored])
        again = self.organize("complete", restored)
        reopened, = self.organize("reopen", *again.thoughts).thoughts
        self.assertFalse(reopened.completed or reopened.scheduled_at or reopened.bookmarked)
        with self.assertRaises(PortfolioConflictError):
            self.undo(again)
        actions = {action for m in history.read(self.store, "production", self.project.id).moments for action in m.actions}
        self.assertTrue({"Completed", "Reopened"} <= actions)
        self.assertEqual(home().bookmark, "Latest")

    def test_new_bookmark_rolls_back_entire_completion_undo(self):
        one = self.write_project("First", scheduled_at=self.now)
        two = self.write_project("Second")
        replacement = self.write_project("Continue here")
        marked, = self.organize("bookmark", one).thoughts
        completed = self.organize("complete", marked, two)
        current, = self.organize("bookmark", replacement).thoughts
        with self.assertRaises(PortfolioConflictError):
            self.undo(completed)
        self.assertEqual(set(self.board().thoughts), {*completed.thoughts, current})
        self.assertFalse(thoughts.scheduled(self.store, "production"))

    def test_completion_clears_next_visit_and_blocks_stale_draft_reminders(self):
        note = self.write_project("Later", next_visit_after=uuid4())
        draft = thoughts.Draft(id=uuid4(), context="edit", origin=self.project.id, project_id=self.project.id,
            revision=1, thought_id=note.id, expected_revision=note.revision, text="Pending",
            next_visit_after=note.next_visit_after, base_text_version=note.text_version)
        key = thoughts.preserve(self.store, "production", draft)
        done, = self.organize("complete", note).thoughts
        self.assertIsNone(done.next_visit_after)
        with self.assertRaises(PortfolioConflictError):
            self.write_project(draft.text, thought_id=note.id, expected_revision=note.revision, draft=key,
                               next_visit_after=draft.next_visit_after)
        self.assertEqual(thoughts.drafts(self.store, "production"), [draft])
        for reminder in (dict(scheduled_at=self.now), dict(next_visit_after=uuid4())):
            with self.assertRaises(PortfolioConflictError):
                self.write_project(draft.text, thought_id=note.id, expected_revision=done.revision, **reminder)
        changed = self.write_project(draft.text, thought_id=note.id, expected_revision=done.revision)
        self.assertTrue(changed.completed)
        self.assertIsNone(self.store.workspace_projects("production")[1][0].bookmark)

    def test_general_archive_filing_restart_and_undo_preserve_completion_and_edit(self):
        def change(action, t):
            return self.run_change(thoughts.Organize(action=action, operation_id=uuid4(), project_id=None,
                                   thoughts=[dict(id=t.id, revision=t.revision)]))

        def file(t):
            return self.run_change(thoughts.File(operation_id=uuid4(), project_id=self.project.id,
                                   thoughts=[dict(id=t.id, revision=t.revision)]))

        note = self.save("Renew", scheduled_at=self.now)
        with self.assertRaises(ValueError):
            change("bookmark", note)
        with self.assertRaises(PortfolioConflictError):
            self.organize("complete", note)
        done, = change("complete", note).thoughts
        self.assertFalse(thoughts.read(self.store, "production", None))
        self.assertFalse(thoughts.scheduled(self.store, "production"))
        archived, = change("archive", done).thoughts
        self.assertEqual(thoughts.read(self.store, "production", None, include_archived=True), [archived])
        with self.assertRaises(PortfolioConflictError):
            file(archived)
        restored, = change("restore", archived).thoughts
        self.assertTrue(restored.completed)
        draft = thoughts.Draft(id=uuid4(), revision=1, text="Rename", context="edit", origin=None, project_id=None,
            thought_id=note.id, expected_revision=restored.revision, base_text_version=restored.text_version)
        thoughts.preserve(self.store, "production", draft)
        filed = file(restored)
        self.store.close()
        with closing(PortfolioStore(sqlite3.connect(self.path))) as store:
            item, = thoughts.board(store, "production", self.project.id).thoughts
            self.assertEqual(item, restored.model_copy(update=dict(project_id=self.project.id, revision=restored.revision + 1)))
            pending, = thoughts.drafts(store, "production")
            self.assertEqual((pending.project_id, pending.expected_revision), (item.project_id, item.revision))
            back, = thoughts.apply(store, "production", thoughts.Undo(
                operation_id=uuid4(), receipt=filed.operation_id), self.now).thoughts
            self.assertEqual(back, restored.model_copy(update=dict(revision=item.revision + 1)))
            self.assertEqual(thoughts.drafts(store, "production"), [draft.model_copy(update=dict(expected_revision=back.revision))])
            reopened = thoughts.apply(store, "production", thoughts.Organize(project_id=None, operation_id=uuid4(),
                action="reopen", thoughts=[dict(id=back.id, revision=back.revision)]), self.now)
            self.assertEqual(thoughts.read(store, "production", None), reopened.thoughts)
            self.assertIsNone(reopened.thoughts[0].scheduled_at)
            undone = thoughts.apply(store, "production", thoughts.Undo(
                operation_id=uuid4(), receipt=reopened.operation_id), self.now)
            self.assertTrue(undone.thoughts[0].completed)

    def test_bookmark_swap_guard_archive_and_restore(self):
        one = self.write_project("one", scheduled_at=self.now)
        two = self.write_project("two")
        one, = self.organize("bookmark", one).thoughts
        with self.assertRaises(PortfolioConflictError):
            self.organize("bookmark", two)
        swapped = self.organize("bookmark", two, one)
        self.assertEqual([t.id for t in self.board().thoughts if t.bookmarked], [two.id])
        self.undo(swapped)
        archived = self.organize("archive", *self.board().thoughts)
        self.assertFalse(any(t.bookmarked or t.scheduled_at for t in archived.thoughts))
        self.undo(archived)
        marked, = [t for t in self.board().thoughts if t.bookmarked]
        self.assertEqual(marked.scheduled_at, self.now)
        archived = self.organize("archive", marked)
        self.organize("bookmark", next(t for t in self.board().thoughts if not t.archived))
        with self.assertRaises(PortfolioConflictError):
            self.undo(archived)
        restored, = self.organize("restore", *archived.thoughts).thoughts
        self.assertFalse(restored.bookmarked or restored.scheduled_at or restored.archived)

    def test_group_preview_guards_archived_members_and_recovery_destination(self):
        group = self.organize("group", name="Ideas").group
        one = self.write_project("one", group_id=group.id)
        two = self.write_project("two")
        moved = self.organize("move", two, group_id=group.id)
        archived, = self.organize("archive", *moved.thoughts).thoughts
        with self.assertRaises(PortfolioConflictError):
            self.organize("remove", one, group_id=group.id)
        removed = self.organize("remove", one, archived, group_id=group.id)
        self.assertFalse(self.board().groups)
        with self.assertRaises(PortfolioConflictError):
            self.write_project("orphan", group_id=group.id)
        self.undo(removed)
        self.assertTrue(all(t.group_id == group.id for t in self.board().thoughts))
        removed = self.organize("remove", *self.board().thoughts, group_id=group.id)
        restored, = self.organize("restore", next(t for t in removed.thoughts if t.archived)).thoughts
        self.assertIsNone(restored.group_id)
        with self.assertRaises(PortfolioConflictError):
            self.undo(removed)
        self.assertFalse(self.board().groups)

    def test_develop_preserves_originals_and_decision_revision(self):
        source = self.write_project("source")
        other = self.write_project("other", group_id=self.organize("group", name="Design").group.id)
        links = [thoughts.Link(kind="thought", target=t.id) for t in (source, other)]
        idea = self.write_project("decision", links=links, intent="decided")
        self.now += timedelta(days=14)
        latest = self.write_project("update", thought_id=idea.id, expected_revision=1)
        self.assertEqual((latest.decision_version, latest.text_version), (1, 2))
        changed = self.write_project("update", thought_id=idea.id, expected_revision=2, intent="thinking")
        self.assertIsNone(changed.decision_version)
        self.assertEqual(set(changed.links), set(links))
        self.assertEqual(set(self.board().thoughts), {source, other, changed})

    def test_v1_read_does_not_upgrade_until_first_mutation(self):
        original = self.write_project("before", intent="decided")
        with self.db:
            for table in ("completions", "reference_events", "logos", "milestones"):
                self.db.execute(f"DROP TABLE workspace_{table}")
            self.db.execute("DROP TABLE workspace_details")
            self.db.execute("DROP TABLE workspace_groups")
            self.db.execute("UPDATE schema_versions SET version=1 WHERE domain='workspace'")
        self.assertEqual(self.board().thoughts, [original])
        self.assertEqual(self.db.execute("SELECT version FROM schema_versions WHERE domain='workspace'").fetchone()[0], 1)
        self.organize("group", name="Ideas")
        self.assertEqual(self.board().thoughts, [original])

    def test_host_only_notifies_for_newly_due_active_schedules(self):
        from unittest.mock import patch

        from core.backend_host import ReminderWindow

        self.save("due", scheduled_at=self.now + timedelta(seconds=5))
        self.save("missed", scheduled_at=self.now - timedelta(minutes=1))
        self.write_project("later", next_visit_after=uuid4())
        window = ReminderWindow()
        with (patch("core.backend_host.datetime") as clock,
              patch("core.project_scope.current_mode", return_value="production"),
              patch("core.settings.get_settings_store") as settings):
            prefs = settings.return_value.get_snapshot.return_value.desktop
            prefs.scheduled_notifications = True
            clock.now.return_value = self.now
            self.assertFalse(window.poll(self.store))
            clock.now.return_value += timedelta(seconds=6)
            self.assertTrue(window.poll(self.store))
            self.assertFalse(window.poll(self.store))
            self.assertFalse(ReminderWindow().poll(self.store))
            self.save("opted out", scheduled_at=self.now + timedelta(seconds=9))
            prefs.scheduled_notifications = False
            clock.now.return_value += timedelta(seconds=5)
            self.assertFalse(window.poll(self.store))
            prefs.scheduled_notifications = True
            self.assertFalse(window.poll(self.store))
            self.assertEqual(len(thoughts.scheduled(self.store, "production")), 3)

    def test_reminders_preserve_visit_boundary_and_suppress_archive(self):
        token = uuid4()
        with self.assertRaises(PortfolioConflictError):
            self.save("general", next_visit_after=token)
        with self.assertRaises(PortfolioConflictError):
            self.write_project("both", next_visit_after=token, scheduled_at=self.now)
        next_time = self.write_project("return", next_visit_after=token)
        archived = self.organize("archive", next_time)
        self.assertIsNone(archived.thoughts[0].next_visit_after)
        self.assertEqual(self.undo(archived).thoughts[0].next_visit_after, token)
        scheduled = self.write_project("scheduled", scheduled_at=self.now + timedelta(days=14))
        general = self.save("general", scheduled_at=self.now)
        self.assertEqual(set(thoughts.scheduled(self.store, "production")), {general, scheduled})
        self.assertEqual(thoughts.scheduled(self.store, "sandbox"), [])
        with self.db:
            self.db.execute("UPDATE workspace_projects SET placement='archived' WHERE project_id=?", (self.project.id,))
        self.assertEqual(thoughts.scheduled(self.store, "production"), [general])
        with self.db:
            self.db.execute("UPDATE workspace_projects SET placement='focus' WHERE project_id=?", (self.project.id,))
        marked, = self.organize("bookmark", scheduled).thoughts
        dismissed = self.write_project(marked.text, thought_id=marked.id, expected_revision=marked.revision, scheduled_at=None)
        self.assertTrue(dismissed.bookmarked)
        self.assertEqual(dismissed.text_version, 1)
        self.assertEqual(thoughts.scheduled(self.store, "production"), [general])

    def test_repair_then_remove_page_preserves_other_page_and_existing_thought_links(self):
        from core.portfolio.project_choices import ReferenceWrite

        project = self.project.id

        def save(path, reference_id=None):
            return self.store.save_reference("production", project, ReferenceWrite(
                expected_revision=self.store.read_references("production", project).revision,
                source={"kind": "link", "locator": f"https://notion.so/{path}"}), reference_id)

        first, second = save("outline"), save("notes")
        links = tuple(thoughts.Link(kind="reference", target=ref.id) for ref in (first, second))
        note = self.write_project("Compare", links=links)
        self.assertEqual(self.board().link_titles, {"reference:" + r.id: r.title for r in (first, second)})
        repaired = save("new-outline", first.id)
        self.assertEqual((repaired.id, repaired.url), (first.id, "https://notion.so/new-outline"))
        self.store.delete_reference("production", project, first.id,
                                    self.store.read_references("production", project).revision)
        self.assertEqual(list(self.store.read_references("production", project).references), [second])
        self.assertCountEqual(self.board().thoughts[0].links, links)
        self.assertEqual(self.board().link_titles, {"reference:" + second.id: second.title})
        updated = self.write_project("Still editable", thought_id=note.id, expected_revision=note.revision, links=links)
        self.assertCountEqual(updated.links, links)

    def test_star_counts_objects_once_and_uses_real_writing_weeks(self):
        from core.portfolio.project_choices import ReferenceWrite

        def activity():
            return self.store.workspace_projects("production", self.now)[1][0].activity

        note = self.write_project("before")
        self.now += timedelta(days=8)
        updated = self.write_project("after", thought_id=note.id, expected_revision=1)
        self.now += timedelta(days=2)
        self.organize("archive", updated)
        self.assertEqual((activity().saved, activity().active, activity().weeks), (1, 0, 2))
        self.assertAlmostEqual(activity().days_since_edit, 2)
        self.store.save_reference("production", self.project.id, ReferenceWrite(
            expected_revision=self.store.workspace_projects("production")[0],
            source={"kind": "link", "locator": "https://example.org/reef"}))
        self.assertEqual(activity().saved, 2)
        self.now += timedelta(days=54)
        self.assertEqual(activity().weeks, 0)
