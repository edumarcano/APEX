"""Read repository identity, releases, pull requests, and issues from GitHub."""

from __future__ import annotations

import json
import re
import threading
import time
import unicodedata
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from socket import socket
from typing import Literal
from urllib.parse import quote, unquote, urljoin, urlsplit

import requests
from urllib3.exceptions import HTTPError as Urllib3Error, ReadTimeoutError
from urllib3.response import HTTPResponse
from urllib3.util import Timeout

_API_ROOT = "https://api.github.com"
_WEB_ROOT = "https://github.com"
GITHUB_REPOSITORY_SLUG_MAX_LENGTH = 140
# GitHub.com managed usernames append an underscore and the enterprise shortcode.
_OWNER = r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]{3,8})?"
_SLUG = re.compile(rf"{_OWNER}/[A-Za-z0-9._-]{{1,100}}")
_API_PATH = re.compile(
    r"/(?:repos/(?P<slug>[^/]+/[^/]+)|repositories/(?P<id>[1-9][0-9]{0,18}))(?P<feed>/pulls|/releases|/issues)?"
)
_TIMESTAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})"
)
_UNSAFE_LOCATION = re.compile(r"[\x00-\x20\x7f\\]")
_INVALID_TAG_CHAR = re.compile(r"[\x00-\x20\x7f~^:?*\[\\]")
_PAGINATION_LINK = re.compile(r'<[^<>\s]+>\s*;\s*rel\s*=\s*"(first|prev|next|last)"')
_PAGE_SIZE = 50
_MAX_PAGES = 2
_MAX_REDIRECTS = 2
_REQUEST_TIMEOUT_SECONDS = 5.0
_MAX_BODY_BYTES = 8 * 1024 * 1024
_REDIRECTS = {301, 302, 303, 307, 308}

GitHubOpenKind = Literal["pull_request", "issue"]
GitHubItemKind = Literal["release", "pull_request", "issue"]
GitHubReason = Literal[
    "invalid_repository", "identity_mismatch", "unsafe_redirect", "invalid_response",
    "closed", "deadline_exceeded", "timeout", "network_error", "rate_limited",
    "unauthorized", "forbidden", "not_found", "upstream_error", "page_limit",
]


@dataclass(frozen=True, slots=True)
class GitHubRepository:
    github_id: int
    full_name: str


@dataclass(frozen=True, slots=True)
class GitHubItemIdentity:
    kind: GitHubItemKind
    source_id: str
    url: str
    created_at: datetime


@dataclass(frozen=True, slots=True)
class GitHubIssue:
    title: str
    state: Literal["open", "closed"]
    body: str
    labels: tuple[str, ...]
    milestone: str | None


@dataclass(frozen=True, slots=True)
class GitHubItem:
    source_id: str
    kind: GitHubItemKind
    title: str
    url: str
    created_at: datetime
    published_at: datetime | None = None
    merged_at: datetime | None = None
    closed_at: datetime | None = None
    prerelease: bool = False
    routine: bool | None = None

    @property
    def identity(self) -> GitHubItemIdentity:
        return GitHubItemIdentity(self.kind, self.source_id, self.url, self.created_at)


@dataclass(frozen=True, slots=True)
class GitHubOpenItem:
    anchor: GitHubItem
    number: int
    updated_at: datetime
    draft: bool | None

    @property
    def source_id(self) -> str:
        return self.anchor.source_id

    @property
    def identity(self) -> GitHubItemIdentity:
        return self.anchor.identity


@dataclass(frozen=True, slots=True)
class _MixedIssuePull:
    # This is an issue-list slot. Pull identity comes from the pulls endpoints.
    identity: GitHubItemIdentity


