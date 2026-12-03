"""Tests for the two pieces that were split out of `node.py`.

## 为什么这两块要单独测

它们是这次拆分**唯一值得单独读的东西**：

    png.py      张量 → PNG 编码器，包里唯一的真算术
    payload.py  一次推送的字段，以及「-1 不是负一」这条规则

拆开之前它们混在节点类里，要验证「`-1` 不写进请求」得把 HTTP 服务器
和 ComfyUI 张量都搭起来。现在它们是纯函数：给一组参数，看一组结果。

节点层的测试（`test_node.py`）仍在跑完整路径——这里补的是**拆分本身**
没有改变行为这件事，以及那些只在纯函数层面才好断言的性质。
"""

import json
import os
import struct
import sys
import unittest
import zlib

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


class EncodePngTest(unittest.TestCase):
    """`encode_png` 产出的必须是**合法** PNG，不是「差不多像」。"""

    def test_the_signature_and_the_chunks_are_well_formed(self):
        from dam_node.png import encode_png

        width = height = 2
        rows = bytes([255, 0, 0, 255] * width * height)
        png = encode_png(rows, width, height)

        self.assertTrue(png.startswith(PNG_MAGIC), "PNG must start with its signature")

        offset = len(PNG_MAGIC)
        seen = []
        while offset < len(png):
            (length,) = struct.unpack(">I", png[offset : offset + 4])
            chunk_type = png[offset + 4 : offset + 8]
            payload = png[offset + 8 : offset + 8 + length]
            (crc,) = struct.unpack(">I", png[offset + 8 + length : offset + 12 + length])
            expected = zlib.crc32(chunk_type + payload) & 0xFFFFFFFF
            self.assertEqual(crc, expected, f"the {chunk_type!r} chunk's CRC must match")
            seen.append(chunk_type)
            offset += 12 + length

        self.assertEqual(seen, [b"IHDR", b"IDAT", b"IEND"], "three chunks, in order")

    def test_a_zero_sized_image_is_refused(self):
        from dam_node.png import encode_png

        with self.assertRaises(ValueError):
            encode_png(b"", 0, 1)

    def test_a_buffer_of_the_wrong_length_is_refused(self):
        """少一个像素也不能悄悄补零——那会得到一张看起来正常的错图。"""
        from dam_node.png import encode_png

        with self.assertRaises(ValueError):
            encode_png(b"\x00" * 4, 2, 2)


class TensorConversionTest(unittest.TestCase):
    """张量 → PNG，形状与频道数都要照顾到。"""

    class FakeTensor:
        def __init__(self, rows):
            self._rows = rows
            batch = len(rows)
            height = len(rows[0])
            width = len(rows[0][0])
            channels = len(rows[0][0][0])
            self.shape = (batch, height, width, channels)

        def tolist(self):
            return self._rows

    def test_a_batch_takes_the_first_frame(self):
        from dam_node.png import tensor_to_bytes

        frame = [[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]]
        image = self.FakeTensor([frame, frame])
        png = tensor_to_bytes(image)
        self.assertTrue(png.startswith(PNG_MAGIC))

    def test_a_greyscale_tensor_is_expanded_to_rgb(self):
        """单通道像素也要能出 PNG；它会被铺成灰阶，不是崩溃。"""
        from dam_node.png import tensor_to_bytes

        image = self.FakeTensor([[[[0.5], [0.25]]]])
        png = tensor_to_bytes(image)
        self.assertTrue(png.startswith(PNG_MAGIC))

    def test_an_unsupported_shape_is_refused_by_name(self):
        from dam_node.png import tensor_to_bytes

        class Weird:
            shape = (7,)
            def tolist(self):
                return [0, 1, 2, 3, 4, 5, 6]

        with self.assertRaises(ValueError) as caught:
            tensor_to_bytes(Weird())
        self.assertIn("shape", str(caught.exception))


class GenerationDetailsTest(unittest.TestCase):
    """「没填」不能变成「填了 -1」。"""

    def test_nothing_given_is_an_empty_dict(self):
        from dam_node.payload import generation_details

        self.assertEqual(generation_details(), {})

    def test_every_sentinel_is_dropped(self):
        from dam_node.payload import generation_details

        details = generation_details(
            negative_prompt="   ",
            steps=-1,
            cfg=-1.0,
            sampler_name="",
            scheduler="  ",
            width=-1,
            height=-1,
        )
        self.assertEqual(details, {}, "a sentinel is 'not said', not a value")

    def test_what_was_given_is_kept_with_its_type(self):
        from dam_node.payload import generation_details

        details = generation_details(
            negative_prompt="blurry",
            steps=28,
            cfg=7.5,
            sampler_name="euler",
            scheduler="karras",
            width=1024,
            height=768,
        )
        self.assertEqual(details["steps"], 28)
        self.assertIsInstance(details["steps"], int)
        self.assertEqual(details["cfg"], 7.5)
        self.assertIsInstance(details["cfg"], float)
        self.assertEqual(details["width"], 1024)
        self.assertEqual(details["negative_prompt"], "blurry")

    def test_zero_is_a_value_not_a_sentinel(self):
        """`cfg=0` 是合法的（不走分类器引导），不能被当成没填。"""
        from dam_node.payload import generation_details

        self.assertEqual(generation_details(cfg=0)["cfg"], 0.0)
        self.assertEqual(generation_details(steps=0)["steps"], 0)


