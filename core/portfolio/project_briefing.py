"""Bind each project generation to one short-lived, server-owned preview."""

from dataclasses import dataclass
from secrets import token_urlsafe
from threading import Condition, Event, Timer
from time import monotonic
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from core.briefings import project
from core.portfolio.models import PortfolioMode
from core.portfolio.project_evidence import Candidate, Evidence, candidates
from core.portfolio.store import PortfolioStore


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    keys: list[Annotated[str, Field(min_length=1, max_length=256)]] = Field(min_length=1, max_length=6)


class PreviewHandle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class SourceList(BaseModel):
    sources: list[Candidate]


class Preview(PreviewHandle):
    model: project.ModelInfo
    sources: list[Evidence]


class Recap(BaseModel):
    claims: list[project.Claim]


class PreviewConflict(Exception):
    pass


class BriefingBusy(Exception):
    pass


Scope = tuple[PortfolioMode, str]
_TTL = 300


@dataclass(frozen=True)
class _Pending:
    scope: Scope
    keys: list[str]
    preview: Preview
    expires: float
    timer: Timer


@dataclass(frozen=True)
class _Running:
    scope: Scope
    token: str
    cancel: Event


class ProjectBriefings:
    def __init__(self) -> None:
        self._lock = Condition()
        self._pending: dict[str, _Pending] = {}
        self._running: _Running | None = None
        self._closed = False

    def preview(self, scope: Scope, keys: list[str], sources: list[Evidence]) -> Preview:
        token = token_urlsafe(32)
        result = Preview(token=token, model=project.describe_model(scope[0]), sources=sources)
        timer = Timer(_TTL, self._expire, args=(token,))
        timer.daemon = True
        with self._lock:
            if self._closed:
                raise BriefingBusy
            if len(self._pending) >= 16:
                self._pending.pop(next(iter(self._pending))).timer.cancel()
            self._pending[token] = _Pending(scope, keys, result, monotonic() + _TTL, timer)
            timer.start()
        return result

    def _expire(self, token: str) -> None:
        with self._lock:
            self._pending.pop(token, None)

    def cancel(self, scope: Scope, token: str) -> None:
        with self._lock:
            pending = self._pending.get(token)
            if pending and pending.scope == scope:
                self._pending.pop(token).timer.cancel()
            run = self._running
            if run and run.scope == scope and run.token == token:
                run.cancel.set()

    def generate(self, store: PortfolioStore, scope: Scope, token: str) -> Recap:
        with self._lock:
            pending = self._pending.get(token)
            if not pending or pending.scope != scope:
                raise PreviewConflict
            self._pending.pop(token).timer.cancel()
            if pending.expires <= monotonic():
                raise PreviewConflict
            if self._running:
                raise BriefingBusy
            self._running = run = _Running(scope, token, Event())
        try:
            mode, project_id = scope
            current = {source.key for source in candidates(store, mode, project_id)}
            model = pending.preview.model
            if not current.issuperset(pending.keys) or model != project.describe_model(mode):
                raise PreviewConflict
            if not model.available or run.cancel.is_set():
                raise PreviewConflict
            # URLs are for navigating the preview, never part of the model input.
            sources = [item.model_dump(include={"id", "title", "excerpt", "kind"})
                       for item in pending.preview.sources]
            try:
                claims = project.generate(mode, model, sources, run.cancel)
            except project.ProjectBriefingError as exc:
                if run.cancel.is_set():
                    raise PreviewConflict from exc
                raise
            if run.cancel.is_set():
                raise PreviewConflict
            return Recap(claims=claims)
        finally:
            with self._lock:
                self._running = None
                self._lock.notify_all()

    def close(self, timeout: float = 0) -> bool:
        with self._lock:
            self._closed = True
            for pending in self._pending.values():
                pending.timer.cancel()
            self._pending.clear()
            if self._running:
                self._running.cancel.set()
            return self._lock.wait_for(lambda: self._running is None, timeout=timeout)
