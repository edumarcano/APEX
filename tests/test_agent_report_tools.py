"""Retired report tools cannot reach private report storage."""

import unittest
from unittest.mock import patch

from core.agent.capabilities import (
    CapabilityError,
    CapabilityErrorCategory,
    invoke_capability,
    invoke_read_only_capability,
)
from core.agent.tool_selection import resolve_selected_tools


class AgentReportToolTests(unittest.TestCase):
    def test_stale_report_requests_never_reach_storage(self) -> None:
        calls = {
            "search_activity_reports": {"query": "latest"},
            "get_activity_report": {"report_id": "private"},
        }
        with patch("core.activity.service.get_activity_service") as service:
            selection = resolve_selected_tools("apex", list(calls))
            self.assertEqual(selection.descriptors, ())
            self.assertEqual(set(selection.diagnostics.rejected_tool_names), set(calls))
            for name, arguments in calls.items():
                for invoke in (invoke_capability, invoke_read_only_capability):
                    with self.subTest(name=name, invoke=invoke), self.assertRaises(CapabilityError) as error:
                        invoke(name, arguments)
                    self.assertEqual(error.exception.category, CapabilityErrorCategory.UNAVAILABLE)
            service.assert_not_called()
