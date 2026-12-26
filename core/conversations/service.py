"""Partition-aware application service for Cortex conversations."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from core.project_scope import ProjectAccess
from core.config import is_dev_mode
from core.conversations.models import ConversationCreateRequest, ConversationPatchRequest
from core.conversations.store import ConversationStore
from core.settings import get_settings_store

_service: "ConversationService | None" = None


def set_conversation_service(service: "ConversationService | None") -> None:
    global _service
    _service = service


def get_conversation_service() -> "ConversationService":
    if _service is None:
        raise RuntimeError("Conversation service is unavailable.")
    return _service


class ConversationService:
    def __init__(self, store: ConversationStore, *, history_limit: int) -> None:
        self.store = store
        self.history_limit = history_limit

    @staticmethod
    def partition() -> str:
        sandbox = is_dev_mode() and get_settings_store().get_snapshot().ask_apex.sandbox_mode
        return "sandbox" if sandbox else "production"

    @staticmethod
    def default_agent() -> str:
        return "apex"

    def _partition(self, access: ProjectAccess | None, partition: str | None = None) -> str:
        if access is None:
            return partition or self.partition()
        if partition is not None and partition != access.partition:
            raise PermissionError("Project partition mismatch.")
        return access.partition

    def create(self, request: ConversationCreateRequest, *, project_access: ProjectAccess | None = None):
        if request.project_scope and (not project_access or project_access.scope != request.project_scope):
            raise PermissionError("Project scope was not admitted.")
        return self.store.create(
            project_scope_key=project_access.key if project_access else None,
            conversation_id=uuid4(), title=request.title or "New conversation", partition=self._partition(project_access),
            origin=request.origin, agent=request.agent or self.default_agent(),
        )

    def list(self, archived: bool, *, project_access: ProjectAccess | None = None):
        return self.store.list(self._partition(project_access), archived, project_scope_key=project_access.key if project_access else None)

    def detail(self, conversation_id: UUID, *, project_access: ProjectAccess | None = None):
        return self.store.detail(conversation_id, self._partition(project_access), project_scope_key=project_access.key if project_access else None)

    def active_history(self, conversation_id: UUID, *, project_access: ProjectAccess | None = None):
        return self.store.active_history(conversation_id, self._partition(project_access), self.history_limit, project_scope_key=project_access.key if project_access else None)

    def patch(self, conversation_id: UUID, request: ConversationPatchRequest, *, project_access: ProjectAccess | None = None):
        if request.project_scope and (not project_access or project_access.scope != request.project_scope):
            raise PermissionError("Project scope was not admitted.")
        updates = request.model_dump(exclude_unset=True, exclude={"project_scope"})
        return self.store.patch(conversation_id, self._partition(project_access), updates, project_scope_key=project_access.key if project_access else None)

    def delete(self, conversation_id: UUID, *, project_access: ProjectAccess | None = None) -> None:
        self.store.delete(conversation_id, self._partition(project_access), project_scope_key=project_access.key if project_access else None)

    def begin_turn(
        self,
        conversation_id: UUID,
        *,
        user_id: UUID,
        agent_id: UUID,
        parent_id: UUID | None,
        prompt: str,
        agent: str,
        request_metadata: dict[str, Any],
        user_metadata: dict[str, Any] | None = None,
        selected_tool_names: list[str] | None = None,
        tool_profile_id: str | None = None,
        partition: str | None = None,
        project_access: ProjectAccess | None = None,
    ):
        return self.store.begin_turn(
            project_scope_key=project_access.key if project_access else None,
            conversation_id=conversation_id,
            partition=self._partition(project_access, partition),
            user_id=user_id,
            agent_id=agent_id,
            parent_id=parent_id,
            prompt=prompt,
            agent=agent,
            request_metadata=request_metadata,
            user_metadata=user_metadata,
            selected_tool_names=selected_tool_names,
            tool_profile_id=tool_profile_id,
            history_limit=self.history_limit,
        )

    def finalize(
        self, conversation_id: UUID, agent_id: UUID, *, answer: str, status: str,
        response_metadata: dict[str, Any], project_access: ProjectAccess | None = None,
    ):
        return self.store.finalize(
            conversation_id=conversation_id, agent_id=agent_id, answer=answer, status=status,
            response_metadata=response_metadata,
            project_scope_key=project_access.key if project_access else None,
            partition=project_access.partition if project_access else None,
        )

    def recover_interrupted(self) -> int:
        return self.store.recover_interrupted()
