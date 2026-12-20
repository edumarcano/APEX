"""Partition-aware application service for Cortex runs."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from core.project_scope import ProjectAccess
from core.config import is_dev_mode
from core.runs.models import (
    RunCompletionEvidence,
    RunError,
    RunLimitSnapshot,
    RunPartition,
    RunRecord,
    RunRuntimeMeasurements,
    RunStatus,
    RunStopReason,
    UsageQuality,
)
from core.runs.store import RunStore
from core.settings import get_settings_store

_service: RunService | None = None


def set_run_service(service: RunService | None) -> None:
    """Register the global RunService instance."""
    global _service
    _service = service


def get_run_service() -> RunService:
    """Retrieve the global RunService instance."""
    if _service is None:
        raise RuntimeError("Run service is unavailable.")
    return _service


@dataclass(frozen=True, slots=True)
class RunHandle:
    """Immutable partition-bound run reference for coordinator and lifecycle operations."""

    run_id: UUID
    conversation_id: UUID
    partition: RunPartition
    store: RunStore
    project_scope_key: str | None = None

    def get_record(self) -> RunRecord:
        """Fetch current run record in the bound partition."""
        return self.store.get_run(self.run_id, self.partition, project_scope_key=self.project_scope_key)

    def start(
        self,
        *,
        resolved_model: str,
        provider: str,
        runtime: str,
        trace_id: str | None = None,
    ) -> RunRecord:
        """Mark run as running in the bound partition."""
        return self.store.start_run(
            self.run_id,
            partition=self.partition,
            project_scope_key=self.project_scope_key,
            resolved_model=resolved_model,
            provider=provider,
            runtime=runtime,
            trace_id=trace_id,
        )

    def update_progress(
        self,
        *,
        turns_count: int | None = None,
        tool_calls_count: int | None = None,
        retries_count: int | None = None,
        total_tokens: int | None = None,
        elapsed_seconds: float | None = None,
        usage_quality: UsageQuality | None = None,
        runtime_measurements: RunRuntimeMeasurements | dict[str, Any] | None = None,
    ) -> RunRecord:
        """Update metrics on active run in the bound partition."""
        return self.store.update_progress(
            self.run_id,
            partition=self.partition,
            project_scope_key=self.project_scope_key,
            turns_count=turns_count,
            tool_calls_count=tool_calls_count,
            retries_count=retries_count,
            total_tokens=total_tokens,
            elapsed_seconds=elapsed_seconds,
            usage_quality=usage_quality,
            runtime_measurements=runtime_measurements,
        )

    def set_cancelling(self) -> RunRecord:
        """Mark run as cancelling in the bound partition."""
        return self.store.set_cancelling(self.run_id, partition=self.partition, project_scope_key=self.project_scope_key)

    def finalize(
        self,
        *,
        status: RunStatus,
        stop_reason: RunStopReason,
        evidence: RunCompletionEvidence,
        error: RunError | None = None,
        connection: Any | None = None,
    ) -> RunRecord:
        """Finalize run in the bound partition."""
        return self.store.finalize_run(
            self.run_id,
            partition=self.partition,
            project_scope_key=self.project_scope_key,
            status=status,
            stop_reason=stop_reason,
            evidence=evidence,
            error=error,
            connection=connection,
        )


class RunService:
    """Partition-aware application service wrapping RunStore."""

    def __init__(self, store: RunStore) -> None:
        self.store = store

    @staticmethod
    def partition() -> RunPartition:
        """Resolve current partition ('production' vs 'sandbox') based on settings."""
        sandbox = (
            is_dev_mode()
            and get_settings_store().get_snapshot().ask_apex.sandbox_mode
        )
        return "sandbox" if sandbox else "production"

    def _partition(self, access: ProjectAccess | None, partition: RunPartition | None = None) -> RunPartition:
        if access is None:
            return partition or self.partition()
        if partition is not None and partition != access.partition:
            raise PermissionError("Project partition mismatch.")
        return access.partition

    def create_run(
        self,
        *,
        run_id: UUID,
        conversation_id: UUID,
        user_message_id: UUID,
        agent_message_id: UUID,
        requested_model: str,
        limit_snapshot: RunLimitSnapshot,
        trace_id: str | None = None,
        partition: RunPartition | None = None,
        project_access: ProjectAccess | None = None,
        connection: Any | None = None,
    ) -> tuple[RunRecord, RunHandle, bool]:
        """
        Create a run in the supplied or active partition and return a
        partition-bound RunHandle.

        Returns:
            A tuple of (RunRecord, RunHandle, replayed: bool).
        """
        partition = self._partition(project_access, partition)
        record, replayed = self.store.create_run(
            run_id=run_id,
            conversation_id=conversation_id,
            partition=partition,
            project_scope_key=project_access.key if project_access else None,
            user_message_id=user_message_id,
            agent_message_id=agent_message_id,
            requested_model=requested_model,
            limit_snapshot=limit_snapshot,
            trace_id=trace_id,
            connection=connection,
        )
        handle = RunHandle(
            run_id=record.id,
            conversation_id=record.conversation_id,
            partition=record.partition,
            store=self.store,
            project_scope_key=project_access.key if project_access else None,
        )
        return record, handle, replayed

    def get_handle(
        self, run_id: UUID, partition: RunPartition | None = None, *, project_access: ProjectAccess | None = None
    ) -> RunHandle:
        """Return an immutable partition-bound RunHandle for an existing run."""
        part = self._partition(project_access, partition)
        record = self.store.get_run(run_id, part, project_scope_key=project_access.key if project_access else None)
        return RunHandle(
            run_id=record.id,
            conversation_id=record.conversation_id,
            partition=record.partition,
            store=self.store,
            project_scope_key=project_access.key if project_access else None,
        )

    def get_run(self, run_id: UUID, *, project_access: ProjectAccess | None = None) -> RunRecord:
        """Fetch run record in the active partition."""
        return self.store.get_run(run_id, self._partition(project_access), project_scope_key=project_access.key if project_access else None)

    def get_run_by_agent_message_id(
        self, agent_message_id: UUID, *, project_access: ProjectAccess | None = None
    ) -> RunRecord | None:
        """Fetch run by agent_message_id in the active partition."""
        return self.store.get_run_by_agent_message_id(
            agent_message_id, self._partition(project_access), project_scope_key=project_access.key if project_access else None
        )

    def list_runs(
        self,
        *,
        project_access: ProjectAccess | None = None,
        status: RunStatus | None = None,
        conversation_id: UUID | None = None,
        limit: int = 25,
        offset: int = 0,
    ) -> list[RunRecord]:
        """List runs in the active partition."""
        return self.store.list_runs(
            self._partition(project_access), project_scope_key=project_access.key if project_access else None,
            status=status,
            conversation_id=conversation_id,
            limit=limit,
            offset=offset,
        )

    def recover_interrupted(self) -> int:
        """Recover all unfinished runs across partitions on startup."""
        return self.store.recover_interrupted()

    def has_active_runs(self, conversation_id: UUID, *, project_access: ProjectAccess | None = None) -> bool:
        """Check whether a conversation has active runs."""
        return self.store.has_active_runs(
            conversation_id, partition=self._partition(project_access),
            project_scope_key=project_access.key if project_access else None,
        )