def disputed_item_identities(identities: Iterable[GitHubItemIdentity]) -> frozenset[GitHubItemIdentity]:
    """Find every conflicting immutable claim for numbered items in one repository."""
    by_source: dict[tuple[GitHubItemKind, str], set[GitHubItemIdentity]] = defaultdict(set)
    by_url: dict[str, set[GitHubItemIdentity]] = defaultdict(set)
    for identity in identities:
        if identity.kind == "release":
            continue  # Several long release tags can share the repository's releases link.
        by_source[identity.kind, identity.source_id].add(identity)
        by_url[identity.url].add(identity)
    return frozenset(
        identity for groups in (by_source.values(), by_url.values())
        for group in groups if len(group) > 1 for identity in group
    )


@dataclass(frozen=True, slots=True)
class GitHubFeed[Item: (GitHubItem, GitHubOpenItem)]:
    items: tuple[Item, ...] = ()
    reason_code: GitHubReason | None = None
    usable_empty: bool = False
    retry_at: datetime | None = None
    # Includes numbered rows rejected during content validation or suppressed during pagination.
    identity_claims: frozenset[GitHubItemIdentity] = frozenset()

    @property
    def usable(self) -> bool:
        return bool(self.items) or self.usable_empty

    def without_disputes(self, disputes: frozenset[GitHubItemIdentity]) -> GitHubFeed[Item]:
        remaining = tuple(item for item in self.items if item.identity not in disputes)
        if len(remaining) == len(self.items):
            return self
        reason = "invalid_response" if self.reason_code in (None, "page_limit") else self.reason_code
        return replace(self, items=remaining, reason_code=reason)


class GitHubError(RuntimeError):
    """An upstream failure represented without request or response content."""

    def __init__(self, reason_code: GitHubReason, retry_at: datetime | None = None) -> None:
        super().__init__(reason_code)
        self.reason_code = reason_code
        self.retry_at = retry_at


def _valid_id(value: object) -> bool:
    return type(value) is int and 0 < value < 2**63


def is_github_repository_slug(value: object) -> bool:
    """Check a GitHub.com owner/repo slug before using it in a path."""
    if not isinstance(value, str) or len(value) > GITHUB_REPOSITORY_SLUG_MAX_LENGTH or not _SLUG.fullmatch(value):
        return False
    owner, repo = value.split("/")
    return len(owner) <= 39 and repo not in {".", ".."}


def _date(value: object) -> datetime:
    if not isinstance(value, str) or not _TIMESTAMP.fullmatch(value):
        raise ValueError
    return datetime.fromisoformat(value).astimezone(UTC)


def _title(value: object) -> str:
    if not isinstance(value, str):
        return ""
    return "".join(
        " " if unicodedata.category(char) in {"Cc", "Cs"} else char for char in value
    ).strip()[:512].rstrip()


def _routine(labels: object) -> bool | None:
    if not isinstance(labels, list) or len(labels) > 100:
        return None
    names = []
    for label in labels:
        name = label.get("name") if isinstance(label, dict) else None
        if not isinstance(name, str) or not 1 <= len(name) <= 512:
            return None
        names.append(name.casefold())
    return any(name in {"dependencies", "maintenance"} for name in names)


def _numbered_item_identity(
    row: dict, kind: GitHubOpenKind, full_name: str, *, open_snapshot: bool = False,
) -> GitHubItemIdentity:
    source_id, number = row.get("id"), row.get("number")
    if not _valid_id(source_id) or not _valid_id(number) or (open_snapshot and number >= 2**53):
        raise ValueError
    segment = "pull" if kind == "pull_request" else "issues"
    return GitHubItemIdentity(
        kind, str(source_id), f"{_WEB_ROOT}/{full_name}/{segment}/{number}", _date(row.get("created_at")),
    )


