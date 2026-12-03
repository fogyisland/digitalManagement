"""The ComfyUI nodes.

Two nodes, and they are meant to be wired to each other:

    DAMNodeAccess   asks the platform where it is, announces this ComfyUI
                    installation, and hands out the address and the token
    DAMPush         pushes a rendered image and the workflow that produced it

The second node takes its address and its token from the first one, so the
workflow carries the connection itself: move the DAM to another address, or
give it another key, and the change happens in one place.

## What lives where

This module owns the **node interface** — what ComfyUI shows the user, what a
workflow can connect, and the order of the steps one run takes. The pieces
with logic of their own live next door:

    png.py       the tensor → PNG encoder (the one piece of real arithmetic)
    payload.py   the form fields one push sends, and the "unset is not -1" rule
    client.py    the HTTP calls
    state.py     what the node remembers between runs
    config.py    where the address and the key come from

Keeping them apart is not tidiness for its own sake: the encoder and the field
rules are the two things most worth reading and testing on their own, and a
reader should not have to wade through node declarations to find them.
"""

import json
import platform as host_platform
import socket
import uuid

from .client import DamError
from .config import load_config, resolve_endpoint
from .payload import generation_details, merge_metadata, push_fields
from .png import (  # noqa: F401 - re-exported: callers import these from here
    PNG_SIGNATURE,
    encode_png,
    tensor_to_bytes,
)
from .state import load_state, new_node_key, save_state
from .workflow_nodes import DAMWorkflowPublish, DAMWorkflowPull

#: The version of this node package.
PACKAGE_VERSION = "2.0.0"


def _slug(text: str, fallback: str = "image") -> str:
    cleaned = "".join(char if char.isalnum() or char in "-_" else "-" for char in text)
    cleaned = cleaned.strip("-")
    return cleaned or fallback


def _machine_name() -> str:
    """A name for this machine, so an operator can tell two nodes apart."""
    try:
        name = socket.gethostname().strip()
    except OSError:
        name = ""
    return name or "comfyui"


def _machine_platform() -> str:
    """The operating system and the machine it runs on."""
    try:
        system = host_platform.system()
        release = host_platform.release()
        machine = host_platform.machine()
    except Exception:  # pragma: no cover - platform details are best effort
        return ""
    parts = [part for part in (system, release, machine) if part]
    return " ".join(parts)


def _comfyui_version() -> str:
    """The ComfyUI version this node runs inside, if it can be found.

    The import is guarded on purpose: the package has to import cleanly
    outside ComfyUI too — that is how it is tested.
    """
    try:
        import comfy  # type: ignore
    except Exception:
        return ""
    version = getattr(comfy, "__version__", None)
    if isinstance(version, str) and version.strip():
        return version.strip()
    try:
        from comfy.cli_args import args  # type: ignore

        value = getattr(args, "version", None)
        if isinstance(value, str) and value.strip():
            return value.strip()
    except Exception:
        return ""
    return ""


def _storage_note(storage) -> str:
    """One line saying where this node's files will land.

    The platform decides; the node only reports. The note names the backend in
    use and every other one that is configured, so an operator can see at a
    glance whether switching backends in the console took effect.

    Args:
        storage: the `storage` object from the registration answer.

    Returns:
        `"  ·  存储：平台存储（已启用 S3 / OSS）"`, or empty when the platform
        did not say.
    """
    if not isinstance(storage, dict):
        return ""
    label = str(storage.get("label") or "").strip()
    if not label:
        return ""
    parts = [f"存储：{label}"]
    target = str(storage.get("target") or "").strip()
    if target:
        parts.append(f"目标 {target}")
    if storage.get("configured") is False:
        requested = str(storage.get("requested") or "").strip()
        if requested:
            parts.append(f"（设置里选了 {requested}，凭据未填全，暂用平台存储）")
    others = [
        str(entry.get("label") or "").strip()
        for entry in (storage.get("available") or [])
        if isinstance(entry, dict) and entry.get("enabled") and not entry.get("active")
    ]
    others = [name for name in others if name]
    if others:
        parts.append(f"已启用 {' / '.join(others)}")
    return "  ·  " + "；".join(parts)