class MergeMetadataTest(unittest.TestCase):
    """调用方给的东西不能被生成参数挤掉。"""

    def test_details_are_folded_in(self):
        from dam_node.payload import merge_metadata

        merged = json.loads(merge_metadata("", {"steps": 20}))
        self.assertEqual(merged, {"steps": 20})

    def test_the_callers_own_keys_survive(self):
        from dam_node.payload import merge_metadata

        merged = json.loads(merge_metadata(json.dumps({"lora": "tweak"}), {"steps": 20}))
        self.assertEqual(merged["lora"], "tweak")
        self.assertEqual(merged["steps"], 20)

    def test_prose_is_kept_under_raw(self):
        from dam_node.payload import merge_metadata

        merged = json.loads(merge_metadata("just some prose", {"steps": 5}))
        self.assertEqual(merged["raw"], "just some prose")
        self.assertEqual(merged["steps"], 5)

    def test_a_json_array_is_kept_rather_than_dropped(self):
        """不是对象也照样保留——粘进来的东西不该因为类型不对就消失。"""
        from dam_node.payload import merge_metadata

        merged = json.loads(merge_metadata("[1, 2, 3]", {"steps": 5}))
        self.assertEqual(merged["raw"], [1, 2, 3])
        self.assertEqual(merged["steps"], 5)


class PushFieldsTest(unittest.TestCase):
    """一次推送带哪些字段：给了才带，没给就不带。"""

    def test_the_two_required_fields_are_always_there(self):
        from dam_node.payload import push_fields

        fields = push_fields(job_id="job-1")
        self.assertEqual(fields["source_tool"], "comfyui")
        self.assertEqual(fields["job_id"], "job-1")

    def test_an_empty_option_is_absent_rather_than_blank(self):
        from dam_node.payload import push_fields

        fields = push_fields(job_id="job-1", title="", tags="", prompt="")
        self.assertNotIn("title", fields)
        self.assertNotIn("tag_names", fields)
        self.assertNotIn("prompt", fields)

    def test_no_metadata_field_when_nothing_was_given(self):
        """空对象不是「操作员说了 {}」，所以干脆不发。"""
        from dam_node.payload import push_fields

        fields = push_fields(job_id="job-1")
        self.assertNotIn("metadata", fields)

    def test_the_node_key_rides_along_when_known(self):
        from dam_node.payload import push_fields

        fields = push_fields(job_id="job-1", node_key="ws-1")
        self.assertEqual(fields["node_key"], "ws-1")
        self.assertNotIn("node_key", push_fields(job_id="job-1"), "an unknown machine is not named")

    def test_a_seed_of_minus_one_is_not_sent(self):
        from dam_node.payload import push_fields

        self.assertNotIn("seed", push_fields(job_id="job-1", seed=-1))
        self.assertEqual(push_fields(job_id="job-1", seed=0)["seed"], "0")

    def test_every_value_is_a_string(self):
        """请求体是 multipart，平台把每个字段都当文本读。"""
        from dam_node.payload import push_fields

        fields = push_fields(
            job_id="job-1",
            title="t",
            seed=7,
            details={"steps": 20, "cfg": 7.5},
            node_key="ws-1",
        )
        for name, value in fields.items():
            self.assertIsInstance(value, str, f"{name} must be text in a multipart body")


class SplitKeepsTheOldNamesTest(unittest.TestCase):
    """拆分不能把原来能导入的名字弄丢。

    测试和外部代码一直写 `from dam_node.node import encode_png`；
    这些名字在拆分后必须仍然可用，否则「重构」就变成了破坏。
    """

    def test_the_encoder_is_still_reachable_from_node(self):
        from dam_node.node import encode_png, tensor_to_bytes, PNG_SIGNATURE

        self.assertTrue(callable(encode_png))
        self.assertTrue(callable(tensor_to_bytes))
        self.assertEqual(PNG_SIGNATURE, PNG_MAGIC)

    def test_the_field_helpers_are_reachable_from_node(self):
        from dam_node.node import generation_details, merge_metadata, push_fields

        for helper in (generation_details, merge_metadata, push_fields):
            self.assertTrue(callable(helper))

    def test_the_pieces_do_not_import_each_other_in_a_circle(self):
        """`png.py` 和 `payload.py` 不认识节点，也不该互相认识。"""
        import pathlib

        import dam_node.payload as payload
        import dam_node.png as png

        for module in (payload, png):
            source = pathlib.Path(module.__file__).read_text(encoding="utf-8")
            self.assertNotIn("from .node", source, f"{module.__name__} must not import node")
            self.assertNotIn("import node", source, f"{module.__name__} must not import node")


if __name__ == "__main__":
    unittest.main()
