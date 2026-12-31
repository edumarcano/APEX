import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from core.persistence_validation import PersistenceValidationError, validate_persistence
from core.portfolio.migration import rehearse
from core.portfolio.models import Arrangement, LocalProjectCreate, RepositoryAttachment
from core.portfolio.store import PortfolioConflictError, PortfolioStore, RepositoryOwnedError
from tests.support.portfolio import create_legacy_portfolio, seed_workspace_legacy


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.path = self.root / "apex_memory.db"

    def connect(self):
        return sqlite3.connect(self.path)

    def test_arrangement_is_atomic_replayable_and_cannot_undo_over_newer_work(self):
        with closing(PortfolioStore(self.connect())) as store:
            ids = [store.create_local_project("production", LocalProjectCreate(
                name=str(i), operation_id=uuid4())).id for i in range(8)]
            revision, original = store.workspace_projects("production")
            move = Arrangement(operation_id=uuid4(), expected_revision=revision, focus=ids[:4], deck=ids[4:])
            with self.assertRaises(PortfolioConflictError):
                store.arrange_workspace("production", move.model_copy(update={"deck": move.deck[:-1]}))
            self.assertEqual(store.workspace_projects("production"), (revision, original))
            after = store.arrange_workspace("production", move)
            self.assertEqual(store.arrange_workspace("production", move), after)
            self.assertEqual(after, revision + 1)
            with self.assertRaises(PortfolioConflictError):
                store.arrange_workspace("sandbox", move)
            swap = Arrangement(operation_id=uuid4(), expected_revision=after, focus=[ids[-1]], deck=ids[1:-1]+ids[:1])
            latest = store.arrange_workspace("production", swap)
            with self.assertRaises(PortfolioConflictError):
                store.arrange_workspace("production", move.model_copy(update={"operation_id": uuid4(), "expected_revision": after}))
        with closing(PortfolioStore(self.connect())) as store:
            revision, projects = store.workspace_projects("production")
            self.assertEqual(revision, latest)
            self.assertEqual([p.id for p in projects], list(swap.focus + swap.deck))
            self.assertEqual([p.position for p in projects], [0, *range(7)])
            self.assertEqual([p.placement for p in projects], ["focus"] + ["deck"] * 7)

    def test_local_creation_replay_reopen_and_attachment_conflict(self):
        create = LocalProjectCreate(name=" Local ", operation_id=uuid4())
        with closing(PortfolioStore(self.connect())) as store:
            first = store.create_local_project("production", create)
            second = store.create_local_project("production", LocalProjectCreate(name="Local", operation_id=uuid4()))
            self.assertEqual(store.create_local_project("production", create), first)
            with self.assertRaises(PortfolioConflictError):
                store.create_local_project("production", create.model_copy(update={"name": "Other"}))
        with closing(PortfolioStore(self.connect())) as store:
            self.assertEqual(store.workspace_projects("production"), (2, [first, second]))
            self.assertEqual(store.workspace_projects("sandbox"), (0, []))
            self.assertNotEqual(first.id, second.id)
            self.assertEqual((first.placement, second.placement), ("focus", "deck"))
            slug = RepositoryAttachment(repository="Org/Repo")
            link = store.attach_repository("production", first.id, slug)
            before = store.workspace_projects("production")
            with self.assertRaises(PortfolioConflictError):
                store.attach_repository("production", first.id, RepositoryAttachment(repository="Org/Other"))
            self.assertEqual([r.id for r in store.workspace_repositories("production", first.id)], [link])
            self.assertEqual(store.workspace_repositories("production", second.id), [])
            self.assertEqual(store.attach_repository("production", first.id, slug), link)
            with self.assertRaises(RepositoryOwnedError):
                store.attach_repository("production", second.id, RepositoryAttachment(repository="org/repo"))
            self.assertEqual(store.workspace_projects("production"), before)
        with closing(self.connect()) as db:
            self.assertEqual(db.execute("SELECT project_id FROM portfolio_repositories").fetchall(), [(first.id,)])

    def test_upgrade_rehearsal_restore_and_reopen(self):
        from core.portfolio.migration import preflight, upgrade
        with closing(self.connect()) as db:
            seed_workspace_legacy(db)
            db.commit()
            original = list(db.iterdump())
        backup = preflight(self.path)
        self.assertEqual(preflight(self.path), backup)
        with closing(PortfolioStore(self.connect())) as store:
            view = upgrade(store, "production")
            self.assertFalse(view["ready"])
            with self.assertRaises(PortfolioConflictError):
                upgrade(store, "production", confirm="invalid")
            self.assertEqual(view, upgrade(store, "production"))
            self.assertTrue(upgrade(store, "production", confirm=view["proof"])["ready"])
            saved = store.workspace_projects("production")
        with closing(PortfolioStore(self.connect())) as store:
            self.assertTrue(upgrade(store, "production")["ready"])
            self.assertEqual(store.workspace_projects("production"), saved)
        with closing(sqlite3.connect(backup)) as old, closing(sqlite3.connect(self.root / "restore.db")) as restored:
            old.backup(restored)
            self.assertEqual(original, list(restored.iterdump()))
            self.assertEqual(PortfolioStore.validate_schema(restored), 9)

    def test_damaged_backup_and_interrupted_activation_leave_conversion_retryable(self):
        from unittest.mock import patch
        from core.portfolio.migration import preflight, upgrade

        with closing(self.connect()) as db:
            seed_workspace_legacy(db)
            db.commit()
        backup = preflight(self.path)
        with closing(PortfolioStore(self.connect())) as store:
            store.prepare_workspace(backup)
            view = upgrade(store, "production")
            original = backup.read_bytes()
            backup.write_bytes(b"broken")
            with self.assertRaises(PortfolioConflictError):
                upgrade(store, "production", confirm=view["proof"])
            backup.write_bytes(original)
            with patch.object(store, "_advance_home_revision", side_effect=sqlite3.OperationalError("disk full")):
                with self.assertRaises(sqlite3.OperationalError):
                    upgrade(store, "production", confirm=view["proof"])
        with closing(PortfolioStore(self.connect())) as store:
            store.prepare_workspace(backup)
            self.assertEqual(upgrade(store, "production"), view)
            self.assertTrue(upgrade(store, "production", confirm=view["proof"])["ready"])

    def test_mixed_preview_keeps_original_and_archived_owner(self):
        with closing(self.connect()) as db:
            seed_workspace_legacy(db)
            db.commit()
            before = list(db.iterdump())
        for _ in range(2):
            with rehearse(self.root) as preview:
                self.assertEqual(preview.source.portfolio_version, 9)
                self.assertEqual([p for _,p,state,_ in preview.planned if state=="focus"],
                                 ["local-6", "local-5", "local-4", "local-3"])
                self.assertEqual({p for _,p,state,_ in preview.planned if state=="deck"}, {"local-0", "local-2"})
                copy = sqlite3.connect(":memory:")
                preview.scratch.backup(copy)
                with closing(PortfolioStore(copy)) as store:
                    before_attach = store.workspace_projects("production")
                    with self.assertRaises(RepositoryOwnedError) as conflict:
                        store.attach_repository("production", "local-0", RepositoryAttachment(repository="Org/Renamed"))
                    self.assertTrue(conflict.exception.archived)
                    self.assertEqual(conflict.exception.owner_id, "local-1")
                    self.assertEqual(store.workspace_projects("production"), before_attach)
        with closing(self.connect()) as db:
            self.assertEqual(list(db.iterdump()), before)

    def test_empty_older_unresolved_and_archived_only(self):
        with rehearse(self.root) as preview:
            self.assertIsNone(preview.source.portfolio_version)
        self.assertFalse(self.path.exists())
        with closing(self.connect()) as db:
            with rehearse(self.root) as preview:
                self.assertIsNone(preview.source.portfolio_version)
                self.assertEqual(preview.planned, [])
            create_legacy_portfolio(db, 1)
            db.execute("INSERT INTO portfolio_projects VALUES ('sandbox','a','A',0,1)")
            db.commit()
            with rehearse(self.root) as preview:
                self.assertEqual(preview.unresolved_focus, ["sandbox"])
                self.assertIsNone(preview.scratch.execute("SELECT 1 FROM schema_versions WHERE domain='workspace'").fetchone())
            with rehearse(self.root, focus={"sandbox": "a"}) as preview:
                self.assertEqual(preview.planned, [("sandbox","a","focus",0)])
            db.execute("UPDATE portfolio_projects SET tracked=0")
            db.commit()
            with rehearse(self.root) as preview:
                self.assertEqual(preview.planned, [("sandbox","a","archived",0)])

    def test_startup_does_not_import_and_unknown_schemas_fail_closed(self):
        with closing(self.connect()) as db:
            seed_workspace_legacy(db)
            db.commit()
        with closing(PortfolioStore(self.connect())) as store:
            with self.assertRaises(PortfolioConflictError):
                store.create_local_project("production", LocalProjectCreate(name="Test",operation_id=uuid4()))
        with closing(self.connect()) as db:
            self.assertIsNone(db.execute("SELECT 1 FROM schema_versions WHERE domain='workspace'").fetchone())
            for domain in ("workspace", "portfolio"):
                db.execute("INSERT OR REPLACE INTO schema_versions VALUES (?,999)", (domain,))
                db.commit()
                before = list(db.iterdump())
                with self.assertRaises(PersistenceValidationError):
                    validate_persistence(db)
                with self.assertRaises(PersistenceValidationError):
                    with rehearse(self.root):
                        self.fail("Unsupported schema was converted")
                self.assertEqual(list(db.iterdump()), before)
                db.execute("DELETE FROM schema_versions WHERE domain='workspace'")
