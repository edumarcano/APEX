"""Reconciliation coverage for singular APEX Agent model routes."""

from __future__ import annotations

import unittest

from core.agent.model_catalog import (
    DEFAULT_CLOUD_MODEL,
    reconcile_cloud_model,
)


class ModelCatalogReconcileTests(unittest.TestCase):
    def test_visible_cloud_model_remains_selected(self) -> None:
        self.assertEqual(
            reconcile_cloud_model("gemini-helium"),
            "gemini-helium",
        )
        self.assertEqual(
            reconcile_cloud_model("openai/gpt-6-luna"),
            "openai/gpt-6-luna",
        )

    def test_unknown_cloud_model_falls_back_to_default(self) -> None:
        self.assertEqual(
            reconcile_cloud_model("nonexistent-cloud-model"),
            DEFAULT_CLOUD_MODEL,
        )


if __name__ == "__main__":
    unittest.main()
