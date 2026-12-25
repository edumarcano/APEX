"""Synthetic pre-retirement SQLite rows for the historical briefing reader."""

import json
import sqlite3
from uuid import UUID, uuid4

from core.briefings.models import BUILTIN_BRIEFING_PROFILES


def seed_briefing(
    conn: sqlite3.Connection,
    profile: str = "daily",
    *,
    partition: str = "production",
    scope_key: str | None = None,
) -> UUID:
    session = uuid4()
    conversation, user, agent, run, key, evidence = (str(uuid4()) for _ in range(6))
    now = "2026-01-01T12:00:00Z"
    model = "gemma-4-E2B-Q4_K_M.gguf"
    limits = {"max_elapsed_seconds": 60, "max_retries": 1, "max_model_turns": 2, "max_tool_calls": 2}
    request = {
        "idempotency_key": key, "profile_id": profile, "model_id": model,
        "local_reasoning_mode": "focused", "origin": "hud",
    }
    if scope_key:
        request["project_scope"] = (
            {"kind": "all"} if scope_key.endswith(":all")
            else {"kind": "project", "project_id": scope_key.split(":")[-1]}
        )
    configuration = {
        "profile": BUILTIN_BRIEFING_PROFILES[profile].model_dump(mode="json"),
        "model": {
            **limits, "model_id": model, "provider": "llama_cpp", "runtime": "local",
            "local_reasoning_mode": "focused", "output_token_limit": 512,
        },
        "origin": "hud",
    }
    comparison = None if profile == "daily" else {"outcome": "compared", "summary": "Saved comparison"}
    history = {"selection": {"captured_at": now, "session_ids": []}, "comparison": comparison}
    artifact = {
        "session_id": str(session), "created_at": now, "limitations": [],
        "coverage": [{"source": "news", "scope": "historical", "status": "complete"}],
        "comparison": comparison,
        "investigation": {"status": "no_read_needed"} if profile == "deep" else None,
        "sections": [{"id": str(uuid4()), "title": "Earlier updates", "items": [{
            "id": str(uuid4()), "category": "observation", "title": "Headline",
            "body": "Saved article.", "evidence_ids": [evidence],
        }]}],
    }
    sources = [{
        "id": evidence, "source": "news", "source_id": "article", "trust": "observed",
        "content": "Historical headline and source details.",
    }]
    with conn:
        conn.execute(
            """INSERT INTO conversations
                (id, title, partition, origin, agent, active_leaf_message_id, created_at, updated_at, project_scope_key)
                VALUES (?, 'Saved briefing', ?, 'hud', 'apex', ?, ?, ?, ?)""",
            (conversation, partition, agent, now, now, scope_key),
        )
        conn.executemany(
            """INSERT INTO conversation_messages
                (id, conversation_id, parent_message_id, role, content, status, agent,
                 request_metadata_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?)""",
            [
                (user, conversation, None, "user", "Prepare briefing", None, None, now, now),
                (agent, conversation, user, "agent", "Saved article.", "apex",
                 json.dumps({"briefing_session_id": str(session)}), now, now),
            ],
        )
        conn.execute(
            """INSERT INTO cortex_runs
                (id, conversation_id, project_scope_key, partition, user_message_id, agent_message_id,
                 requested_model, status, created_at, updated_at, limit_snapshot_json, usage_quality)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, 'unavailable')""",
            (run, conversation, scope_key, partition, user, agent, model, now, now, json.dumps(limits)),
        )
        conn.execute(
            """INSERT INTO briefing_sessions
                (id, partition, project_scope_key, idempotency_key, conversation_id, opening_message_id,
                 run_id, profile_id, created_at, request_json, configuration_json, history_json,
                 artifact_json, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (str(session), partition, scope_key, key, conversation, agent, run, profile, now,
             json.dumps(request), json.dumps(configuration), json.dumps(history),
             json.dumps(artifact), json.dumps(sources)),
        )
    return session
