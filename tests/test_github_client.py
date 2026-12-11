"""GitHub transport and payload tests using Requests with an offline adapter."""

import io
import json
import time
import unittest
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from types import SimpleNamespace
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import requests

from clients.github_client import GitHubClient, GitHubError, GitHubItemIdentity, GitHubRepository

_REPOSITORY = GitHubRepository(42, "Owner/Project")
_WINDOW = datetime(2026, 10, 13, tzinfo=UTC)
_RECENT = "2026-11-04T14:00:00Z"
_OLD = "2026-10-01T02:00:00+02:00"
_NEXT = '<https://api.github.com/repositories/42/releases?per_page=50&page=2>; rel="next"'


def _release(identifier=100, **changes):
    return {
        "id": identifier, "created_at": _OLD, "published_at": _RECENT, "draft": False,
        "prerelease": True, "name": None, "tag_name": "trial/v1#preview",
        "html_url": "https://github.com/someone/else/releases/tag/spoof",
        "body": "private release notes",
        **changes,
    }


def _pull(identifier=200, **changes):
    return {
        "id": identifier, "number": identifier - 192, "created_at": _OLD, "updated_at": _RECENT,
        "state": "open", "merged_at": None, "closed_at": None, "title": "Add a report",
        "html_url": "https://other.invalid/secret", "body": "private PR body",
        **changes,
    }


class _OfflineAdapter(requests.adapters.BaseAdapter):
    def __init__(self, responses):
        self.responses = iter(responses)
        self.requests = []
        self.close_count = 0

    def send(self, request, **settings):
        self.requests.append((request, settings))
        outcome = next(self.responses)
        if callable(outcome):
            outcome = outcome()
        if isinstance(outcome, Exception):
            raise outcome
        status, payload, headers = outcome
        response = requests.Response()
        response.status_code = status
        response.url = request.url
        response.request = request
        response.headers.update(headers)
        if hasattr(payload, "read1"):
            response.raw = payload
        else:
            response.raw = io.BytesIO(payload if isinstance(payload, bytes) else json.dumps(payload).encode())
        return response

    def close(self):
        self.close_count += 1


