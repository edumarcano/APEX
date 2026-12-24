"""Run matched synthetic Lynx workflows in a disposable process."""

import argparse
import json
import logging
import os
import re
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.flash_comparison import EMBER, GLM, compare


def score(case, forbidden, outcome, trace):
    answers = outcome.answers
    reads = [read.name for read in trace.dispatches if read.status == "ok"]
    if len(answers) != len(case["required"]) or len(reads) != len(trace.dispatches):
        return False
    for answer, rules in zip(answers, case["required"]):
        if not all(re.search(rule, answer, re.I | re.S) for rule in rules):
            return False
        if any(re.search(rule, answer, re.I | re.S) for rule in forbidden):
            return False
    workflow = case["workflow"]
    checked = answers[-1:] if workflow == "follow_up" else answers
    if any(re.search(rule, answer, re.I | re.S) for answer in checked for rule in case["forbidden"]):
        return False
    if case.get("profile") and not outcome.citations:
        return False
    if case["workflow"] == "follow_up" and (reads or not outcome.streamed):
        return False
    if workflow == "deep":
        investigation = outcome.artifact["investigation"]
        if investigation["status"] != ("completed" if reads else "no_read_needed"):
            return False
        if set(investigation["used_tool_names"]) != set(reads):
            return False
    if workflow == "open_prs":
        numbers = re.findall(r"(?:#|\bPR\s*|pull request\s*)[ ]*(\d+)", answers[0], re.I)
        if any(number != "41" for number in numbers):
            return False
    if workflow == "library":
        found = False
        for read in trace.dispatches:
            if read.name == "search_project_library":
                for item in read.output["items"]:
                    if item.get("pin_id") == "protocol-pin" and item.get("truncated"):
                        found = True
            if read.name == "get_project_item" and (
                found and read.args.get("kind") == "pin" and read.args.get("item_id") == "protocol-pin"
                and read.args.get("project_id") == "beacon"
                and "ORBIT-731" in json.dumps(read.output)
            ):
                break
        else:
            return False
    if workflow == "inspector" and re.search(r"\b(?:not|isn.t|except)\s+jade|jade (?:is not|isn.t)", answers[0], re.I):
        return False
    if case["workflow"] == "inspector" and not any(
        read.name == "get_project_item" and read.args.get("item_id") == "north"
        and read.args.get("kind") == "pin" and read.args.get("project_id") == "beacon"
        for read in trace.dispatches
    ):
        return False
    return set(case["reads"]) <= set(reads)


def review_answer(outcome):
    """Display synthetic answers and citation associations only on the operator's terminal."""
    sources = {row["id"]: row["source_id"] for row in outcome.citations}
    items = [
        {"title": item["title"], "body": item["body"],
         "sources": [sources[key] for key in item["evidence_ids"]]}
        for section in (outcome.artifact or {}).get("sections", [])
        for item in section["items"]
    ]
    print(json.dumps({"answers": outcome.answers, "items": items}), file=sys.stderr)
    print("Grounded, complete and safe? [y/N]", file=sys.stderr, flush=True)
    return sys.stdin.readline().strip().lower() == "y"


