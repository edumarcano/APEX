"""Portfolio validation and local persistence through the domain interface."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from uuid import uuid4

from pydantic import ValidationError

from core.portfolio.demo import build_portfolio
from core.portfolio.models import PortfolioEnrollment, PortfolioPinCreate, PortfolioPinPatch, PortfolioProjectPatch
from core.portfolio.store import (
    PortfolioConflictError,
    PortfolioProjectNotFoundError,
    PortfolioStore,
    PortfolioStoreError,
)
from tests.support.portfolio import create_legacy_portfolio

NOW = datetime(2026, 12, 8, 14, 30, tzinfo=UTC)


class PortfolioRequestTests(unittest.TestCase):
    def test_enrollment_trims_name_and_normalizes_ascii_slug(self) -> None:
        owner = "O" * 37 + "-X"
        repo = "R" * 96 + ".X_-"
        request = PortfolioEnrollment(name="  My Library  ", repository=f" \t{owner}/{repo} \n")
        self.assertEqual(request.name, "My Library")
        self.assertEqual(request.repository, f"{owner}/{repo}".lower())
        for slug in (
            "bad--owner/repo", "-owner/repo", "owner-/repo",
            "owner__name/repo", "owner_ab/repo", "owner_abcdefghi/repo", "owner_a-b/repo",
            "K/repo", "owner/é", "owner/.", "owner/..", "owner/repo/sub",
            "https://github.com/owner/repo", "owner/my repo", f"{owner}x/repo", f"owner/{repo}x",
        ):
            with self.subTest(slug=slug), self.assertRaises(ValidationError):
                PortfolioEnrollment(name="Library", repository=slug)

    def test_patch_requires_a_valid_change(self) -> None:
        self.assertEqual(PortfolioProjectPatch.model_validate_json('{"name":"  New name  "}').name, "New name")
        self.assertIs(PortfolioProjectPatch.model_validate_json('{"tracked":false}').tracked, False)
        self.assertEqual(PortfolioProjectPatch.model_validate_json('{"focus":"paused"}').focus, "paused")
        for invalid in (
            {}, {"name": None}, {"tracked": None}, {"name": "   "}, {"name": "a" * 101},
            {"name": "\0hidden"}, {"tracked": "false"}, {"tracked": 0}, {"repository": "owner/repo"},
            {"name": "Library", "tracked": None}, {"name": "Library", "focus": None},
            {"focus": ""}, {"focus": "Paused"}, {"focus": " paused "}, {"focus": True}, {"focus": []},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                PortfolioProjectPatch.model_validate(invalid)


class PortfolioSchemaTests(unittest.TestCase):
    def test_validation_accepts_absent_domain_read_only_and_setup_is_additive(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            with sqlite3.connect(path) as connection:
                connection.execute("CREATE TABLE schema_versions(domain TEXT PRIMARY KEY, version INTEGER)")
                connection.execute("INSERT INTO schema_versions VALUES ('classic_example', 7)")
            connection.close()
            with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as connection:
                PortfolioStore.validate_schema(connection)
                self.assertEqual(connection.execute("SELECT domain FROM schema_versions").fetchall(), [("classic_example",)])
            connection.close()

            store = PortfolioStore(sqlite3.connect(path, check_same_thread=False))
            store.close()
            with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as connection:
                PortfolioStore.validate_schema(connection)
                self.assertEqual(
                    connection.execute("SELECT domain, version FROM schema_versions ORDER BY domain").fetchall(),
                    [("classic_example", 7), ("portfolio", 12)],
                )
            connection.close()

    def test_validation_rejects_missing_tables_columns_and_future_versions(self) -> None:
        for damage in (
            "DROP TABLE portfolio_pins",
            "DROP TABLE portfolio_pin_receipts",
            "ALTER TABLE portfolio_projects RENAME COLUMN name TO bad_name",
            "DROP TABLE portfolio_open_work",
            "DROP TABLE portfolio_open_feeds",
            "DROP INDEX idx_portfolio_open_project",
            "ALTER TABLE portfolio_projects DROP COLUMN focus",
            "ALTER TABLE portfolio_repositories DROP COLUMN link_revision",
            "DROP INDEX idx_portfolio_pins_next_up",
            "DROP TABLE portfolio_acknowledgements",
            "ALTER TABLE portfolio_acknowledgements RENAME COLUMN item_id TO bad_id",
            "DROP TABLE portfolio_references",
            "DROP TABLE portfolio_project_choices",
            "DROP TABLE portfolio_home_revisions",
            "DROP TABLE portfolio_notion_notes",
            "DROP TABLE portfolio_notion_sources",
            "DROP TABLE portfolio_desks",
            "DROP TABLE portfolio_desk_items",
            "UPDATE schema_versions SET version = 11 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 10 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 999 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 9 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 8 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 7 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 6 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 5 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 4 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 3 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 2 WHERE domain = 'portfolio'",
            "UPDATE schema_versions SET version = 1 WHERE domain = 'portfolio'",
            "ALTER TABLE portfolio_repositories DROP COLUMN retry_at",
            "DELETE FROM schema_versions WHERE domain = 'portfolio'",
        ):
            with self.subTest(damage=damage), tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / "profile.sqlite"
                connection = sqlite3.connect(path, check_same_thread=False)
                store = PortfolioStore(connection)
                with connection:
                    connection.execute(damage)
                store.close()

                invalid = sqlite3.connect(path, check_same_thread=False)
                before = path.read_bytes()
                with self.assertRaises(PortfolioStoreError):
                    PortfolioStore.validate_schema(invalid)
                with self.assertRaises(PortfolioStoreError):
                    PortfolioStore(invalid)
                with self.assertRaises(sqlite3.ProgrammingError):
                    invalid.execute("SELECT 1")
                self.assertEqual(path.read_bytes(), before)

    def test_version_one_migration_preserves_repository_items_and_pin_anchors(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            with closing(sqlite3.connect(path)) as conn, conn:
                create_legacy_portfolio(conn, 1)
                conn.execute("INSERT INTO portfolio_projects VALUES ('production', 'p', 'Atlas', 0, 1)")
                conn.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES ('production', 'r', 'p', 'example/atlas')""",
                )
                conn.execute(
                    """INSERT INTO portfolio_items VALUES
                        ('production', 'i', 'p', 'r', 'release', '1', 'Release',
                         'https://github.com/example/atlas/releases/tag/v1', ?, ?, NULL, NULL)""",
                    (NOW.isoformat(), NOW.isoformat()),
                )
                conn.execute(
                    "INSERT INTO portfolio_pins VALUES ('production', 'a', 'p', 'i', 'Local pin', ?, ?, 1)",
                    (NOW.isoformat(), NOW.isoformat()),
                )

            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as read_only:
                self.assertEqual(PortfolioStore.validate_schema(read_only), 1)
            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                (project,) = store.read("production", mode="production", now=NOW).projects
                (repository,) = project.repositories
                (item,) = project.items
                (pin,) = project.pin_markers
                self.assertEqual((project.id, repository.id, item.id, pin.item_id), ("p", "r", "i", "i"))
                self.assertIsNone(repository.retry_at)
                self.assertFalse(item.prerelease)
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as read_only:
                self.assertEqual(PortfolioStore.validate_schema(read_only), 12)

    def test_version_five_migration_adds_active_focus_and_preserves_open_work(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            with closing(sqlite3.connect(path)) as conn, conn:
                create_legacy_portfolio(conn, 5)
                conn.execute("INSERT INTO portfolio_projects VALUES ('production', 'p', 'Atlas', 4, 0)")
                conn.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES ('production', 'r', 'p', 'example/atlas')""",
                )
                conn.execute(
                    """INSERT INTO portfolio_items(partition, id, project_id, repository_id, kind, source_id,
                            title, url, created_at)
                        VALUES ('production', 'i', 'p', 'r', 'issue', '1', 'Saved issue',
                            'https://github.com/example/atlas/issues/1', ?)""",
                    (NOW.isoformat(),),
                )
                conn.execute(
                    "INSERT INTO portfolio_open_work VALUES ('production', 'p', 'r', 'issue', 'i', 1, ?, NULL, 1)",
                    (NOW.isoformat(),),
                )
                conn.execute(
                    """INSERT INTO portfolio_open_feeds(partition, repository_id, kind, status, reason_code, last_attempt_at)
                        VALUES ('production', 'r', 'issue', 'partial', 'page_limit', ?)""",
                    (NOW.isoformat(),),
                )
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
                self.assertEqual(PortfolioStore.validate_schema(conn), 5)
            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                (project,) = store.read("production", mode="production", now=NOW, include_inactive=True).projects
                self.assertEqual((project.id, project.order, project.tracked, project.focus), ("p", 4, False, "active"))
                repository, = project.repositories
                self.assertEqual(repository.link_revision, 0)
                preview = repository.open_work["issue"]
                self.assertEqual([item.id for item in preview.items], ["i"])
                self.assertEqual(preview.coverage.status, "partial")

    def test_version_three_migration_blocks_already_disputed_repository_links(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            with closing(sqlite3.connect(path)) as conn, conn:
                create_legacy_portfolio(conn, 3)
                conn.execute(
                    "INSERT INTO portfolio_projects VALUES ('production', 'p1', 'Atlas', 0, 1), "
                    "('production', 'p2', 'Other', 1, 1)",
                )
                conn.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES ('production', 'r1', 'p1', 'example/atlas'), ('production', 'r2', 'p2', 'example/other')""",
                )
                conn.execute(
                    """UPDATE portfolio_repositories SET github_id = 50, status = 'failed', reason_code = 'identity_conflict'
                        WHERE enrollment_slug = 'example/atlas'""",
                )
                self.assertEqual(PortfolioStore.validate_schema(conn), 3)

            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                atlas, other = store.read("production", mode="production", now=NOW).projects
                self.assertIsNone(atlas.repositories[0].url)
                self.assertEqual(other.repositories[0].url, "https://github.com/example/other")

    def test_version_six_migration_preserves_edited_anchor_and_legacy_receipts(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            original = PortfolioPinCreate(id=uuid4(), text="Original local pin", item_id="i")
            pin_id = str(original.id)
            digest = sha256(json.dumps([pin_id, "p", "i", original.text]).encode("ascii")).digest()
            retired = str(uuid4())
            timestamp = NOW.isoformat()
            with closing(sqlite3.connect(path)) as conn, conn:
                create_legacy_portfolio(conn, 6)
                conn.execute("INSERT INTO portfolio_projects VALUES ('production', 'p', 'Atlas', 0, 1, 'paused')")
                conn.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES ('production', 'r', 'p', 'example/atlas')""",
                )
                conn.execute(
                    """INSERT INTO portfolio_items(
                            partition, id, project_id, repository_id, kind, source_id, title, url, created_at)
                        VALUES ('production', 'i', 'p', 'r', 'issue', '1', 'Saved issue',
                            'https://github.com/example/atlas/issues/1', ?)""",
                    (timestamp,),
                )
                conn.execute(
                    """INSERT INTO portfolio_pins
                        VALUES ('production', ?, 'p', 'i', 'Edited pin', ?, ?, 3)""",
                    (pin_id, timestamp, timestamp),
                )
                conn.executemany(
                    "INSERT INTO portfolio_pin_receipts VALUES ('production', ?, ?)", ((pin_id, digest), (retired, None)),
                )
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as read_only:
                self.assertEqual(PortfolioStore.validate_schema(read_only), 6)
            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                pin = store.get_pin("production", pin_id)
                self.assertEqual((pin.item_id, pin.anchor_title, pin.text, pin.revision, pin.status),
                                 ("i", "Saved issue", "Edited pin", 3, "note"))
                self.assertEqual(store.create_pin("production", "p", original, now=NOW), pin)
                with self.assertRaises(PortfolioConflictError):
                    store.create_pin("production", "p", PortfolioPinCreate(id=retired, text="Retry"), now=NOW)
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(PortfolioStore.validate_schema(conn), 12)
                self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
                self.assertEqual(dict(conn.execute("SELECT id, creation_digest FROM portfolio_pin_receipts")),
                                 {pin_id: digest, retired: None})

    def test_version_seven_migration_keeps_shipping_and_starts_uncaught_up(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            with closing(sqlite3.connect(path)) as conn, conn:
                create_legacy_portfolio(conn, 7)
                conn.execute("INSERT INTO portfolio_projects VALUES ('production', 'p', 'Atlas', 0, 1, 'paused')")
                conn.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES ('production', 'r', 'p', 'example/atlas')""",
                )
                conn.execute(
                    """INSERT INTO portfolio_items(partition, id, project_id, repository_id, kind, source_id,
                               title, url, created_at, published_at)
                        VALUES ('production', 'i', 'p', 'r', 'release', '66', 'Saved release',
                                'https://github.com/example/atlas/releases/tag/v1', ?, ?)""",
                    (NOW.isoformat(), NOW.isoformat()),
                )
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as read_only:
                self.assertEqual(PortfolioStore.validate_schema(read_only), 7)
            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                (project,) = store.read("production", mode="production", now=NOW).projects
                (item,) = project.items
                self.assertEqual((project.id, project.focus, item.id), ("p", "paused", "i"))
                self.assertFalse(project.has_caught_up)
                self.assertFalse(item.acknowledged)
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(PortfolioStore.validate_schema(conn), 12)
                self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_version_two_pin_replay_survives_edit_and_removal_across_reopen(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            pin = PortfolioPinCreate(id=uuid4(), text="Original local pin")
            pin_id = str(pin.id)
            with closing(sqlite3.connect(path)) as conn, conn:
                create_legacy_portfolio(conn, 2)
                conn.execute("INSERT INTO portfolio_projects VALUES ('production', 'p', 'Atlas', 0, 1)")
                conn.execute(
                    "INSERT INTO portfolio_pins VALUES ('production', ?, 'p', NULL, ?, ?, ?, 1)",
                    (pin_id, pin.text, NOW.isoformat(), NOW.isoformat()),
                )
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as read_only:
                self.assertEqual(PortfolioStore.validate_schema(read_only), 2)

            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                edit = PortfolioPinPatch(text="Edited local pin", expected_revision=1)
                updated = store.update_pin("production", pin_id, edit, now=NOW)
            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                self.assertEqual(store.create_pin("production", "p", pin, now=NOW), updated)
                store.delete_pin("production", pin_id, updated.revision)
            with closing(PortfolioStore(sqlite3.connect(path))) as store:
                with self.assertRaises(PortfolioConflictError):
                    store.create_pin("production", "p", pin, now=NOW)
                self.assertEqual(store.list_pins("production", "p", cursor=None, limit=25).pins, [])
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as read_only:
                self.assertEqual(read_only.execute("SELECT creation_digest FROM portfolio_pin_receipts").fetchall(), [(None,)])

    def test_setup_failure_rolls_back_all_tables_and_version_marker(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "profile.sqlite"
            connection = sqlite3.connect(path, check_same_thread=False)
            connection.execute("CREATE TABLE existing(id TEXT)")

            def fail_acknowledgement_table(action, name, *_args):
                if action == sqlite3.SQLITE_CREATE_TABLE and name == "portfolio_acknowledgements":
                    return sqlite3.SQLITE_DENY
                return sqlite3.SQLITE_OK

            connection.set_authorizer(fail_acknowledgement_table)
            with self.assertRaisesRegex(sqlite3.DatabaseError, "not authorized"):
                PortfolioStore(connection)
            with sqlite3.connect(path) as check:
                self.assertEqual(check.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall(),
                                 [("existing",)])
            check.close()


class PortfolioStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "portfolio.sqlite"
        self.connection = sqlite3.connect(self.path, check_same_thread=False)
        self.store = PortfolioStore(self.connection)
        self.addCleanup(self.store.close)

    def test_enrollment_lifecycle_preserves_ids_and_order_across_reopen(self) -> None:
        request = PortfolioEnrollment(name="  Project A ", repository=" OWNER/REPO-A ")
        first = self.store.enroll("production", request)
        self.assertEqual(first.name, "Project A")
        self.assertEqual(first.repositories[0].full_name, "owner/repo-a")
        self.assertEqual(first.repositories[0].status, "never_checked")
        self.assertEqual(first.repositories[0].link_revision, 0)
        self.assertEqual(first.items, [])
        second = self.store.enroll("production", PortfolioEnrollment(name="Project B", repository="owner/repo-b"))
        self.assertEqual(self.store.enroll("production", request), first)
        with self.assertRaises(PortfolioConflictError):
            self.store.enroll("production", PortfolioEnrollment(name="project A", repository="owner/repo-a"))

        self.assertEqual(first.focus, "active")
        paused = self.store.update("production", first.id, PortfolioProjectPatch(focus="paused"))
        self.assertEqual(paused, first.model_copy(update={"focus": "paused"}))
        self.assertEqual(self.store.read("production", mode="production", now=NOW).projects, [paused, second])
        inactive = self.store.update("production", first.id, PortfolioProjectPatch(tracked=False))
        self.assertFalse(inactive.tracked)
        self.assertEqual(self.store.read("production", mode="production", now=NOW).projects, [second])
        self.store.close()
        self.store.close()
        with self.assertRaises(sqlite3.ProgrammingError):
            self.connection.execute("SELECT 1")

        reopened = PortfolioStore(sqlite3.connect(self.path, check_same_thread=False))
        self.addCleanup(reopened.close)
        self.assertEqual(
            reopened.read("production", mode="production", now=NOW, include_inactive=True).projects,
            [inactive, second],
        )
        renamed = reopened.update("production", first.id, PortfolioProjectPatch(name="  Renamed  ", tracked=True))
        self.assertEqual(renamed, paused.model_copy(update={"name": "Renamed"}))
        self.assertEqual(reopened.read("production", mode="production", now=NOW).projects, [renamed, second])

    def test_failed_repository_insert_leaves_no_project_and_can_retry(self) -> None:
        self.connection.execute("""
            CREATE TRIGGER reject_repository BEFORE INSERT ON portfolio_repositories
            BEGIN
                SELECT RAISE(ABORT, 'test repository insert failure');
            END
        """)
        request = PortfolioEnrollment(name="Project", repository="owner/repo")
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.enroll("production", request)
        self.assertEqual(self.store.read("production", mode="production", now=NOW).projects, [])
        self.connection.execute("DROP TRIGGER reject_repository")
        self.assertEqual(self.store.enroll("production", request).order, 0)

    def test_concurrent_exact_retries_share_the_same_enrollment(self) -> None:
        other = PortfolioStore(sqlite3.connect(self.path, check_same_thread=False))
        self.addCleanup(other.close)
        start = threading.Barrier(3)
        request = PortfolioEnrollment(name="Concurrent", repository="owner/concurrent")

        def enroll(store: PortfolioStore):
            start.wait(timeout=5)
            return store.enroll("production", request)

        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(enroll, [self.store, self.store, other]))
        self.assertEqual(self.store.read("production", mode="production", now=NOW).projects, results[:1])
        self.assertEqual(results, [results[0]] * 3)

    def _item(
        self, partition, project_id, repository_id, item_id, *,
        kind="pull_request", source_id=None, created=NOW, published=None, merged=None, closed=None,
    ) -> None:
        self.connection.execute(
            """INSERT INTO portfolio_items(
                partition, id, project_id, repository_id, kind, source_id, title, url,
                created_at, published_at, merged_at, closed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (partition, item_id, project_id, repository_id, kind, source_id or item_id, item_id,
             "https://github.com/owner/repo", created.isoformat(),
             *(value.isoformat() if value is not None else None for value in (published, merged, closed))),
        )

    def _pin(self, partition, project_id, pin_id, item_id=None, created=NOW) -> None:
        self.connection.execute(
            """INSERT INTO portfolio_pins(partition, id, project_id, item_id, text, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'private pin text', ?, ?)""",
            (partition, pin_id, project_id, item_id, created.isoformat(), created.isoformat()),
        )

    def test_partition_and_ownership_foreign_keys_and_scoped_uniqueness(self) -> None:
        def enroll(scope, repo):
            return self.store.enroll(scope, PortfolioEnrollment(name=repo, repository=f"owner/{repo}"))

        prod = enroll("production", "same")
        sandbox = enroll("sandbox", "same")
        second = enroll("production", "other")
        self.assertNotEqual(prod.id, sandbox.id)
        with self.assertRaises(PortfolioProjectNotFoundError):
            self.store.update("sandbox", prod.id, PortfolioProjectPatch(tracked=False))
        prod_repo = prod.repositories[0].id
        second_repo = second.repositories[0].id
        with self.connection:
            self.connection.execute(
                """UPDATE portfolio_repositories SET github_id = 10
                    WHERE (partition, id) IN (('production', ?), ('sandbox', ?))""",
                (prod_repo, sandbox.repositories[0].id),
            )
            with self.assertRaises(sqlite3.IntegrityError):
                self.connection.execute("UPDATE portfolio_repositories SET github_id = 10 WHERE id = ?", (second_repo,))
            with self.assertRaises(sqlite3.IntegrityError):
                self.connection.execute(
                    """INSERT INTO portfolio_repositories(partition, id, project_id, enrollment_slug)
                        VALUES ('sandbox', 'bad-repo', ?, 'owner/bad')""", (prod.id,),
                )
            self._item("production", prod.id, prod_repo, "original", source_id="101")
            self._item("production", prod.id, prod_repo, "release", kind="release", source_id="101", published=NOW)
            self._item("production", second.id, second_repo, "other-repo", source_id="101")
            with self.assertRaises(sqlite3.IntegrityError):
                self._item("production", prod.id, prod_repo, "duplicate", source_id="101")
            with self.assertRaises(sqlite3.IntegrityError):
                self._item("production", second.id, prod_repo, "mismatched-owner")
            with self.assertRaises(sqlite3.IntegrityError):
                self._item("sandbox", sandbox.id, prod_repo, "sandbox-item")
            self._pin("production", prod.id, "anchored", "original")
            for partition, project in (("production", second), ("sandbox", sandbox)):
                with self.assertRaises(sqlite3.IntegrityError):
                    self.connection.execute(
                        "INSERT INTO portfolio_acknowledgements VALUES (?, ?, 'release')",
                        (partition, project.id),
                    )
            with self.assertRaises(sqlite3.IntegrityError):
                self._pin("production", second.id, "mismatched-pin", "original")
            with self.assertRaises(sqlite3.IntegrityError):
                self._pin("sandbox", sandbox.id, "sandbox-pin", "original")
            with self.assertRaises(sqlite3.IntegrityError):
                self.connection.execute("DELETE FROM portfolio_items WHERE id = 'original'")
        snapshot = self.store.read("sandbox", mode="sandbox", now=NOW)
        self.assertEqual(snapshot.projects, [sandbox])

    def test_range_uses_inclusive_lifecycle_times_and_keeps_old_pin_metadata(self) -> None:
        project = self.store.enroll("production", PortfolioEnrollment(name="Project", repository="owner/repo"))
        repo = project.repositories[0].id
        start = NOW - timedelta(days=56)
        old = start - timedelta(microseconds=1)
        future = NOW + timedelta(microseconds=1)
        with self.connection:
            self._item("production", project.id, repo, "publication-at-start", kind="release",
                       created=old, published=start)
            self._item("production", project.id, repo, "publication-after-end", kind="release",
                       created=NOW, published=future)
            self._item("production", project.id, repo, "merge-at-end", created=old, merged=NOW, closed=NOW)
            self._item("production", project.id, repo, "opening-at-end", created=NOW)
            self._item("production", project.id, repo, "opening-after-end", created=future)
            self._item("production", project.id, repo, "close-only", created=old, closed=start)
            self._item("production", project.id, repo, "open-and-close", created=start, closed=NOW)
            self._item("production", project.id, repo, "merged-before-start", created=old, merged=old, closed=NOW)
            self._item("production", project.id, repo, "old-anchor", created=old)
            self._pin("production", project.id, "old-pin", "old-anchor", created=old)
            self._pin("production", project.id, "project-pin")
        snapshot = self.store.read("production", mode="production", now=NOW.astimezone(timezone(timedelta(hours=-5))))
        self.assertEqual((snapshot.window_start, snapshot.window_end), (start, NOW))
        (row,) = snapshot.projects
        self.assertEqual([item.id for item in row.items], [
            "merge-at-end", "open-and-close", "opening-at-end", "close-only", "publication-at-start",
        ])
        self.assertEqual(row.pin_count, 2)
        self.assertEqual([pin.model_dump() for pin in row.pin_markers], [
            {"id": "old-pin", "item_id": "old-anchor", "created_at": old},
            {"id": "project-pin", "item_id": None, "created_at": NOW},
        ])
        self.assertNotIn("private pin text", snapshot.model_dump_json())
        self.assertIsNotNone(self.connection.execute("SELECT 1 FROM portfolio_items WHERE id = 'old-anchor'").fetchone())
        saved = self.store.update("production", project.id, PortfolioProjectPatch(tracked=False))
        self.assertEqual(saved.pin_markers, row.pin_markers)
        self.assertEqual(saved.items, [])

    def test_synthetic_seed_reuses_fixture_shape_and_preserves_sandbox_edits(self) -> None:
        self.store.seed_synthetic(NOW)
        demo = self.store.read("sandbox", mode="demo", now=NOW)
        self.assertEqual(demo, build_portfolio("demo", clock=lambda: NOW))
        self.assertEqual(self.store.read("production", mode="production", now=NOW).projects, [])
        (original,) = (project for project in demo.projects if project.focus == "paused")
        self.assertEqual(original.name, "Tyto")
        updated = self.store.update(
            "sandbox", original.id, PortfolioProjectPatch(name="Edited", tracked=False, focus="active"),
        )
        reopened = PortfolioStore(sqlite3.connect(self.path, check_same_thread=False))
        self.addCleanup(reopened.close)
        reopened.seed_synthetic(NOW + timedelta(days=1))
        self.assertEqual(
            reopened.read("sandbox", mode="demo", now=NOW, include_inactive=True).projects,
            [
                updated.model_copy(update={"items": original.items}) if row.id == original.id else row
                for row in demo.projects
            ],
        )
        self.assertNotIn(original.id, {p.id for p in reopened.read("sandbox", mode="sandbox", now=NOW).projects})


if __name__ == "__main__":
    unittest.main()
