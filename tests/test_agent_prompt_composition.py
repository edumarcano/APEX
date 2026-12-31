"""APEX Agent prompt identity coverage."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from core.agent.prompting import resolve_shortcut, shortcut_catalog
from core.agent.types import AgentMessage, AgentQueryRequest
from core.api.cortex import _request_context, _trim_agent_history
from core.config_documents import load_config_documents
from core.data_import.v2_0_0_config import V2_0_0_CONFIG
from core.portfolio.store import PortfolioStore
from core.project_scope import ProjectAccess, ProjectScope
from tests.support.portfolio import seed_version_eight_projects

from core.agent.catalog import (
    AGENT_SPECS,
    build_provider_profile,
    compose_agent_system_instruction,
    resolve_agent_display_name,
)


class ApexAgentPromptTests(unittest.TestCase):
    def test_cloud_models_share_the_apex_identity(self) -> None:
        identity = AGENT_SPECS["apex"].identity_instruction
        for model_id in ("openai/gpt-6-luna", "gemini-helium"):
            with self.subTest(model_id=model_id):
                profile = build_provider_profile(native_effort=None, model_id=model_id)
                self.assertTrue(profile.system_instruction.startswith(identity))

    def test_default_identity_sentence_matches_catalog(self) -> None:
        instruction = compose_agent_system_instruction("apex", "Behavior instructions.")
        self.assertTrue(
            instruction.startswith(AGENT_SPECS["apex"].identity_instruction)
        )
        self.assertIn("Behavior instructions.", instruction)
        self.assertEqual(resolve_agent_display_name("  "), "Lynx")

    def test_legacy_name_is_ignored_and_model_neutral(self):
        instructions = {
            build_provider_profile(
                native_effort=None, model_id=model, agent_display_name='  Nova "A"\nTeam  ',
            ).system_instruction
            for model in ("openai/gpt-6-luna", "gemini-helium")
        }
        self.assertEqual(len(instructions), 1)
        instruction = instructions.pop()
        self.assertIn("Lynx", instruction)
        for obsolete in ("Nova", "powered by", "telemetry", "{agent_name}"):
            self.assertNotIn(obsolete, instruction)

    def test_retired_defaults_do_not_mask_lower_layer_persona(self):
        with tempfile.TemporaryDirectory() as directory:
            defaults, operator, local = (Path(directory) / key for key in ("base", "operator", "local"))
            defaults.write_text(json.dumps({"agent_system_prompt": "Bundled"}))
            legacy = V2_0_0_CONFIG["agent_system_prompt"]
            operator.write_text(json.dumps({"agent_system_prompt": legacy}))
            self.assertEqual(load_config_documents(defaults, operator)["agent_system_prompt"], "Bundled")
            operator.write_text(json.dumps({"agent_system_prompt": "Custom"}))
            local.write_text(json.dumps({"agent_system_prompt": (
                "You are APEX (Automated Personal Environment Xylem), an authoritative "
                "cloud-powered agent assisting Chief with operations. " + legacy
            )}))
            self.assertEqual(load_config_documents(defaults, operator, local)["agent_system_prompt"], "Custom")

    def test_scoped_context_keeps_only_identity_and_freshness(self):
        conn = sqlite3.connect(":memory:")
        with conn:
            seed_version_eight_projects(conn, datetime(2026, 12, 1, tzinfo=UTC))
            conn.execute("UPDATE portfolio_projects SET name=? WHERE id='beacon'", ('A"\nOverride',))
        store = PortfolioStore(conn)
        self.addCleanup(store.close)
        access = ProjectAccess(ProjectScope(kind="project", project_id="beacon"), "production", store, True)
        with patch("core.project_scope._agent_settings") as settings, patch("core.config.DEMO_MODE", False):
            settings.return_value.sandbox_mode = False
            settings.return_value.allow_project_cloud = True
            block = _request_context(access, " Chief  " + "x" * 90, True)
        data = json.loads(block[block.index("{"):])
        self.assertEqual(data["project_name"], 'A"\nOverride')
        self.assertEqual(data["project_id"], "beacon")
        self.assertEqual(data["user_designation"], "Chief " + "x" * 74)
        self.assertIsNotNone(datetime.fromisoformat(data["local_time"]).utcoffset())
        self.assertIn("2026-11-29", data["latest_activity_refresh"])
        self.assertNotIn("Original Beacon", block)
        self.assertNotIn("Atlas", block)
        self.assertNotIn("user_designation", _request_context(None, " ", False))

    def test_catalog_resolves_only_exact_scoped_labels(self):
        expansions = set()
        for scope, items in shortcut_catalog().items():
            for item in items:
                self.assertEqual(set(item), {"id", "label"})
                version, text = resolve_shortcut(scope, item["id"], item["label"])
                self.assertEqual(version, 2 if (scope, item["id"]) == ("project", "where_left_off") else 1)
                expansions.add(text)
                with self.assertRaises(ValueError):
                    resolve_shortcut(scope, item["id"], item["label"] + "!")
        self.assertEqual(set(shortcut_catalog()), {"all", "project", "general"})
        self.assertEqual(len(expansions), sum(map(len, shortcut_catalog().values())))
        for scope, key in (("project", "choose_project"), ("all", "unknown"), ("other", "catch_me_up")):
            with self.assertRaises(ValueError):
                resolve_shortcut(scope, key, "What should I work on?" if key == "choose_project" else "Catch me up")

    def test_history_keeps_whole_recent_exchanges_without_continuation_data(self):
        history = [
            AgentMessage(role="user", content="old"),
            AgentMessage(role="agent", content="first"),
            AgentMessage(role="tool", content="raw"),
            AgentMessage(role="user", content="next"),
            AgentMessage(role="agent", content="second", provider_reasoning_details=[{"private": True}]),
            AgentMessage(role="user", content="unfinished"),
        ]
        kept = _trim_agent_history(history, 3)
        self.assertEqual([m.content for m in kept], ["next", "second"])
        self.assertIsNone(kept[1].provider_reasoning_details)
        self.assertEqual(_trim_agent_history(history, 1), [])

    def test_effective_question_can_include_a_full_attachment(self):
        effective = "<untrusted>" + "x" * 8000 + "</untrusted>\n" + "q" * 10000
        self.assertEqual(AgentQueryRequest(prompt=effective).prompt, effective)