def _parse_open_item(
    row: dict, kind: GitHubOpenKind, full_name: str, record_identity: Callable[[GitHubItemIdentity], None],
) -> tuple[GitHubOpenItem | _MixedIssuePull, datetime]:
    identity = _numbered_item_identity(row, kind, full_name, open_snapshot=True)
    record_identity(identity)
    mixed_pull = kind == "issue" and "pull_request" in row
    if mixed_pull and not isinstance(row["pull_request"], dict):
        raise ValueError
    title = _title(row.get("title"))
    draft = row.get("draft") if kind == "pull_request" else None
    if (
        not title or row.get("state") != "open"
        or (kind == "pull_request" and type(draft) is not bool)
    ):
        raise ValueError
    updated_at = _date(row.get("updated_at"))
    if updated_at < identity.created_at:
        raise ValueError
    if mixed_pull:
        return _MixedIssuePull(identity), updated_at
    anchor = GitHubItem(identity.source_id, kind, title, identity.url, identity.created_at)
    return GitHubOpenItem(anchor, row["number"], updated_at, draft), updated_at


def _release_url(base_url: str, tag: object) -> str:
    if (
        not isinstance(tag, str) or not 1 <= len(tag) <= 512 or ".." in tag
        or any(not part or part.startswith(".") for part in tag.split("/"))
        or _INVALID_TAG_CHAR.search(tag)
        or any(unicodedata.category(char) in {"Cc", "Cs"} for char in tag)
    ):
        raise ValueError
    url = f"{base_url}/releases/tag/{quote(tag, safe='')}"
    if len(url) > 2048:
        return f"{base_url}/releases"
    return url


def is_github_item_url(url: object, slug: object, kind: GitHubItemKind) -> bool:
    """Check a cached item URL against the canonical routes emitted by the collector."""
    if not isinstance(url, str) or not is_github_repository_slug(slug):
        return False
    base_url = f"{_WEB_ROOT}/{slug}"
    if kind == "release":
        if url == f"{base_url}/releases":
            return True
        prefix = f"{base_url}/releases/tag/"
        if not url.startswith(prefix):
            return False
        try:
            return url == _release_url(base_url, unquote(url[len(prefix):], errors="strict"))
        except ValueError:
            return False
    segment = "pull" if kind == "pull_request" else "issues"
    prefix = f"{base_url}/{segment}/"
    number = url[len(prefix):]
    return (
        url.startswith(prefix) and re.fullmatch(r"[1-9][0-9]{0,18}", number) is not None
        and _valid_id(int(number))
    )


def _parse_release(row: dict, full_name: str) -> tuple[GitHubItem | None, None]:
    if row.get("draft") is True:
        return None, None
    source_id = row.get("id")
    if not _valid_id(source_id):
        raise ValueError
    created_at = _date(row.get("created_at"))
    tag = row.get("tag_name")
    prerelease = row.get("prerelease")
    if row.get("draft") is not False or type(prerelease) is not bool:
        raise ValueError
    url = _release_url(f"{_WEB_ROOT}/{full_name}", tag)
    title = _title(row.get("name")) or _title(tag)
    if not title:
        raise ValueError
    return GitHubItem(
        str(source_id), "release", title, url, created_at,
        published_at=_date(row.get("published_at")), prerelease=prerelease,
    ), None


def _parse_historical_pull(
    row: dict, full_name: str, record_identity: Callable[[GitHubItemIdentity], None],
) -> tuple[GitHubItem, datetime | None]:
    identity = _numbered_item_identity(row, "pull_request", full_name)
    record_identity(identity)
    created_at = identity.created_at
    title = _title(row.get("title"))
    state = row.get("state")
    if not title or state not in ("open", "closed"):
        raise ValueError
    merged = row["merged_at"]
    closed = row["closed_at"]
    merged_at = _date(merged) if merged is not None else None
    closed_at = _date(closed) if closed is not None else None
    if state == "closed" and merged_at is None and closed_at is None:
        raise ValueError
    if any(event < created_at for event in (merged_at, closed_at) if event is not None):
        raise ValueError
    if merged_at is not None and closed_at is not None and closed_at < merged_at:
        raise ValueError
    # Historical update time only establishes pagination order. Events have their own timestamps.
    updated_at = None
    try:
        updated_at = _date(row.get("updated_at"))
    except (ValueError, OverflowError):
        pass
    if updated_at is not None and any(
        event > updated_at for event in (created_at, merged_at, closed_at) if event is not None
    ):
        updated_at = None
    return GitHubItem(
        identity.source_id, identity.kind, title, identity.url, created_at,
        merged_at=merged_at, closed_at=closed_at, routine=_routine(row.get("labels")),
    ), updated_at


