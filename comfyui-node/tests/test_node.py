"""Tests for the ComfyUI nodes.

Three things are worth testing here: the node's declared interface (what
ComfyUI shows the user, and what a workflow can connect), the tensor→PNG
conversion — the one piece of real logic in the package, and the one the plan
calls out as the failure mode most likely to ship broken — and the way the
two nodes are meant to be wired to each other.
"""

import json
import os
import struct
import sys
import unittest
import zlib

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


class FakeTensor:
    """A stand-in for a ComfyUI `IMAGE` tensor.

    ComfyUI hands nodes a `[B, H, W, C]` float tensor. The converter is written
    against `.shape` and `.tolist()` — the smallest surface that covers both a
    real torch tensor and this fake — so the test can run without torch.
    """

    def __init__(self, rows):
        self._rows = rows
        batch = len(rows)
        height = len(rows[0])
        width = len(rows[0][0])
        channels = len(rows[0][0][0])
        self.shape = (batch, height, width, channels)

    def tolist(self):
        return self._rows


def make_gradient(height, width):
    """A `[1, H, W, 3]` image: red rises along x, green along y, blue constant."""
    batch = []
    image = []
    for y in range(height):
        row = []
        for x in range(width):
            row.append(
                [
                    x / max(width - 1, 1),
                    y / max(height - 1, 1),
                    0.5,
                ]
            )
        image.append(row)
    batch.append(image)
    return FakeTensor(batch)


class EncodePngTest(unittest.TestCase):
    """The converter's output has to be a PNG a browser will open."""

    def test_the_signature_and_the_chunks_are_well_formed(self):
        from dam_node.node import encode_png

        width, height = 2, 2
        rgba_rows = bytes(
            [
                255, 0, 0, 255,
                0, 255, 0, 255,
                0, 0, 255, 255,
                255, 255, 0, 255,
            ]
        )
        png = encode_png(rgba_rows, width, height)

        self.assertTrue(png.startswith(PNG_MAGIC), "a PNG must start with its signature")

        # Walk the chunks: length, type, payload, CRC. A corrupt chunk table
        # is what a hand-written encoder gets wrong first.
        offset = len(PNG_MAGIC)
        seen = []
        while offset < len(png):
            (length,) = struct.unpack(">I", png[offset : offset + 4])
            chunk_type = png[offset + 4 : offset + 8]
            payload = png[offset + 8 : offset + 8 + length]
            (crc,) = struct.unpack(">I", png[offset + 8 + length : offset + 12 + length])
            expected = zlib.crc32(chunk_type + payload) & 0xFFFFFFFF
            self.assertEqual(crc, expected, f"CRC mismatch in {chunk_type!r}")
            seen.append(chunk_type)
            offset += 12 + length

        self.assertEqual(seen[0], b"IHDR", "IHDR must come first")
        self.assertIn(b"IDAT", seen, "the image data must be there")
        self.assertEqual(seen[-1], b"IEND", "IEND must come last")

        header = png[16:29]
        parsed_width, parsed_height, bit_depth, colour_type = struct.unpack(">IIBB", header[:10])
        self.assertEqual((parsed_width, parsed_height), (width, height))
        self.assertEqual(bit_depth, 8, "8 bits per channel")
        self.assertEqual(colour_type, 6, "colour type 6 is RGBA")


class TensorConversionTest(unittest.TestCase):
    """A ComfyUI `IMAGE` tensor becomes PNG bytes — never a tensor."""

    def test_tensor_to_bytes_returns_a_png(self):
        from dam_node.node import tensor_to_bytes

        png = tensor_to_bytes(make_gradient(4, 3))
        self.assertEqual(png[:8], PNG_MAGIC, "the result must be a PNG, not a tensor")
        # IHDR carries the dimensions; a 4x3 image must say 4x3 (width x height).
        width, height = struct.unpack(">II", png[16:24])
        self.assertEqual((width, height), (3, 4))

    def test_tensor_to_bytes_accepts_a_single_image_and_a_batch(self):
        from dam_node.node import tensor_to_bytes

        single = FakeTensor([[[[1.0, 1.0, 1.0, 1.0]]]])
        self.assertEqual(tensor_to_bytes(single)[:8], PNG_MAGIC)

        batch = FakeTensor(
            [
                [[[1.0, 0.0, 0.0, 1.0]]],
                [[[0.0, 1.0, 0.0, 1.0]]],
            ]
        )
        # A batch publishes its first frame; a node returns one asset.
        self.assertEqual(tensor_to_bytes(batch)[:8], PNG_MAGIC)

    def test_tensor_to_bytes_prepares_a_greyscale_tensor(self):
        from dam_node.node import tensor_to_bytes

        # A `[1, H, W]` (no channel axis) is a mask or a greyscale image.
        grey = FakeTensor([[[[0.5], [0.25]]]])
        self.assertEqual(tensor_to_bytes(grey)[:8], PNG_MAGIC)


