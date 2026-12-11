"""Project choices against a populated Portfolio v8 profile."""

import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from pydantic import ValidationError

from core.portfolio.models import PortfolioProjectPatch
from core.portfolio.project_choices import (
    FocusAction, GitHubSource, LinkSource, LocalFileSource, PinSource, ReferenceWrite, ShortlistAction, StartHereAction,
    WaitingAction, WaitingChoice,
)
from core.portfolio.store import PortfolioConflictError, PortfolioReferenceNotFoundError, PortfolioStore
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
        self.assertEqual((missing.id, missing.title, missing.source, missing.available), (pin_ref.id, pin_ref.title, source, False))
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
        replacement = LocalFileSource(kind="local_file", binding_id=str(uuid4()), filename="Moved plan.txt")
        saved_again = self.store.save_reference(scope, project, ReferenceWrite(
            expected_revision=self.home().revision, source=replacement,
        ), saved.id)
        beacon = self.home().projects[0]
        self.assertEqual((saved_again.id, saved_again.title), (saved.id, saved.title))
        self.assertEqual(beacon.start_here, saved_again)
        self.assertEqual(beacon.waiting_reference, saved_again)
        self.assertEqual(self.store.attachment_context(scope, project, saved.id).source, replacement)
        self.assertEqual(self.store.read_references(scope, project).references, [saved_again])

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
            self.assertEqual(PortfolioStore.validate_schema(conn), 10)
            self.assertEqual([conn.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall() for table in tables], before)
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