def _retry_at(
    headers: requests.structures.CaseInsensitiveDict, *, exhausted: bool, rate_limited: bool,
) -> datetime | None:
    now = datetime.fromtimestamp(time.time(), UTC)
    candidates = []
    retry_after = headers.get("Retry-After")
    if retry_after:
        try:
            if retry_after.isascii() and retry_after.isdigit():
                candidates.append(now + timedelta(seconds=int(retry_after)))
            else:
                retry_date = parsedate_to_datetime(retry_after)
                if retry_date.tzinfo is not None:
                    candidates.append(retry_date.astimezone(UTC))
        except (ValueError, OverflowError):
            pass
    if exhausted or (rate_limited and not candidates and headers.get("X-RateLimit-Remaining") is None):
        try:
            candidates.append(datetime.fromtimestamp(int(headers.get("X-RateLimit-Reset", "")), UTC))
        except (ValueError, OverflowError, OSError):
            pass
    future = [candidate for candidate in candidates if candidate >= now]
    return max(future) if future else (now + timedelta(minutes=1) if rate_limited else None)


def _remaining_request_time(deadline: float, request_deadline: float) -> float:
    now = time.monotonic()
    if now >= deadline:
        raise GitHubError("deadline_exceeded")
    if now >= request_deadline:
        raise GitHubError("timeout")
    return min(deadline, request_deadline) - now


def _body_socket(raw: HTTPResponse) -> socket | None:
    sock = getattr(getattr(raw, "connection", None), "sock", None)
    if sock is not None:
        return sock
    # For Connection: close, http.client's response file owns the socket.
    response_file = getattr(getattr(raw, "_fp", None), "fp", None)
    return getattr(getattr(response_file, "raw", None), "_sock", None)


def _json(response: requests.Response, deadline: float, request_deadline: float) -> object:
    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
        raise GitHubError("invalid_response")
    body = bytearray()
    while True:
        remaining = _remaining_request_time(deadline, request_deadline)
        sock = _body_socket(response.raw)
        if sock is not None:
            sock.settimeout(remaining)
        chunk = response.raw.read1(64 * 1024)
        if not chunk:
            break
        body.extend(chunk)
        if len(body) > _MAX_BODY_BYTES:
            raise GitHubError("invalid_response")
    _remaining_request_time(deadline, request_deadline)
    try:
        return json.loads(body)
    except (ValueError, RecursionError):
        pass
    raise GitHubError("invalid_response")


def _response_error(response: requests.Response, deadline: float, request_deadline: float) -> GitHubError:
    status = response.status_code
    headers = response.headers
    exhausted = headers.get("X-RateLimit-Remaining") == "0"
    limited = status == 429 or (status == 403 and (exhausted or "Retry-After" in headers))
    if status == 403 and not limited:
        try:
            payload = _json(response, deadline, request_deadline)
        except GitHubError as exc:
            if exc.reason_code != "invalid_response":
                raise
            payload = None
        message = payload.get("message") if isinstance(payload, dict) else None
        limited = isinstance(message, str) and "secondary rate limit" in message[:512].lower()
    if limited:
        return GitHubError("rate_limited", _retry_at(headers, exhausted=exhausted, rate_limited=True))
    if status == 401:
        return GitHubError("unauthorized")
    if status == 403:
        return GitHubError("forbidden")
    if status == 404:
        return GitHubError("not_found")
    retry_at = _retry_at(headers, exhausted=False, rate_limited=False) if status == 503 else None
    return GitHubError("upstream_error", retry_at)