class DAMNodeAccess:
    """接入平台：问清楚平台在哪儿，并把这台 ComfyUI 登记上去。

    The node answers two questions the second node cannot answer for itself:
    where the platform is, and what the node may write with. Both come out of
    the node as strings, so the next node can be wired to them.

    What it remembers between runs is the point: the address and the token
    are written down once the first time they work, and the node reads them
    back afterwards. Leaving the inputs empty is then the normal way to use
    it.
    """

    CATEGORY = "DAM"
    FUNCTION = "access"
    RETURN_TYPES = ("STRING", "STRING", "STRING", "STRING")
    RETURN_NAMES = ("platform_url", "token", "node_id", "status")
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                # The address of the platform. Empty means "use the one I
                # remember", and failing that "use DAM_API_URL".
                "platform_url": ("STRING", {"default": ""}),
                # The key that says whose data may be written. Empty means
                # "use the one I remember", and failing that "use
                # DAM_API_KEY".
                "token": ("STRING", {"default": ""}),
                # The name this node answers to. Empty means the machine's
                # own name.
                "node_name": ("STRING", {"default": ""}),
            },
        }

    def access(self, platform_url: str = "", token: str = "", node_name: str = ""):
        """Register this node and hand out the address and the token.

        Returns:
            `(platform_url, token, node_id, status)` — every string is empty
            when the node could not connect, and the status says why.
        """
        config = load_config()
        try:
            state = load_state()
        except ValueError as error:
            return ("", "", "", f"状态文件有问题：{error}")

        url, key = resolve_endpoint(config, state, platform_url, token)
        if not url:
            return ("", "", "", "缺少平台地址：填入平台网址，或设置 DAM_API_URL")
        if not key:
            return ("", "", "", "缺少 Token：填入 API Key，或设置 DAM_API_KEY")

        # The identity has to survive the runs, or every run would be a new
        # node on the platform's list.
        node_key = state.node_key or new_node_key()
        name = str(node_name or "").strip() or _machine_name()

        from .client import DamClient

        try:
            payload = DamClient(url, key, config.timeout).register_node(
                node_key=node_key,
                name=name,
                version=PACKAGE_VERSION,
                comfyui_version=_comfyui_version(),
                platform=_machine_platform(),
            )
        except DamError as error:
            return ("", "", "", f"接入失败：{error}")
        except ValueError as error:
            return ("", "", "", f"接入失败：{error}")

        # The platform's own answer wins: it is the address an operator says
        # this instance answers at. Without one, the address we reached it on
        # is the next best thing.
        resolved_url = str(payload.get("platform_url") or "").strip() or url
        node_id = str(payload.get("node_id") or "").strip()
        # Where this node's files will land. Showing it here means the
        # operator learns the answer in ComfyUI, without opening the console.
        storage_note = _storage_note(payload.get("storage"))

        try:
            save_state(
                state.merged(
                    platform_url=resolved_url,
                    token=key,
                    node_key=node_key,
                    node_id=node_id,
                    storage=payload.get("storage") if isinstance(payload.get("storage"), dict) else None,
                )
            )
        except OSError as error:
            # The registration worked; only the convenience failed. Saying so
            # is better than pretending the node will remember it next time.
            return (
                resolved_url,
                key,
                node_id,
                f"已接入 {resolved_url}，但状态写入失败（下次要再填一次）：{error}",
            )

        return (resolved_url, key, node_id, f"已接入 {resolved_url}（节点 {name}）{storage_note}")


