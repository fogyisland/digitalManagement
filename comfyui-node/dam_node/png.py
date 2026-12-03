"""把 ComfyUI 的 IMAGE 张量变成 PNG。

## 为什么这段代码要自己写

ComfyUI 交给节点的是 `[B, H, W, C]` 的 0..1 浮点张量，DAM 要的是 PNG。
这里**没有 Pillow**：这个包要能塞进任何一台 ComfyUI 的 `custom_nodes/`
而不动它的环境，而 ComfyUI 环境正是「`pip install` 会变成工单」的那种地方。

所以编码器是写出来的。一个 PNG 就是一个签名、三个块和一个 CRC，
正好一页代码的事。

## 为什么单独成文件

这段逻辑是纯计算：输入张量、输出字节，不碰网络、不读状态文件、不认识
「节点」这个概念。把它和节点的HTTP 交互放在一个文件里，读者要在一堆
`import` 和字符串拼接中间找一个 CRC 表——而它是最值得单独读、单独测的
那部分。
"""

import struct
import zlib

#: PNG's magic number — the first eight bytes of every file.
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _paeth(left: int, above: int, upper_left: int) -> int:
    """The Paeth predictor from the PNG specification (filter type 4)."""
    estimate = left + above - upper_left
    distance_left = abs(estimate - left)
    distance_above = abs(estimate - above)
    distance_upper_left = abs(estimate - upper_left)
    if distance_left <= distance_above and distance_left <= distance_upper_left:
        return left
    if distance_above <= distance_upper_left:
        return above
    return upper_left


def _filter_rows(rgba_rows: bytes, width: int, height: int) -> bytes:
    """Apply the Paeth filter to every row, as the PNG spec lays it out.

    Each row is prefixed with its filter type byte; the filtered bytes are
    the difference from the prediction, modulo 256. The filter is applied to
    the byte stream of the row — including the alpha channel — exactly as the
    specification describes.
    """
    stride = width * 4
    out = bytearray()
    previous = bytes(stride)
    for row_index in range(height):
        row = rgba_rows[row_index * stride : (row_index + 1) * stride]
        out.append(4)  # Paeth
        filtered = bytearray(stride)
        for i in range(stride):
            left = row[i - 4] if i >= 4 else 0
            above = previous[i]
            upper_left = previous[i - 4] if i >= 4 else 0
            filtered[i] = (row[i] - _paeth(left, above, upper_left)) & 0xFF
        out.extend(filtered)
        previous = row
    return bytes(out)


def _chunk(chunk_type: bytes, payload: bytes) -> bytes:
    """One PNG chunk: length, type, payload, CRC over type+payload."""
    crc = zlib.crc32(chunk_type + payload) & 0xFFFFFFFF
    return struct.pack(">I", len(payload)) + chunk_type + payload + struct.pack(">I", crc)


def encode_png(rgba_rows: bytes, width: int, height: int) -> bytes:
    """Encode raw RGBA rows as a PNG. zlib + struct only, no Pillow.

    Args:
        rgba_rows: `height * width * 4` bytes, row-major, 8 bits per channel.
        width: pixels per row.
        height: rows.

    Returns:
        The PNG file as bytes.
    """
    if width <= 0 or height <= 0:
        raise ValueError("width and height must be positive")
    if len(rgba_rows) != width * height * 4:
        raise ValueError(
            f"expected {width * height * 4} bytes of RGBA data, got {len(rgba_rows)}"
        )

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    compressed = zlib.compress(_filter_rows(rgba_rows, width, height), 6)
    return b"".join(
        [
            PNG_SIGNATURE,
            _chunk(b"IHDR", header),
            _chunk(b"IDAT", compressed),
            _chunk(b"IEND", b""),
        ]
    )


def _normalise_channel(shape):
    """The number of colour channels in a tensor's last axis.

    ComfyUI's `IMAGE` is `[B, H, W, C]` with C in 1, 3 or 4. A shape without
    the batch axis (`[H, W, C]`) is accepted too, because a mask or a preview
    sometimes reaches a node that way.
    """
    if len(shape) == 4:
        return shape[3], len(shape)
    if len(shape) == 3:
        return shape[2], 3
    if len(shape) == 2:
        return 1, 2
    raise ValueError(f"unsupported tensor shape: {shape!r}")


def tensor_to_bytes(image) -> bytes:
    """Convert a ComfyUI `IMAGE` tensor into PNG bytes.

    The tensor is a float array in the 0..1 range. A batch publishes its first
    frame — a node produces one asset, and picking a frame silently would be
    worse than saying so.

    Args:
        image: anything with `.shape` and `.tolist()` — a torch tensor or a
            test double.

    Returns:
        PNG bytes.
    """
    shape = tuple(image.shape)
    channels, axis_count = _normalise_channel(shape)

    data = image.tolist()
    # Drop the leading axes above `[H, W, ...]`. A 4-D tensor is `[B, H, W, C]`
    # and a 3-D one is `[H, W, C]`, so the number of axes to drop follows
    # from the shape the caller gave us — no guessing from the data.
    for _ in range(max(0, len(shape) - 3)):
        data = data[0]

    height = len(data)
    width = len(data[0]) if height else 0
    if not height or not width:
        raise ValueError("the tensor has no pixels")

    rows = bytearray()
    for y in range(height):
        for x in range(width):
            pixel = data[y][x]
            if not isinstance(pixel, (list, tuple)):
                pixel = [pixel]
            rgba = _to_rgba(pixel, channels)
            rows.extend(rgba)

    return encode_png(bytes(rows), width, height)


def _to_rgba(pixel, channels: int) -> bytes:
    """Clamp one float pixel to 8-bit RGBA."""
    values = [max(0.0, min(1.0, float(component))) for component in pixel]
    if channels == 1 or len(values) == 1:
        grey = values[0]
        return bytes([_to_byte(grey)] * 3 + [255])
    if len(values) == 2:  # grey + alpha
        grey = values[0]
        return bytes([_to_byte(grey)] * 3 + [_to_byte(values[1])])
    red, green, blue = values[0], values[1], values[2]
    alpha = values[3] if len(values) > 3 else 1.0
    return bytes([_to_byte(red), _to_byte(green), _to_byte(blue), _to_byte(alpha)])


def _to_byte(component: float) -> int:
    return int(round(max(0.0, min(1.0, component)) * 255))


__all__ = ["PNG_SIGNATURE", "encode_png", "tensor_to_bytes"]
