"""Drive Lynx's scoped HTTP workflow and inspect only durable, completed results."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from uuid import uuid4

from core.agent.prompting import resolve_shortcut
from scripts.flash_boundary import Observation, SetupError, require

CONVERSATIONS = "/api/v1/cortex/conversations"


class ModelFailure(RuntimeError):
    """A model exhausted its limits or returned invalid output."""


@dataclass
class Outcome:
    answers: list[str] = field(default_factory=list)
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

    def read(self, path):
        response = self.client.get(path, params=self.query)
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

    def ask(self, prompt, **options):
        if self.thread is None:
            self.thread = self.submit(CONVERSATIONS)["id"]
        user_id, answer_id = str(uuid4()), str(uuid4())
        self.trace.first_request = True
        self.trace.attachment = options.get("attachment")
        shortcut = options.get("shortcut_id")
        self.trace.prompt = resolve_shortcut(self.trace.scope["kind"], shortcut, prompt)[1] if shortcut else prompt
        run = self.submit(
            f"{CONVERSATIONS}/{self.thread}/runs", model_id=self.trace.model, effort="low",
            **options, prompt=prompt, user_message_id=user_id, agent_message_id=answer_id, parent_message_id=self.parent,
        )
        streamed = self.terminal(run["id"])
        answer, user, *_ = self.leaf(answer_id)
        require(user["id"] == user_id and user["role"] == "user" and user["parent_message_id"] == self.parent,
                "Follow-up detached from active leaf")
        metadata = user["request_metadata"] or {}
        require(user["content"] == prompt and all(metadata.get(k) == options.get(k)
                for k in ("shortcut_id", "attachment")), "Saved user request mismatch")
        if self.trace.attachment:
            sources = answer["response_metadata"]["sources"]
            require(any(self.trace.attachment.items() <= source.items() for source in sources),
                    "Missing saved attachment source")
        self.trace.history.extend([
            {"role": "user", "content": self.trace.prompt},
            {"role": "assistant", "content": answer["content"]},
        ])
        self.parent = answer["id"]
        self.outcome.streamed = bool(streamed.strip()) and streamed.strip() == answer["content"].strip()
        self.outcome.answers.append(answer["content"])

    def execute(self, case):
        first, *follow_ups = case["prompts"]
        self.ask(first, **{k: case[k] for k in ("attachment", "shortcut_id") if k in case})
        for prompt in follow_ups:
            self.ask(prompt)
