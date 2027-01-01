import sqlite3
import unittest
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from core.portfolio import history, thoughts
from core.portfolio.models import (
    Arrangement, LocalProjectCreate, ManageProject, PortfolioEnrollment, PortfolioProjectPatch, RepositoryAttachment,
)
from core.portfolio.store import (
    PortfolioConflictError, PortfolioProjectNotFoundError, PortfolioRepositoryNotFoundError, PortfolioStore,
    RefreshObservation,
)


class ManagementTests(unittest.TestCase):
    scope = "production"
    now = datetime(2026, 12, 28, tzinfo=UTC)

    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.store = PortfolioStore(self.db)
        self.addCleanup(self.store.close)
        self.project = self.create("One")

    def create(self, name):
        return self.store.create_local_project(self.scope, LocalProjectCreate(name=name, operation_id=uuid4())).id

    def projects(self):
        return self.store.workspace_projects(self.scope)[1]

    def change(self, action, **kwargs):
        version, projects = self.store.workspace_projects(self.scope)
        current = next(p for p in projects if p.id == self.project)
        command = ManageProject(action=action, operation_id=uuid4(), expected_revision=version,
                                project_revision=current.revision, **kwargs)
        revision = self.store.manage_project(self.scope, self.project, command, self.now)
        self.assertEqual(revision, self.store.manage_project(self.scope, self.project, command, self.now))
        self.now += timedelta(days=1)
        return command

    def test_create_with_logo_replays_only_the_original_pixels(self):
        pixels = "ff8800ff" * 4096
        request = LocalProjectCreate(name="Two", operation_id=uuid4(), logo=pixels)
        project = self.store.create_local_project(self.scope, request)
        self.assertEqual(self.store.create_local_project(self.scope, request), project)
        self.assertEqual(self.store.project_logo(self.scope, project.id), pixels)
        self.assertEqual([p.id for p in self.projects() if p.has_logo], [project.id])
        self.assertNotIn(pixels, project.model_dump_json())
        with self.assertRaises(PortfolioConflictError):
            self.store.create_local_project(self.scope, request.model_copy(update={"logo": None}))
        with self.assertRaises(ValueError):
            LocalProjectCreate(name="Bad", operation_id=uuid4(), logo="z" * len(pixels))

    def test_delete_requires_matching_archive_and_removes_recoverable_text_only_for_the_target(self):
        from core.portfolio.retention import erase
        def save(text):
            return thoughts.apply(self.store, self.scope, thoughts.Save(operation_id=uuid4(),
                project_id=self.project, text=text), self.now).thoughts[0]
        old = save("EraseMe")
        old, = thoughts.apply(self.store, self.scope, thoughts.Organize(project_id=self.project, operation_id=uuid4(),
            action="complete", thoughts=[dict(id=old.id, revision=old.revision)]), self.now).thoughts
        keep = thoughts.apply(self.store, self.scope, thoughts.Save(operation_id=uuid4(),
            project_id=self.project, text="KeepMe", links=[dict(kind="thought", target=old.id)]), self.now).thoughts[0]
        args = self.store, self.scope, self.project
        with self.assertRaises(PortfolioConflictError):
            erase(*args, old.id, None)
        thoughts.apply(self.store, self.scope, thoughts.Organize(project_id=self.project, operation_id=uuid4(),
            action="archive", thoughts=[dict(id=t.id, revision=t.revision) for t in [old, keep]]), self.now)
        impact = erase(*args, old.id, None)
        self.assertEqual(impact["versions"], 1)
        self.assertIn("EraseMe", "".join(self.db.iterdump()))
        with self.assertRaises(PortfolioConflictError):
            erase(*args, old.id, "stale")
        erase(*args, old.id, impact["proof"])
        self.assertIsNone(self.db.execute("SELECT 1 FROM workspace_links WHERE target=?", (old.id,)).fetchone())
        self.assertIsNone(self.db.execute("SELECT 1 FROM workspace_completions WHERE thought_id=?", (old.id,)).fetchone())
        self.assertNotIn("EraseMe", "".join(self.db.iterdump()))
        self.assertIn("KeepMe", "".join(self.db.iterdump()))
        self.assertTrue(history.read(*args).moments)
        with self.assertRaises(PortfolioConflictError):
            erase(*args, None, None)
        self.change("archive")
        impact = erase(*args, None, None)
        erase(*args, None, impact["proof"])
        self.assertNotIn("KeepMe", "".join(self.db.iterdump()))
        self.assertFalse(self.db.execute("PRAGMA foreign_key_check").fetchall())
        self.assertFalse(self.projects())

    def test_binding_cleanup_retries_until_acknowledged(self):
        from core.host.documents import DocumentBridge
        from core.portfolio.project_choices import LocalFileSource, ReferenceWrite
        from core.portfolio.retention import erase
        binding = str(uuid4())
        source = LocalFileSource(kind="local_file", binding_id=binding, filename="notes.md")
        self.store.save_reference(self.scope, self.project, ReferenceWrite(
            expected_revision=self.store.workspace_projects(self.scope)[0], source=source))
        self.change("archive")
        args = self.store, self.scope, self.project, None
        erase(*args, erase(*args, None)["proof"])
        sent = []
        self.store.document_bridge = DocumentBridge(str(uuid4()), None, lambda p, b: sent.append((p, b)))
        self.store.retry_retirements()
        self.assertEqual(sent, [(self.project, binding)])
        self.store.acknowledge_retirement("other", binding)
        self.store.retry_retirements()
        self.assertEqual(len(sent), 2)
        self.store.acknowledge_retirement(self.project, binding)
        self.store.retry_retirements()
        self.assertEqual(len(sent), 2)

    def test_first_draft_write_cannot_follow_permanent_deletion(self):
        from core.portfolio.retention import erase
        self.change("archive")
        args = self.store, self.scope, self.project, None
        erase(*args, erase(*args, None)["proof"])
        for origin, destination in ((self.project, self.project), (None, self.project), (self.project, None)):
            draft = thoughts.Draft(id=uuid4(), revision=1, context="project" if origin else "home",
                                   origin=origin, project_id=destination, text="late")
            with self.assertRaises(PortfolioProjectNotFoundError):
                thoughts.preserve(self.store, self.scope, draft)
        self.assertEqual(thoughts.drafts(self.store, self.scope), [])

    def test_archived_read_and_return_retains_work(self):
        self.change("edit", name="Ocean", color="#111111", logo="ff" * 16384)
        self.change("complete")
        draft = thoughts.Draft(id=uuid4(), revision=1, context="project", project_id=self.project,
                               origin=self.project, text="unfinished")
        thoughts.preserve(self.store, self.scope, draft)
        save = thoughts.Save(operation_id=uuid4(), project_id=self.project, text="resume", scheduled_at=self.now)
        item = thoughts.apply(self.store, self.scope, save, self.now).thoughts[0]
        thoughts.apply(self.store, self.scope, thoughts.Organize(operation_id=uuid4(), action="bookmark",
                       project_id=self.project, thoughts=[thoughts.Target(id=item.id, revision=item.revision)]), self.now)
        self.change("archive")
        self.assertTrue(self.projects()[0].completed_at)
        self.assertEqual(thoughts.scheduled(self.store, self.scope), [])
        with self.assertRaises(PortfolioProjectNotFoundError):
            thoughts.board(self.store, self.scope, self.project)
        self.assertTrue(thoughts.board(self.store, self.scope, self.project, archived=True).thoughts[0].bookmarked)
        self.change("reopen")
        self.assertEqual(self.projects()[0].placement, "archived")
        self.change("restore")
        project, = self.projects()
        self.assertEqual((project.placement, project.completed_at, project.name), ("focus", None, "Ocean"))
        self.assertEqual(self.store.project_logo(self.scope, self.project), "ff" * 16384)
        self.assertEqual(thoughts.drafts(self.store, self.scope), [draft])
        self.assertEqual(thoughts.scheduled(self.store, self.scope)[0].id, item.id)
        actions = self.db.execute("SELECT action FROM workspace_milestones ORDER BY occurred_at")
        self.assertEqual([r[0] for r in actions], ["complete", "archive", "reopen", "restore"])

    def test_history_tracks_archive_boundary_and_scope(self):
        self.change("archive")
        with self.assertRaises(PortfolioProjectNotFoundError):
            history.read(self.store, self.scope, self.project)
        with self.assertRaises(PortfolioProjectNotFoundError):
            history.read(self.store, "demo", self.project, archived=True)
        archived = history.read(self.store, self.scope, self.project, archived=True)
        self.change("restore")
        with self.assertRaises(PortfolioProjectNotFoundError):
            history.read(self.store, self.scope, self.project, archived=True)
        restored = history.read(self.store, self.scope, self.project)
        self.assertEqual(restored.moments[:-1], archived.moments)
        self.assertEqual([row.kind for row in restored.moments], ["Project", "Project"])

    def test_replacement_is_atomic_and_stale_edit_fails(self):
        peer = self.create("Peer")
        self.create("Other")
        with self.assertRaises(PortfolioConflictError):
            self.change("archive")
        self.assertEqual(self.projects()[0].id, self.project)
        cmd = self.change("archive", replacement=peer)
        self.assertEqual(self.projects()[0].id, peer)
        self.change("restore")
        self.assertEqual([(p.id, p.placement) for p in self.projects()[:2]], [(peer, "focus"), (self.project, "deck")])
        with self.assertRaises(PortfolioConflictError):
            self.store.manage_project(self.scope, self.project, cmd.model_copy(update={"operation_id": uuid4()}), self.now)

    def test_full_focus_and_archived_legacy_bypass(self):
        peers = [self.create(name) for name in ("Two", "Three", "Four", "Five")]
        revision, _ = self.store.workspace_projects(self.scope)
        self.store.arrange_workspace(self.scope, Arrangement(
            operation_id=uuid4(), expected_revision=revision, focus=[self.project, *peers[:3]], deck=peers[3:],
        ))
        self.change("archive")
        with self.assertRaises(PortfolioConflictError):
            self.store.update(self.scope, self.project, PortfolioProjectPatch(tracked=True))
        with self.assertRaises(PortfolioConflictError):
            self.store.enroll(self.scope, PortfolioEnrollment(name="Other", repository="other/repo"))
        with self.assertRaises(PortfolioProjectNotFoundError):
            thoughts.apply(self.store, self.scope, thoughts.Save(
                operation_id=uuid4(), project_id=self.project, text="late",
            ), self.now)
        revision, _ = self.store.workspace_projects(self.scope)
        self.store.arrange_workspace(self.scope, Arrangement(
            operation_id=uuid4(), expected_revision=revision, focus=peers, deck=[],
        ))
        self.change("restore")
        self.assertEqual([p.id for p in self.projects()], [*peers, self.project])
        self.assertEqual(self.projects()[-1].placement, "deck")

    def test_old_provider_result_cannot_cross_restore(self):
        repository = self.store.attach_repository(self.scope, self.project, RepositoryAttachment(repository="owner/name"))
        target = self.store.refresh_target(self.scope, repository)
        observation = RefreshObservation(self.now, self.now, "failed", "unavailable", None)
        self.change("archive")
        with self.assertRaises(PortfolioProjectNotFoundError):
            self.store.enroll(self.scope, PortfolioEnrollment(name="One", repository="owner/name"))
        with self.assertRaises(PortfolioRepositoryNotFoundError):
            self.store.refresh_target(self.scope, repository)
        self.change("restore")
        with self.assertRaises(PortfolioRepositoryNotFoundError):
            self.store.save_refresh(self.scope, repository, observation, generation=target.generation)
