"""Tests for the workflow library: the client's four calls, and the rules
around a pull.

The client tests drive a real in-process HTTP server and inspect what arrived
on the wire, for the same reason `test_client.py` does: mocking `urllib` proves
the code called what the test told it to call, while capturing the request
proves the contract the DAM has to answer.

The rule tests need no server at all — they are about what a name from the
platform may and may not do to this machine's filesystem.
"""

import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))


class CaptureHandler(BaseHTTPRequestHandler):
    """Record every request and answer a canned JSON response."""

    response_status = 200
    response_body = {"items": []}
    requests = []

    def _record_and_respond(self, method, body):
        CaptureHandler.requests.append(
            {
                "method": method,
                "path": self.path,
                "headers": {key.lower(): value for key, value in self.headers.items()},
                "body": body,
            }
        )
        payload = json.dumps(CaptureHandler.response_body).encode("utf-8")
        self.send_response(CaptureHandler.response_status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):  # noqa: N802 - http.server's naming
        self._record_and_respond("GET", b"")

    def do_POST(self):  # noqa: N802 - http.server's naming
        length = int(self.headers.get("Content-Length", "0"))
        self._record_and_respond("POST", self.rfile.read(length))

    def do_PUT(self):  # noqa: N802 - http.server's naming
        length = int(self.headers.get("Content-Length", "0"))
        self._record_and_respond("PUT", self.rfile.read(length))

    def log_message(self, format, *args):  # noqa: A002 - http.server's signature
        """Silence the default access log; the test output is the report."""


class WorkflowClientContractTest(unittest.TestCase):
    """What the DAM receives when a node works with the workflow library."""

    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), CaptureHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        CaptureHandler.requests.clear()
        CaptureHandler.response_status = 200
        CaptureHandler.response_body = {"items": []}

    def client(self):
        from dam_node.client import DamClient

        return DamClient(self.base_url, "dam_test_key")

    def test_listing_my_own_workflows_asks_the_library_route(self):
        client = self.client()
        client.list_workflows(scope="mine", keyword="人物")

        request = CaptureHandler.requests[0]
        self.assertEqual(request["method"], "GET")
        self.assertTrue(
            request["path"].startswith("/api/v1/workflows?"),
            f"expected the library route, got {request['path']!r}",
        )
        self.assertIn("page=1", request["path"])
        self.assertIn("page_size=50", request["path"])
        self.assertIn("q=%E4%BA%BA%E7%89%A9", request["path"])
        self.assertEqual(request["headers"].get("x-api-key"), "dam_test_key")

    def test_listing_the_plaza_asks_the_plaza_route(self):
        self.client().list_workflows(scope="plaza")
        self.assertTrue(
            CaptureHandler.requests[0]["path"].startswith("/api/v1/workflows/plaza?"),
            "the plaza is its own route, not a filter on the library",
        )

    def test_an_empty_keyword_is_not_sent_at_all(self):
        """An empty `q` would be read as "search for nothing", not "list all"."""
        self.client().list_workflows(scope="mine", keyword="")
        self.assertNotIn("q=", CaptureHandler.requests[0]["path"])

    def test_publishing_puts_the_flag_to_the_workflow(self):
        CaptureHandler.response_body = {"id": "wf-1", "name": "人物"}
        payload = self.client().set_workflow_public("wf-1", True)

        request = CaptureHandler.requests[0]
        self.assertEqual(request["method"], "PUT")
        self.assertEqual(request["path"], "/api/v1/workflows/wf-1/public")
        self.assertEqual(json.loads(request["body"].decode("utf-8")), {"is_public": True})
        self.assertEqual(payload["name"], "人物")

    def test_taking_a_workflow_back_down_sends_false(self):
        self.client().set_workflow_public("wf-1", False)
        sent = json.loads(CaptureHandler.requests[0]["body"].decode("utf-8"))
        self.assertIs(sent["is_public"], False)

    def test_forking_posts_to_the_fork_route(self):
        CaptureHandler.response_body = {"id": "wf-copy", "name": "人物（副本）"}
        payload = self.client().fork_workflow("wf-1")

        request = CaptureHandler.requests[0]
        self.assertEqual(request["method"], "POST")
        self.assertEqual(request["path"], "/api/v1/workflows/wf-1/fork")
        self.assertEqual(payload["id"], "wf-copy")

    def test_an_id_that_would_escape_the_path_is_escaped(self):
        """A workflow id is not trusted to be a path segment."""
        self.client().fork_workflow("a/b?c")
        self.assertEqual(CaptureHandler.requests[0]["path"], "/api/v1/workflows/a%2Fb%3Fc/fork")

    def test_downloading_follows_the_address_the_platform_names(self):
        CaptureHandler.response_body = {"url": f"{self.base_url}/storage/workflows/wf-1.json"}
        text = self.client().download_workflow_json("wf-1")

        self.assertEqual(len(CaptureHandler.requests), 2, "one for the address, one for the file")
        self.assertEqual(CaptureHandler.requests[0]["path"], "/api/v1/workflows/wf-1/file")
        self.assertEqual(CaptureHandler.requests[1]["path"], "/storage/workflows/wf-1.json")
        # The key is this installation's credential, so it travels to the
        # address the platform named on this same origin.
        self.assertEqual(CaptureHandler.requests[1]["headers"].get("x-api-key"), "dam_test_key")
        self.assertEqual(
            json.loads(text),
            CaptureHandler.response_body,
            "the node read the document the server served at that address",
        )

    def test_a_relative_address_is_resolved_against_the_platform(self):
        CaptureHandler.response_body = {"url": "/storage/workflows/wf-2.json"}
        self.client().download_workflow_json("wf-2")
        self.assertEqual(CaptureHandler.requests[1]["path"], "/storage/workflows/wf-2.json")

    def test_an_address_on_another_origin_never_sees_the_key(self):
        """A signed URL on somebody else's storage must not receive our credential."""
        from dam_node.client import DamClient

        other = HTTPServer(("127.0.0.1", 0), CaptureHandler)
        other_port = other.server_address[1]
        thread = threading.Thread(target=other.serve_forever, daemon=True)
        thread.start()
        try:
            CaptureHandler.response_body = {"url": f"http://127.0.0.1:{other_port}/signed.json"}
            DamClient(self.base_url, "dam_test_key").download_workflow_json("wf-3")
            self.assertEqual(
                CaptureHandler.requests[1]["headers"].get("x-api-key"),
                None,
                "the key must not travel to another origin",
            )
        finally:
            other.shutdown()
            other.server_close()

    def test_a_refused_publish_reports_what_the_platform_said(self):
        from dam_node.client import DamError

        CaptureHandler.response_status = 403
        CaptureHandler.response_body = {"detail": "这不是你的工作流"}
        with self.assertRaises(DamError) as caught:
            self.client().set_workflow_public("wf-9", True)
        self.assertEqual(caught.exception.status, 403)
        self.assertIn("这不是你的工作流", str(caught.exception))


