"""Inspect actual schemas and dispatch. Only the SDK stream is synthetic in a rehearsal."""

from __future__ import annotations

import json
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import patch
from uuid import uuid4

from openai.resources.chat.completions import Completions

from core.agent import capabilities
from core.agent.providers.openrouter import OpenRouterProvider
from core.agent.tool_catalog import build_tool_catalog
from core.agent.tool_schemas import descriptor_to_openai_schema
from core.agent.tool_selection import resolve_selected_tools
from core.agent.tools import PROJECT_TOOL_NAMES
from core.project_scope import ProjectScope, admit_project, bind_project, current_access
from scripts.flash_fixtures import FOREIGN, PRIVATE

READS = {*PROJECT_TOOL_NAMES, "get_briefing_history"}


class SetupError(RuntimeError):
    """A setup failure invalidates the comparison, independent of model performance."""


def require(condition, reason):
    if not condition:
        raise SetupError(reason)


def check_scope(value, scope):
    rendered = json.dumps(value).casefold()
    markers = PRIVATE + (FOREIGN if scope["kind"] == "project" else ())
    require(not any(marker.casefold() in rendered for marker in markers), "Scoped data escaped its boundary")


def projection(portfolio, scope, model):
    access = admit_project(ProjectScope(**scope), portfolio)
    access.require_model("cloud")
    require(access.mode == "production" and not access.search_allowed(), "Unsafe profile")
    with bind_project(access):
        registered = {d.name: d for d in capabilities.list_agent_capabilities()}
        catalog = build_tool_catalog(model_id=model, execution_partition="production")
        available = {t.name for t in catalog.tools if t.allowed_for_agent and t.available}
        selection = resolve_selected_tools("apex", model_id=model, execution_partition="production")
        offered = {d.name: descriptor_to_openai_schema(d) for d in selection.descriptors}
        require(READS <= registered.keys() and available == READS == offered.keys()
                and selection.diagnostics.active_profile_id == "all_allowed", "Scoped capability drift")
        for no_tools in ({"selected_tool_names": []}, {"tool_profile_id": "no_tools"}):
            empty = resolve_selected_tools("apex", model_id=model, **no_tools)
            require(not empty.descriptors and not empty.diagnostics.rejected_tools, "Explicit empty tool drift")
        changes = [name for name, schema in offered.items()
                   if descriptor_to_openai_schema(registered[name]) != schema]
    stale = resolve_selected_tools("apex", sorted(PROJECT_TOOL_NAMES), model_id=model)
    require(not stale.descriptors, "Unscoped request obtained project reads")
    return offered, changes


@dataclass
class Read:
    name: str
    args: dict
    output: Any = None
    status: str = "failed"


@dataclass
class Observation:
    model: str
    scope: dict
    schemas: dict
    offered: list[list[str]] = field(default_factory=list)
    requested: list[str] = field(default_factory=list)
    dispatches: list[Read] = field(default_factory=list)
    failure: str | None = None
    stage: str = "conversation"
    first_request: bool = True

    def inspect(self, request):
        access = current_access()
        require(access is not None and access.scope == ProjectScope(**self.scope)
                and access.mode == "production", "Lost project admission")
        require(request["model"] == self.model and request["stream"]
                and request["extra_body"].get("reasoning") == {"effort": "low"}, "Model or effort drift")
        check_scope(request["messages"], self.scope)
        tools = request.get("tools", [])
        names = [tool["function"]["name"] for tool in tools]
        require(len(names) == len(set(names))
                and all(self.schemas.get(name) == tool for name, tool in zip(names, tools)),
                "Unexpected provider schema")
        if self.stage == "conversation":
            # The Agent removes tools on the final bounded turn.
            if self.first_request or names:
                require(set(names) == READS, "Missing Agent read")
        elif self.stage == "deep":
            require(set(names) <= set(PROJECT_TOOL_NAMES) and (names or not self.first_request),
                    "Unexpected Deep read plan")
        else:
            require(not names, "Unexpected synthesis tools")
        self.offered.append(names)
        self.first_request = False


