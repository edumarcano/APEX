"""Read-only access to saved briefing sessions."""

from __future__ import annotations

from typing import Callable
from uuid import UUID

from core.briefings.models import (
    BriefingEvidence,
    BriefingSessionDetail,
    BriefingSessionSummary,
)
from core.briefings.store import (
    BriefingSessionStore,
    briefing_partition,
)

_queries: BriefingSessionQueries | None = None


def set_briefing_session_queries(
    service: BriefingSessionQueries | None,
) -> None:
    global _queries
    _queries = service


def get_briefing_session_queries() -> BriefingSessionQueries:
    if _queries is None:
        raise RuntimeError("Briefing session service is unavailable.")
    return _queries


class BriefingSessionQueries:
    """Read saved snapshots within the admitted scope and partition."""

    def __init__(
        self,
        store: BriefingSessionStore,
        partition_getter: Callable[[], str],
    ) -> None:
        self.store = store
        self._partition_getter = partition_getter

    def list(
        self, *, limit: int = 25, offset: int = 0
    ) -> list[BriefingSessionSummary]:
        return [
            BriefingSessionSummary(
                id=record.id,
                profile_id=record.request.profile_id,
                model_id=record.configuration.model.model_id,
                conversation_id=record.conversation_id,
                run_id=record.run_id,
                run_status=record.run_status,
                created_at=record.created_at,
                presented_at=record.presented_at,
            )
            for record in self.store.list(
                briefing_partition(self._partition_getter), limit=limit, offset=offset
            )
        ]

    def get(self, session_id: UUID) -> BriefingSessionDetail:
        partition = briefing_partition(self._partition_getter)
        record = self.store.get(session_id, partition)
        completed = record.run_status == "completed" and record.artifact is not None
        speech_status = (
            self.store.get_speech_status(session_id, partition)["status"]
            if completed
            else "not_requested"
        )
        return BriefingSessionDetail(
            id=record.id,
            conversation_id=record.conversation_id,
            opening_message_id=record.opening_message_id,
            run_id=record.run_id,
            run_status=record.run_status,
            run_error_code=record.run_error_code,
            configuration=record.configuration,
            artifact=record.artifact if completed else None,
            evidence_count=len(record.evidence) if completed else 0,
            evidence_ids=[item.id for item in record.evidence] if completed else [],
            created_at=record.created_at,
            presented_at=record.presented_at,
            speech_status=speech_status,  # type: ignore[arg-type]
        )

    def evidence(self, session_id: UUID, evidence_id: UUID) -> BriefingEvidence:
        return self.store.evidence(session_id, briefing_partition(self._partition_getter), evidence_id)
