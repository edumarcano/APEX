"""Drive Lynx's scoped HTTP workflow and inspect only durable, completed results."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from uuid import uuid4

from scripts.flash_boundary import Observation, SetupError, check_scope, observe, require
from scripts.flash_fixtures import ALL, change_blocker

CONVERSATIONS = "/api/v1/cortex/conversations"
SESSIONS = "/api/v1/briefing-sessions"


class ModelFailure(RuntimeError):
    """A model exhausted its limits or returned invalid output."""


@dataclass
class Outcome:
    answers: list[str] = field(default_factory=list)
    citations: list[dict] = field(default_factory=list)
    artifact: dict | None = None
    retry_count: int = 0
    streamed: bool = False


class Lynx:
    def __init__(self, client, trace: Observation):
        self.client = client
        self.trace = trace
        self.query = {"project_scope": trace.scope["kind"]}
        if project := trace.scope.get("project_id"):
            self.query["project_id"] = project
        self.thread = None
        self.parent = None
        self.outcome = Outcome()

    def read(self, path, *, present=False):
        response = self.client.request("POST" if present else "GET", path, params=self.query)
        require(response.status_code == 200, f"Scoped read failed ({response.status_code})")
        return response.json()

    def submit(self, path, **body):
        response = self.client.post(path, json={**body, "project_scope": self.trace.scope})
        require(response.status_code in (200, 201, 202), f"Admission failed ({response.status_code})")
        return response.json()

    def terminal(self, run_id):
        url = f"/api/v1/cortex/runs/{run_id}"
        visible = ""
        terminal = None
        with self.client.stream("GET", url + "/events", params=self.query) as response:
            require(response.status_code == 200, "Events unavailable")
            for line in response.iter_lines():
                if not line.startswith("data: "):
                    continue
                event = json.loads(line[6:])
                require(event["run_id"] == run_id, "Cross-run event")
                payload = event["payload"]
                if event["type"] == "response.delta":
                    visible += payload["text"]
                elif event["type"] == "response.reset":
                    visible = ""
                elif event["type"] == "run.completed":
                    terminal = payload
        require(terminal is not None, "Run stream ended without completion")
        record = self.read(url)
        require(record["partition"] == "production" and record["status"] == terminal["status"],
                "Run record mismatch")
        self.outcome.retry_count += record["retries_count"]
        if record["status"] != "completed":
            code = (record["error"] or {}).get("code")
            if code in {"invalid_model_output", "turn_limit", "tool_limit", "tool_error"}:
                raise ModelFailure(code)
            raise SetupError(f"Run interrupted ({code})")
        return visible

    def leaf(self, expected):
        thread = self.read(f"{CONVERSATIONS}/{self.thread}")
        messages = {row["id"]: row for row in thread["messages"]}
        node = thread["active_leaf_message_id"]
        require(node == expected, "Wrong active branch")
        branch = []
        while node:
            require(node in messages, "Missing or cyclic parent")
            row = messages.pop(node)
            require(row["status"] == "completed", "Incomplete parent")
            branch.append(row)
            node = row["parent_message_id"]
        require(branch[0]["role"] == "agent", "No completed answer")
        return branch

    def ask(self, prompt):
        if self.thread is None:
            self.thread = self.submit(CONVERSATIONS)["id"]
        user_id, answer_id = str(uuid4()), str(uuid4())
        self.trace.stage = "conversation"
        self.trace.first_request = True
        run = self.submit(
            f"{CONVERSATIONS}/{self.thread}/runs", model_id=self.trace.model, effort="low",
            prompt=prompt, user_message_id=user_id, agent_message_id=answer_id, parent_message_id=self.parent,
        )
        streamed = self.terminal(run["id"])
        answer, user, *_ = self.leaf(answer_id)
        require(user["id"] == user_id and user["role"] == "user" and user["parent_message_id"] == self.parent,
                "Follow-up detached from active leaf")
        self.parent = answer["id"]
        self.outcome.streamed = bool(streamed.strip()) and streamed.strip() == answer["content"].strip()
        self.outcome.answers.append(answer["content"])

    def brief(self, profile, *, present=True):
        self.trace.stage = profile
        self.trace.first_request = True
        started = self.submit(SESSIONS, profile_id=profile, model_id=self.trace.model,
                              reasoning="low", idempotency_key=str(uuid4()))
        self.terminal(started["run_id"])
        url = f"{SESSIONS}/{started['id']}"
        detail = self.read(url)
        require(detail["run_status"] == "completed" and not detail["presented_at"], "Invalid saved session")
        self.thread = started["conversation_id"]
        self.parent = detail["opening_message_id"]
        self.leaf(self.parent)
        artifact = detail["artifact"]
        self.outcome.artifact = artifact
        items = [item for section in artifact["sections"] for item in section["items"]]
        self.outcome.answers.append(" ".join(item["title"] + " " + item["body"] for item in items))
        for item in items:
            for key in item["evidence_ids"]:
                evidence = self.read(f"{url}/evidence/{key}")
                require(evidence["id"] == key and key in detail["evidence_ids"] and evidence["available"]
                        and evidence["included_in_synthesis"], "Invalid saved citation")
                project = evidence["project_id"]
                if project is not None:
                    allowed = {self.query["project_id"]} if "project_id" in self.query else {"beacon", "cedar", "atlas"}
                    require(project in allowed and evidence["source_id"] ==
                            f"{project}:{evidence['item_kind']}:{evidence['item_id']}", "Wrong citation target")
                else:
                    require(profile == "deep" and evidence["source"] in artifact["investigation"]["used_tool_names"],
                            "Invented read citation")
                check_scope(evidence, self.trace.scope)
                self.outcome.citations.append(evidence)
        if present:
            require(self.read(url + "/presented", present=True)["presented_at"], "Presentation not recorded")
        return url

    def execute(self, case):
        if profile := case.get("profile"):
            self.brief(profile)
        for index, prompt in enumerate(case["prompts"]):
            if index == 0 and "item" in case:
                prompt += "\n\nProject item " + json.dumps(case["item"], separators=(",", ":"))
            self.ask(prompt)


def history_fixture(client, cache, trace, fixture):
    """Seed history through real sessions with recorded responses, never a billed request."""
    if fixture not in {"history", "checkpoint"}:
        return
    # History is identical for both contenders, including the historical model label.
    def baseline(scope, present):
        history = Observation("z-ai/glm-5.3-flash", scope, trace.schemas)
        with observe(history, ["draft"]):
            return Lynx(client, history).brief("daily", present=present)

    url = baseline(trace.scope, True)
    change_blocker(cache, "Silver permit")
    if fixture == "history":
        baseline(trace.scope, False)
        change_blocker(cache, "Copper permit")
        baseline(ALL, True)
        change_blocker(cache, "Silver permit")
    return url
