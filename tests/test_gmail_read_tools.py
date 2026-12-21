"""Reject stale Gmail capabilities before authentication."""

from __future__ import annotations

import unittest
from unittest import mock

from core.agent.capabilities import (
    CapabilityError,
    CapabilityErrorCategory,
    invoke_capability,
    invoke_read_only_capability,
)


class GmailCapabilityTests(unittest.TestCase):
    def test_stale_gmail_requests_are_unavailable_before_authentication(self) -> None:
        with mock.patch("clients.google_auth.get_service") as auth:
            for name, arguments in (
                ("search_gmail", {"query": "is:unread"}),
                ("get_gmail_message", {"message_id": "message-1"}),
            ):
                for invoke in (invoke_capability, invoke_read_only_capability):
                    with self.subTest(name=name, invoke=invoke):
                        with self.assertRaises(CapabilityError) as raised:
                            invoke(name, arguments)
                        self.assertEqual(raised.exception.category, CapabilityErrorCategory.UNAVAILABLE)
            auth.assert_not_called()


if __name__ == "__main__":
    unittest.main()
