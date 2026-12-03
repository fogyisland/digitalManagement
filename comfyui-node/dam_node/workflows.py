"""The workflow library's own rules: which entry a pull takes, and where it lands.

Nothing in here talks to the network. The client speaks the contract; this
module decides what to do with the answer — which of the listed workflows the
person meant, what the file may be called, and where it may be written.

The file name is the part worth reading twice. It comes from the platform, so
it is not trusted: a workflow somebody called ``../../.ssh/authorized_keys``
must not be able to choose where this machine writes.
"""

import os
from typing import Any, Dict, List, Optional, Tuple

#: How many matches the status line names before it says "and N more".
SUMMARY_LIMIT = 10

#: The prefix every pulled file gets. It marks the file as coming from the DAM
#: and it keeps a workflow named after a Windows device (`CON`, `NUL`, ...)
#: from becoming a name the filesystem refuses to write.
FILE_PREFIX = "dam-"


def safe_filename(name: Any, fallback: str = "workflow") -> str:
    """Reduce a platform-supplied name to one safe file name.

    Everything that is not a letter, a digit, `-`, `_` or `.` becomes `-`, and
    the result can never be empty, never start with a dot, and never be a path.
    """
    text = str(name or "")
    cleaned = "".join(
        char if (char.isalnum() or char in "-_.") else "-" for char in text
    )
    cleaned = cleaned.strip("-.")
    if not cleaned:
        cleaned = fallback
    # A leading dot would make it a hidden file; a long name would be refused
    # by the filesystem. Both are the caller's problem to avoid, not a reason
    # to fail the pull.
    cleaned = cleaned.lstrip(".")[:120].strip("-") or fallback
    if not cleaned.lower().endswith(".json"):
        cleaned = f"{cleaned}.json"
    return f"{FILE_PREFIX}{cleaned}"


def pick_workflow(
    items: Any, workflow_id: str = "", index: int = 0
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Choose one entry from a listing.

    An explicit `workflow_id` wins — a person who pasted an id means that one.
    Otherwise the entry at `index` is taken, which is what makes "the third
    match" a usable thing to say.

    Returns:
        `(entry, None)` when one was chosen, `(None, sentence)` when not. The
        sentence goes straight into the node's status output.
    """
    entries: List[Dict[str, Any]] = [
        item for item in (items or []) if isinstance(item, dict)
    ]
    if not entries:
        return None, "没有匹配的工作流"

    wanted = str(workflow_id or "").strip()
    if wanted:
        for entry in entries:
            if str(entry.get("id") or "") == wanted:
                return entry, None
        return None, f"列表里没有 id 为 {wanted} 的工作流（共 {len(entries)} 条）"

    try:
        position = int(index)
    except (TypeError, ValueError):
        position = 0
    if position < 0 or position >= len(entries):
        return None, f"序号 {position} 超出范围（共 {len(entries)} 条）"
    return entries[position], None


def summarise(items: Any, limit: int = SUMMARY_LIMIT) -> str:
    """One line per match, so the status says what the pick was chosen from."""
    entries: List[Dict[str, Any]] = [
        item for item in (items or []) if isinstance(item, dict)
    ]
    lines: List[str] = []
    for position, entry in enumerate(entries[:limit]):
        name = str(entry.get("name") or entry.get("job_id") or "(未命名)")
        model = str(entry.get("model_name") or "").strip()
        lines.append(f"[{position}] {name}" + (f" · {model}" if model else ""))
    if len(entries) > limit:
        lines.append(f"… 另有 {len(entries) - limit} 条")
    return "\n".join(lines)


def write_workflow_file(directory: Any, name: Any, json_text: str) -> str:
    """Write the workflow where ComfyUI can open it, and say where it went.

    Args:
        directory: where the person wants it. Created when it is missing.
        name: the workflow's name on the platform — untrusted, see above.
        json_text: the document itself, written verbatim.

    Returns:
        The absolute path that was written.

    Raises:
        ValueError: when the resolved path would leave `directory`. The name is
            sanitized first (see `safe_filename`), so this is the second line of
            defence for the day that sanitizer changes — not the first.
        OSError: when the filesystem refuses the write.
    """
    target_dir = os.path.abspath(str(directory or "."))
    path = os.path.abspath(os.path.join(target_dir, safe_filename(name)))
    # `commonpath` compares the *resolved* prefixes; a name that climbed out of
    # the directory would resolve elsewhere and be refused here.
    if os.path.commonpath([target_dir, path]) != target_dir:
        raise ValueError("工作流的名字指向了目录之外，已拒绝写入")
    os.makedirs(target_dir, exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(json_text)
    return path


def default_workflow_dir() -> str:
    """Where ComfyUI keeps the workflows a person can open from its own menu.

    ComfyUI is optional here — the package has to import outside it too — so a
    missing `folder_paths` falls back to a folder in the person's home.
    """
    try:
        import folder_paths  # type: ignore

        getter = getattr(folder_paths, "get_user_directory", None)
        if callable(getter):
            return os.path.join(str(getter()), "default", "workflows")
    except Exception:  # pragma: no cover - depends on the host installation
        pass
    return os.path.join(os.path.expanduser("~"), "dam-workflows")