class DAMPush:
    """推送资产：把图片和工作流一起送进平台。

    The address and the token come from the access node — that is what the
    wire between them is for. When they are left empty, the node falls back
    to what it remembered last time, so a workflow that only has this node in
    it still works after the first run.
    """

    CATEGORY = "DAM"
    FUNCTION = "push"
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("asset_id", "status")
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
            },
            "optional": {
                # Wire these to the access node's outputs.
                "platform_url": ("STRING", {"default": ""}),
                "token": ("STRING", {"default": ""}),
                # The ComfyUI workflow that produced the image. It is stored
                # with the asset and can be downloaded again from the asset's
                # own page.
                "workflow_json": ("STRING", {"default": "", "multiline": True}),
                "job_id": ("STRING", {"default": ""}),
                "title": ("STRING", {"default": ""}),
                "tags": ("STRING", {"default": ""}),
                "prompt": ("STRING", {"default": "", "multiline": True}),
                "seed": ("INT", {"default": -1, "min": -1}),
                # 生成这张图的模型与参数。平台把它们存进资产行，按模型筛选、
                # 复现一张图都要靠它；空着就不写，不会存进空字符串。
                "model_name": ("STRING", {"default": ""}),
                "description": ("STRING", {"default": ""}),
                "negative_prompt": ("STRING", {"default": "", "multiline": True}),
                "steps": ("INT", {"default": -1, "min": -1}),
                "cfg": ("FLOAT", {"default": -1.0, "min": -1.0}),
                "sampler_name": ("STRING", {"default": ""}),
                "scheduler": ("STRING", {"default": ""}),
                "width": ("INT", {"default": -1, "min": -1}),
                "height": ("INT", {"default": -1, "min": -1}),
                # 额外元数据：任意 JSON 字符串，原样保存。
                "metadata_json": ("STRING", {"default": "", "multiline": True}),
            },
        }

    def push(
        self,
        image,
        platform_url: str = "",
        token: str = "",
        workflow_json: str = "",
        job_id: str = "",
        title: str = "",
        tags: str = "",
        prompt: str = "",
        seed: int = -1,
        model_name: str = "",
        description: str = "",
        negative_prompt: str = "",
        steps: int = -1,
        cfg: float = -1.0,
        sampler_name: str = "",
        scheduler: str = "",
        width: int = -1,
        height: int = -1,
        metadata_json: str = "",
    ):
        """Render the tensor to a PNG and push it, with the workflow.

        Returns:
            `(asset_id, status)` — `asset_id` is empty when the push failed,
            and the status says why.
        """
        config = load_config()
        try:
            state = load_state()
        except ValueError as error:
            return ("", f"推送失败：状态文件有问题：{error}")

        url, key = resolve_endpoint(config, state, platform_url, token)
        if not url:
            return ("", "推送失败：缺少平台地址，请先跑一次「DAM 接入」")
        if not key:
            return ("", "推送失败：缺少 Token，请先跑一次「DAM 接入」")

        workflow = str(workflow_json or "").strip()
        if workflow:
            # The workflow is stored as the node sent it and handed back as
            # a file. A broken one would come back as a file that claims to
            # be JSON and is not — so it is refused here, with a sentence.
            try:
                json.loads(workflow)
            except json.JSONDecodeError as error:
                return ("", f"推送失败：工作流不是合法 JSON（{error}）")

        # The job id is the correlation with the generator. Left empty, one
        # is made — a fresh one every run, so two runs of the same workflow
        # are two records rather than one overwritten record.
        resolved_job = str(job_id or "").strip() or f"comfyui-{uuid.uuid4().hex[:12]}"

        fields = push_fields(
            job_id=resolved_job,
            title=title,
            tags=tags,
            prompt=prompt,
            seed=seed,
            workflow=workflow,
            model_name=model_name,
            description=description,
            metadata_json=metadata_json,
            details=generation_details(
                negative_prompt=negative_prompt,
                steps=steps,
                cfg=cfg,
                sampler_name=sampler_name,
                scheduler=scheduler,
                width=width,
                height=height,
            ),
            # Which machine sent this. The platform only accepts a key it has
            # already registered for this tenant, so a wrong one lands as
            # unattributed rather than under somebody else's machine.
            node_key=state.node_key,
        )

        content = tensor_to_bytes(image)

        from .client import DamClient

        try:
            asset = DamClient(url, key, config.timeout).upload_asset(
                job_id=resolved_job,
                filename=f"{_slug(resolved_job)}.png",
                content=content,
                content_type="image/png",
                fields=fields,
            )
        except DamError as error:
            return ("", f"推送失败：{error}")
        except ValueError as error:
            return ("", f"推送失败：{error}")

        size = f"{len(content) // 1024} KB"
        workflow_note = "，含工作流" if workflow else ""
        return (asset.id, f"已推送到 DAM（{size}{workflow_note}）")


NODE_CLASS_MAPPINGS = {
    "DAMNodeAccess": DAMNodeAccess,
    "DAMPush": DAMPush,
    "DAMWorkflowPull": DAMWorkflowPull,
    "DAMWorkflowPublish": DAMWorkflowPublish,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "DAMNodeAccess": "DAM 接入",
    "DAMPush": "DAM 推送",
    "DAMWorkflowPull": "DAM 拉取工作流",
    "DAMWorkflowPublish": "DAM 公开工作流",
}

__all__ = [
    "PNG_SIGNATURE",
    "encode_png",
    "tensor_to_bytes",
    "generation_details",
    "merge_metadata",
    "push_fields",
    "DAMNodeAccess",
    "DAMPush",
    "DAMWorkflowPull",
    "DAMWorkflowPublish",
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
]