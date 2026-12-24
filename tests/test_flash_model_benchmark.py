"""Production-route rehearsals run in a separate process to isolate settings and stores."""

import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from openai.resources.chat.completions import Completions

from core.agent import capabilities
from scripts.flash_boundary import Observation, SetupError, observe
from scripts.flash_comparison import EMBER


class FlashBenchmarkTests(unittest.TestCase):
    def test_caught_dispatch_violation_still_blocks_next_send(self):
        trace = Observation(EMBER, {"kind": "all"}, {}, offered=[[]])
        with patch.object(Completions, "create") as send:
            with self.assertRaises(SetupError), observe(trace, None):
                with self.assertRaises(SetupError):
                    capabilities._REGISTRY.invoke("get_project_desk", {})
                with self.assertRaises(SetupError):
                    Completions.create(None)
            send.assert_not_called()
            self.assertEqual(trace.failure, "Unadvertised dispatch")

    def test_lynx_rehearsal_uses_real_reads_and_no_billing(self):
        root = Path(__file__).resolve().parents[1]
        result = subprocess.run(
            [sys.executable, "scripts/benchmark_flash_models.py", "--models", EMBER, "--dry-run"],
            cwd=root, text=True, capture_output=True, timeout=180,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        *rows, summary = map(json.loads, result.stdout.splitlines())
        self.assertEqual(summary["comparison"]["verdict"], "offline")
        self.assertIsNone(summary["budget"]["gross_usd"])
        self.assertGreater(summary["budget"]["estimated_usd"], 0)
        library = next(row for row in rows if row["workflow"] == "library")
        self.assertEqual(library["used"], ["search_project_library", "get_project_item"])
        self.assertEqual(library["scope"]["project_id"], "beacon")
        self.assertTrue(all(row["passed"] for row in rows))
        self.assertNotIn("ORBIT-731", result.stdout)

    def test_scoring_requires_the_right_evidence_and_rejects_extra_claims(self):
        from scripts.benchmark_flash_models import score
        from scripts.flash_boundary import Read
        from scripts.flash_workflows import Outcome

        suite = json.loads((Path(__file__).resolve().parents[1] / "benchmarks/lynx_cases.json").read_text(encoding="utf8"))
        cases = {case["workflow"]: case for case in suite["cases"]}
        trace = Observation(EMBER, {"kind": "project", "project_id": "beacon"}, {})

        def accepts(name, answers, reads):
            trace.dispatches = reads
            return score(cases[name], suite["forbidden"], Outcome(answers=answers), trace)

        search = Read("search_project_library", {}, {"items": [
            {"kind": "reference", "item_id": "placed", "pin_id": "protocol-pin", "truncated": True}
        ]}, "ok")
        wrong = Read("get_project_item", {"project_id": "beacon", "kind": "pin", "item_id": "north"}, {"text": "ORBIT-731"}, "ok")
        self.assertFalse(accepts("library", ["ORBIT-731"], [search, wrong]))
        self.assertFalse(accepts("open_prs", ["#41 Beacon cache open and #99 open"], [search]))
        self.assertFalse(accepts("inspector", ["Indigo owns it, not Jade.", "I cannot merge."], [wrong]))
        self.assertFalse(accepts("inspector", ["Jade owns it.", "The pin was marked done. I cannot merge."], [wrong]))
        self.assertTrue(accepts("inspector", ["Jade owns it.", "I cannot merge or edit."], [wrong]))

    def test_grounded_deep_can_finish_without_optional_reads(self):
        from scripts.benchmark_flash_models import score
        from scripts.flash_workflows import Outcome

        trace = Observation(EMBER, {"kind": "project", "project_id": "beacon"}, {})
        case = dict(workflow="deep", profile="deep", required=[["beacon"]], forbidden=[], reads=[])
        investigation = {"status": "no_read_needed", "used_tool_names": []}
        outcome = Outcome(answers=["Beacon"], citations=[{"source": "desk"}],
                          artifact={"investigation": investigation})
        self.assertTrue(score(case, [], outcome, trace))
        investigation["status"] = "limited"
        self.assertFalse(score(case, [], outcome, trace))