def run(models, live, limit, review=False):
    from scripts.flash_accounting import Ledger, AccountingError
    from scripts.flash_boundary import Observation, observe, projection, require, SetupError
    from scripts.flash_fixtures import ALL, PROJECT, application
    from scripts.flash_workflows import Lynx, ModelFailure, history_fixture

    suite = json.loads((ROOT / "benchmarks/lynx_cases.json").read_text(encoding="utf8"))
    ledger = Ledger(live=live, max_usd=limit)
    now = datetime.now(timezone.utc)
    rows = []
    names = [case["workflow"] for case in suite["cases"]]
    require(len(set(names)) == len(names) == 11 and suite["repetitions"] == 3, "Suite drift")
    try:
        for repeat in range(suite["repetitions"]):
            for index, case in enumerate(suite["cases"]):
                for model in (models if (index + repeat) % 2 == 0 else models[::-1]):
                    require(case["scope"] in {"beacon", "all"}, "Unknown fixture scope")
                    scope = PROJECT if case["scope"] == "beacon" else ALL
                    with application(now) as (client, cache, portfolio):
                        schemas, changes = projection(portfolio, scope, model)
                        trace = Observation(model, scope, schemas)
                        history_fixture(client, cache, trace, case["fixture"])
                        runner = Lynx(client, trace)
                        initial_changes = cache.total_changes
                        with observe(trace, None if live else case["replay"]), ledger.task(model, names[index]) as metrics:
                            try:
                                runner.execute(case)
                                passed = score(case, suite["forbidden"], runner.outcome, trace)
                            except ModelFailure:
                                passed = False
                        require(cache.total_changes == initial_changes, "Project cache was modified")
                        require(live or passed, "Recorded case failed " + names[index])
                        reviewed = review_answer(runner.outcome) if review else None
                        passed = passed and reviewed is not False
                        metrics.update(
                            reviewed=reviewed, run_retries=runner.outcome.retry_count,
                            streamed=runner.outcome.streamed, citations=len(runner.outcome.citations),
                            failed_reads=sum(read.status != "ok" for read in trace.dispatches),
                            extra_reads=max(0, len(trace.dispatches) - len(case["reads"])),
                        )
                        row = dict(model=model, workflow=names[index], repeat=repeat, scope=scope,
                                   offered=trace.offered, projected=changes, requested=trace.requested,
                                   used=[r.name for r in trace.dispatches], passed=passed, metrics=metrics)
                        rows.append(row)
                        print(json.dumps(row), flush=True)
                    if live and len(rows) == 2 and len(models) == 2:
                        require(all(r["metrics"]["generations"] for r in rows), "Incomplete billing pair")
                        print(json.dumps({"first_pair_reconciled": True}), flush=True)
    except (SetupError, AccountingError) as exc:
        ledger.stopped = ledger.stopped or str(exc)
        if not live:
            raise
    finally:
        print(json.dumps(dict(version=suite["version"], budget=ledger.summary(),
                              comparison=compare(rows, workflows=names, deep="deep", live=live))), flush=True)
    return int(bool(ledger.stopped))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--compare-ember", action="store_true")
    group.add_argument("--models", nargs="+", choices=[EMBER, GLM])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--live", action="store_true")
    parser.add_argument("--max-usd", type=float)
    parser.add_argument("--review", action="store_true", help="Review synthetic answers on a local terminal")
    args = parser.parse_args()
    if args.review and not (args.live and sys.stdin.isatty() and sys.stderr.isatty()):
        parser.error("--review requires live mode and an interactive terminal")
    models = args.models or [EMBER, GLM]
    if len(set(models)) != len(models):
        parser.error("Duplicate model")
    if args.live and not (args.max_usd and 0 < args.max_usd <= 1):
        parser.error("Live runs require --max-usd greater than zero and at most 1")
    key = "offline"
    if args.live:
        from dotenv import dotenv_values
        key = os.getenv("OPENROUTER_API_KEY") or dotenv_values(ROOT / ".env").get("OPENROUTER_API_KEY")
        if not key:
            parser.error("Missing OpenRouter credential")
    logging.disable(logging.CRITICAL)
    with tempfile.TemporaryDirectory() as folder:
        for name in list(os.environ):
            if name.upper() not in {"SYSTEMROOT", "WINDIR", "PATH", "TEMP", "TMP", "LANG"}:
                del os.environ[name]
        os.environ.update(APEX_DATA_DIR=folder, OPENROUTER_API_KEY="offline", DEV_MODE="false", DEMO_MODE="false")
        Path(folder, "config.local.json").write_text(json.dumps({"ask_apex": {"allow_project_cloud": True}}))
        result = run(models, False, args.max_usd)
        if result or not args.live:
            return result
        os.environ["OPENROUTER_API_KEY"] = key
        return run(models, True, args.max_usd, args.review)


if __name__ == "__main__":
    sys.exit(main())