class NodeContractTest(unittest.TestCase):
    """What ComfyUI reads from the class: the interface and the wiring."""

    def test_the_access_node_declares_its_outputs(self):
        """The access node hands out the address and the token — those two
        are what the push node is wired to."""
        from dam_node.node import DAMNodeAccess

        self.assertEqual(DAMNodeAccess.RETURN_TYPES, ("STRING", "STRING", "STRING", "STRING"))
        self.assertEqual(
            DAMNodeAccess.RETURN_NAMES,
            ("platform_url", "token", "node_id", "status"),
        )
        self.assertEqual(DAMNodeAccess.CATEGORY, "DAM")
        self.assertFalse(DAMNodeAccess.OUTPUT_NODE, "connecting is a side effect, not an output")

    def test_the_access_node_offers_the_address_and_the_token(self):
        from dam_node.node import DAMNodeAccess

        optional = DAMNodeAccess.INPUT_TYPES()["optional"]
        for name in ("platform_url", "token", "node_name"):
            self.assertIn(name, optional, f"{name} must be offered")

    def test_the_push_node_declares_its_inputs_and_outputs(self):
        from dam_node.node import DAMPush

        inputs = DAMPush.INPUT_TYPES()
        self.assertIn("image", inputs["required"], "the image is the one required input")
        optional = inputs["optional"]
        for name in ("platform_url", "token", "workflow_json", "title", "tags"):
            self.assertIn(name, optional, f"{name} must be offered")
        self.assertEqual(DAMPush.RETURN_TYPES, ("STRING", "STRING"))
        self.assertEqual(DAMPush.RETURN_NAMES, ("asset_id", "status"))
        self.assertEqual(DAMPush.CATEGORY, "DAM")

    def test_the_two_nodes_can_be_wired_to_each_other(self):
        """The whole design is that the second node takes the first one's
        address and token. If the names drift apart, the wire cannot be
        made."""
        from dam_node.node import DAMNodeAccess, DAMPush

        access_outputs = set(DAMNodeAccess.RETURN_NAMES)
        push_inputs = set(DAMPush.INPUT_TYPES()["optional"])
        for name in ("platform_url", "token"):
            self.assertIn(name, access_outputs, f"{name} must come out of the access node")
            self.assertIn(name, push_inputs, f"{name} must go into the push node")

    def test_the_node_mappings_are_complete(self):
        from dam_node.node import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

        self.assertEqual(
            set(NODE_CLASS_MAPPINGS),
            {"DAMNodeAccess", "DAMPush", "DAMWorkflowPull", "DAMWorkflowPublish"},
        )
        for name in NODE_CLASS_MAPPINGS:
            self.assertIn(name, NODE_DISPLAY_NAME_MAPPINGS)

    def test_the_workflow_nodes_take_the_access_node_outputs(self):
        """The wire is the same for every node that talks to the platform."""
        from dam_node.node import (
            DAMNodeAccess,
            DAMWorkflowPublish,
            DAMWorkflowPull,
        )

        access_outputs = set(DAMNodeAccess.RETURN_NAMES)
        for node in (DAMWorkflowPull, DAMWorkflowPublish):
            inputs = set(node.INPUT_TYPES().get("optional", {}))
            for name in ("platform_url", "token"):
                self.assertIn(name, access_outputs, f"{name} must come out of the access node")
                self.assertIn(name, inputs, f"{name} must go into {node.__name__}")

    def test_the_old_nodes_are_gone(self):
        """They are replaced, not kept around: two ways to reach the same
        door is two ways to be wrong about which one is the truth."""
        from dam_node.node import NODE_CLASS_MAPPINGS

        for gone in ("DAMUpload", "DAMRegisterJob", "DAMLookupJob"):
            self.assertNotIn(gone, NODE_CLASS_MAPPINGS, f"{gone} was removed")