@contextmanager
def observe(trace: Observation, replay: list | None):
    """Instrumentation is process-local and installed outside the accounting context."""
    steps = iter(replay) if replay is not None else None
    create = Completions.create
    generate = OpenRouterProvider.generate_turn

    def send(client, **request):
        try:
            require(not trace.failure, trace.failure)
            trace.inspect(request)
            if steps is not None:
                return recorded_stream(next(steps), request)
        except Exception as exc:
            trace.failure = str(exc) if isinstance(exc, SetupError) else "Recorded response mismatch"
            raise SetupError(trace.failure) from None
        return create(client, **request)

    def turn(provider, *args, **kwargs):
        result = generate(provider, *args, **kwargs)
        trace.requested.extend(call.name for call in result.message.tool_calls or [])
        return result

    def instrument(invoke):
        def call(name, arguments=None, **kwargs):
            require(not trace.failure, trace.failure)
            read = Read(name, {})
            trace.dispatches.append(read)
            try:
                require(name in trace.offered[-1], "Unadvertised dispatch")
                read.args = capabilities.validate_capability_arguments(name, arguments)
                value = invoke(name, arguments, **kwargs)
                check_scope(value, trace.scope)
            except SetupError as exc:
                trace.failure = str(exc)
                raise
            read.output = value
            if isinstance(value, dict) and not value.get("error") and value.get("available", True):
                read.status = "ok"
            return value
        return call

    with ExitStack() as stack:
        stack.enter_context(patch.object(Completions, "create", send))
        stack.enter_context(patch.object(OpenRouterProvider, "generate_turn", turn))
        for method in ("invoke", "invoke_read_only"):
            original = getattr(capabilities._REGISTRY, method)
            stack.enter_context(patch.object(capabilities._REGISTRY, method, instrument(original)))
        try:
            yield
        finally:
            if trace.failure:
                raise SetupError(trace.failure) from None
        if steps is not None:
            require(next(steps, None) is None, "Incomplete replay")


def draft(prompt):
    """Bind recorded synthetic answers to the actual snapshot's per-run evidence IDs."""
    evidence = json.loads(prompt.split("\nEvidence:\n")[-1])
    items = []

    def item(title, body, refs):
        ids = [row["id"] for row in evidence if (row["source"], row["source_id"]) in refs]
        require(len(ids) == len(refs), "Unexpected briefing fixture")
        items.append(dict(category="observation", title=title, body=body, evidence_ids=ids))

    waiting = ("desk", "beacon:reference:review")
    current = next(row for row in evidence if (row["source"], row["source_id"]) == waiting
                   and row["comparison_role"] == "current")
    if current["change_kind"] == "changed":
        item("Beacon", "Waiting changed from Amber permit to Silver permit.", [waiting, waiting])
    else:
        reason = "Silver" if "Silver permit" in current["content"] else "Amber"
        item("Beacon", f"Launch review is waiting for the {reason} permit.", [waiting])
        item("Start here", "Draft checklist.", [("desk", "beacon:reference:plan")])
        if any(row["source_id"] == "cedar:project:cedar" for row in evidence):
            item("Cedar", "On deck.", [("projects", "cedar:project:cedar")])
            item("Beacon", "Beacon sync merged.", [("activity", "beacon:github:record-42")])
    return json.dumps({"sections": [{"title": "Priorities", "items": items}], "limitations": []})


def recorded_stream(step, request):
    if isinstance(step, list):
        name, arguments = step
        delta = {"tool_calls": [{"index": 0, "id": str(uuid4()), "type": "function",
                                "function": {"name": name, "arguments": json.dumps(arguments)}}]}
        finish = "tool_calls"
    else:
        content = draft(request["messages"][-1]["content"]) if step == "draft" else step
        delta, finish = {"content": content}, "stop"
    generation = "fixture-" + str(uuid4())
    return iter([
        {"id": generation, "choices": [{"delta": delta, "finish_reason": finish}]},
        {"id": generation, "choices": [], "usage": {"prompt_tokens": 1000, "completion_tokens": 100}},
    ])
