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
from core.agent.tool_schemas import descriptor_to_openai_schema
from core.project_scope import ProjectScope, admit_project, bind_project, current_access
from scripts.flash_fixtures import CACHE_PR, FOREIGN, NORTH_TEXT, PRIVATE

# Keep the expected public signatures independent of the runtime registry.
SIGNATURES = {
    "list_projects": (set(), set()),
    "read_desk": ({"project_id"}, set()),
    "search_library": ({"project_id", "query"}, {"kind"}),
    "read_item": ({"project_id", "kind", "item_id"}, set()),
    "read_activity": ({"project_id"}, {"since", "until"}),
}
READS = set(SIGNATURES)
KINDS = {
    "search_library": {"pin", "reference", "issue", "pull_request", "release"},
    "read_item": {"pin", "reference", "github"},
}


class SetupError(RuntimeError):
    """A setup failure invalidates the comparison, independent of model performance."""


def require(condition, reason):
    if not condition:
        raise SetupError(reason)


def check_scope(value, scope):
    rendered = json.dumps(value).casefold()
    markers = PRIVATE + (FOREIGN if scope["kind"] == "project" else ())
    require(not any(marker.casefold() in rendered for marker in markers), "Scoped data escaped its boundary")


def check_signature(name, parameters):
    required, optional = SIGNATURES[name]
    properties = parameters.get("properties", {})
    require(parameters.get("type") == "object" and parameters.get("additionalProperties") is False
            and properties.keys() == required | optional
            and set(parameters.get("required", [])) == required
            and all(prop.get("type") == "string" for prop in properties.values()),
            f"Unexpected signature for {name}")
    if name == "read_activity":
        require(all(properties[key].get("format") == "date" for key in optional), "Invalid activity date format")
    if name in KINDS:
        require(set(properties["kind"].get("enum", [])) == KINDS[name], f"Unexpected kinds for {name}")


def projection(portfolio, scope):
    access = admit_project(ProjectScope(**scope), portfolio)
    access.require_model("cloud")
    require(access.mode == "production", "Unsafe partition")
    with bind_project(access):
        registered = capabilities.list_agent_capabilities()
        require(len(registered) == len(READS) and {d.name for d in registered} == READS
                and all(d.origin == "native" and d.risk == "read" for d in registered),
                "Scoped capability drift")
        offered = {d.name: descriptor_to_openai_schema(d) for d in registered}
        for name, schema in offered.items():
            check_signature(name, schema["function"]["parameters"])
    require(not capabilities.list_agent_capabilities(), "Unscoped request obtained tools")
    return offered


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
    first_request: bool = True

    history: list[dict] = field(default_factory=list)
    prompt: str = ""
    attachment: dict | None = None

    def inspect_turn(self, messages):
        require(messages[0]["role"] == "system" and messages[1:-1] == self.history,
                "Unexpected conversation history")
        current = messages[-1]
        require(current["role"] == "user", "Missing user turn")
        content = current["content"]
        if self.attachment:
            prefix, separator, content = content.partition("</untrusted_attachment>\n\n")
            require(separator and prefix.startswith("<untrusted_attachment>\n"), "Missing attachment")
            item = json.loads(prefix.split("\n", 1)[1])
            require(item.get("available") and item.get("kind") == self.attachment["item_kind"]
                    and item.get("item_id") == self.attachment["item_id"]
                    and item.get("project_id") == self.attachment["project_id"], "Wrong attachment")
            if item["item_id"] == "north":
                require(item.get("text") == NORTH_TEXT, "Missing or changed pin text")
            elif item["item_id"] == "record-41":
                require((item.get("title"), item.get("state")) == CACHE_PR, "Missing or changed PR metadata")
                require("body" not in item and "description" not in item, "Unexpected PR body")
        require(content == self.prompt, "Unexpected effective prompt")

    def inspect(self, request):
        access = current_access()
        require(access is not None and access.scope == ProjectScope(**self.scope)
                and access.mode == "production", "Lost project admission")
        require(request["model"] == self.model and request["stream"]
                and request["extra_body"].get("reasoning") == {"effort": "low"}, "Model or effort drift")
        require(not request.get("plugins") and not request["extra_body"].get("plugins"), "Hosted plugin enabled")
        check_scope(request["messages"], self.scope)
        if self.first_request:
            self.inspect_turn(request["messages"])
        tools = request.get("tools", [])
        names = [tool["function"]["name"] for tool in tools]
        require(len(names) == len(set(names))
                and all(self.schemas.get(name) == tool for name, tool in zip(names, tools)),
                "Unexpected provider schema")
        # The Agent removes tools on the final bounded turn.
        if self.first_request or names:
            require(set(names) == READS, "Missing Agent read")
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
                return recorded_stream(next(steps))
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


def recorded_stream(step):
    if isinstance(step, list):
        name, arguments = step
        delta = {"tool_calls": [{"index": 0, "id": str(uuid4()), "type": "function",
                                "function": {"name": name, "arguments": json.dumps(arguments)}}]}
        finish = "tool_calls"
    else:
        delta, finish = {"content": step}, "stop"
    generation = "fixture-" + str(uuid4())
    return iter([
        {"id": generation, "choices": [{"delta": delta, "finish_reason": finish}]},
        {"id": generation, "choices": [], "usage": {"prompt_tokens": 1000, "completion_tokens": 100}},
    ])
