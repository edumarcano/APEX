"""Read bounded Notion page text or previews of a mapped page's direct children."""

import asyncio
import hashlib
import json
import re
import threading
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlsplit

import httpx

_ID = re.compile(r"[0-9a-fA-F]{32}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
_HOST = re.compile(r"(?:www\.)?notion\.so|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?notion\.site")
_TEXT_BLOCKS = {
    "paragraph", "heading_1", "heading_2", "heading_3", "bulleted_list_item",
    "numbered_list_item", "to_do", "toggle", "quote", "callout", "code",
}
_MAX_NOTES = 5
_MAX_PREVIEW = 500
_MAX_BYTES = 2 * 1024 * 1024
_READ_SECONDS = 24
# Share pacing across concurrent Portfolio reads, including fresh client instances.
_rate_lock = threading.Lock()
_next_request = 0.0
_limited_until = 0.0


@dataclass(frozen=True, slots=True)
class NotionNote:
    id: str
    title: str
    preview: str
    version: str


@dataclass(frozen=True, slots=True)
class NotionPage:
    id: str
    title: str
    notes: tuple[NotionNote, ...]
    truncated: bool


class NotionError(Exception):
    def __init__(self, status: Literal["offline", "denied", "limited", "error"]):
        self.status = status
        super().__init__(status)


def _id(value: str) -> str:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError("Invalid Notion page ID")
    return value.replace("-", "").lower()


def normalize_page_id(page_url: str) -> str:
    """Accept shared page links. Only the final path ID reaches the API."""
    if isinstance(page_url, str) and not re.search(r"[\s\x00-\x1f\x7f\\]", page_url):
        try:
            url = urlsplit(page_url)
            if url.scheme == "https" and _HOST.fullmatch(url.netloc.lower()):
                slug = url.path.removesuffix("/").rsplit("/", 1)[-1]
                match = re.fullmatch(rf"(?:.+-)?({_ID.pattern})", slug)
                if match:
                    return _id(match[1])
        except ValueError:
            pass
    raise ValueError("Invalid Notion page URL")


async def _pace() -> None:
    global _next_request
    while True:
        with _rate_lock:
            now = time.monotonic()
            if now < _limited_until:
                raise NotionError("limited")
            wait = _next_request - now
            if wait <= 0:
                _next_request = now + 0.35
                return
        await asyncio.sleep(wait)


def _rate_limited(retry_after: str) -> None:
    global _limited_until
    seconds = int(retry_after) if re.fullmatch(r"[0-9]{1,9}", retry_after) else 60
    with _rate_lock:
        _limited_until = max(_limited_until, time.monotonic() + max(1, seconds))


async def _get(client: httpx.AsyncClient, path: str) -> dict:
    await _pace()
    async with client.stream("GET", path) as response:
        if response.status_code == 429:
            _rate_limited(response.headers.get("Retry-After", ""))
            raise NotionError("limited")
        if response.status_code in (401, 403, 404):
            raise NotionError("denied")
        if response.status_code != 200:
            raise NotionError("error")
        body = bytearray()
        async for chunk in response.aiter_bytes():
            if len(body) + len(chunk) > _MAX_BYTES:
                raise NotionError("error")
            body.extend(chunk)
        data = json.loads(body)
        if not isinstance(data, dict):
            raise NotionError("error")
        return data


def _text(value: str) -> str:
    if not isinstance(value, str) or "\x00" in value:
        raise NotionError("error")
    value.encode("utf-8")
    return value


def _plain(runs: list) -> str:
    if not isinstance(runs, list):
        raise NotionError("error")
    return "".join(_text(run["plain_text"]) for run in runs)


async def _children(client: httpx.AsyncClient, page_id: str) -> tuple[list, bool]:
    data = await _get(client, f"blocks/{page_id}/children?page_size=100")
    blocks, more = data["results"], data["has_more"]
    if data["object"] != "list" or not isinstance(blocks, list) or len(blocks) > 100 or type(more) is not bool:
        raise NotionError("error")
    seen = {page_id}
    visible = []
    for block in blocks:
        parent = block["parent"]
        block_id = _id(block["id"])
        if (block["object"] != "block" or block_id in seen or parent["type"] != "page_id"
                or _id(parent["page_id"]) != page_id or not isinstance(block["type"], str)):
            raise NotionError("error")
        seen.add(block_id)
        if not block.get("archived") and not block.get("in_trash"):
            visible.append(block)
    return visible, more


def _block_text(blocks: list) -> str:
    return "\n".join(
        _plain(block[kind]["rich_text"]) for block in blocks if (kind := block["type"]) in _TEXT_BLOCKS
    ).strip()


async def _note(client: httpx.AsyncClient, child: dict) -> tuple[NotionNote, bool]:
    note_id = _id(child["id"])
    title = _text(child["child_page"]["title"])
    blocks, more = await _children(client, note_id)
    text = _block_text(blocks)
    # Include edits beyond the visible excerpt, excluding expiring URLs and media.
    content = json.dumps([title, text])
    version = hashlib.sha256(content.encode()).hexdigest()
    return NotionNote(note_id, title, text[:_MAX_PREVIEW], version), more or len(text) > _MAX_PREVIEW


async def _snapshot(client: httpx.AsyncClient, page_id: str, title: str, blocks: list, truncated: bool) -> NotionPage:
    notes = []
    children = [block for block in blocks if block["type"] == "child_page"]
    # Notion returns blocks in page order. New notes may be appended at the bottom.
    children.sort(key=lambda block: _text(block["last_edited_time"]), reverse=True)
    truncated |= len(children) > _MAX_NOTES
    for block in children[:_MAX_NOTES]:
        note, clipped = await _note(client, block)
        notes.append(note)
        truncated |= clipped
    return NotionPage(page_id, title, tuple(notes), truncated)


async def _page_text(client: httpx.AsyncClient, page_id: str, title: str, blocks: list, truncated: bool) -> tuple[str, bool]:
    return _block_text(blocks) or title, truncated


type _Extract[T] = Callable[[httpx.AsyncClient, str, str, list, bool], Awaitable[T]]


class NotionClient:
    def __init__(self, token: str):
        self._token = token

    def read(self, page_id: str) -> NotionPage:
        return self._run(page_id, _snapshot)

    def read_text(self, page_id: str) -> tuple[str, bool]:
        return self._run(page_id, _page_text)

    def _run[T](self, page_id: str, extract: _Extract[T]) -> T:
        """Call from a synchronous worker. One deadline covers all requests and pacing."""
        if not isinstance(self._token, str) or not re.fullmatch(r"[!-~]+", self._token):
            raise NotionError("denied")
        try:
            return asyncio.run(self._read(_id(page_id), extract))
        except (httpx.TransportError, OSError, TimeoutError):
            status = "offline"
        except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
            status = "error"
        # Discard upstream exceptions, which can contain private headers or content.
        raise NotionError(status)

    async def _read[T](self, page_id: str, extract: _Extract[T]) -> T:
        async with asyncio.timeout(_READ_SECONDS), httpx.AsyncClient(
            base_url="https://api.notion.com/v1/",
            headers={"Authorization": f"Bearer {self._token}", "Notion-Version": "2025-09-03"},
            follow_redirects=False, trust_env=False, timeout=5,
        ) as client:
            page = await _get(client, f"pages/{page_id}")
            if page["object"] != "page" or _id(page["id"]) != page_id:
                raise NotionError("error")
            if page.get("archived") or page.get("in_trash"):
                raise NotionError("denied")
            titles = [prop for prop in page["properties"].values() if prop["type"] == "title"]
            if len(titles) != 1:
                raise NotionError("error")
            title = _plain(titles[0]["title"])
            blocks, truncated = await _children(client, page_id)
            return await extract(client, page_id, title, blocks, truncated)