class MissingInputTest(unittest.TestCase):
    """A node with nothing to work with says so in words.

    The node runs inside somebody's render farm. A stack trace in the ComfyUI
    console tells an operator far less than a sentence on the node does.
    """

    def setUp(self):
        import tempfile

        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        for key in ("DAM_API_URL", "DAM_API_KEY", "DAM_STATE", "DAM_CONFIG"):
            os.environ.pop(key, None)
        # The state file is pointed at an empty temporary file, so the test
        # does not read whatever the machine running it happens to remember —
        # a node with nothing configured has to be nothing configured
        # everywhere.
        os.environ["DAM_STATE"] = os.path.join(self.directory.name, "state.json")

    def test_the_access_node_says_when_it_has_no_address(self):
        from dam_node.node import DAMNodeAccess

        url, token, node_id, status = DAMNodeAccess().access()
        self.assertEqual(url, "")
        self.assertEqual(token, "")
        self.assertEqual(node_id, "")
        self.assertIn("平台地址", status)

    def test_the_access_node_says_when_it_has_no_key(self):
        from dam_node.node import DAMNodeAccess

        _, token, _, status = DAMNodeAccess().access(platform_url="https://dam.example.com")
        self.assertEqual(token, "")
        self.assertIn("Token", status)

    def test_the_push_node_says_when_it_has_nothing_to_push_to(self):
        from dam_node.node import DAMPush

        asset_id, status = DAMPush().push(make_gradient(2, 2))
        self.assertEqual(asset_id, "")
        self.assertIn("平台地址", status)

    def test_a_broken_workflow_is_refused_before_anything_is_pushed(self):
        """The workflow is handed back as a file that claims to be JSON. A
        broken one would come back as a lie."""
        from dam_node.node import DAMPush

        asset_id, status = DAMPush().push(
            make_gradient(2, 2),
            platform_url="https://dam.example.com",
            token="dam_key",
            workflow_json="{not json",
        )
        self.assertEqual(asset_id, "")
        self.assertIn("JSON", status)


