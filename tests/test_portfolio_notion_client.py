"""Exercise the Notion transport through HTTPX's offline adapter."""

import asyncio
import json
import unittest
from unittest.mock import patch

import httpx

from core.portfolio import notion_client as notion

_PARENT = "a" * 32
_CHILD = "b" * 32
_PAGE = {
    "object": "page", "id": "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA",
    "properties": {"Name": {"type": "title", "title": [{"plain_text": "Project"}]}},
}


def _block(identifier, parent, kind, **content):
    return {
        "object": "block", "id": identifier, "type": kind, kind: content,
        "parent": {"type": "page_id", "page_id": parent},
        "last_edited_time": "2026-10-01T10:00:00.000Z",
    }


def _children(*blocks, more=False):
    return {"object": "list", "results": list(blocks), "has_more": more}


def _paragraph(text):
    return _block("c" * 32, _CHILD, "paragraph", rich_text=[
        {"plain_text": text, "href": "https://private.invalid"},
    ])


_NOTE = _block(_CHILD, _PARENT, "child_page", title="Note")


class NotionUrlTests(unittest.TestCase):
    def test_page_links_use_only_the_path_identity(self):
        for link in (
            f"https://www.notion.so/team/Project-name-{_PARENT.upper()}?v={_CHILD}#{_CHILD}",
            f"https://notion.so/{_PAGE['id']}/",
            f"https://project.notion.site/{_PARENT}",
        ):
            self.assertEqual(notion.normalize_page_id(link), _PARENT)

    def test_rejects_ambiguous_or_untrusted_links(self):
        for prefix in (
            "", "http://notion.so/", "https://notion.so.evil/", "https://evil@notion.so/",
            "https://notion.so:443/", "https://notion.so/?p=", "https://notion.so/xx",
            "https://notion.so/\n", "https://notion.so/\\", "https://evilnotion.site/",
        ):
            with self.subTest(prefix=prefix), self.assertRaises(ValueError):
                notion.normalize_page_id(prefix + _PARENT)


