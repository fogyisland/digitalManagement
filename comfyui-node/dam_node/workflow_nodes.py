"""The two nodes that work with the platform's workflow library.

`DAMWorkflowPull` takes a workflow back out of the platform — the person's own
or one somebody published to the tenant's plaza — and writes it where ComfyUI
can open it. `DAMWorkflowPublish` puts one of the person's own workflows into
that plaza, or takes it back out.

Both take their address and token from `DAMNodeAccess`, exactly like the push
node does: the wire between them is what makes "move the DAM to another
address" a one-place change.
"""

from typing import Any, Dict, Tuple

from .client import DamError
from .config import load_config, resolve_endpoint
from .state import load_state
from .workflows import (
    default_workflow_dir,
    pick_workflow,
    summarise,
    write_workflow_file,
)

#: What the node shows, and what the platform calls it.
SCOPES: Dict[str, str] = {"私有": "mine", "广场": "plaza"}


class DAMWorkflowPull:
    """拉取工作流：把自己的或广场上的工作流取回本机。

    A pull from the plaza is **not** the caller's own workflow, so the platform
    copies it into their library first and the node downloads that copy. Their
    copy is theirs from then on; nothing they do with it touches the original.
    """

    CATEGORY = "DAM"
    FUNCTION = "pull"
    RETURN_TYPES = ("STRING", "STRING", "STRING", "STRING")
    RETURN_NAMES = ("workflow_json", "file_path", "name", "status")
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # 私有 = 自己名下的工作流；广场 = 租户里大家公开的。
                "scope": (list(SCOPES.keys()), {"default": "私有"}),
            },
            "optional": {
                # Wire these to the access node's outputs.
                "platform_url": ("STRING", {"default": ""}),
                "token": ("STRING", {"default": ""}),
                # 按名称和模型名搜索；留空则列出全部。
                "keyword": ("STRING", {"default": ""}),
                # 指定取哪一条：填了 id 就按 id 找，否则按下面的序号取。
                "workflow_id": ("STRING", {"default": ""}),
                "pick": ("INT", {"default": 0, "min": 0}),
                # 存到哪里；留空则存进 ComfyUI 自己的工作流目录。
                "save_dir": ("STRING", {"default": ""}),
            },
        }

    def pull(
        self,
        scope: str = "私有",
        platform_url: str = "",
        token: str = "",
        keyword: str = "",
        workflow_id: str = "",
        pick: int = 0,
        save_dir: str = "",
    ) -> Tuple[str, str, str, str]:
        """List, choose, and bring one workflow back.

        Returns:
            `(workflow_json, file_path, name, status)`. `file_path` is empty
            when the platform answered but the local write failed — the JSON is
            still handed back, because a person who has the document in hand is
            not stuck.
        """
        config = load_config()
        try:
            state = load_state()
        except ValueError as error:
            return ("", "", "", f"拉取失败：状态文件有问题：{error}")

        url, key = resolve_endpoint(config, state, platform_url, token)
        if not url:
            return ("", "", "", "拉取失败：缺少平台地址，请先跑一次「DAM 接入」")
        if not key:
            return ("", "", "", "拉取失败：缺少 Token，请先跑一次「DAM 接入」")

        api_scope = SCOPES.get(str(scope), "mine")
        from .client import DamClient

        client = DamClient(url, key, config.timeout)
        try:
            listing = client.list_workflows(
                scope=api_scope, keyword=str(keyword or "").strip()
            )
        except (DamError, ValueError) as error:
            return ("", "", "", f"拉取失败：{error}")

        items: Any = listing.get("items") if isinstance(listing, dict) else None
        entry, problem = pick_workflow(items, workflow_id, pick)
        if entry is None:
            return ("", "", "", f"拉取失败：{problem}")

        chosen_id = str(entry.get("id") or "")
        name = str(entry.get("name") or entry.get("job_id") or chosen_id)
        matches = summarise(items)

        # 广场上的不是自己的：先在平台里复制一份到个人库，再取回本机。
        forked = ""
        if api_scope == "plaza":
            try:
                copy = client.fork_workflow(chosen_id)
            except (DamError, ValueError) as error:
                return ("", "", "", f"拉取失败：复制到个人库时出错：{error}")
            if isinstance(copy, dict) and copy.get("id"):
                chosen_id = str(copy["id"])
                name = str(copy.get("name") or name)
                forked = "，已另存一份到个人库"

        try:
            text = client.download_workflow_json(chosen_id)
        except (DamError, ValueError) as error:
            return ("", "", "", f"拉取失败：{error}")

        directory = str(save_dir or "").strip() or default_workflow_dir()
        try:
            path = write_workflow_file(directory, name, text)
        except (OSError, ValueError) as error:
            return (text, "", name, f"已取回「{name}」{forked}，但写入本机失败：{error}")

        status = f"已取回「{name}」{forked} → {path}"
        if matches and "\n" in matches:
            status = f"{status}\n{matches}"
        return (text, path, name, status)


class DAMWorkflowPublish:
    """公开工作流：把自己的一条工作流放进（或撤出）租户的工作流广场。

    Publishing is the owner's own decision — the platform refuses a key that
    does not speak for the workflow's owner, and a tenant administrator can
    take a published workflow back down.
    """

    CATEGORY = "DAM"
    FUNCTION = "publish"
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("workflow_id", "status")
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # 「拉取」节点会把它取到的那条工作流的 id 交出来。
                "workflow_id": ("STRING", {"default": ""}),
                "is_public": ("BOOLEAN", {"default": True}),
            },
            "optional": {
                "platform_url": ("STRING", {"default": ""}),
                "token": ("STRING", {"default": ""}),
            },
        }

    def publish(
        self,
        workflow_id: str = "",
        is_public: bool = True,
        platform_url: str = "",
        token: str = "",
    ) -> Tuple[str, str]:
        """Publish one of the caller's own workflows, or take it back.

        Returns:
            `(workflow_id, status)` — the id is empty when nothing happened, and
            the status says why.
        """
        wanted = str(workflow_id or "").strip()
        if not wanted:
            return ("", "公开失败：没有填工作流 id")

        config = load_config()
        try:
            state = load_state()
        except ValueError as error:
            return ("", f"公开失败：状态文件有问题：{error}")

        url, key = resolve_endpoint(config, state, platform_url, token)
        if not url:
            return ("", "公开失败：缺少平台地址，请先跑一次「DAM 接入」")
        if not key:
            return ("", "公开失败：缺少 Token，请先跑一次「DAM 接入」")

        from .client import DamClient

        try:
            updated = DamClient(url, key, config.timeout).set_workflow_public(
                wanted, bool(is_public)
            )
        except (DamError, ValueError) as error:
            return ("", f"公开失败：{error}")

        name = str(updated.get("name") or wanted) if isinstance(updated, dict) else wanted
        done = "已公开到工作流广场" if is_public else "已从工作流广场撤下"
        return (wanted, f"「{name}」{done}")
