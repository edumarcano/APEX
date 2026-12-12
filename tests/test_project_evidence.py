"""Offline selection, provider boundaries and project evidence."""

import sqlite3
import unittest
from datetime import UTC, datetime
from unittest.mock import Mock, patch
from uuid import uuid4

from clients.github_client import GitHubClient, GitHubIssue, GitHubRepository
from core.portfolio.models import PortfolioPinPatch, PortfolioProjectPatch
from core.portfolio.notion import NotionError, NotionService
from core.portfolio.project_choices import (
    GitHubSource, LinkSource, LocalFileSource, PinSource, ReferenceWrite, WaitingAction, WaitingChoice,
)
from core.portfolio.project_evidence import candidates, resolve
from core.portfolio.service import PortfolioRefreshService
from core.portfolio.store import PortfolioProjectNotFoundError, PortfolioStore
from tests.support.portfolio import seed_version_eight_projects


class ProjectEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(UTC)
        conn = sqlite3.connect(":memory:")
        with conn:
            seed_version_eight_projects(conn, self.now)
        self.conn = conn
        self.store = PortfolioStore(conn)
        self.addCleanup(self.store.close)
        self.github = Mock(spec=GitHubClient)
        self.refresh = PortfolioRefreshService(self.store, self.github)
        self.notion = NotionService(self.store, "fixture-token")
        self.read_text = self.enterContext(patch.object(self.notion.client, "read_text"))
        self.page_id = "a" * 32
        self.save(LinkSource(kind="link", locator=f"https://notion.so/{self.page_id}?v=private"), "Notebook")

    def save(self, source, title=None, scope="production", project="beacon"):
        return self.store.save_reference(scope, project, ReferenceWrite(
            expected_revision=self.store.read_references(scope, project).revision, title=title, source=source,
        ))

    def sources(self):
        return {item.title: item for item in candidates(self.store, "production", "beacon")}

    def resolve(self, keys):
        return resolve(self.store, "production", "beacon", keys, self.refresh, self.notion)

    def test_confirmed_open_work_supersedes_an_earlier_closure(self):
        with self.conn:
            self.conn.execute("""INSERT INTO portfolio_items
                (partition, id, project_id, repository_id, kind, source_id, title, url, created_at, closed_at)
                VALUES ('production','pr','beacon','beacon-repo','pull_request','909','Review docs',
                'https://github.com/example/beacon/pull/9','2026-12-01T00:00:00Z','2026-12-02T00:00:00Z')""")
            self.conn.execute("""INSERT INTO portfolio_open_work VALUES
                ('production','beacon','beacon-repo','pull_request','pr',9,'2026-12-03T00:00:00Z',0,1)""")
        evidence, = self.resolve([self.sources()["Review docs"].key])
        self.assertIn("Open pull request", evidence.excerpt)
        self.assertNotIn("closed", evidence.excerpt)
        with self.conn:
            self.conn.execute("UPDATE portfolio_open_work SET confirmed = 0 WHERE item_id = 'pr'")
        uncertain, = self.resolve([self.sources()["Review docs"].key])
        self.assertIn("unknown", uncertain.excerpt)
        self.assertNotIn("closed", uncertain.excerpt)
        with self.conn:
            self.conn.execute("UPDATE portfolio_open_work SET confirmed = 1 WHERE item_id = 'pr'")
            self.conn.execute("UPDATE portfolio_items SET closed_at = '2026-12-04T00:00:00Z' WHERE id = 'pr'")
        closed, = self.resolve([self.sources()["Review docs"].key])
        self.assertIn("closed 2026-12-04", closed.excerpt)
        self.assertNotIn("Open pull request", closed.excerpt)

    def test_remote_pages_with_matching_labels_can_be_identified_before_reading(self):
        for char in ("b", "c"):
            self.save(LinkSource(kind="link", locator=f"https://www.notion.so/{char * 32}?private=query"))
        pages = [item for item in candidates(self.store, "production", "beacon") if item.title == "www.notion.so"]
        self.assertEqual({item.location for item in pages}, {"https://www.notion.so/" + c * 32 for c in "bc"})
        self.read_text.assert_not_called()

    def test_local_selection_only_uses_saved_text_and_safe_ui_urls(self):
        self.save(LocalFileSource(kind="local_file", binding_id=str(uuid4()), filename="private.md"))
        self.save(LinkSource(kind="link", locator="https://notion.so.invalid/" + self.page_id), "Ordinary")
        self.save(LinkSource(kind="link", locator="t3://thread/private"), "Discussion")
        self.save(PinSource(kind="pin", pin_id="beacon-pin"), "Plan")
        self.store.change_project_choice("production", "beacon", WaitingAction(
            action="waiting", expected_revision=self.store.read_references("production", "beacon").revision,
            waiting=WaitingChoice(reason="Approval"),
        ))
        sources = self.sources()
        self.assertNotIn("private.md", sources)
        self.assertNotIn("Original Atlas Next up", sources)
        selected = [sources[name] for name in ("Discussion", "Waiting", "Plan", "Ordinary", "Beacon v1 release")]
        self.assertFalse(any(item.remote for item in selected))
        result = self.resolve([item.key for item in selected])
        self.assertEqual([item.excerpt for item in result[:4]], [
            "Discussion", "Approval", "Next up: Original Beacon Next up", "Ordinary",
        ])
        self.assertIn("published", result[4].excerpt)
        self.assertIn("Beacon v1 release", result[4].excerpt)
        self.assertIsNone(result[0].url)
        self.assertEqual(result[3].url, "https://notion.so.invalid/" + self.page_id)
        self.assertFalse(self.github.mock_calls)
        self.read_text.assert_not_called()

    def test_entire_selection_validated_before_remote_reads(self):
        self.save(PinSource(kind="pin", pin_id="beacon-pin"), "Plan")
        sources = self.sources()
        remote = [item.key for item in sources.values() if item.remote]
        self.assertEqual(len(remote), 2)
        self.store.update_pin("production", "beacon-pin", PortfolioPinPatch(
            expected_revision=1, text="Changed",
        ), now=self.now)
        other = candidates(self.store, "production", "atlas")[0].key
        for invalid in (other, "unknown", *remote, sources["Plan"].key, sources["Original Beacon Next up"].key):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.resolve([*remote, invalid])
        with self.assertRaises(ValueError):
            self.resolve([])
        self.store.update("production", "beacon", PortfolioProjectPatch(tracked=False))
        with self.assertRaises(PortfolioProjectNotFoundError):
            self.resolve(remote)
        self.assertFalse(self.github.mock_calls)
        self.read_text.assert_not_called()

    def test_six_distinct_sources_are_allowed_but_seven_are_rejected(self):
        for i in range(6):
            self.save(LinkSource(kind="link", locator=f"https://example.org/{i}"), f"Link {i}")
        sources = self.sources()
        keys = [item.key for item in sources.values() if item.kind == "link"]
        self.assertEqual(len(self.resolve(keys)), 6)
        with self.assertRaises(ValueError):
            self.resolve([sources["Notebook"].key, *keys])
        self.read_text.assert_not_called()

    def test_selected_remote_reads_are_ordered_bounded_and_transient(self):
        self.save(GitHubSource(kind="github", item_id="beacon-issue"), "Saved issue")
        self.github.get_repository_by_id.return_value = GitHubRepository(1, "example/beacon")
        self.github.get_issue.return_value = GitHubIssue("Updated", "closed", "x" * 1201, ("approved",), "Launch")
        self.read_text.return_value = ("First block", True)
        before = self.store.read_references("production", "beacon")
        sources = self.sources()
        note, issue, direct = self.resolve([
            sources["Notebook"].key, sources["Saved issue"].key, sources["Waiting for approval"].key,
        ])
        self.assertEqual(direct.excerpt, issue.excerpt)
        self.assertEqual((note.id, note.kind, issue.id, issue.kind), ("S1", "notion", "S2", "github"))
        self.assertEqual(note.excerpt, "First block [truncated]")
        self.assertEqual(len(issue.excerpt), 1200)
        for field in ("closed", "approved", "Launch"):
            self.assertIn(field, issue.excerpt)
        self.assertTrue(issue.excerpt.endswith("[truncated]"))
        self.read_text.assert_called_once_with(self.page_id)
        self.github.get_issue.assert_called_once()
        self.assertEqual(self.store.read_references("production", "beacon"), before)
        self.read_text.side_effect = NotionError("offline")
        with self.assertRaises(NotionError):
            self.resolve([sources["Notebook"].key])

    def test_demo_and_sandbox_share_only_synthetic_data(self):
        self.store.seed_synthetic(self.now)
        project = next(p.id for p in self.store.read_home("sandbox", "sandbox").projects
                       if any(c.remote for c in candidates(self.store, "sandbox", p.id)))
        self.save(LinkSource(kind="link", locator=f"https://notion.so/{self.page_id}"), "Note", "sandbox", project)
        for mode in ("sandbox", "demo"):
            keys = [c.key for c in candidates(self.store, mode, project) if c.remote]
            result = resolve(self.store, mode, project, keys, self.refresh, self.notion)
            self.assertEqual({item.kind for item in result}, {"notion", "github"})
            self.assertTrue(all(item.excerpt for item in result))
        self.assertFalse(self.github.mock_calls)
        self.read_text.assert_not_called()
