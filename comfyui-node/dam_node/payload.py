"""一次推送要带上的字段。

## 为什么单独成文件

`DAMPush.push()` 本来是一段按顺序 `if` 拼字典的代码，混在节点类里。它能
工作，但没法单独测——要验证「`-1` 不写进请求」，得把整台 HTTP 服务器和
ComfyUI 张量都搭起来。

把这些拼装抽成纯函数之后，规则可以单独断言：输入一组参数，输出一组字段，
不碰网络、不碰文件、不认识 ComfyUI。

## 两条规则

**`-1` 是「没填」，不是「填了负一」。** 哨兵值不写进请求：把 `-1` 存进去，
「操作员没说」和「操作员说负一」就分不开了，所有建在上面的筛选会以同样的
方式悄悄错。

**调用方的元数据合并不覆盖。** 生成参数折进 `metadata`；调用方自己给的键
保留，不是 JSON 的文本原样留在 `raw` 下——粘错东西不该被丢掉。
"""

import json
from typing import Any, Dict, Mapping, Optional

#: 参数留空时用的哨兵。小于它的值一律视为「没说」。
UNSET_INT = -1
UNSET_FLOAT = -1.0


def generation_details(
    *,
    negative_prompt: str = "",
    steps: int = UNSET_INT,
    cfg: float = UNSET_FLOAT,
    sampler_name: str = "",
    scheduler: str = "",
    width: int = UNSET_INT,
    height: int = UNSET_INT,
) -> Dict[str, Any]:
    """The generation parameters worth keeping, as a plain dict.

    Only what the node was actually given: a parameter left at its sentinel is
    **absent**, not stored as `-1`. An empty dict means nothing was given.

    Args:
        negative_prompt: 反向提示词。
        steps: 采样步数。
        cfg: CFG 强度。
        sampler_name: 采样器名。
        scheduler: 调度器名。
        width: 宽度。
        height: 高度。

    Returns:
        A dict of the parameters that were actually given.
    """
    details: Dict[str, Any] = {}

    for name, value in (
        ("negative_prompt", negative_prompt),
        ("sampler_name", sampler_name),
        ("scheduler", scheduler),
    ):
        text = str(value or "").strip()
        if text:
            details[name] = text

    for name, value in (("steps", steps), ("width", width), ("height", height)):
        if value is None:
            continue
        try:
            number = int(value)
        except (TypeError, ValueError):
            continue
        if number >= 0:
            details[name] = number

    if cfg is not None:
        try:
            numeric = float(cfg)
        except (TypeError, ValueError):
            numeric = UNSET_FLOAT
        if numeric >= 0:
            details["cfg"] = numeric

    return details


def merge_metadata(existing: Optional[str], details: Mapping[str, Any]) -> str:
    """Fold the generation parameters into whatever metadata was given.

    The metadata field is **text**, and the platform stores it as it arrives.
    So this parses it only to merge — and if it is not an object, the original
    text is kept under its own key rather than being thrown away or overwriting
    what the caller sent.

    Args:
        existing: the metadata string the node was given (may be empty).
        details: the parameters to fold in.

    Returns:
        A JSON string.
    """
    merged: Dict[str, Any] = {}
    preserved = None
    raw = str(existing or "").strip()
    if raw:
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            # Not JSON: keep the text, under a key that says what it is. A
            # caller who pasted prose should not lose it to a merge.
            preserved = raw
        else:
            if isinstance(parsed, dict):
                merged.update(parsed)
            else:
                preserved = parsed
    if details:
        merged.update(dict(details))
    if preserved is not None:
        merged["raw"] = preserved
    return json.dumps(merged, ensure_ascii=False, sort_keys=True)


def push_fields(
    *,
    job_id: str,
    title: str = "",
    tags: str = "",
    prompt: str = "",
    seed: int = UNSET_INT,
    workflow: str = "",
    model_name: str = "",
    description: str = "",
    metadata_json: str = "",
    details: Optional[Mapping[str, Any]] = None,
    node_key: str = "",
) -> Dict[str, str]:
    """Assemble the form fields one push sends.

    Every value here is a **string**: the body is multipart, and the platform
    reads every field as text. A field that was not given is left out entirely
    rather than sent empty — an absent field means "nothing said", an empty one
    would mean "said nothing".

    Args:
        job_id: 关联生成任务（必填，节点已保证非空）。
        title: 资产标题。
        tags: 逗号分隔的标签。
        prompt: 提示词。
        seed: 种子；`-1` 表示不上报。
        workflow: 工作流 JSON 文本。
        model_name: 模型名。
        description: 描述。
        metadata_json: 调用方自己的元数据文本。
        details: 生成参数（见 `generation_details`）。
        node_key: 这台机器的标识；空表示不标注。

    Returns:
        The fields, all strings.
    """
    fields: Dict[str, str] = {"source_tool": "comfyui", "job_id": str(job_id)}
    if title:
        fields["title"] = str(title)
    if tags:
        fields["tag_names"] = str(tags)
    if prompt:
        fields["prompt"] = str(prompt)
    if seed is not None and int(seed) >= 0:
        fields["seed"] = str(int(seed))
    if workflow:
        fields["workflow_json"] = workflow
    if model_name:
        fields["model_name"] = str(model_name)
    if description:
        fields["description"] = str(description)
    if node_key:
        fields["node_key"] = str(node_key)

    merged = merge_metadata(metadata_json, dict(details or {}))
    # `{}` means nothing was given and nothing was merged; sending it would be
    # an empty object on every push, which reads as "the operator said {}".
    if merged and merged != "{}":
        fields["metadata"] = merged

    return fields


__all__ = [
    "UNSET_INT",
    "UNSET_FLOAT",
    "generation_details",
    "merge_metadata",
    "push_fields",
]