class WorkflowRuleTest(unittest.TestCase):
    """What a name from the platform may do to this machine."""

    def test_a_name_cannot_climb_out_of_the_directory(self):
        from dam_node.workflows import safe_filename

        for hostile in ("../../.ssh/authorized_keys", "..", "../..", "a/../../b"):
            name = safe_filename(hostile)
            self.assertNotIn("/", name, f"{hostile!r} must not keep a separator")
            self.assertNotIn("\\", name, f"{hostile!r} must not keep a separator")
            self.assertFalse(name.startswith("."), f"{hostile!r} must not start with a dot")

    def test_a_windows_device_name_becomes_a_writable_one(self):
        from dam_node.workflows import safe_filename

        self.assertEqual(safe_filename("CON"), "dam-CON.json")

    def test_an_ordinary_name_keeps_its_characters(self):
        from dam_node.workflows import safe_filename

        self.assertEqual(safe_filename("人物 2026"), "dam-人物-2026.json")
        # A name that already ends in `.json` is not given a second one.
        self.assertEqual(safe_filename("portrait.json"), "dam-portrait.json")

    def test_an_empty_name_still_gives_a_file(self):
        from dam_node.workflows import safe_filename

        self.assertEqual(safe_filename(""), "dam-workflow.json")
        self.assertEqual(safe_filename(None), "dam-workflow.json")

    def test_a_hostile_name_lands_inside_the_directory(self):
        """The name is sanitized first, so it can never choose the path."""
        from dam_node.workflows import write_workflow_file

        with tempfile.TemporaryDirectory() as directory:
            path = write_workflow_file(directory, "../../escaped", "{}")
            self.assertEqual(os.path.dirname(path), os.path.abspath(directory))
            self.assertNotIn("..", os.path.basename(path))

    def test_a_normal_write_lands_inside_the_directory(self):
        from dam_node.workflows import write_workflow_file

        with tempfile.TemporaryDirectory() as directory:
            path = write_workflow_file(directory, "人物", '{"1": {}}')
            self.assertEqual(os.path.dirname(path), os.path.abspath(directory))
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(handle.read(), '{"1": {}}')

    def test_picking_by_id_wins_over_the_position(self):
        from dam_node.workflows import pick_workflow

        items = [{"id": "a"}, {"id": "b"}, {"id": "c"}]
        entry, problem = pick_workflow(items, workflow_id="c", index=0)
        self.assertIsNone(problem)
        self.assertEqual(entry["id"], "c")

    def test_picking_by_position_takes_that_one(self):
        from dam_node.workflows import pick_workflow

        entry, problem = pick_workflow([{"id": "a"}, {"id": "b"}], index=1)
        self.assertIsNone(problem)
        self.assertEqual(entry["id"], "b")

    def test_a_position_past_the_end_says_so(self):
        from dam_node.workflows import pick_workflow

        entry, problem = pick_workflow([{"id": "a"}], index=5)
        self.assertIsNone(entry)
        self.assertIn("5", problem)
        self.assertIn("1", problem)

    def test_an_id_that_is_not_listed_says_so(self):
        from dam_node.workflows import pick_workflow

        entry, problem = pick_workflow([{"id": "a"}], workflow_id="zz")
        self.assertIsNone(entry)
        self.assertIn("zz", problem)

    def test_an_empty_list_is_a_sentence_not_a_crash(self):
        from dam_node.workflows import pick_workflow

        for empty in ([], None, "not a list"):
            entry, problem = pick_workflow(empty)
            self.assertIsNone(entry)
            self.assertIn("没有匹配", problem)

    def test_the_summary_names_each_match_and_its_model(self):
        from dam_node.workflows import summarise

        text = summarise([{"name": "人物", "model_name": "sdxl"}, {"job_id": "j-2"}])
        self.assertIn("[0] 人物 · sdxl", text)
        self.assertIn("[1] j-2", text)

    def test_a_long_list_is_summarised_not_dumped(self):
        from dam_node.workflows import summarise

        text = summarise([{"name": f"w{i}"} for i in range(30)], limit=5)
        self.assertEqual(len(text.splitlines()), 6, "five lines plus the 'and N more' line")
        self.assertIn("另有 25 条", text)


if __name__ == "__main__":
    unittest.main()