class GitHubClientTests(unittest.TestCase):
    def client(self, *responses, token=None):
        session = requests.Session()
        adapter = _OfflineAdapter(responses)
        session.mount("https://", adapter)
        # Catch an incorrect HTTP redirect without allowing any socket use.
        session.mount("http://", _OfflineAdapter(()))
        client = GitHubClient(token, session=session)
        self.addCleanup(client.close)
        return client, session, adapter

    def test_issue_requires_a_matching_anchor_and_bounded_content(self):
        url = "https://github.com/Owner/Project/issues/8"
        expected = GitHubItemIdentity("issue", "200", url, datetime.fromisoformat(_OLD))
        row = _pull(html_url=url, repository_url="https://api.github.com/repos/Owner/Project",
                    body=None, labels=[], milestone=None)
        client, _, adapter = self.client((200, row, {}))
        detail = client.get_issue(_REPOSITORY, 8, expected, deadline=time.monotonic() + 5)
        self.assertEqual((detail.body, detail.labels, detail.milestone), ("", (), None))
        self.assertEqual(adapter.requests[0][0].url, "https://api.github.com/repositories/42/issues/8")
        for field, value in (
            ("id", 201), ("number", 9), ("created_at", _RECENT), ("pull_request", None),
            ("html_url", "https://github.com/Other/Project/issues/8"),
            ("repository_url", "https://api.github.com/repos/Other/Project"),
            ("state", "merged"), ("body", {}), ("body", "x" * (256 * 1024 + 1)),
            ("body", "\ud800"), ("labels", [None]), ("labels", [{"name": ""}]), ("milestone", {}),
        ):
            with self.subTest(field=field), self.assertRaises(GitHubError):
                client, _, _ = self.client((200, {**row, field: value}, {}))
                client.get_issue(_REPOSITORY, 8, expected, deadline=time.monotonic() + 5)
        client, _, adapter = self.client((301, {}, {"Location": "/repositories/99/issues/8"}))
        with self.assertRaises(GitHubError):
            client.get_issue(_REPOSITORY, 8, expected, deadline=time.monotonic() + 5)
        self.assertEqual(len(adapter.requests), 1)

    def releases(self, client):
        return client.get_releases(_REPOSITORY, window_start=_WINDOW, deadline=time.monotonic() + 10)

    def pulls(self, client):
        return client.get_pull_requests(_REPOSITORY, window_start=_WINDOW, deadline=time.monotonic() + 10)

    def test_metadata_follows_same_api_host_redirect_and_uses_only_dedicated_token(self):
        client, session, adapter = self.client(
            (301, {}, {"Location": "https://api.github.com/repositories/42?untrusted=1"}),
            (200, {"id": 42, "full_name": "Owner/Project", "private": True}, {}),
            token="test-dedicated-token",
        )
        session.cookies.set("ambient", "secret", domain="api.github.com")
        with mock.patch("requests.sessions.get_netrc_auth") as netrc:
            repository = client.get_repository("owner/old", deadline=time.monotonic() + 10)
        netrc.assert_not_called()
        self.assertEqual(repository, _REPOSITORY)
        self.assertEqual([request.url for request, _ in adapter.requests], [
            "https://api.github.com/repos/owner/old", "https://api.github.com/repositories/42",
        ])
        for request, options in adapter.requests:
            self.assertEqual(request.method, "GET")
            self.assertEqual(request.headers["Authorization"], "Bearer test-dedicated-token")
            self.assertNotIn("Cookie", request.headers)
            self.assertFalse(options["proxies"])
        client.close()
        client.close()
        self.assertEqual(adapter.close_count, 1)
        with self.assertRaisesRegex(GitHubError, "^closed$"):
            client.get_repository("owner/old", deadline=time.monotonic() + 10)

    def test_redirects_cannot_leave_api_origin_or_metadata_endpoint(self):
        for location in (
            "https://other.invalid/repos/owner/old",
            "https://api.github.com@other.invalid/repos/owner/old",
            "https://attacker@api.github.com/repos/owner/old",
            "http://api.github.com/repos/owner/old",
            "https://api.github.com:444/repos/owner/old",
            "https://[",
            "/user",
            "/repos/owner/project/pulls",
            "/repos/mona-cat_octo/project%2Fother",
            "/repos/mona-cat_octo_evil/project",
        ):
            with self.subTest(location=location):
                client, _, adapter = self.client((302, {}, {"Location": location}), token="dedicated")
                with self.assertRaisesRegex(GitHubError, "^unsafe_redirect$"):
                    client.get_repository("owner/old", deadline=time.monotonic() + 10)
                self.assertEqual(len(adapter.requests), 1)

    def test_404_and_id_lookup_have_distinct_identity_evidence(self):
        client, _, adapter = self.client(
            (404, {"message": "private repo"}, {}),
            (200, {"id": 42, "full_name": "Owner/Renamed"}, {}),
            (200, {"id": 99, "full_name": "Owner/Project"}, {}),
            (200, {"id": 99, "full_name": "Owner/Project"}, {}),
        )
        deadline = time.monotonic() + 10
        with self.assertRaisesRegex(GitHubError, "^not_found$"):
            client.get_repository("Owner/Project", deadline=deadline)
        self.assertEqual(client.get_repository_by_id(42, deadline=deadline), GitHubRepository(42, "Owner/Renamed"))
        # The slug response reports the recycled ID. Only the caller can compare it to stored identity.
        self.assertEqual(client.get_repository("Owner/Project", deadline=deadline).github_id, 99)
        with self.assertRaisesRegex(GitHubError, "^identity_mismatch$"):
            client.get_repository_by_id(42, deadline=deadline)
        self.assertEqual([urlsplit(request.url).path for request, _ in adapter.requests], [
            "/repos/Owner/Project", "/repositories/42", "/repos/Owner/Project", "/repositories/42",
        ])
        self.assertTrue(all("Authorization" not in request.headers for request, _ in adapter.requests))

    def test_managed_owner_is_accepted_in_canonical_metadata_and_redirect(self):
        slug = "Mona-Cat_Octo/Trial"
        metadata = {"id": 42, "full_name": slug}
        client, _, adapter = self.client(
            (200, metadata, {}),
            (301, {}, {"Location": f"/repos/{slug}"}),
            (200, metadata, {}),
            (200, [_pull()], {}),
        )
        deadline = time.monotonic() + 10
        repository = client.get_repository_by_id(42, deadline=deadline)
        self.assertEqual(repository, GitHubRepository(42, slug))
        self.assertEqual(client.get_repository("owner/old", deadline=deadline), repository)
        feed = client.get_pull_requests(repository, window_start=_WINDOW, deadline=deadline)
        self.assertIsNone(feed.reason_code)
        self.assertEqual(feed.items[0].url, f"https://github.com/{slug}/pull/8")
        self.assertEqual([urlsplit(request.url).path for request, _ in adapter.requests], [
            "/repositories/42", "/repos/owner/old", f"/repos/{slug}", "/repositories/42/pulls",
        ])

    def test_feed_redirect_cannot_change_repository_id(self):
        client, _, adapter = self.client((301, {}, {"Location": "/repositories/99/pulls"}))
        feed = self.pulls(client)
        self.assertEqual(feed.reason_code, "identity_mismatch")
        self.assertFalse(feed.usable)
        self.assertEqual(len(adapter.requests), 1)

    def test_open_issues_scan_old_pages_and_never_follow_the_link_target(self):
        issue = {"id": 150, "number": 9, "title": "Old issue", "state": "open", "created_at": _OLD, "updated_at": _OLD}
        link = {'Link': '<https://elsewhere.invalid/incorrect?page=29>; rel="next"'}
        client, _, adapter = self.client(
            (200, [issue, *[_pull(i, updated_at=_OLD, pull_request={}) for i in range(300, 349)]], link),
            (200, [{**issue, "id": 151, "number": 10}], {}),
        )
        feed = client.get_open_work(_REPOSITORY, "issue", deadline=time.monotonic() + 10)
        self.assertIsNone(feed.reason_code)
        self.assertEqual([item.number for item in feed.items], [9, 10])
        self.assertEqual([item.anchor.url for item in feed.items], [
            "https://github.com/Owner/Project/issues/9", "https://github.com/Owner/Project/issues/10",
        ])
        for page, (request, _) in enumerate(adapter.requests, 1):
            url = urlsplit(request.url)
            self.assertEqual((url.netloc, url.path), ("api.github.com", "/repositories/42/issues"))
            self.assertEqual(parse_qs(url.query), {
                "state": ["open"], "sort": ["updated"], "direction": ["desc"], "per_page": ["50"], "page": [str(page)],
            })

    def test_excluded_pr_rows_still_prove_order_and_uniqueness_in_the_issue_list(self):
        mixed = _pull(300, pull_request={}, updated_at=_OLD)
        issue = _pull(301)
        cases = (
            ("duplicate ID", [mixed, {**mixed, "number": 110}], []),
            ("duplicate number", [mixed, {**issue, "number": mixed["number"], "updated_at": _OLD}], []),
            ("out of order", [mixed, issue], [issue["number"]]),
        )
        for case, rows, issue_numbers in cases:
            with self.subTest(case=case):
                client, _, _ = self.client((200, rows, {}))
                feed = client.get_open_work(_REPOSITORY, "issue", deadline=time.monotonic() + 10)
                self.assertTrue(feed.usable)
                self.assertEqual(feed.reason_code, "invalid_response")
                self.assertEqual([item.number for item in feed.items], issue_numbers)

    def test_open_pull_snapshot_requires_valid_draft_number_and_dates(self):
        client, _, _ = self.client((200, [
            _pull(draft=True), _pull(201, draft=1),
            _pull(202, draft=False, number=True), _pull(203, draft=False, updated_at="wrong"),
        ], {}))
        feed = client.get_open_work(_REPOSITORY, "pull_request", deadline=time.monotonic() + 10)
        self.assertTrue(feed.usable)
        self.assertEqual(feed.reason_code, "invalid_response")
        (item,) = feed.items
        self.assertIs(item.draft, True)

    def test_invalid_open_pull_content_contributes_only_a_valid_identity(self):
        good = _pull(200, draft=False)
        invalid = {**good, "id": 201, "draft": "true"}
        unrelated = _pull(203, draft=True)
        cases = (
            ("conflicting identity", invalid, ["203"]),
            ("missing source ID", {**invalid, "id": None}, ["200", "203"]),
            ("missing creation time", {**invalid, "created_at": None}, ["200", "203"]),
            ("invalid number", {**invalid, "number": True}, ["200", "203"]),
            ("same identity", {**invalid, "id": 200}, ["200", "203"]),
        )
        for case, rejected, usable_ids in cases:
            with self.subTest(case=case):
                client, _, _ = self.client((200, [rejected, good, unrelated], {}))
                feed = client.get_open_work(_REPOSITORY, "pull_request", deadline=time.monotonic() + 10)
                self.assertEqual(feed.reason_code, "invalid_response")
                self.assertEqual([item.source_id for item in feed.items], usable_ids)

    def test_release_collection_preserves_valid_records_and_reconstructs_links(self):
        client, _, _ = self.client((200, [
            _release(draft=True, published_at=None),
            _release(101, published_at=None),
            _release(102),
        ], {}))
        feed = self.releases(client)
        self.assertTrue(feed.usable)
        self.assertEqual(feed.reason_code, "invalid_response")
        item, = feed.items
        self.assertEqual(item.source_id, "102")
        self.assertEqual(item.kind, "release")
        self.assertEqual(item.title, "trial/v1#preview")
        self.assertTrue(item.prerelease)
        self.assertEqual(item.published_at, datetime(2026, 11, 4, 14, tzinfo=UTC))
        self.assertEqual(item.created_at, datetime(2026, 10, 1, tzinfo=UTC))
        self.assertEqual(item.url, "https://github.com/Owner/Project/releases/tag/trial%2Fv1%23preview")
        self.assertNotIn("private release notes", repr(feed))

    def test_release_cap_stays_partial_even_with_old_publications(self):
        client, _, adapter = self.client(
            (200, [_release(published_at=_OLD)], {"Link": '<https://other.invalid/api>; rel="next"'}),
            (200, [_release(101, published_at=_OLD)], {"Link": _NEXT}),
        )
        feed = self.releases(client)
        self.assertEqual(feed.reason_code, "page_limit")
        self.assertEqual({item.source_id for item in feed.items}, {"100", "101"})
        for page, (request, _) in enumerate(adapter.requests, start=1):
            url = urlsplit(request.url)
            self.assertEqual(url.netloc, "api.github.com")
            self.assertEqual(url.path, "/repositories/42/releases")
            self.assertEqual(parse_qs(url.query), {"per_page": ["50"], "page": [str(page)]})
        self.assertEqual(len(adapter.requests), 2)

    def test_pulls_include_all_states_and_translate_event_fields(self):
        client, _, adapter = self.client((200, [
            _pull(title="Report\x00update", state="closed", merged_at=_RECENT, closed_at=_RECENT),
            _pull(201, state="closed", closed_at=_RECENT),
            _pull(202),
            _pull(203, state="closed", merged_at=_RECENT),
        ], {}))
        feed = self.pulls(client)
        self.assertTrue(feed.usable)
        self.assertIsNone(feed.reason_code)
        merged, closed, opened, merged_without_close = feed.items
        self.assertEqual(merged.title, "Report update")
        self.assertEqual(merged.url, "https://github.com/Owner/Project/pull/8")
        self.assertEqual(merged.merged_at, datetime(2026, 11, 4, 14, tzinfo=UTC))
        self.assertEqual(merged.closed_at, merged.merged_at)
        self.assertEqual(closed.closed_at, merged.merged_at)
        self.assertIsNone(closed.merged_at)
        self.assertIsNone(opened.closed_at)
        self.assertIsNone(opened.merged_at)
        self.assertEqual(merged_without_close.merged_at, merged.merged_at)
        self.assertIsNone(merged_without_close.closed_at)
        request, _ = adapter.requests[0]
        self.assertEqual(parse_qs(urlsplit(request.url).query), {
            "state": ["all"], "sort": ["updated"], "direction": ["desc"], "per_page": ["50"], "page": ["1"],
        })

    def test_closed_pull_without_terminal_timestamp_keeps_valid_observations_and_marks_feed_incomplete(self):
        opened = _pull()
        closed_without_terminal = _pull(201, state="closed")
        merged = _pull(202, state="closed", merged_at=_RECENT, closed_at=_RECENT)
        client, _, _ = self.client(
            (200, [opened], {"Link": _NEXT}),
            (200, [closed_without_terminal, merged], {}),
        )
        feed = self.pulls(client)
        self.assertEqual(feed.reason_code, "invalid_response")
        self.assertTrue(feed.usable)
        self.assertEqual([item.source_id for item in feed.items], ["200", "202"])

        client, _, _ = self.client((200, [closed_without_terminal], {}))
        feed = self.pulls(client)
        self.assertEqual(feed.reason_code, "invalid_response")
        self.assertFalse(feed.usable)
        self.assertEqual(feed.items, ())

    def test_overlapping_pull_pages_only_discard_disputed_identities(self):
        first = _pull(200)
        unrelated = _pull(203)
        cases = (
            ("same identity", {**first, "title": "Renamed pull request"}, ["200", "203"]),
            ("same number and different ID", {**first, "id": 201}, ["203"]),
        )
        for case, overlap, usable_ids in cases:
            with self.subTest(case=case):
                client, _, _ = self.client(
                    (200, [first], {"Link": _NEXT}),
                    (200, [overlap, unrelated], {}),
                )
                feed = self.pulls(client)
                self.assertEqual(feed.reason_code, "invalid_response")
                self.assertEqual([item.source_id for item in feed.items], usable_ids)

    def test_pr_cap_is_complete_with_proven_out_of_window_tail(self):
        client, _, adapter = self.client(
            (200, [_pull()], {"Link": _NEXT}),
            (200, [_pull(201, updated_at=_OLD)], {"Link": _NEXT}),
        )
        feed = self.pulls(client)
        self.assertIsNone(feed.reason_code)
        self.assertEqual(len(adapter.requests), 2)

    def test_observed_old_pr_does_not_prove_coverage_with_unreliable_ordering(self):
        for updates in (
            (None, _OLD),
            (_RECENT, "2026-11-05T00:00:00Z", _OLD),
            (_RECENT, "2026-10-13T00:00:00Z"),
        ):
            with self.subTest(updates=updates):
                first, *second = [
                    _pull(identifier, updated_at=updated_at)
                    for identifier, updated_at in enumerate(updates, start=200)
                ]
                client, _, adapter = self.client(
                    (200, [first], {"Link": _NEXT}),
                    (200, second, {"Link": _NEXT}),
                )
                feed = self.pulls(client)
                self.assertTrue(feed.usable)
                self.assertEqual(feed.reason_code, "page_limit")
                self.assertEqual(len(adapter.requests), 2)

    def test_malformed_page_is_distinct_from_successful_empty_feed(self):
        for payload, reason in ((b"{", "invalid_response"), ({}, "invalid_response"), ([], None)):
            with self.subTest(payload=payload):
                client, _, _ = self.client((200, payload, {}))
                feed = self.releases(client)
                self.assertEqual(feed.items, ())
                self.assertEqual(feed.reason_code, reason)
                self.assertEqual(feed.usable, reason is None)

    def test_malformed_pagination_preserves_items_without_claiming_coverage(self):
        client, _, _ = self.client((200, [_release()], {"Link": 'broken; rel="prev"'}))
        feed = self.releases(client)
        self.assertEqual(feed.reason_code, "invalid_response")
        self.assertTrue(feed.usable)
        self.assertEqual(feed.items[0].source_id, "100")

    def test_rate_limit_after_valid_page_preserves_records_and_retry_time(self):
        now = 1_785_000_000
        retry_date = format_datetime(datetime.fromtimestamp(now + 120, UTC), usegmt=True)
        for status, headers, message, delay in (
            (429, {"Retry-After": "30"}, "", 30),
            (403, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(now + 90)}, "", 90),
            (403, {"Retry-After": retry_date}, "", 120),
            (403, {}, "You exceeded a secondary rate limit.", 60),
        ):
            with self.subTest(status=status, headers=headers):
                client, _, _ = self.client(
                    (200, [_release()], {"Link": _NEXT}),
                    (status, {"message": message, "detail": "access_token=secret"}, headers),
                )
                with mock.patch("clients.github_client.time.time", return_value=now):
                    feed = self.releases(client)
                self.assertTrue(feed.usable)
                self.assertEqual(feed.reason_code, "rate_limited")
                self.assertEqual(feed.retry_at, datetime.fromtimestamp(now, UTC) + timedelta(seconds=delay))
                self.assertEqual(feed.items[0].source_id, "100")
                self.assertNotIn("secret", repr(feed))

    def test_requests_fail_with_bounded_sanitized_reasons(self):
        for outcome, reason in (
            (requests.Timeout("token=secret"), "timeout"),
            (requests.ConnectionError("url=private"), "network_error"),
            ((403, {"message": "private scope"}, {}), "forbidden"),
            ((200, {"id": True, "full_name": "owner/repo"}, {}), "invalid_response"),
        ):
            with self.subTest(reason=reason):
                client, _, _ = self.client(outcome)
                with self.assertRaisesRegex(GitHubError, f"^{reason}$") as raised:
                    client.get_repository("owner/repo", deadline=time.monotonic() + 10)
                self.assertIsNone(raised.exception.__context__)

    def test_deadline_limits_each_request_and_rejects_a_late_page(self):
        current = 24.0

        def first_page():
            nonlocal current
            current = 28.0
            return 200, [_release()], {"Link": _NEXT}

        def late_page():
            nonlocal current
            current = 30.5
            return 200, [_release(101)], {}

        client, _, adapter = self.client(first_page, late_page)
        with mock.patch("clients.github_client.time.monotonic", side_effect=lambda: current):
            feed = client.get_releases(_REPOSITORY, window_start=_WINDOW, deadline=30.0)
            with self.assertRaisesRegex(GitHubError, "^deadline_exceeded$"):
                client.get_repository_by_id(42, deadline=30.0)
        self.assertTrue(feed.usable)
        self.assertEqual(feed.reason_code, "deadline_exceeded")
        self.assertEqual([item.source_id for item in feed.items], ["100"])
        self.assertEqual([options["timeout"].total for _, options in adapter.requests], [5.0, 2.0])

    def test_late_request_has_timeout_when_repository_budget_remains(self):
        current = 20.0

        def late_response():
            nonlocal current
            current = 26.0
            return 200, {"id": 42, "full_name": "Owner/Project"}, {}

        client, _, _ = self.client(late_response)
        with mock.patch("clients.github_client.time.monotonic", side_effect=lambda: current):
            with self.assertRaisesRegex(GitHubError, "^timeout$"):
                client.get_repository_by_id(42, deadline=40.0)

    def test_deadline_stops_consuming_a_response_that_keeps_sending_data(self):
        class DrippingBody:
            def __init__(self):
                self.reads = 0
                self.closed = False
                self.timeouts = []
                # Model the response file ownership used with Connection: close.
                self._fp = SimpleNamespace(fp=SimpleNamespace(raw=SimpleNamespace(
                    _sock=SimpleNamespace(settimeout=self.timeouts.append),
                )))

            def read1(self, _size):
                self.reads += 1
                return b" " if self.reads <= 10 else b""

            read = read1

            def close(self):
                self.closed = True

        body = DrippingBody()
        client, _, _ = self.client((200, body, {}))
        with mock.patch("clients.github_client.time.monotonic", side_effect=lambda: 100 + body.reads / 4):
            with self.assertRaisesRegex(GitHubError, "^deadline_exceeded$"):
                client.get_repository_by_id(42, deadline=101)
        self.assertLess(body.reads, 10)
        self.assertEqual(body.timeouts, [1, 0.75, 0.5, 0.25])
        self.assertTrue(body.closed)
