"""Correlate bounded desktop excerpts without exposing paths or accepting renderer content."""

from concurrent.futures import Future
from threading import Lock
from uuid import uuid4


class DocumentBridge:
    def __init__(self, instance_id, send, retire=None):
        self.retire = retire
        self.instance_id = instance_id
        self.send = send
        self.lock = Lock()
        self.pending: dict[str, Future] = {}

    def receive(self, payload, request_id):
        if payload["instance_id"] != self.instance_id:
            return
        with self.lock:
            waiting = self.pending.pop(request_id, None)
        if waiting is not None:
            waiting.set_result(payload["text"])

    def read(self, project_id, reference_id, source, query):
        request_id = str(uuid4())
        waiting = Future()
        with self.lock:
            if len(self.pending) >= 8:
                return None
            self.pending[request_id] = waiting
        try:
            if self.send(dict(instance_id=self.instance_id, project_id=project_id, reference_id=reference_id,
                              source=source.model_dump(), query=query), request_id):
                return waiting.result(timeout=2)
        except TimeoutError:
            return None
        finally:
            with self.lock:
                self.pending.pop(request_id, None)
        return None
