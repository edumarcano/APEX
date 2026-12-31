"""Collect GitHub observations without holding a database transaction."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from typing import Literal

from clients.github_client import (
    GitHubClient,
    GitHubError,
    GitHubFeed,
    GitHubIssue,
    GitHubOpenItem,
    GitHubOpenKind,
    GitHubRepository,
    disputed_item_identities,
)
from core.portfolio.demo import utc_now
from core.portfolio.models import OPEN_WORK_KINDS, PortfolioIssue, PortfolioMode, PortfolioRepository, portfolio_window
from core.portfolio.store import (
    OpenFeedObservation, PortfolioConflictError, PortfolioStore, RefreshObservation, RefreshTarget,
)

_REFRESH_SECONDS = 20
_FAILURE_COOLDOWN = timedelta(minutes=2)
_RATE_LIMIT_COOLDOWN = timedelta(minutes=15)


class RefreshInProgress(RuntimeError):
    """A refresh already owns this repository."""


class RefreshUnavailable(RuntimeError):
    """The collection service cannot admit a refresh."""


class RefreshDeferred(RuntimeError):
    def __init__(self, retry_at: datetime, now: datetime, *, scope: Literal["provider", "repository", "issue"]) -> None:
        super().__init__("Portfolio refresh is on cooldown.")
        self.retry_at = retry_at
        self.now = now
        self.scope = scope


class PortfolioRefreshService:
    """Serialize provider access and drain admitted work before closing the client."""

    def __init__(
        self, store: PortfolioStore, client: GitHubClient | None, *, clock: Callable[[], datetime] = utc_now,
    ) -> None:
        self._store = store
        self._client = client
        self._clock = clock
        self._condition = threading.Condition()
        self._active: set[tuple[PortfolioMode, str]] = set()
        self._closing = False
        self._provider = threading.Lock()
        self._detail_retry: datetime | None = None
        # A missing issue number denotes the repository metadata endpoint.
        self._detail_outages: dict[tuple[str, int | None], datetime] = {}

    @contextmanager
    def _admit(self, mode: PortfolioMode, repository_id: str) -> Iterator[None]:
        key = (mode, repository_id)
        with self._condition:
            if self._closing:
                raise RefreshUnavailable()
            if key in self._active:
                raise RefreshInProgress()
            self._active.add(key)
        try:
            yield
        finally:
            with self._condition:
                self._active.remove(key)
                self._condition.notify_all()

    def close(self, *, timeout: float) -> bool:
        with self._condition:
            self._closing = True
            if not self._condition.wait_for(lambda: not self._active, timeout=timeout):
                return False
            client, self._client = self._client, None
            if client is not None:
                client.close()
            return True

    def _check_cooldown(self, started: datetime, repository_retry: datetime | None) -> None:
        provider_retry = self._store.rate_limit_until("production")
        if self._detail_retry and (provider_retry is None or self._detail_retry > provider_retry):
            provider_retry = self._detail_retry
        if provider_retry is not None and provider_retry > started:
            retry_at = max(provider_retry, repository_retry) if repository_retry is not None else provider_retry
            raise RefreshDeferred(retry_at, started, scope="provider")
        if repository_retry is not None and repository_retry > started:
            raise RefreshDeferred(repository_retry, started, scope="repository")

    def issue(self, mode: PortfolioMode, project_id: str, item_id: str) -> PortfolioIssue:
        deadline = time.monotonic() + _REFRESH_SECONDS
        scope = "production" if mode == "production" else "sandbox"
        target = self._store.issue_target(scope, project_id, item_id)
        with self._admit(mode, target.repository_id):
            if mode != "production":
                detail = GitHubIssue(target.title, "open", "Synthetic issue for **APEX**.", ("example",), None)
            else:
                if not self._provider.acquire(timeout=max(0, deadline - time.monotonic())):
                    raise RefreshUnavailable()
                try:
                    current = self._store.issue_target(scope, project_id, item_id)
                    if current.generation != target.generation:
                        raise PortfolioConflictError("Project changed during retrieval.")
                    target = current
                    if target.github_id is None:
                        raise PortfolioConflictError("Unverified repository.")
                    now = self._clock()
                    self._check_cooldown(now, target.retry_at)
                    endpoint = (target.repository_id, None)
                    issue_endpoint = (target.repository_id, target.number)
                    self._detail_outages = {key: until for key, until in self._detail_outages.items() if until > now}
                    retry_at = max(self._detail_outages.get(key, now) for key in (endpoint, issue_endpoint))
                    if retry_at > now:
                        raise RefreshDeferred(retry_at, now, scope="issue")
                    if self._client is None:
                        raise RefreshUnavailable()
                    repository = self._client.get_repository_by_id(target.github_id, deadline=deadline)
                    if repository.full_name != target.slug:
                        raise PortfolioConflictError("Refresh the renamed repository.")
                    endpoint = issue_endpoint
                    detail = self._client.get_issue(repository, target.number, target.identity, deadline=deadline)
                    if self._store.issue_target(scope, project_id, item_id) != target:
                        raise PortfolioConflictError("Issue changed during retrieval.")
                except GitHubError as exc:
                    if exc.reason_code == "rate_limited":
                        now = self._clock()
                        self._detail_retry = self._retry_time(now, exc.reason_code, exc.retry_at)
                        raise RefreshDeferred(self._detail_retry, now, scope="provider") from exc
                    if exc.reason_code == "upstream_error" and exc.retry_at is not None:
                        now = self._clock()
                        if exc.retry_at > now:
                            self._detail_outages[endpoint] = exc.retry_at
                            raise RefreshDeferred(exc.retry_at, now, scope="issue") from exc
                    raise
                finally:
                    self._provider.release()
            return PortfolioIssue(
                item_id=item_id, repository_id=target.repository_id, link_revision=target.link_revision,
                number=target.number, repository=target.slug, title=detail.title, state=detail.state,
                body=detail.body, labels=list(detail.labels), milestone=detail.milestone, url=target.identity.url,
            )

    def refresh(self, mode: PortfolioMode, repository_id: str) -> PortfolioRepository:
        deadline = time.monotonic() + _REFRESH_SECONDS
        with self._admit(mode, repository_id):
            if mode != "production":
                return self._store.refresh_target("sandbox", repository_id).repository
            # Confirm scope before waiting for the shared provider. Recheck
            # tracking and cooldown at the point where the fetch can start.
            admitted = self._store.refresh_target("production", repository_id, include_open_work=False)
            if not self._provider.acquire(timeout=max(0, deadline - time.monotonic())):
                raise RefreshUnavailable()
            try:
                target = self._store.refresh_target("production", repository_id)
                if target.generation != admitted.generation:
                    raise PortfolioConflictError("Project changed during refresh.")
                started = self._clock()
                retry_at = self._detail_outages.get((repository_id, None))
                if retry_at and retry_at > started:
                    raise RefreshDeferred(retry_at, started, scope="repository")
                self._check_cooldown(started, target.repository.retry_at)
                if self._client is None:
                    raise RefreshUnavailable()
                observation = self._collect(self._client, target, started, deadline)
                return self._store.save_refresh("production", repository_id, observation, generation=target.generation)
            finally:
                self._provider.release()

    @staticmethod
    def _resolve(client: GitHubClient, target: RefreshTarget, deadline: float) -> GitHubRepository:
        try:
            return client.get_repository(target.repository.full_name, deadline=deadline)
        except GitHubError as exc:
            if exc.reason_code != "not_found" or target.github_id is None:
                raise
            return client.get_repository_by_id(target.github_id, deadline=deadline)

    def _collect(
        self, client: GitHubClient, target: RefreshTarget, started: datetime, deadline: float,
    ) -> RefreshObservation:
        open_kinds = tuple(
            kind for kind in OPEN_WORK_KINDS
            if (feed_retry := target.repository.open_work[kind].coverage.retry_at) is None or feed_retry <= started
        )
        try:
            identity = self._resolve(client, target, deadline)
        except GitHubError as exc:
            return self._failure(started, exc.reason_code, open_kinds, exc.retry_at)
        if target.github_id is not None and target.github_id != identity.github_id:
            return self._failure(started, "identity_conflict", open_kinds)

        start, _ = portfolio_window(started)
        releases = client.get_releases(identity, window_start=start, deadline=deadline)
        history = None
        if releases.reason_code != "rate_limited":
            history = client.get_pull_requests(identity, window_start=start, deadline=deadline)

        observed = self._clock()
        open_feeds = []
        if history is not None and history.reason_code != "rate_limited":
            for kind in open_kinds:
                attempt = self._clock()
                feed = client.get_open_work(identity, kind, deadline=deadline)
                if kind == "pull_request":
                    # Reconcile both feeds before either can establish an anchor.
                    disputes = disputed_item_identities(history.identity_claims | feed.identity_claims)
                    history = history.without_disputes(disputes)
                    feed = feed.without_disputes(disputes)
                open_feeds.append(self._open_observation(kind, feed, attempt))
                if feed.reason_code == "rate_limited":
                    break

        feeds = (releases,) if history is None else (releases, history)
        items = tuple(item for feed in feeds for item in feed.items)
        usable_empty_feed = any(feed.usable and not feed.items for feed in feeds)
        reasons = [feed.reason_code for feed in feeds if feed.reason_code is not None]
        if not reasons:
            return RefreshObservation(
                started, observed, "complete", "observed", None, identity, items,
                usable_empty_feed=usable_empty_feed, open_feeds=tuple(open_feeds),
            )

        reason = "rate_limited" if "rate_limited" in reasons else next(
            (code for code in reasons if code != "page_limit"), "page_limit",
        )
        retry_at = max((feed.retry_at for feed in feeds if feed.retry_at is not None), default=None)
        return RefreshObservation(
            started, observed, "partial" if any(feed.usable for feed in feeds) else "failed",
            reason, self._retry_time(observed, reason, retry_at), identity, items,
            usable_empty_feed=usable_empty_feed, open_feeds=tuple(open_feeds),
        )

    def _open_observation(
        self, kind: GitHubOpenKind, feed: GitHubFeed[GitHubOpenItem], attempted: datetime,
    ) -> OpenFeedObservation:
        observed = self._clock()
        reason = feed.reason_code
        if reason is None:
            return OpenFeedObservation(kind, attempted, observed, "complete", "observed", None, feed.items)
        return OpenFeedObservation(
            kind, attempted, observed, "partial" if feed.usable else "failed",
            reason, self._retry_time(observed, reason, feed.retry_at), feed.items,
        )

    def _failure(
        self, started: datetime, reason: str, open_kinds: tuple[GitHubOpenKind, ...], retry_at: datetime | None = None,
    ) -> RefreshObservation:
        observed = self._clock()
        retry = self._retry_time(observed, reason, retry_at)
        return RefreshObservation(
            started, observed, "failed", reason, retry,
            open_feeds=tuple(
                OpenFeedObservation(kind, started, observed, "failed", reason, retry) for kind in open_kinds
            ),
        )

    @staticmethod
    def _retry_time(observed: datetime, reason: str, provider_retry: datetime | None) -> datetime | None:
        if reason == "page_limit":
            return None
        if provider_retry is not None and provider_retry > observed:
            return provider_retry
        delay = _RATE_LIMIT_COOLDOWN if reason == "rate_limited" else _FAILURE_COOLDOWN
        return observed + delay
