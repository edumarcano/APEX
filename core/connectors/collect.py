"""Bounded reads from the selected Google calendars."""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from clients import calendar_client, google_auth
from core.connectors.models import ConnectorResult, utc_now_iso
from core.settings import CalendarSettings, get_settings_store

_LOGGER = logging.getLogger(__name__)


_CALENDAR_WINDOW_DAYS = 14
_CALENDAR_EVENT_CAP = 100


def _calendar_event_start(event: dict[str, Any]) -> datetime | None:
    raw_start = event.get("start")
    if not isinstance(raw_start, str) or not raw_start:
        return None
    try:
        if bool(event.get("all_day")):
            parsed_date = date.fromisoformat(raw_start)
            time_zone = event.get("time_zone")
            try:
                tzinfo = (
                    ZoneInfo(time_zone)
                    if isinstance(time_zone, str) and time_zone
                    else timezone.utc
                )
            except ZoneInfoNotFoundError:
                tzinfo = timezone.utc
            return datetime.combine(parsed_date, datetime.min.time(), tzinfo)

        parsed = datetime.fromisoformat(raw_start.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed
    except ValueError:
        return None


def _calendar_event_timezone(event: dict[str, Any]):
    time_zone = event.get("time_zone")
    try:
        return ZoneInfo(time_zone) if isinstance(time_zone, str) and time_zone else timezone.utc
    except ZoneInfoNotFoundError:
        return timezone.utc


def _calendar_event_end(event: dict[str, Any]) -> datetime | None:
    raw_end = event.get("end")
    if not isinstance(raw_end, str) or not raw_end:
        return None
    try:
        if bool(event.get("all_day")):
            return datetime.combine(
                date.fromisoformat(raw_end), datetime.min.time(), _calendar_event_timezone(event)
            )
        parsed = datetime.fromisoformat(raw_end.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _calendar_data(
    calendar_data: list[dict[str, Any]],
    *,
    now: datetime,
    selected_calendar_count: int = 1,
    successful_calendar_count: int = 1,
    failed_calendar_count: int = 0,
    source_truncated: bool = False,
    selected_calendar_ids: tuple[str, ...] = (),
) -> dict[str, Any]:
    if now.tzinfo is None:
        raise ValueError("Calendar window boundary must be timezone-aware.")

    window_end = now + timedelta(days=_CALENDAR_WINDOW_DAYS)
    events: list[dict[str, Any]] = []
    for event in calendar_data:
        if not isinstance(event, dict):
            continue
        event_start = _calendar_event_start(event)
        event_end = _calendar_event_end(event)
        if event_start is None or event_start >= window_end or (event_start < now and (event_end is None or event_end <= now)):
            continue
        events.append(
            {
                "summary": str(event.get("summary") or "Untitled event"),
                **({"event_id": str(event["event_id"])} if isinstance(event.get("event_id"), str) and event["event_id"] else {}),
                **({"calendar_id": str(event["calendar_id"])} if isinstance(event.get("calendar_id"), str) and event["calendar_id"] else {}),
                **({"recurring_event_id": str(event["recurring_event_id"])} if isinstance(event.get("recurring_event_id"), str) and event["recurring_event_id"] else {}),
                **({"original_start": str(event["original_start"])} if isinstance(event.get("original_start"), str) and event["original_start"] else {}),
                **({"revision": str(event["revision"])} if isinstance(event.get("revision"), str) and event["revision"] else {}),
                "start": str(event["start"]),
                "end": (
                    str(event["end"])
                    if isinstance(event.get("end"), str)
                    else None
                ),
                "all_day": bool(event.get("all_day")),
                "time_zone": (
                    str(event["time_zone"])
                    if isinstance(event.get("time_zone"), str)
                    else None
                ),
                "location": str(event.get("location")) if event.get("location") else None,
                **({"calendar_name": str(event["calendar_name"])} if isinstance(event.get("calendar_name"), str) else {}),
            }
        )

    events.sort(key=lambda event: _calendar_event_start(event) or datetime.max.replace(tzinfo=timezone.utc))
    total_count = len(events)
    truncated = source_truncated or total_count > _CALENDAR_EVENT_CAP
    events = events[:_CALENDAR_EVENT_CAP]

    return {
        "window_days": _CALENDAR_WINDOW_DAYS,
        "selected_calendar_ids": list(selected_calendar_ids),
        "events": events,
        "total_count": total_count,
        "truncated": truncated,
        "selected_calendar_count": selected_calendar_count,
        "successful_calendar_count": successful_calendar_count,
        "failed_calendar_count": failed_calendar_count,
    }


def collect_calendar(*, now: datetime | None = None, settings: CalendarSettings | None = None) -> ConnectorResult:
    """Collect upcoming calendar events as a typed connector result."""
    observed_at = utc_now_iso()
    snapshot = get_settings_store().get_snapshot()
    if not snapshot.features.calendar:
        return ConnectorResult(name="calendar", status="disabled", reason_code="disabled")
    calendar_settings = settings or snapshot.calendar
    if not calendar_settings.selected_calendar_ids:
        return ConnectorResult(
            name="calendar", status="unavailable", freshness="none", reason_code="no_calendars_selected", observed_at=observed_at,
            data={"window_days": _CALENDAR_WINDOW_DAYS, "selected_calendar_ids": [], "events": [], "total_count": 0, "truncated": False, "selected_calendar_count": 0, "successful_calendar_count": 0, "failed_calendar_count": 0},
        )
    try:
        calendar_service = google_auth.get_service("calendar", "v3")
        fetched = calendar_client.fetch_selected_calendar_events(
            calendar_service,
            calendar_ids=calendar_settings.selected_calendar_ids,
            days=_CALENDAR_WINDOW_DAYS,
            show_calendar_names=calendar_settings.show_calendar_names,
        )
        data = _calendar_data(
            fetched.events,
            now=now or datetime.now(timezone.utc),
            selected_calendar_count=fetched.selected_calendar_count,
            successful_calendar_count=fetched.successful_calendar_count,
            failed_calendar_count=fetched.failed_calendar_count,
            source_truncated=bool(getattr(fetched, "truncated", False)),
            selected_calendar_ids=calendar_settings.selected_calendar_ids,
        )
        if fetched.successful_calendar_count == 0:
            connector_status, freshness, reason_code = "unavailable", "none", "connection_error"
        elif fetched.failed_calendar_count:
            connector_status, freshness, reason_code = "degraded", "live", "partial_failure"
        else:
            connector_status, freshness, reason_code = "healthy", "live", "ok"
        return ConnectorResult(
            name="calendar",
            status=connector_status,
            freshness=freshness,
            reason_code=reason_code,
            observed_at=observed_at,
            data=data,
        )
    except Exception:
        _LOGGER.warning("Calendar fetch failed: connection_error")
        return ConnectorResult(
            name="calendar",
            status="unavailable",
            freshness="none",
            reason_code="connection_error",
            observed_at=observed_at,
            data={
                "window_days": _CALENDAR_WINDOW_DAYS,
                "selected_calendar_ids": list(calendar_settings.selected_calendar_ids),
                "events": [],
                "total_count": 0,
                "truncated": False,
                "selected_calendar_count": len(calendar_settings.selected_calendar_ids),
                "successful_calendar_count": 0,
                "failed_calendar_count": len(calendar_settings.selected_calendar_ids),
            },
        )