class PushAttributionTest(unittest.TestCase):
    """推送时把「谁送的」和「怎么生成的」一起送上去。

    ## 为什么这两件事要测

    平台侧给资产加了 `node_key`（哪台机器送的）和一批生成参数（模型、步骤、
    采样器……）。但**节点包不发这两样**，平台就只能永远显示「未标注」，参数
    永远是空的——功能写好了，桥没接上。

    这里用一台真的 HTTP 服务器接住节点发出的请求，断言那些字段**确实在
    请求体里**。测的是线上会发什么，不是 `fields` 字典长什么样。
    """

    def setUp(self):
        import tempfile

        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.state = os.path.join(self.directory.name, "state.json")
        os.environ["DAM_STATE"] = self.state
        for key in ("DAM_API_URL", "DAM_API_KEY", "DAM_CONFIG"):
            os.environ.pop(key, None)

        # A node that has already been through 「DAM 接入」: it remembers its
        # identity and where the platform is.
        with open(self.state, "w", encoding="utf-8") as handle:
            json.dump(
                {
                    "platform_url": "http://127.0.0.1:1",
                    "token": "dam_test_key",
                    "node_key": "ws-remembered",
                },
                handle,
            )

    def _capture(self, **kwargs):
        """Run one push against a capture server, return the form fields sent."""
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        captured = {}

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802 - the base class names it
                length = int(self.headers.get("Content-Length") or 0)
                captured["body"] = self.rfile.read(length)
                captured["path"] = self.path
                payload = json.dumps({"items": [{"id": "asset-1", "title": "x"}]}).encode()
                self.send_response(201)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            from dam_node.node import DAMPush

            url = f"http://127.0.0.1:{server.server_address[1]}"
            asset_id, status = DAMPush().push(
                make_gradient(2, 2), platform_url=url, token="dam_test_key", **kwargs
            )
        finally:
            server.shutdown()
            server.server_close()

        self.assertEqual(asset_id, "asset-1", status)
        return captured["body"]

    @staticmethod
    def _field(body: bytes, name: str) -> str:
        """The value of one form field in a multipart body."""
        marker = f'name="{name}"'.encode()
        start = body.index(marker) + len(marker)
        # Skip the blank line that ends the part's headers.
        start = body.index(b"\r\n\r\n", start) + 4
        end = body.index(b"\r\n--", start)
        return body[start:end].decode("utf-8")

    def test_the_remembered_node_key_travels_with_the_push(self):
        """没有 node_key，平台只能把每条内容都标成「未标注」。"""
        body = self._capture(job_id="job-1", title="海报")
        self.assertIn(b'name="node_key"', body, "the push must name its machine")
        self.assertEqual(self._field(body, "node_key"), "ws-remembered")

    def test_the_generation_parameters_travel_with_the_push(self):
        """模型、采样器、步骤这些是「怎么生成的」，平台要用来筛选和复现。"""
        body = self._capture(
            job_id="job-2",
            model_name="sd_xl_base_1.0.safetensors",
            steps=28,
            cfg=7.5,
            sampler_name="euler",
            scheduler="karras",
            width=1024,
            height=1024,
            negative_prompt="blurry, low quality",
            prompt="a lighthouse at dusk",
        )
        self.assertEqual(self._field(body, "model_name"), "sd_xl_base_1.0.safetensors")
        self.assertEqual(self._field(body, "prompt"), "a lighthouse at dusk")

        metadata = json.loads(self._field(body, "metadata"))
        self.assertEqual(metadata["steps"], 28)
        self.assertEqual(metadata["cfg"], 7.5)
        self.assertEqual(metadata["sampler_name"], "euler")
        self.assertEqual(metadata["scheduler"], "karras")
        self.assertEqual(metadata["width"], 1024)
        self.assertEqual(metadata["height"], 1024)
        self.assertEqual(metadata["negative_prompt"], "blurry, low quality")

    def test_an_unset_parameter_is_absent_rather_than_minus_one(self):
        """`-1` 是「没填」，不是「填了负一」。

        把哨兵值存进去，「操作员没说」和「操作员说 -1」就分不开了，
        所有建在上面的筛选都会以同样的方式悄悄错。
        """
        body = self._capture(job_id="job-3")
        self.assertNotIn(b'name="metadata"', body, "nothing was given, so nothing is sent")

    def test_given_metadata_is_merged_not_replaced(self):
        """调用方自己给的元数据不能被生成参数挤掉。"""
        body = self._capture(
            job_id="job-4",
            metadata_json=json.dumps({"lora": "detail-tweak"}),
            steps=20,
        )
        metadata = json.loads(self._field(body, "metadata"))
        self.assertEqual(metadata["lora"], "detail-tweak", "the caller's own key survives")
        self.assertEqual(metadata["steps"], 20)

    def test_metadata_that_is_not_json_is_kept_under_its_own_key(self):
        """粘错了东西也不该被丢掉——原样留在 `raw` 里。"""
        body = self._capture(job_id="job-5", metadata_json="just some prose", steps=12)
        metadata = json.loads(self._field(body, "metadata"))
        self.assertEqual(metadata["raw"], "just some prose")
        self.assertEqual(metadata["steps"], 12)


