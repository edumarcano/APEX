"""Project authority for a single admitted Lynx operation."""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from threading import Lock
from typing import Callable, Iterable, TYPE_CHECKING, Iterator, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from core.portfolio.models import PortfolioMode

if TYPE_CHECKING:
    from core.portfolio.store import PortfolioStore
    from core.settings.models import AgentSettings


class ProjectScope(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["all", "project", "general"]
    project_id: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def validate_target(self) -> Self:
        if (self.kind == "project") != (self.project_id is not None):
            raise ValueError("Provide a project ID only for a single project.")
        return self


def _agent_settings() -> AgentSettings:
    # Setup preview imports the request models before a profile is selected.
    from core.settings import get_settings_store

    return get_settings_store().get_snapshot().ask_apex


def current_mode() -> PortfolioMode:
    return _mode_for(_agent_settings())


def _mode_for(settings: AgentSettings) -> PortfolioMode:
    from core.config import DEMO_MODE, is_dev_mode

    if DEMO_MODE:
        return "demo"
    if is_dev_mode() and settings.sandbox_mode:
        return "sandbox"
    return "production"


@dataclass(frozen=True, slots=True)
class ProjectAccess:
    scope: ProjectScope
    mode: PortfolioMode
    store: PortfolioStore = field(repr=False)
    allow_cloud: bool = False
    workspace: bool = False
    include_archived: bool = False
    admitted_at: datetime = field(default_factory=lambda: datetime.now(UTC), init=False, compare=False)
    _checks: list[Callable[[], bool]] = field(default_factory=list, init=False, repr=False, compare=False)
    _contributors: set[str] = field(default_factory=set, init=False, repr=False, compare=False)
    _lock: Lock = field(default_factory=Lock, init=False, repr=False, compare=False)

    def record_contributors(self, project_ids: Iterable[str]) -> None:
        """Keep the identities behind cached results across worker threads and retries."""
        ids = set(project_ids)
        if self.scope.kind == "general" and ids:
            raise PermissionError("Project unavailable.")
        if self.scope.project_id and ids - {self.scope.project_id}:
            raise PermissionError("Project unavailable.")
        with self._lock:
            self._contributors.update(ids)

    @property
    def partition(self) -> Literal["production", "sandbox"]:
        return "production" if self.mode == "production" else "sandbox"

    @property
    def key(self) -> str:
        return f"{self.mode}:project:{self.scope.project_id}" if self.scope.project_id else f"{self.mode}:{self.scope.kind}"

    def memory_root(self) -> str:
        if not self.workspace or self.mode != "production":
            return ""
        import os
        root = self._validated_settings().notion_memory
        if root.allow_read is True and os.getenv("APEX_NOTION_TOKEN"):
            return root.root
        return ""

    def validate(self) -> None:
        self._validated_settings()

    def _validated_settings(self) -> AgentSettings:
        settings = _agent_settings()
        if self.mode != _mode_for(settings):
            raise PermissionError("Project mode changed.")
        self._validate_target()
        return settings

    def _validate_target(self) -> None:
        if self.workspace and self.scope.kind != "general":
            with self._lock:
                identities = set(self._contributors)
            if self.scope.project_id:
                identities.add(self.scope.project_id)
            if identities:
                with self.store._transaction() as conn:
                    for pid in identities:
                        if not conn.execute(
                            "SELECT 1 FROM workspace_projects WHERE partition=? AND project_id=? AND placement!='archived'",
                            (self.partition, pid),
                        ).fetchone():
                            raise PermissionError("Project unavailable.")
        if self.scope.project_id:
            from core.portfolio.store import PortfolioProjectNotFoundError

            try:
                with self.store.project_transaction(self.partition, self.scope.project_id):
                    pass
            except PortfolioProjectNotFoundError as exc:
                raise PermissionError("Project unavailable.") from exc
        else:
            with self._lock:
                ids = tuple(self._contributors)
            if ids:
                placeholders = ",".join("?" for _ in ids)
                with self.store._transaction() as conn:
                    count = conn.execute(
                        f"SELECT COUNT(*) FROM portfolio_projects WHERE partition=? "
                        f"AND tracked=1 AND id IN ({placeholders})", (self.partition, *ids),
                    ).fetchone()[0]
                if count != len(ids):
                    raise PermissionError("Project unavailable.")

    def guard(self, check: Callable[[], bool]) -> None:
        with self._lock:
            self._checks.append(check)

    def require_model(self, runtime: str, *, verify_sources: bool = True) -> None:
        settings = self._validated_settings()
        if runtime != "cloud" or not (self.allow_cloud and settings.allow_project_cloud):
            raise PermissionError("Cloud access to project data is disabled.")
        # Re-read cited sources at the transport boundary, including retries.
        # Intermediate tool and declaration checks still enforce local policy.
        if not verify_sources:
            return
        with self._lock:
            checks = tuple(self._checks)
        try:
            valid = all(check() for check in checks)
        except ValueError as exc:
            raise PermissionError("Saved context changed.") from exc
        if not valid:
            raise PermissionError("Saved context changed.")
        if checks and not self._validated_settings().allow_project_cloud:
            raise PermissionError("Cloud access to project data is disabled.")

    def search_allowed(self) -> bool:
        return False


def admit_project(scope: ProjectScope | None, store: PortfolioStore | None, *, workspace: bool = False, include_archived: bool = False) -> ProjectAccess | None:
    if scope is None:
        return None
    if store is None:
        raise PermissionError("Project storage unavailable.")
    settings = _agent_settings()
    access = ProjectAccess(scope, _mode_for(settings), store, settings.allow_project_cloud,
                           workspace or scope.kind == "general", include_archived and scope.kind != "general")
    access._validate_target()
    return access


_access: ContextVar[ProjectAccess | None] = ContextVar("project_access", default=None)


def current_access() -> ProjectAccess | None:
    return _access.get()


@contextmanager
def bind_project(access: ProjectAccess | None) -> Iterator[None]:
    token = _access.set(access)
    try:
        yield
    finally:
        _access.reset(token)
