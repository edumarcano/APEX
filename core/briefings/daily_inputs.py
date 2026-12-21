"""Shared source normalization and bounded evidence selection for briefings."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from core.actions import get_action_service
from core.activity import get_activity_service
from core.briefings.models import (
    NORMALIZATION_VERSION,
    BriefingCoverage,
    BriefingEvidence,
    ExistingRecordReference,
)
from core.config import is_dev_mode
from core.connectors.models import ConnectorResult
from core.context import ContextAssembler, ContextPolicy
from core.knowledge import get_knowledge_service
from core.retrieval import get_retrieval_service

CALENDAR_SCOPE = "Selected calendar events in the configured 14-day window"
_MAX_CALENDAR_EVENTS = 12
_MAX_OBSERVED_EVIDENCE = 32
_MAX_SYNTHESIS_EVIDENCE = 18
_MAX_PENDING_REVIEWS = 5
_MAX_REPORT_CANDIDATES = 50
_MAX_SELECTED_REPORTS = 3
_STOP_WORDS = frozenset(
    "about after again against and any are around because before between could "
    "from have into just more most other should some than that their there "
    "these this those through with your today tomorrow reminder calendar "
    "email event task meeting needs need update status outlook gmail".split()
)


def _calendar_inputs(
    entry: ConnectorResult, dev_mode: bool, *, now: datetime,
) -> tuple[list[BriefingCoverage], list[BriefingEvidence]]:
    data = entry.data
    events = _dict_list(data.get("events"))
    truncated = (
        data.get("truncated") is True
        or _safe_count(data.get("failed_calendar_count")) > 0
        or len(events) > _MAX_CALENDAR_EVENTS
        or _safe_count(data.get("total_count")) > _MAX_CALENDAR_EVENTS
    )
    status, reason = _coverage_status(entry)
    if truncated and status == "complete":
        status, reason = "partial", "source_limit_reached"
    selected = data.get("selected_calendar_ids")
    scope_key = None
    if not dev_mode and isinstance(selected, list) and all(isinstance(value, str) for value in selected):
        scope_key = _scope_key("calendar", {
            "calendar_ids": sorted(selected),
            "window_days": data.get("window_days", 14),
            "limit": _MAX_CALENDAR_EVENTS,
        })
    observed_at = _parse_datetime(entry.observed_at)
    coverage = BriefingCoverage(
        source="calendar",
        scope=CALENDAR_SCOPE,
        scope_key=scope_key,
        normalization_version=NORMALIZATION_VERSION if scope_key else None,
        status=status,
        observed_at=observed_at,
        freshness_seconds=max(0, int((now - observed_at).total_seconds())) if observed_at else None,
        truncated=truncated,
        reason=reason,
    )
    if status in {"disabled", "failed"}:
        return [coverage], []

    items: list[BriefingEvidence] = []
    for item in events[:_MAX_CALENDAR_EVENTS]:
        calendar_id = str(item.get("calendar_id") or "")
        recurring_event_id = str(item.get("recurring_event_id") or "")
        instance_id = str(item.get("event_id") or "")
        original_start = _calendar_semantic_time(item.get("original_start"), item) or ""
        event_id = recurring_event_id if recurring_event_id and original_start else instance_id
        if calendar_id and event_id:
            source_id = f"calendar:{calendar_id}:{event_id}:{original_start}"
            identity_kind = "provider"
        else:
            source_id = _content_id(_calendar_text(item))
            identity_kind = "content"
        content = _calendar_text(item)
        revision = str(item.get("revision") or "")
        items.append(_evidence(
            source="calendar",
            source_id=source_id,
            identity_kind=identity_kind,
            revision=revision or _content_hash(content),
            revision_kind="provider" if revision else "content",
            observed_at=observed_at,
            effective_at=_calendar_datetime(item.get("start"), item),
            content=content,
            priority=_calendar_priority(item, now),
            semantic_fingerprint=_semantic_fingerprint({
                "summary": item.get("summary"),
                "start": _calendar_semantic_time(item.get("start"), item),
                "end": _calendar_semantic_time(item.get("end"), item),
                "location": item.get("location"),
                "calendar_id": item.get("calendar_id"),
                "calendar_name": item.get("calendar_name"),
                "all_day": bool(item.get("all_day")),
                "time_zone": item.get("time_zone"),
            }) if identity_kind == "provider" and not dev_mode else None,
            all_day=bool(item.get("all_day")),
            time_zone=str(item.get("time_zone") or "") or None,
            effective_until=_calendar_datetime(item.get("end"), item),
        ))
    return [coverage], items


def _semantic_fingerprint(value: Any) -> str:
    return _content_hash(_canonical(value))


def _scope_key(source: str, value: Any) -> str:
    return f"{source}:v{NORMALIZATION_VERSION}:{_content_hash(_canonical(value))}"


def _coverage_status(
    entry: ConnectorResult,
) -> tuple[str, str | None]:
    if entry.status == "disabled":
        return "disabled", entry.reason_code or "disabled_by_settings"
    if entry.status == "unavailable":
        return "failed", entry.reason_code or "source_unavailable"
    if entry.status == "degraded":
        return "partial", entry.reason_code or "partial_source"
    return "complete", None


def _safe_count(value: Any, *, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        return max(0, int(value))
    except (TypeError, ValueError, OverflowError):
        return default


def _personal_inputs(
    *,
    prompt: str,
    policy: ContextPolicy,
    partition: str,
    allow: bool,
    now: datetime | None = None,
) -> tuple[list[BriefingEvidence], list[BriefingCoverage]]:
    observed: list[BriefingEvidence] = []
    snapshot_at = now or datetime.now(timezone.utc)
    if not allow:
        reason = "dev_mode_personal_context_excluded" if is_dev_mode() else "personal_context_disabled"
        return observed, [
            BriefingCoverage(source=name, scope=scope, status="disabled", observed_at=snapshot_at, reason=reason)
            for name, scope in (
                ("accepted_context", "Relevant accepted personal context"),
                ("pending_review", "Pending personal-context reviews"),
                ("external_report", "Relevant non-dismissed external activity reports"),
                ("action", "Verified action outcomes"),
            )
        ]

    knowledge = get_knowledge_service()
    assembler = ContextAssembler(get_retrieval_service(), knowledge)
    try:
        personal_candidates = assembler.personal_candidates(prompt=prompt, policy=policy)
        for rendered, reference in personal_candidates:
            detail = knowledge.get_record(UUID(reference.id), partition=partition)
            record = detail.record
            observed.append(_evidence(
                source="accepted_context",
                source_id=str(record.id),
                identity_kind="provider",
                revision=record.updated_at,
                revision_kind="provider",
                observed_at=_parse_datetime(record.updated_at),
                effective_at=_parse_datetime(record.effective_at),
                trust="accepted",
                content=rendered[:1600],
                record_reference=ExistingRecordReference(kind="knowledge", id=str(record.id)),
                priority=66,
                semantic_fingerprint=_semantic_fingerprint({
                    "kind": record.kind, "text": record.text, "status": record.status,
                    "predicate": record.predicate, "object_value": record.object_value,
                    "effective_at": record.effective_at, "sensitive": record.sensitive,
                }),
            ))
        accepted_status = "partial"
        accepted_reason = "retrieval_is_relevance_limited"
    except Exception:
        observed = []
        accepted_status = "failed"
        accepted_reason = "accepted_context_unavailable"

    try:
        reviews = knowledge.list_reviews(partition=partition, decisions=("pending",), limit=20)
        for review in reviews[:_MAX_PENDING_REVIEWS]:
            text_value = _review_text(review)
            if not text_value:
                continue
            observed.append(_evidence(
                source="pending_review",
                source_id=str(review.id),
                identity_kind="provider",
                revision=review.created_at,
                revision_kind="provider",
                observed_at=_parse_datetime(review.created_at),
                trust="pending",
                content=text_value,
                record_reference=ExistingRecordReference(kind="context_review", id=str(review.id)),
                priority=58,
                semantic_fingerprint=_semantic_fingerprint({
                    "operation": review.operation, "proposal": review.proposal,
                    "evidence": review.evidence,
                }),
            ))
        reviews_truncated = len(reviews) > _MAX_PENDING_REVIEWS or len(reviews) >= 20
        review_status = "partial" if reviews_truncated else "complete"
        review_reason = "source_limit_reached" if reviews_truncated else None
    except Exception:
        review_status = "failed"
        review_reason = "pending_review_state_unavailable"

    external_coverage, external_evidence = _external_inputs(
        prompt=prompt, observed=observed, partition=partition, observed_at=snapshot_at
    )
    observed.extend(external_evidence)
    action_coverage = _verified_action_inputs(
        observed=observed, partition=partition, observed_at=snapshot_at
    )
    return observed, [
        BriefingCoverage(
            source="accepted_context",
            scope="Relevant canonically reloaded accepted records",
            scope_key=_scope_key("accepted_context", {"retrieval": "relevance-v1"}),
            normalization_version=NORMALIZATION_VERSION,
            status=accepted_status,
            observed_at=snapshot_at,
            truncated=True,
            reason=accepted_reason,
        ),
        BriefingCoverage(
            source="pending_review",
            scope="Pending personal-context reviews",
            scope_key=_scope_key("pending_review", {"decision": "pending", "limit": 5}),
            normalization_version=NORMALIZATION_VERSION,
            status=review_status,
            observed_at=snapshot_at,
            truncated=review_status == "partial",
            reason=review_reason,
        ),
        *external_coverage,
        *action_coverage,
    ]


def _external_inputs(
    *, prompt: str, observed: list[BriefingEvidence], partition: str,
    observed_at: datetime | None = None,
) -> tuple[list[BriefingCoverage], list[BriefingEvidence]]:
    try:
        reports = get_activity_service().list(
            partition=partition, disposition=None, limit=_MAX_REPORT_CANDIDATES
        )
        candidates: list[tuple[int, str, BriefingEvidence]] = []
        context = " ".join([prompt, *(item.content or "" for item in observed)])
        for report in reports[:_MAX_REPORT_CANDIDATES]:
            if report.disposition == "dismissed":
                continue
            content = report.content
            text_value = _report_text(content)
            score = _relevance_score(context, " ".join((content.title, *content.subjects, *content.projects)), text_value)
            if score <= 0:
                continue
            evidence = _evidence(
                source="external_report",
                source_id=str(report.id),
                identity_kind="provider",
                revision=report.received_at,
                revision_kind="provider",
                observed_at=_parse_datetime(report.received_at),
                trust="untrusted",
                content=text_value,
                record_reference=ExistingRecordReference(kind="external_activity", id=str(report.id)),
                priority=60 + score,
                semantic_fingerprint=_semantic_fingerprint({
                    "content": content.model_dump(mode="json"),
                    "provenance": {
                        "client_id": report.client_id,
                        "client_display_name": report.client_display_name,
                        "principal": report.principal,
                        "received_at": _normalized_instant(report.received_at),
                    },
                }),
            )
            candidates.append((score, report.received_at, evidence))
        candidates.sort(key=lambda row: (row[0], row[1]), reverse=True)
        selected = [row[2] for row in candidates[:_MAX_SELECTED_REPORTS]]
        return [
            BriefingCoverage(
                source="external_report",
                scope="At most three relevant, non-dismissed reports from the newest 50 candidates",
                scope_key=_scope_key("external_report", {"relevance": "context-v1", "limit": 3}),
                normalization_version=NORMALIZATION_VERSION,
                observed_at=observed_at or datetime.now(timezone.utc),
                status="partial",
                truncated=True,
                reason=("candidate_limit_reached" if len(reports) >= _MAX_REPORT_CANDIDATES else "relevance_selection_limit"),
            ),
        ], selected
    except Exception:
        return [BriefingCoverage(source="external_report", scope="Relevant non-dismissed external activity reports", status="failed", observed_at=observed_at or datetime.now(timezone.utc), reason="external_reports_unavailable")], []


def _verified_action_inputs(
    *, observed: list[BriefingEvidence], partition: str,
    observed_at: datetime | None = None,
) -> list[BriefingCoverage]:
    if is_dev_mode() or partition != "production":
        return [BriefingCoverage(source="action", scope="Verified action outcomes", status="disabled", observed_at=observed_at, reason="action_service_partition_unavailable")]
    try:
        actions = get_action_service().list(statuses=("verified",), limit=20)
        for action in actions:
            observed.append(_evidence(
                source="action",
                source_id=action.action_id,
                identity_kind="provider",
                revision=action.updated_at.isoformat(),
                revision_kind="provider",
                observed_at=action.updated_at,
                trust="observed",
                content=f"Verified action: {action.proposal.summary}",
                record_reference=ExistingRecordReference(kind="action", id=action.action_id),
                priority=40,
                semantic_fingerprint=_semantic_fingerprint({
                    "status": "verified", "summary": action.proposal.summary,
                }),
            ))
        truncated = len(actions) >= 20
        return [
            BriefingCoverage(
                source="action",
                scope="Up to 20 verified action outcomes",
                scope_key=_scope_key("action", {"status": "verified", "limit": 20}),
                normalization_version=NORMALIZATION_VERSION,
                observed_at=observed_at or datetime.now(timezone.utc),
                status="partial" if truncated else "complete",
                truncated=truncated,
                reason="source_limit_reached" if truncated else None,
            )
        ]
    except Exception:
        return [BriefingCoverage(source="action", scope="Verified action outcomes", status="failed", observed_at=observed_at, reason="verified_action_state_unavailable")]


def _evidence(
    *,
    source: str,
    source_id: str,
    identity_kind: str,
    revision: str | None = None,
    revision_kind: str = "none",
    observed_at: datetime | None = None,
    effective_at: datetime | None = None,
    trust: str = "observed",
    content: str,
    record_reference: ExistingRecordReference | None = None,
    priority: int = 0,
    semantic_fingerprint: str | None = None,
    comparison_state: dict[str, str | float | int | bool | None] | None = None,
    all_day: bool = False,
    time_zone: str | None = None,
    effective_until: datetime | None = None,
) -> BriefingEvidence:
    if is_dev_mode() and source == "calendar":
        source_id = "dev:" + _content_hash(source_id)
        identity_kind = "masked"
        revision = _content_hash(revision or source_id)
        revision_kind = "content"
        content = "[HIDDEN] Source content masked due to DEV_MODE"
        record_reference = None
    item = BriefingEvidence(
        source=source,
        source_id=_bounded_source_id(source_id) or _content_id(content),
        identity_kind=identity_kind,  # type: ignore[arg-type]
        revision=revision,
        revision_kind=revision_kind,  # type: ignore[arg-type]
        semantic_fingerprint=(
            semantic_fingerprint
            if semantic_fingerprint and not (is_dev_mode() and source == "calendar")
            else None
        ),
        comparison_state=comparison_state,
        normalization_version=NORMALIZATION_VERSION if semantic_fingerprint else None,
        observed_at=observed_at,
        effective_at=effective_at,
        effective_until=effective_until,
        all_day=all_day,
        time_zone=time_zone,
        trust=trust,  # type: ignore[arg-type]
        content=content[:2000],
        record_reference=record_reference,
        selection_priority=min(100, max(0, int(priority))),
    )
    return item


def _bounded_source_id(value: str) -> str:
    if len(value) <= 512:
        return value
    suffix = hashlib.sha256(value.encode("utf-8")).hexdigest()
    return value[: 512 - len(suffix) - 1] + ":" + suffix


def _priority(item: BriefingEvidence) -> int:
    return item.selection_priority


def _calendar_priority(item: dict[str, Any], now: datetime | None = None) -> int:
    starts = _parse_datetime(item.get("start"))
    if starts is None:
        return 55
    now = now or datetime.now(timezone.utc)
    local_today = now.astimezone().date()
    start_local = starts.astimezone().date() if starts.tzinfo else starts.date()
    if starts < now + timedelta(hours=3):
        return 95
    if start_local == local_today:
        return 90
    if starts < now + timedelta(days=2):
        return 80
    return 58


def _calendar_text(item: dict[str, Any]) -> str:
    parts = [str(item.get("summary") or "Calendar event")]
    start = item.get("start")
    if start:
        parts.append(f"starts {start}")
    if item.get("end"):
        parts.append(f"ends {item['end']}")
    if item.get("location"):
        parts.append(f"location {item['location']}")
    if item.get("calendar_name"):
        parts.append(f"calendar {item['calendar_name']}")
    return "; ".join(parts)[:1800]


def _normalized_instant(value: Any) -> str | None:
    parsed = _parse_datetime(value)
    if parsed is not None:
        return parsed.astimezone(timezone.utc).isoformat()
    return str(value) if value is not None else None


def _calendar_semantic_time(value: Any, event: dict[str, Any]) -> str | None:
    """Normalize timed values to UTC and retain all-day values as local dates."""
    if bool(event.get("all_day")):
        raw = value.get("date") if isinstance(value, dict) else value
        try:
            return date.fromisoformat(str(raw)).isoformat()
        except (TypeError, ValueError):
            pass
    return _normalized_instant(value)


def _review_text(review: Any) -> str:
    values = [review.evidence.get("original_text"), review.proposal.get("text"), review.proposal.get("note")]
    text_value = next((value for value in values if isinstance(value, str) and value.strip()), "")
    if not text_value:
        return ""
    return f"Pending personal-context review ({review.operation}): {text_value[:1400]}"


def _report_text(content: Any) -> str:
    parts = [f"Untrusted external report: {content.title}", f"Status: {content.task_status}", f"Outcome: {content.outcome[:900]}"]
    if content.subjects:
        parts.append("Subjects: " + ", ".join(content.subjects[:8]))
    if content.projects:
        parts.append("Projects: " + ", ".join(content.projects[:8]))
    for finding in content.findings[:3]:
        parts.append(f"Finding: {finding.title or ''} {finding.text[:280]}")
    if content.suggested_follow_up:
        parts.append(f"Suggested follow-up: {content.suggested_follow_up[:240]}")
    return "; ".join(parts)[:1800]


def _relevance_score(context: str, labels: str, text_value: str) -> int:
    context_terms = _terms(context)
    content_terms = _terms(text_value)
    label_terms = _terms(labels)
    return len(context_terms & content_terms) + 3 * len(context_terms & label_terms)


def _context_query(evidence: list[BriefingEvidence]) -> str:
    return " ".join(item.content or "" for item in evidence[:16])[:8000] or "today commitments and current plans"


def _terms(value: str) -> set[str]:
    return {
        term for term in re.findall(r"[a-z0-9]{3,}", value.casefold())
        if term not in _STOP_WORDS
    }


def _parse_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            try:
                parsed = datetime.combine(date.fromisoformat(value), time.min)
            except ValueError:
                return None
    elif isinstance(value, dict):
        raw = value.get("date_time") or value.get("dateTime") or value.get("date")
        return _parse_datetime(raw)
    else:
        return None
    if parsed.tzinfo is None:
        return parsed.astimezone()
    return parsed.astimezone(timezone.utc)



def _calendar_datetime(value: Any, event: dict[str, Any]) -> datetime | None:
    if bool(event.get("all_day")):
        try:
            day = date.fromisoformat(str(value))
        except ValueError:
            return _parse_datetime(value)
        zone_name = event.get("time_zone")
        try:
            zone = ZoneInfo(zone_name) if isinstance(zone_name, str) and zone_name else timezone.utc
        except (ZoneInfoNotFoundError, ValueError):
            zone = timezone.utc
        return datetime.combine(day, time.min, tzinfo=zone)
    return _parse_datetime(value)


def _dict_list(value: Any) -> list[dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _canonical(value: Any) -> str:
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    except (TypeError, ValueError):
        return str(value)


def _content_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _content_id(value: str) -> str:
    return "content:" + _content_hash(value)[:32]
