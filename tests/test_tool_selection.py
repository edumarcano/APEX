"""Server-side scope and inherited tool restrictions."""

import unittest
from unittest.mock import Mock, patch

from core.agent.tool_selection import resolve_selected_tools
from core.project_scope import ProjectAccess, ProjectScope, bind_project
from core.settings import ToolProfile, ToolProfilesSettings


class ToolSelectionTests(unittest.TestCase):
    def test_saved_profile_intersects_aliases_and_explicit_names_without_applying_global_default(self):
        settings = ToolProfilesSettings(
            custom_profiles=(
                ToolProfile(id="desk", name="Desk", tool_names=(
                    "get_project_desk", "read_item", "search_apex_docs",
                )),
                ToolProfile(id="empty", name="Empty"),
                ToolProfile(id="no_tools", name="Shadow", tool_names=("read_desk",)),
            ),
            default_profile_by_runtime={"cloud": "desk"},
        )
        with (
            patch("core.agent.tool_selection.get_settings_store") as store,
            bind_project(ProjectAccess(ProjectScope(kind="all"), "production", Mock())),
        ):
            store.return_value.get_snapshot.return_value.tool_profiles = settings
            for profile, selected, expected in (
                ("desk", None, ["read_desk", "read_item"]),
                ("Desk", ["get_project_item", "read_activity"], ["read_item"]),
                ("desk", [], []), ("empty", ["read_desk"], []),
                ("no_tools", None, []), ("missing", None, []),
                (None, ["read_activity"], ["read_activity"]),
            ):
                with self.subTest(profile=profile, selected=selected):
                    result = resolve_selected_tools("apex", selected, tool_profile_id=profile)
                    self.assertEqual([tool.name for tool in result.descriptors], expected)

    def test_scoped_selection_intersects_every_saved_restriction(self):
        store = self.enterContext(patch("core.agent.tool_selection.get_settings_store"))
        store.return_value.get_snapshot.return_value.tool_profiles = ToolProfilesSettings()
        names = ["list_projects", "read_desk", "search_library", "read_item", "read_activity"]
        aliases = ["list_portfolio_projects", "get_project_desk", "search_project_library",
                   "get_project_item", "get_project_activity"]
        for requested, profile, expected in (
            (None, None, names), (None, "all_allowed", names), (aliases, None, names),
            ([], "all_allowed", []), (None, "no_tools", []), (names, "no_tools", []),
            (None, "unknown", []), (names, "unknown", []), (["github_search_code"], None, []),
            (["read_item", "get_project_item", "search_apex_docs"], "all_allowed", ["read_item"]),
        ):
            for access in (None, ProjectAccess(ProjectScope(kind="all"), "production", Mock())):
                with self.subTest(requested=requested, profile=profile, scoped=bool(access)), bind_project(access):
                    selection = resolve_selected_tools("apex", requested, tool_profile_id=profile)
                    self.assertEqual([tool.name for tool in selection.descriptors], expected if access else [])
                    self.assertEqual(selection.diagnostics.offered_tool_names, expected if access else [])