def _redirect_path(
    location: str, path: str, *, feed: str | None, expected_id: int | None,
) -> tuple[str, int | None]:
    if not location or _UNSAFE_LOCATION.search(location):
        raise GitHubError("unsafe_redirect")
    try:
        target = urlsplit(urljoin(f"{_API_ROOT}{path}", location))
    except ValueError:
        target = None
    if (
        target is None or target.scheme != "https"
        or target.netloc.lower() not in {"api.github.com", "api.github.com:443"}
        or target.fragment
    ):
        raise GitHubError("unsafe_redirect")
    match = _API_PATH.fullmatch(target.path)
    if match is None or match["feed"] != feed:
        raise GitHubError("unsafe_redirect")
    target_slug = match["slug"]
    if target_slug is not None:
        if feed is not None or not is_github_repository_slug(target_slug):
            raise GitHubError("unsafe_redirect")
    else:
        redirected_id = int(match["id"])
        if not _valid_id(redirected_id):
            raise GitHubError("unsafe_redirect")
        if expected_id is not None and redirected_id != expected_id:
            raise GitHubError("identity_mismatch")
        expected_id = redirected_id
    return target.path, expected_id


def _has_next(link_header: str | None) -> bool:
    if link_header is None:
        return False
    links = [_PAGINATION_LINK.fullmatch(part.strip()) for part in re.split(r",\s*(?=<)", link_header)]
    if any(link is None for link in links):
        raise GitHubError("invalid_response")
    return any(link is not None and link[1] == "next" for link in links)