class NotionClientTests(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.responses = []
        self.client = notion.NotionClient("fixture-token")
        self.enterContext(patch.object(notion, "_limited_until", 0))
        self.enterContext(patch.object(notion, "_next_request", 0))
        self.clock = self.enterContext(patch.object(notion, "time"))
        self.clock.monotonic.return_value = 100.0
        self.enterContext(patch.object(asyncio, "sleep", side_effect=self.advance))
        self.enterContext(patch.object(httpx.AsyncHTTPTransport, "handle_async_request", self.respond))

    def advance(self, seconds):
        self.clock.monotonic.return_value += seconds

    async def respond(self, request):
        self.requests.append(request)
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        if isinstance(response, httpx.Response):
            return response
        return httpx.Response(200, json=response)

    def read(self, *responses):
        self.responses.extend(responses)
        return self.client.read(_PARENT)

    def test_memory_verifies_search_hits_and_rechecks_a_moved_page_after_read(self):
        child = dict(_PAGE, id=_CHILD, parent={"type": "page_id", "page_id": _PARENT})
        outside = dict(_PAGE, id="e" * 32, parent={"type": "workspace", "workspace": True})
        moved = dict(child, parent=outside["parent"])
        self.responses.extend([_children(outside, child), outside, child, _PAGE])
        hits = self.client.memory(_PARENT, query="Project")
        self.assertEqual([row["item_id"] for row in hits], [_CHILD])
        self.assertEqual(self.requests[0].method, "POST")
        self.responses.extend([child, _PAGE, moved])
        self.assertTrue(self.client.verify_titles(_PARENT, hits))
        self.assertFalse(self.client.verify_titles(_PARENT, hits))
        self.responses.extend([child, _PAGE, _children(_paragraph("Private")), moved])
        self.assertEqual(self.client.memory(_PARENT, page_id=_CHILD), [])
        self.responses.extend([child, _PAGE, _children(_paragraph("Allowed")), child, _PAGE])
        self.assertEqual(self.client.memory(_PARENT, page_id=_CHILD)[0]["text"], "Allowed")
        self.responses.extend([outside])
        self.assertEqual(self.client.memory(_PARENT, page_id=outside["id"]), [])
        self.assertFalse(self.responses)

    def test_library_reads_only_the_attached_page_and_marks_omissions(self):
        heading = _block("d" * 32, _PARENT, "heading_2", rich_text=[{"plain_text": "Topic"}])
        heading["has_children"] = False
        for blocks, excerpt in [([heading], False), ([heading, _NOTE], True),
                                ([dict(heading, has_children=True)], True)]:
            self.responses.extend([_PAGE, _children(*blocks)])
            preview = self.client.read(_PARENT, text_only=True)
            self.assertEqual(preview, notion.PageText("Project", (("heading_2", "Topic"),), excerpt))
        self.assertEqual(len(self.requests), 6)
        heading["heading_2"]["rich_text"][0]["plain_text"] = "a" * 32001
        self.responses.extend([_PAGE, _children(heading)])
        preview = self.client.read(_PARENT, text_only=True)
        self.assertTrue(preview.excerpt)
        self.assertEqual(len(preview.blocks[0][1]), 32000)

    def test_only_direct_child_pages_and_plain_text(self):
        link = _block("d" * 32, _PARENT, "link_to_page", page_id="e" * 32)
        media = _block("e" * 32, _CHILD, "image", external={"url": "https://private.invalid"})
        nested = _block("f" * 32, _CHILD, "child_page", title="Nested")
        page = self.read(_PAGE, _children(link, _NOTE), _children(_paragraph("Hello"), media, nested))
        self.assertEqual((page.id, page.title, page.truncated), (_PARENT, "Project", False))
        note, = page.notes
        self.assertEqual((note.id, note.title, note.preview), (_CHILD, "Note", "Hello"))
        self.assertEqual([str(r.url) for r in self.requests], [
            f"https://api.notion.com/v1/pages/{_PARENT}",
            f"https://api.notion.com/v1/blocks/{_PARENT}/children?page_size=100",
            f"https://api.notion.com/v1/blocks/{_CHILD}/children?page_size=100",
        ])
        for request in self.requests:
            self.assertEqual(request.method, "GET")
            self.assertEqual(request.headers["Authorization"], "Bearer fixture-token")
            self.assertIn("Notion-Version", request.headers)

    def test_dismissal_version_includes_content_after_preview(self):
        def read_note(suffix):
            page = self.read(_PAGE, _children(_NOTE), _children(_paragraph("x" * 600 + suffix)))
            self.assertTrue(page.truncated)
            return page.notes[0]
        first = read_note("a")
        self.assertEqual(first, read_note("a"))
        changed = read_note("b")
        self.assertEqual(first.preview, "x" * 500)
        self.assertEqual(first.preview, changed.preview)
        self.assertNotEqual(first.version, changed.version)

    def test_read_budget_and_pagination(self):
        children = [_block(str(i) * 32, _PARENT, "child_page", title="Child") for i in range(6)]
        children[-1]["last_edited_time"] = "2026-11-01T10:00:00.000Z"
        page = self.read(_PAGE, _children(*children), *[_children()] * 5)
        self.assertEqual(page.notes[0].id, children[-1]["id"])
        self.assertTrue(page.truncated)
        self.assertEqual(len(page.notes), 5)
        self.assertEqual(len(self.requests), 7)
        self.assertTrue(self.read(_PAGE, _children(more=True)).truncated)
        self.assertTrue(self.read(_PAGE, _children(_NOTE), _children(more=True)).truncated)

    def test_timestamp_alone_does_not_resurface_dismissed_text(self):
        later = _NOTE | {"last_edited_time": "2026-12-01T10:00:00.000Z"}
        def version(child):
            return self.read(_PAGE, _children(child), _children(_paragraph("Same note"))).notes[0].version
        self.assertEqual(version(_NOTE), version(later))

    def test_invalid_identity_or_shape_fails_closed(self):
        for responses in (
            [_PAGE | {"id": _CHILD}],
            [_PAGE, _children(_NOTE | {"id": "../bad"})],
            [_PAGE, _children(_NOTE, _NOTE)],
            [_PAGE, _children(_block(_CHILD, "d" * 32, "child_page", title="Other"))],
            [_PAGE, _children(_NOTE), _children(_block("c" * 32, _PARENT, "paragraph"))],
            [_PAGE, _children(more="false")],
            [_PAGE, _children(_NOTE), _children(_paragraph(None))],
            [httpx.Response(200, content=b"private")],
            [httpx.Response(200, content=b" " * (2**21) + json.dumps(_PAGE).encode())],
        ):
            with self.subTest(responses=len(responses)), self.assertRaises(notion.NotionError) as error:
                self.read(*responses)
            self.assertEqual(error.exception.status, "error")
        with self.assertRaises(notion.NotionError):
            self.client.read("../bad")

    def test_status_and_error_privacy(self):
        for response, status in (
            (httpx.Response(302, headers={"Location": "https://private.invalid"}), "error"),
            (httpx.Response(401), "denied"), (httpx.Response(403), "denied"),
            (httpx.Response(404), "denied"), (httpx.Response(503, text="private"), "error"),
            (httpx.ConnectError("private fixture-token"), "offline"),
        ):
            with self.subTest(response=response), self.assertRaises(notion.NotionError) as error:
                self.read(response)
            self.assertEqual(error.exception.status, status)
            self.assertIsNone(error.exception.__context__)
            self.assertNotIn("private", repr(error.exception))

    def test_retry_after_survives_client_recreation(self):
        self.responses.append(httpx.Response(429, headers={"Retry-After": "120"}))
        for _ in range(2):
            with self.assertRaises(notion.NotionError) as error:
                notion.NotionClient("fixture-token").read(_PARENT)
            self.assertEqual(error.exception.status, "limited")
        self.assertEqual(len(self.requests), 1)
        self.advance(120)
        self.read(_PAGE, _children())
        self.assertEqual(len(self.requests), 3)

    def test_request_pacing_spans_reads(self):
        self.read(_PAGE, _children())
        self.responses.extend([_PAGE, _children()])
        notion.NotionClient("fixture-token").read(_PARENT)
        self.assertGreaterEqual(self.clock.monotonic(), 101)

    def test_deadline_cancels_stalled_read(self):
        async def stalled(transport, request):
            await asyncio.Event().wait()
        with patch.object(notion, "_READ_SECONDS", 0), patch.object(
            httpx.AsyncHTTPTransport, "handle_async_request", stalled,
        ), self.assertRaises(notion.NotionError) as error:
            self.client.read(_PARENT)
        self.assertEqual(error.exception.status, "offline")