class AccessSuccessTest(unittest.TestCase):
    """「DAM 接入」的成功路径。

    ## 为什么这条以前没人测

    原有两条用例只走**失败**分支（缺地址、缺 Token）。成功路径——真正发注册
    请求、读回平台给的地址、把 node_key 写进状态文件——从来没有被跑到。那一段
    正好是「下次运行还记得自己是谁」的全部依据：它坏了，节点每次运行都会在平台
    上变成一台新机器，而任何一条失败断言都还是绿的。

    这里用一台会应答的服务器走完整路径，然后检查三件事：
    平台被告知了什么、返回的地址被采用、状态文件里留下了身份。
    """

    def setUp(self):
        import tempfile

        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        os.environ["DAM_STATE"] = os.path.join(self.directory.name, "state.json")
        for key in ("DAM_API_URL", "DAM_API_KEY", "DAM_CONFIG"):
            os.environ.pop(key, None)

    def test_the_access_node_registers_and_remembers_its_identity(self):
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        captured = {}

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                captured["path"] = self.path
                captured["body"] = json.loads(self.rfile.read(length))
                payload = json.dumps(
                    {
                        "node_id": "node-row-1",
                        "node_key": captured["body"]["node_key"],
                        # The platform's own answer wins over the address we
                        # dialled, so it must be adopted.
                        "platform_url": "https://dam.example.com",
                        "storage": {"label": "平台存储"},
                    }
                ).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            from dam_node.node import DAMNodeAccess

            url = f"http://127.0.0.1:{server.server_address[1]}"
            resolved_url, token, node_id, status = DAMNodeAccess().access(
                platform_url=url, token="dam_test_key", node_name="工作站 A"
            )
        finally:
            server.shutdown()
            server.server_close()

        self.assertEqual(captured["path"], "/api/ingest/v1/nodes/register")
        self.assertEqual(captured["body"]["name"], "工作站 A")
        self.assertEqual(captured["body"]["version"], "2.0.0", "the package version is reported")
        self.assertTrue(captured["body"]["node_key"], "the node must announce an identity")
        # `platform` comes from the host; empty is acceptable off-ComfyUI.
        self.assertIn("platform", captured["body"])

        self.assertEqual(resolved_url, "https://dam.example.com", "the platform's answer wins")
        self.assertEqual(token, "dam_test_key")
        self.assertEqual(node_id, "node-row-1")
        self.assertIn("已接入", status)
        self.assertIn("平台存储", status, "the storage note is part of the status line")

        # The identity has to survive the run, or the next run is a new node.
        from dam_node.state import load_state

        state = load_state()
        self.assertEqual(state.node_key, captured["body"]["node_key"])
        self.assertEqual(state.node_id, "node-row-1")
        self.assertEqual(state.platform_url, "https://dam.example.com")

    def test_a_second_run_reuses_the_remembered_identity(self):
        """同一台机器跑两次，不能变成两台。"""
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length))
                seen.append(body["node_key"])
                payload = json.dumps({"node_id": "node-row-1"}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            from dam_node.node import DAMNodeAccess

            url = f"http://127.0.0.1:{server.server_address[1]}"
            for _ in range(2):
                DAMNodeAccess().access(platform_url=url, token="dam_test_key")
        finally:
            server.shutdown()
            server.server_close()

        self.assertEqual(len(seen), 2, "two runs, two registrations")
        self.assertEqual(seen[0], seen[1], "but the same identity both times")


class ComfyUiVersionTest(unittest.TestCase):
    """在 ComfyUI 之外导入时必须干净地降级。

    这个包要在 ComfyUI 里跑，也要在没有 ComfyUI 的机器上被测试和 import。
    版本探测一旦抛异常，节点装到一半就会在 `import` 阶段炸掉——而那与功能
    无关，纯粹是「顺手取个版本号」。
    """

    def test_no_comfy_means_an_empty_version_not_a_crash(self):
        from dam_node.node import _comfyui_version

        # 测试环境没有 comfy，这正是要覆盖的情形。
        self.assertEqual(_comfyui_version(), "")


class StorageNoteTest(unittest.TestCase):
    """The node says where its files will land.

    The answer comes from the platform: only it knows which backend a tenant
    has configured. The node's job is to put it into a sentence.
    """

    def test_the_active_backend_is_named(self):
        from dam_node.node import _storage_note

        note = _storage_note(
            {"backend": "s3", "label": "S3 / OSS", "target": "dam-assets", "available": []}
        )
        self.assertIn("S3 / OSS", note)
        self.assertIn("dam-assets", note)

    def test_the_other_configured_backends_are_listed(self):
        """An operator switching backends in the console wants to see in
        ComfyUI that the switch happened."""
        from dam_node.node import _storage_note

        note = _storage_note(
            {
                "backend": "local",
                "label": "平台存储",
                "available": [
                    {"backend": "local", "label": "平台存储", "enabled": True, "active": True},
                    {"backend": "s3", "label": "S3 / OSS", "enabled": True, "active": False},
                    {"backend": "azure", "label": "Azure Blob", "enabled": False, "active": False},
                ],
            }
        )
        self.assertIn("S3 / OSS", note)
        self.assertNotIn("Azure Blob", note, "an unconfigured backend is not offered")

    def test_a_fallback_is_explained(self):
        """A backend saved but unfinished writes to platform storage. Saying
        '百度网盘' there would be a lie the operator finds out later."""
        from dam_node.node import _storage_note

        note = _storage_note(
            {
                "backend": "local",
                "label": "平台存储",
                "requested": "baidu",
                "configured": False,
                "available": [],
            }
        )
        self.assertIn("平台存储", note)
        self.assertIn("baidu", note)

    def test_no_report_means_no_note(self):
        from dam_node.node import _storage_note

        self.assertEqual(_storage_note(None), "")
        self.assertEqual(_storage_note({}), "")
        self.assertEqual(_storage_note("local"), "")


if __name__ == "__main__":
    unittest.main()
