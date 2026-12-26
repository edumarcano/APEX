"""Release gates use matched, measured work and include the cost of failures."""

import unittest

from scripts.flash_comparison import EMBER, GLM, VERSION, WORKFLOWS, compare


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.workflows = sorted(WORKFLOWS)
        self.rows = [
            {"version": VERSION, "workflow": name, "model": model, "passed": True,
             "metrics": {"gross_usd": cost, "elapsed_ms": 100}}
            for name in self.workflows
            for _ in range(3)
            for model, cost in [(EMBER, 0.001), (GLM, 0.002)]
        ]

    def report(self, live=True):
        return compare(self.rows, workflows=self.workflows, live=live)

    def test_offline_and_mismatched_samples_never_qualify(self):
        self.assertEqual(self.report(live=False)["verdict"], "offline")
        self.assertEqual(self.report()["verdict"], "requires manual review")
        self.rows[0]["workflow"] = self.workflows[-1]
        self.assertEqual(self.report()["verdict"], "incomplete")

    def test_previous_suite_is_not_comparable(self):
        self.rows[0]["version"] = "lynx-4"
        with self.assertRaises(ValueError):
            self.report()

    def test_failed_tasks_still_cost_money_and_block_promotion(self):
        self.rows[0]["passed"] = False
        self.rows[-1]["passed"] = False
        result = self.report()
        self.assertIn("reliability", result["holds"])
        tasks = len(self.workflows) * 3
        self.assertAlmostEqual(result["models"][EMBER]["gross_per_success_usd"], 0.001 * tasks / (tasks - 1))
        self.assertIsNone(result["models"][EMBER]["median_ttft_ms"])
        self.rows[0]["metrics"]["gross_usd"] = None
        self.assertIn("unconfirmed cost", self.report()["holds"])

    def test_cost_and_duration_holds_are_independent(self):
        for row in self.rows:
            if row["model"] == EMBER:
                row["metrics"].update(gross_usd=0.002, elapsed_ms=151)
        self.assertCountEqual(self.report()["holds"], ["cost per success", "investigate latency"])