class GitHubClient:
    """Own a dedicated Requests session for GitHub collection."""

    def __init__(self, token: str | None = None, *, session: requests.Session | None = None) -> None:
        self._session = session if session is not None else requests.Session()
        self._session.trust_env = False
        self._headers = {
            "Accept": "application/vnd.github+json",
            "Accept-Encoding": "identity",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if token:
            self._headers["Authorization"] = f"Bearer {token}"
        self._lock = threading.Lock()
        self._closed = False

    def close(self) -> None:
        with self._lock:
            if not self._closed:
                self._closed = True
                self._session.close()

    @contextmanager
    def _get(
        self, path: str, params: dict[str, str | int] | None, deadline: float,
    ) -> Iterator[tuple[requests.Response, float]]:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not self._lock.acquire(timeout=min(remaining, threading.TIMEOUT_MAX)):
            raise GitHubError("deadline_exceeded")
        error: GitHubReason
        try:
            if self._closed:
                raise GitHubError("closed")
            started = time.monotonic()
            remaining = deadline - started
            if remaining <= 0:
                raise GitHubError("deadline_exceeded")
            self._session.cookies.clear()
            request_timeout = min(remaining, _REQUEST_TIMEOUT_SECONDS)
            request_deadline = started + request_timeout
            try:
                request = self._session.prepare_request(requests.Request(
                    "GET", f"{_API_ROOT}{path}", params=params, headers=self._headers,
                ))
                # Session.send can drain a redirect body while preparing the next
                # request. Read directly from its pooled adapter so only this
                # client controls redirects and how much of each body is consumed.
                adapter = self._session.get_adapter(request.url)
                with adapter.send(
                    request, timeout=Timeout(total=request_timeout), stream=True,
                    verify=self._session.verify, proxies={},
                ) as response:
                    _remaining_request_time(deadline, request_deadline)
                    yield response, request_deadline
                return
            except (requests.Timeout, ReadTimeoutError, TimeoutError):
                error = "deadline_exceeded" if time.monotonic() >= deadline else "timeout"
            except (OSError, Urllib3Error, UnicodeError):
                error = "network_error"
        finally:
            self._lock.release()
        raise GitHubError(error)

    def _request(
        self, path: str, *, deadline: float, expected_id: int | None = None,
        feed: str | None = None,
        params: dict[str, str | int] | None = None,
    ) -> tuple[object, str | None, int | None]:
        for redirect_count in range(_MAX_REDIRECTS + 1):
            with self._get(path, params, deadline) as (response, request_deadline):
                if response.status_code == 200:
                    return _json(response, deadline, request_deadline), response.headers.get("Link"), expected_id
                if response.status_code not in _REDIRECTS:
                    raise _response_error(response, deadline, request_deadline)
                if redirect_count == _MAX_REDIRECTS:
                    break
                path, expected_id = _redirect_path(
                    response.headers.get("Location", ""), path,
                    feed=feed, expected_id=expected_id,
                )
        raise GitHubError("unsafe_redirect")

    def get_repository(self, slug: str, *, deadline: float) -> GitHubRepository:
        if not is_github_repository_slug(slug):
            raise GitHubError("invalid_repository")
        return self._repository(f"/repos/{slug}", deadline=deadline)

    def get_repository_by_id(self, github_id: int, *, deadline: float) -> GitHubRepository:
        if not _valid_id(github_id):
            raise GitHubError("invalid_repository")
        return self._repository(f"/repositories/{github_id}", deadline=deadline, expected_id=github_id)

    def _repository(
        self, path: str, *, deadline: float, expected_id: int | None = None,
    ) -> GitHubRepository:
        payload, _, expected_id = self._request(path, deadline=deadline, expected_id=expected_id)
        if not isinstance(payload, dict):
            raise GitHubError("invalid_response")
        github_id, full_name = payload.get("id"), payload.get("full_name")
        if not _valid_id(github_id) or not is_github_repository_slug(full_name):
            raise GitHubError("invalid_response")
        if expected_id is not None and github_id != expected_id:
            raise GitHubError("identity_mismatch")
        return GitHubRepository(github_id, full_name)

    def get_issue(
        self, repository: GitHubRepository, number: int, expected: GitHubItemIdentity, *, deadline: float,
    ) -> GitHubIssue:
        if not _valid_id(repository.github_id) or not is_github_repository_slug(repository.full_name):
            raise GitHubError("invalid_repository")
        if not _valid_id(number) or number >= 2**53:
            raise GitHubError("identity_mismatch")
        # An issue transfer must never redirect this read to another repository or number.
        path = f"/repositories/{repository.github_id}/issues/{number}"
        with self._get(path, None, deadline) as (response, request_deadline):
            if response.status_code in _REDIRECTS:
                raise GitHubError("unsafe_redirect")
            if response.status_code == 410:
                raise GitHubError("not_found")
            if response.status_code != 200:
                raise _response_error(response, deadline, request_deadline)
            row = _json(response, deadline, request_deadline)
        if not isinstance(row, dict):
            raise GitHubError("invalid_response")
        try:
            identity = _numbered_item_identity(row, "issue", repository.full_name, open_snapshot=True)
            if (
                "pull_request" in row or identity != expected or row["number"] != number
                or row["html_url"] != identity.url
                or row["repository_url"] != f"{_API_ROOT}/repos/{repository.full_name}"
            ):
                raise GitHubError("identity_mismatch")
            title, state, body = _title(row["title"]), row["state"], row["body"]
            if not title or state not in ("open", "closed") or (body is not None and not isinstance(body, str)):
                raise ValueError
            if body and len(body.encode("utf-8")) > 256 * 1024:
                raise ValueError
            labels = row["labels"]
            if not isinstance(labels, list) or len(labels) > 100:
                raise ValueError
            names = tuple(_title(label.get("name")) if isinstance(label, dict) else "" for label in labels)
            milestone = row["milestone"]
            if milestone is not None:
                milestone = _title(milestone.get("title")) if isinstance(milestone, dict) else ""
            if not all(names) or milestone == "":
                raise ValueError
            return GitHubIssue(title, state, body or "", names, milestone)
        except (ValueError, KeyError, OverflowError):
            raise GitHubError("invalid_response") from None

    def get_releases(
        self, repository: GitHubRepository, *, window_start: datetime, deadline: float,
    ) -> GitHubFeed[GitHubItem]:
        return self._feed(
            repository, "/releases", {},
            lambda row, _record: _parse_release(row, repository.full_name), deadline=deadline,
        )

    def get_pull_requests(
        self, repository: GitHubRepository, *, window_start: datetime, deadline: float,
    ) -> GitHubFeed[GitHubItem]:
        return self._feed(
            repository, "/pulls", {"state": "all", "sort": "updated", "direction": "desc"},
            lambda row, record: _parse_historical_pull(row, repository.full_name, record),
            deadline=deadline, window_start=window_start,
        )

    def get_open_work(
        self, repository: GitHubRepository, kind: GitHubOpenKind, *, deadline: float,
    ) -> GitHubFeed[GitHubOpenItem]:
        return self._feed(
            repository, "/pulls" if kind == "pull_request" else "/issues",
            {"state": "open", "sort": "updated", "direction": "desc"},
            lambda row, record: _parse_open_item(row, kind, repository.full_name, record),
            deadline=deadline, open_snapshot=True,
        )

    def _feed[Item: (GitHubItem, GitHubOpenItem)](
        self, repository: GitHubRepository, feed: str, params: dict[str, str | int],
        decode: Callable[[dict, Callable[[GitHubItemIdentity], None]], tuple[Item | _MixedIssuePull | None, datetime | None]],
        *, deadline: float, window_start: datetime | None = None, open_snapshot: bool = False,
    ) -> GitHubFeed[Item]:
        if not is_github_repository_slug(repository.full_name) or not _valid_id(repository.github_id):
            return GitHubFeed(reason_code="invalid_repository")
        # The slug can be reassigned between metadata and feed requests.
        path = f"/repositories/{repository.github_id}{feed}"
        items: list[Item] = []
        seen_ids: set[str] = set()
        seen_urls: set[str] = set()
        claims: set[GitHubItemIdentity] = set()
        usable_empty = False
        malformed = False
        ordered = True
        previous_update = None
        try:
            for page in range(1, _MAX_PAGES + 1):
                payload, link, _ = self._request(
                    path, deadline=deadline,
                    expected_id=repository.github_id, feed=feed,
                    params={**params, "per_page": _PAGE_SIZE, "page": page},
                )
                if not isinstance(payload, list):
                    raise GitHubError("invalid_response")
                if len(payload) > _PAGE_SIZE:
                    malformed = True
                usable_empty = usable_empty or not payload
                for row in payload[:_PAGE_SIZE]:
                    if time.monotonic() >= deadline:
                        raise GitHubError("deadline_exceeded")
                    try:
                        if not isinstance(row, dict):
                            raise ValueError
                        item, updated_at = decode(row, claims.add)
                    except (ValueError, KeyError, OverflowError):
                        malformed = True
                        ordered = False
                        continue
                    if item is None:
                        usable_empty = True
                    else:
                        claim = item.identity
                        duplicate = claim.source_id in seen_ids
                        seen_ids.add(claim.source_id)
                        if claim.kind != "release":
                            duplicate = duplicate or claim.url in seen_urls
                            seen_urls.add(claim.url)
                        if duplicate:
                            # Moving entries can create gaps in page-based pagination.
                            malformed = True
                        if isinstance(item, _MixedIssuePull):
                            usable_empty = True
                        elif not duplicate:
                            items.append(item)
                    if open_snapshot and previous_update is not None and updated_at > previous_update:
                        malformed = True
                    if updated_at is None or (previous_update is not None and updated_at > previous_update):
                        ordered = False
                    previous_update = updated_at
                if time.monotonic() >= deadline:
                    raise GitHubError("deadline_exceeded")
                has_next = _has_next(link)
                if open_snapshot and has_next and len(payload) != _PAGE_SIZE:
                    malformed = True
                if not has_next or (
                    window_start is not None and not malformed and ordered
                    and previous_update is not None and previous_update < window_start
                ):
                    reason = "invalid_response" if malformed else None
                    break
            else:
                reason = "invalid_response" if malformed else "page_limit"
        except GitHubError as error:
            reason, retry_at = error.reason_code, error.retry_at
        else:
            retry_at = None
        return GitHubFeed(
            items=tuple(items), reason_code=reason, usable_empty=usable_empty,
            retry_at=retry_at, identity_claims=frozenset(claims),
        ).without_disputes(disputed_item_identities(claims))
