"""Project Library reads against a local SQLite cache."""

import sqlite3
import unittest
from datetime import UTC, datetime
from unittest.mock import patch

from pydantic import ValidationError

from core.portfolio.migration import upgrade
from core.portfolio.models import PortfolioPinPatch
from core.portfolio.notion import NotionService
from core.portfolio.notion_client import NotionClient, NotionNote, NotionPage
from core.portfolio.project_choices import PinLifecycleRequest, ProjectLibraryQuery
from core.portfolio.store import PortfolioConflictError, PortfolioProjectNotFoundError, PortfolioStore
from tests.support.portfolio import seed_version_eight_projects

KEYS = ("production", "beacon")
NOW = datetime(2026, 12, 1, tzinfo=UTC)


class ProjectLibraryTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        with self.conn:
            seed_version_eight_projects(self.conn, NOW)
        self.store = PortfolioStore(self.conn)
        self.addCleanup(self.store.close)

    def query(self, **fields):
        return self.store.query_project_library(*KEYS, ProjectLibraryQuery(**fields))

    def add_prs(self, count):
        with self.conn:
            self.conn.execute("""INSERT INTO portfolio_repositories(partition, project_id, id, enrollment_slug)
                VALUES ('production','beacon','other','example/other')""")
            for number in range(1, count + 1):
                slug, repo = ("other", "other") if number % 2 else ("beacon", "beacon-repo")
                self.conn.execute("""INSERT INTO portfolio_items
                    (partition, project_id, id, repository_id, kind, source_id, title, url, created_at, closed_at)
                    VALUES ('production','beacon',?,?,'pull_request',?,?,?,?,'2026-11-30T00:00:00Z')""",
                    (f"pr-{number:03}", repo, str(number), f"Work {number}", f"https://github.com/example/{slug}/pull/{number}",
                     NOW.isoformat()))
                self.conn.execute("""INSERT INTO portfolio_open_work VALUES
                    ('production','beacon',?,'pull_request',?,?,?,1,1)""",
                    (repo, f"pr-{number:03}", number, NOW.isoformat()))

    def test_query_bounds_and_ownership(self):
        for fields in (dict(query="a" * 201), dict(query="a\0b"), dict(group_by_source=1), dict(cursor=""),
                       dict(cursor="x" * 129), dict(source="pin"), dict(state="all"), dict(offset=1)):
            with self.subTest(fields=fields), self.assertRaises(ValidationError):
                ProjectLibraryQuery(**fields)
        with self.assertRaises(PortfolioProjectNotFoundError):
            self.store.query_project_library("sandbox", "beacon", ProjectLibraryQuery())
        with self.conn:
            self.conn.execute("UPDATE portfolio_projects SET tracked=0 WHERE id='beacon'")
        with self.assertRaises(PortfolioProjectNotFoundError):
            self.query()

    def test_search_and_bound_pages_across_tied_repositories(self):
        self.add_prs(51)
        found, = self.query(scope="pull_requests", query="EXAMPLE/other#51").rows
        self.assertEqual(found.number, 51)
        self.assertTrue(found.draft)
        first = self.query(scope="pull_requests")
        self.assertEqual((first.total, len(first.rows)), (51, 25))
        self.assertEqual(set(first.repository_links), {"other", "beacon-repo"})
        self.assertEqual(set(first.coverage["other"]), {"pull_request"})
        second = self.query(scope="pull_requests", cursor=first.next_cursor)
        third = self.query(scope="pull_requests", cursor=second.next_cursor)
        self.assertIsNone(third.next_cursor)
        self.assertEqual([r.number for r in first.rows + second.rows + third.rows], list(range(1, 52)))
        for fields in (dict(query="work"), dict(sort="oldest"), dict(group_by_source=True), dict(state="draft")):
            with self.subTest(fields=fields), self.assertRaises(PortfolioConflictError):
                self.query(scope="pull_requests", cursor=first.next_cursor, **fields)
        with self.assertRaises(PortfolioConflictError):
            self.query(cursor=first.next_cursor)
        with self.assertRaises(PortfolioConflictError):
            self.query(scope="pull_requests", cursor="malformed")

    def test_drawer_filters_the_entire_cache_before_paging(self):
        view = upgrade(self.store, "production", focus="beacon")
        upgrade(self.store, "production", focus="beacon", confirm=view["proof"])
        self.add_prs(51)
        with self.conn:
            self.conn.execute("""INSERT INTO portfolio_items
                (partition, project_id, id, repository_id, kind, source_id, title, url, created_at)
                VALUES ('production','beacon','unknown','other','issue','900','Other work',
                        'https://github.com/example/other/issues/11',?)""", (NOW.isoformat(),))
            self.conn.execute("INSERT INTO workspace_links VALUES ('production','beacon-pin','item','pr-051')")
        self.assertEqual(self.query(drawer="browse", query="#11").total, 2)
        self.assertEqual(self.query(drawer="issues", scope="issues", query="#11").total, 1)
        self.assertEqual(self.query(drawer="issues", query="#1").total, 0)
        self.assertEqual(self.query(drawer="issues", query="example/other #11").total, 1)
        self.assertEqual(self.query(drawer="issues", state="closed").total, 0)
        self.assertEqual(self.query(drawer="issues", repository_id="other", state="open").total, 0)
        self.assertEqual(self.query(drawer="activity", state="pull_request", repository_id="other").total, 26)
        with self.conn:
            self.conn.execute("DELETE FROM portfolio_open_work WHERE item_id='beacon-issue'")
        self.assertEqual(self.query(drawer="issues", state="closed").rows[0].key.id, "beacon-issue")
        with self.conn:
            self.conn.execute("UPDATE portfolio_open_feeds SET status='partial' WHERE kind='issue'")
        self.assertEqual(self.query(drawer="issues", state="closed").total, 0)
        linked = self.query(drawer="linked", pending_items=["pr-050"])
        self.assertEqual({r.key.id for r in linked.rows}, {"beacon-issue", "pr-051", "pr-050"})

    def test_exact_key_limits_results_and_respects_filters_and_project(self):
        self.add_prs(51)
        key = dict(kind="github", id="pr-051")
        page = self.query(key=key)
        self.assertEqual((page.total, page.next_cursor), (1, None))
        self.assertEqual(page.rows[0].number, 51)
        self.assertEqual(self.query(key=key, state="in_focus").rows, [])
        self.assertEqual(self.query(key=dict(kind="pin", id="pr-051")).rows, [])
        self.assertEqual(self.query(key=dict(kind="pin", id="atlas-pin")).rows, [])

    def test_partial_unknown_and_terminal_evidence(self):
        self.add_prs(2)
        self.assertEqual(self.query(scope="pull_requests", state="draft").total, 2)
        with self.conn:
            self.conn.execute("UPDATE portfolio_open_work SET confirmed=0 WHERE repository_id='beacon-repo'")
            self.conn.execute("UPDATE portfolio_open_feeds SET status='partial' WHERE kind='issue'")
            self.conn.execute("UPDATE portfolio_items SET closed_at='2026-12-02T00:00:00Z' WHERE id='pr-001'")
        issues = self.query(scope="issues")
        self.assertEqual(issues.total, 0)
        coverage = issues.coverage["beacon-repo"]["issue"]
        self.assertEqual((coverage.status, coverage.cached_count, coverage.confirmed_count), ("partial", 1, 0))
        self.assertEqual(self.query(scope="pull_requests").total, 0)
        self.assertEqual({row.key.id for row in self.query(state="unknown").rows}, {"pr-002", "beacon-issue"})
        self.assertEqual({row.time_kind for row in self.query(state="history").rows}, {"published", "closed"})

    def test_blocked_unsaved_work_is_absent_from_totals_and_feed_counts(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_repositories SET links_blocked=1 WHERE id='beacon-repo'")
        result = self.query(source="github")
        self.assertEqual((result.total, result.rows), (0, []))
        self.assertEqual(result.coverage["beacon-repo"]["issue"].cached_count, 0)

    def test_pin_anchor_search_carries_repository_observations_even_for_empty_matches(self):
        for filters in (dict(scope="pins"), dict(source="pins")):
            with self.subTest(filters=filters):
                page = self.query(**filters, query="example/beacon#11")
                pin, = page.rows
                self.assertEqual(pin.repository.link, page.repository_links["beacon-repo"])
                self.assertEqual(self.query(**filters, query="absent").repository_links, page.repository_links)
                self.assertFalse(page.coverage)

    def test_placed_alias_and_blocked_anchor_masking(self):
        with self.conn:
            self.conn.executemany("""INSERT INTO portfolio_references VALUES
                ('production','beacon',?,?,'github','beacon-issue')""", [("a", "Secondary"), ("b", "Primary")])
        issue, = self.query(state="issue").rows
        self.assertEqual(issue.reference_id, "a")
        before = self.query()
        self.store.update_project_desk(*KEYS, revision=before.revision, desk_revision=before.desk_revision,
                                       items=["b"], start_here_id="b", waiting_id="b")
        for term in ("Secondary", "Primary", "Waiting for approval", "example/beacon#11"):
            issue, = self.query(source="github", query=term, state="in_focus").rows
            self.assertEqual((issue.title, issue.reference_id), ("Primary", "b"))
            self.assertTrue(issue.in_focus and issue.start_here and issue.waiting)
        with self.conn:
            self.conn.execute("UPDATE portfolio_repositories SET links_blocked=1 WHERE id='beacon-repo'")
        for term in ("Secondary", "Primary", "Waiting for approval", "#11"):
            self.assertEqual(self.query(query=term).total, 0)
        pin, = self.query(scope="pins", query="Original Beacon").rows
        self.assertIsNone(pin.anchor_title)
        self.assertIsNone(pin.anchor_id)
        blocked, = self.query(state="in_focus").rows
        self.assertEqual(self.query(key=blocked.key).rows, [blocked])
        self.assertEqual(self.query(key=pin.key).rows, [pin])
        self.assertFalse(blocked.available)
        self.assertIsNone(blocked.number_label)
        self.assertIsNone(blocked.repository.link.url)

    def test_oversized_number_and_missing_time(self):
        number = "9007199254740993"
        with self.conn:
            self.conn.execute("""INSERT INTO portfolio_items
                (partition, project_id, id, repository_id, kind, source_id, title, url, created_at)
                VALUES ('production','beacon','large','beacon-repo','issue','888','Big',?,?)""",
                (f"https://github.com/example/beacon/issues/{number}", NOW.isoformat()))
        row, = self.query(query=f"example/beacon#{number}").rows
        self.assertIsNone(row.number)
        self.assertEqual(row.number_label, f"#{number}")
        self.assertIsNone(row.updated_at)
        for sort in ("recent", "oldest"):
            self.assertEqual(self.query(sort=sort).rows[-1], row)

    def test_fresh_pin_and_review_changes_invalidate_continuation(self):
        self.add_prs(26)
        service = NotionService(self.store, "fixture")
        page = NotionPage("a" * 32, "Notebook", (NotionNote("b" * 32, "Review me", "Private preview", "v1"),), False)
        generation = service.map_page(KEYS, f"https://www.notion.so/{page.id}").source.generation
        with patch.object(NotionClient, "read", return_value=page):
            note, = service.refresh(KEYS, generation).notes
        review, = self.query(query="Notebook").rows
        self.assertEqual(self.query(key=review.key).rows, [review])
        self.assertEqual(review.review_version, note.version)
        self.assertEqual(self.query(query="Private preview").total, 0)
        first = self.query()
        self.store.update_pin("production", "beacon-pin", PortfolioPinPatch(
            expected_revision=1, text="Edited reminder"), now=NOW)
        desk = self.store.project_desk(*KEYS)
        self.store.change_pin_lifecycle(*KEYS, "beacon-pin", PinLifecycleRequest(
            action="complete", expected_revision=2, revision=desk["revision"], desk_revision=desk["desk_revision"],
        ), now=NOW)
        self.assertEqual(self.query(scope="pins").total, 0)
        pin, = self.query(state="done", query="Edited").rows
        self.assertFalse(pin.in_focus)
        with self.assertRaises(PortfolioConflictError):
            self.query(cursor=first.next_cursor)
        edited = self.query()
        self.store.deny_notion_access(*KEYS, generation)
        self.assertEqual(self.query(key=review.key).rows, [])
        self.assertEqual(self.query(source="notion").total, 0)
        self.assertEqual(self.query(query="Review me").total, 0)
        self.assertEqual(first.revision, self.query().revision)
        with self.assertRaises(PortfolioConflictError):
            self.query(cursor=edited.next_cursor)

    def test_grouped_saved_rows_keep_distinct_ids_without_matching_private_locators(self):
        with self.conn:
            self.conn.executemany("""INSERT INTO portfolio_references VALUES
                ('production','beacon',?,?,'link',?)""", [
                    ("one", "Zulu", "https://example.org/secret-path"),
                    ("two", "Zulu", "https://example.org/secret-path"),
                    ("third", "Alpha", "codex://thread/secret-path"),
                    ("fourth", "Beta", "https://www.notion.so/" + "c" * 32),
                ])
        saved = self.query(scope="saved", group_by_source=True, sort="title")
        self.assertEqual([r.key.id for r in saved.rows], ["fourth", "one", "two", "third"])
        self.assertEqual([r.source for r in saved.rows], ["links", "links", "links", "threads"])
        self.assertEqual(self.query(key=saved.rows[1].key).rows, [saved.rows[1]])
        self.assertFalse(saved.coverage)
        self.assertEqual(self.query(query="secret-path").total, 0)
        self.assertNotIn("secret-path", saved.model_dump_json())

    def test_deleted_pin_suppresses_its_saved_label_but_keeps_the_placement(self):
        pin, = self.query(source="pins").rows
        with self.conn:
            self.conn.execute("UPDATE portfolio_references SET title='Retired label' WHERE id=?", (pin.reference_id,))
        self.assertEqual(self.query(query="Retired label").total, 1)
        self.store.delete_pin("production", pin.key.id, 1)
        self.assertEqual(self.query(query="Retired label").total, 0)
        self.assertEqual(self.query(query=pin.title).total, 0)
        missing, = self.query(state="unavailable").rows
        self.assertEqual((missing.key, missing.reference_id), (pin.key, pin.reference_id))
        self.assertTrue(missing.in_focus)
        self.assertFalse(missing.available)

    def test_unresolved_cached_url_cannot_contradict_page_repository_links(self):
        with self.conn:
            self.conn.execute("UPDATE portfolio_items SET url='https://github.com/other/name/issues/11' WHERE id='beacon-issue'")
        result = self.query(state="unavailable")
        item, = result.rows
        self.assertFalse(item.available)
        self.assertIsNone(item.repository)
        self.assertIsNotNone(result.repository_links["beacon-repo"].url)
