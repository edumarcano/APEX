"""Summarize matched Lynx tasks without treating offline fixtures as release evidence."""

from collections import Counter
from math import fsum, isfinite
from statistics import median
from typing import Any

VERSION = "lynx-5"
WORKFLOWS = {
    "follow_up", "blocked", "priorities", "open_prs", "activity", "library", "inspector",
    "quiet_priority", "catch_all", "catch_project", "draft", "conflict", "missing_body",
}
EMBER = "meta/muse-ember-1.1"
GLM = "z-ai/glm-5.3-flash"


def _measurement(value: Any) -> bool:
    return type(value) in (int, float) and isfinite(value) and value >= 0


def _summary(rows: list[dict]) -> dict:
    passes = sum(row["passed"] is True for row in rows)
    costs = [row["metrics"].get("gross_usd") for row in rows]
    gross = fsum(costs) if costs and all(map(_measurement, costs)) else None
    result = {
        "tasks": len(rows),
        "passes": passes,
        "gross_usd": gross,
        "gross_per_success_usd": gross / passes if passes and gross is not None else None,
    }
    for key in ("elapsed_ms", "ttft_ms"):
        values = [row["metrics"].get(key) for row in rows]
        measured = list(filter(_measurement, values))
        result[f"median_{key}"] = median(measured) if measured else None
        result[f"observed_{key}"] = len(measured)
    return result


def compare(rows: list[dict], *, workflows: list[str], live: bool) -> dict:
    """Compute quantitative gates. Account reconciliation and factual review stay manual."""
    if any(row.get("version") != VERSION for row in rows):
        raise ValueError("Cannot compare tasks outside the current Lynx suite")
    results = {}
    for model in sorted({row["model"] for row in rows}):
        tasks = [row for row in rows if row["model"] == model]
        results[model] = {
            **_summary(tasks),
            "workflows": {
                name: _summary([row for row in tasks if row["workflow"] == name])
                for name in workflows
            },
        }

    report = {"models": results, "verdict": "offline" if not live else "incomplete"}
    expected = Counter({(model, name): 3 for model in (EMBER, GLM) for name in workflows})
    observed = Counter((row["model"], row["workflow"]) for row in rows)
    if not live or set(workflows) != WORKFLOWS or observed != expected:
        return report

    ember, glm = results[EMBER], results[GLM]
    holds = []
    if ember["passes"] < ember["tasks"]:
        holds.append("reliability")
    if any(task["passes"] < 2 for task in ember["workflows"].values()):
        holds.append("workflow reliability")
    if any(not model["gross_per_success_usd"] for model in (ember, glm)):
        holds.append("unconfirmed cost")
    elif ember["gross_per_success_usd"] >= glm["gross_per_success_usd"]:
        holds.append("cost per success")
    if any(model["observed_elapsed_ms"] != model["tasks"] for model in (ember, glm)):
        holds.append("missing duration")
    elif ember["median_elapsed_ms"] > 1.5 * glm["median_elapsed_ms"]:
        holds.append("investigate latency")
    report.update(verdict="hold" if holds else "requires manual review", holds=holds)
    return report
