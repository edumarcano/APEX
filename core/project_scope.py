"""Project authority for a single admitted Lynx operation."""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from threading import Lock
from typing import Iterable, TYPE_CHECKING, Iterator, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from core.portfolio.models import PortfolioMode

if TYPE_CHECKING:
    from core.portfolio.store import PortfolioStore
    from core.settings.models import AgentSettings


class ProjectScope(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["all", "project"]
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
    _contributors: set[str] = field(default_factory=set, init=False, repr=False, compare=False)
    _lock: Lock = field(default_factory=Lock, init=False, repr=False, compare=False)

    def record_contributors(self, project_ids: Iterable[str]) -> None:
        """Keep the identities behind cached results across worker threads and retries."""
        ids = set(project_ids)
        if self.scope.project_id and ids - {self.scope.project_id}:
            raise PermissionError("Project unavailable.")
        with self._lock:
            self._contributors.update(ids)

    @property
    def partition(self) -> Literal["production", "sandbox"]:
        return "production" if self.mode == "production" else "sandbox"

    @property
    def key(self) -> str:
        return f"{self.mode}:project:{self.scope.project_id}" if self.scope.project_id else f"{self.mode}:all"

    def validate(self) -> None:
        self._validated_settings()

    def _validated_settings(self) -> AgentSettings:
        settings = _agent_settings()
        if self.mode != _mode_for(settings):
            raise PermissionError("Project mode changed.")
        self._validate_target()
        return settings

    def _validate_target(self) -> None:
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

    def require_model(self, runtime: str) -> None:
        settings = self._validated_settings()
        if runtime != "cloud" or not (self.allow_cloud and settings.allow_project_cloud):
            raise PermissionError("Cloud access to project data is disabled.")

    def search_allowed(self) -> bool:
        return False


def admit_project(scope: ProjectScope | None, store: PortfolioStore | None) -> ProjectAccess | None:
    if scope is None:
        return None
    if store is None:
        raise PermissionError("Project storage unavailable.")
    settings = _agent_settings()
    access = ProjectAccess(scope, _mode_for(settings), store, settings.allow_project_cloud)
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
