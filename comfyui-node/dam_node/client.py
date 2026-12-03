"""The DAM HTTP client.

Standard library only (`urllib`, `json`, `uuid`): the package has to be
droppable into a ComfyUI installation without touching its environment, and
ComfyUI installations are exactly the kind of environment where a `pip
install requests` is a support ticket.

The client speaks two documented endpoints and nothing else:

    POST {api_url}/api/ingest/v1/nodes/register      the node says hello
    POST {api_url}/api/ingest/v1/comfyui/{job_id}    the node pushes an asset

Both authenticate with the same key, in the same header (`X-API-Key`): the
key *is* the tenant the data lands in, so there is no tenant parameter
anywhere in the protocol.
"""

import json
import mimetypes
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any, Dict, Mapping, Optional, Tuple

#: The multipart field name the DAM's ingest endpoint expects.
FILE_FIELD = "files"


class DamError(RuntimeError):
    """A refused or failed request, carrying what the backend said."""

    def __init__(self, message: str, status: int = 0, body: Optional[Any] = None):
        super().__init__(message)
        self.status = status
        self.body = body


@dataclass(frozen=True)
class UploadedAsset:
    """The part of the ingest response a node needs."""

    id: str
    title: str
    tenant_id: Optional[str]
    raw: Mapping[str, Any]


def _encode_multipart(
    fields: Mapping[str, str], filename: str, content: bytes, content_type: str
) -> Tuple[bytes, str]:
    """Build a multipart/form-data body.

    Returns the body and the value for the `Content-Type` header (which
    carries the boundary). The file goes in the field the DAM reads (`files`);
    every other key becomes an ordinary form field.
    """
    boundary = f"----dam{uuid.uuid4().hex}"
    chunks = []

    for name, value in fields.items():
        if value is None:
            continue
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(
            f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode("utf-8")
        )
        chunks.append(str(value).encode("utf-8"))
        chunks.append(b"\r\n")

    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        (
            f'Content-Disposition: form-data; name="{FILE_FIELD}"; '
            f'filename="{filename}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n"
        ).encode("utf-8")
    )
    chunks.append(content)
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))

    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


class DamClient:
    """A minimal HTTP client for one DAM installation."""

    def __init__(self, api_url: str, api_key: str, timeout: float = 30.0):
        self.api_url = str(api_url or "").rstrip("/")
        self.api_key = str(api_key or "")
        self.timeout = timeout

    # -- internals ---------------------------------------------------------

    def _request(
        self,
        method: str,
        path: str,
        *,
        body: Optional[bytes] = None,
        content_type: Optional[str] = None,
    ) -> Tuple[int, Any]:
        """Send one request and return `(status, parsed_body)`.

        Raises:
            DamError: for a transport failure or any non-2xx answer.
        """
        if not self.api_url:
            raise DamError("no DAM address is configured")
        if not self.api_key:
            raise DamError("no DAM key is configured")
        url = f"{self.api_url}{path}"
        headers = {
            "Accept": "application/json",
            # The key is the credential: it says which tenant the data lands
            # in, so it travels in the header and never in the body.
            "X-API-Key": self.api_key,
        }
        if content_type:
            headers["Content-Type"] = content_type

        request = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
                payload = json.loads(raw.decode("utf-8")) if raw else None
                return response.status, payload
        except urllib.error.HTTPError as error:
            raw = error.read()
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else None
            except json.JSONDecodeError:
                payload = raw.decode("utf-8", "replace") if raw else None
            detail = payload.get("detail") if isinstance(payload, dict) else payload
            raise DamError(
                f"{method} {path} answered {error.code}: {detail}", error.code, payload
            ) from error
        except urllib.error.URLError as error:
            raise DamError(f"{method} {path} could not reach the DAM: {error.reason}") from error

    # -- the contract ------------------------------------------------------

    def register_node(
        self,
        *,
        node_key: str,
        name: Optional[str] = None,
        version: Optional[str] = None,
        comfyui_version: Optional[str] = None,
        platform: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Announce this ComfyUI installation to the platform.

        The registration is idempotent on the platform side: the same
        `node_key` always lands on the same row, so a node that announces
        itself on every run refreshes one row instead of piling up copies of
        itself.

        Returns:
            The platform's answer — it carries the address the platform says
            it is reached at, which is the one thing the node cannot know.
        """
        if not node_key:
            raise ValueError("node_key must not be empty")
        body = json.dumps(
            {
                "node_key": node_key,
                "name": name or None,
                "version": version or None,
                "comfyui_version": comfyui_version or None,
                "platform": platform or None,
            },
            ensure_ascii=False,
        ).encode("utf-8")
        _, payload = self._request(
            "POST",
            "/api/ingest/v1/nodes/register",
            body=body,
            content_type="application/json; charset=utf-8",
        )
        return payload if isinstance(payload, dict) else {}

    def upload_asset(
        self,
        *,
        job_id: str,
        filename: str,
        content: bytes,
        content_type: Optional[str] = None,
        fields: Optional[Mapping[str, Any]] = None,
    ) -> UploadedAsset:
        """Publish one file for a ComfyUI job.

        The job id is in the path, so a node can register a job and upload its
        artifact in the same call, and the DAM can deduplicate by job.

        Args:
            job_id: the node's job identifier.
            filename: the name the DAM records (`output.png`).
            content: the file bytes — a PNG, never a tensor.
            content_type: defaults to a guess from the filename.
            fields: extra form fields (`title`, `workflow_json`, `prompt`, ...).

        Returns:
            The first asset the DAM created or found.
        """
        if not job_id:
            raise ValueError("job_id must not be empty")
        if not content:
            raise ValueError("content must not be empty")

        resolved_type = (
            content_type
            or mimetypes.guess_type(filename)[0]
            or "application/octet-stream"
        )
        body, boundary_type = _encode_multipart(
            dict(fields or {}), filename, content, resolved_type
        )
        quoted_job = urllib.parse.quote(job_id, safe="")
        _, payload = self._request(
            "POST",
            f"/api/ingest/v1/comfyui/{quoted_job}",
            body=body,
            content_type=boundary_type,
        )

        items = (payload or {}).get("items") or []
        if not items:
            raise DamError("the DAM accepted the upload but returned no asset", 0, payload)
        asset = items[0]
        return UploadedAsset(
            id=asset.get("id", ""),
            title=asset.get("title", ""),
            tenant_id=asset.get("tenant_id"),
            raw=asset,
        )

    # -- the workflow library ----------------------------------------------

    def list_workflows(
        self,
        *,
        scope: str = "mine",
        keyword: str = "",
        page: int = 1,
        page_size: int = 50,
    ) -> Dict[str, Any]:
        """List the workflows this key may see.

        `scope` is ``mine`` — the owner's own library — or ``plaza``, the
        workflows the tenant's members published for everybody to reuse.
        `keyword` matches a workflow's name and the model it was run with.

        Returns:
            The platform's answer: `items`, and for the plaza also `total`,
            `page` and `page_size`.
        """
        query = {"page": str(max(1, int(page))), "page_size": str(max(1, int(page_size)))}
        if keyword:
            query["q"] = keyword
        path = "/api/v1/workflows" if scope == "mine" else "/api/v1/workflows/plaza"
        _, payload = self._request("GET", f"{path}?{urllib.parse.urlencode(query)}")
        return payload if isinstance(payload, dict) else {}

    def set_workflow_public(self, workflow_id: str, is_public: bool) -> Dict[str, Any]:
        """Publish one of the owner's workflows, or take it back.

        A public workflow is visible to every member of the tenant. Only the
        owner may change this, so the platform refuses anybody else's key.
        """
        if not workflow_id:
            raise ValueError("workflow_id must not be empty")
        body = json.dumps({"is_public": bool(is_public)}).encode("utf-8")
        quoted = urllib.parse.quote(workflow_id, safe="")
        _, payload = self._request(
            "PUT",
            f"/api/v1/workflows/{quoted}/public",
            body=body,
            content_type="application/json; charset=utf-8",
        )
        return payload if isinstance(payload, dict) else {}

    def fork_workflow(self, workflow_id: str) -> Dict[str, Any]:
        """Copy a public workflow into the caller's own library.

        The copy is the caller's from then on: they may rename it, publish it
        again or push new output with it, and nothing they do touches the
        original.
        """
        if not workflow_id:
            raise ValueError("workflow_id must not be empty")
        quoted = urllib.parse.quote(workflow_id, safe="")
        _, payload = self._request(
            "POST",
            f"/api/v1/workflows/{quoted}/fork",
            body=b"{}",
            content_type="application/json; charset=utf-8",
        )
        return payload if isinstance(payload, dict) else {}

    def download_workflow_json(self, workflow_id: str) -> str:
        """The workflow's JSON text, fetched from the address the platform names."""
        if not workflow_id:
            raise ValueError("workflow_id must not be empty")
        quoted = urllib.parse.quote(workflow_id, safe="")
        _, payload = self._request("GET", f"/api/v1/workflows/{quoted}/file")
        url = payload.get("url") if isinstance(payload, dict) else None
        if not url:
            raise DamError(
                "the DAM returned no download address for this workflow", 0, payload
            )
        return self._fetch_text(str(url))

    def _fetch_text(self, url: str) -> str:
        """Fetch an address the platform named, sending the key only where it belongs.

        The address may point at this installation (then the key is what
        authenticates the read) or at an object store's own signed URL (then
        the signature is the credential, and handing it our key too would give
        a third party a working DAM credential).
        """
        if url.startswith("http://") or url.startswith("https://"):
            target = url
        else:
            target = f"{self.api_url}{url if url.startswith('/') else '/' + url}"
        headers = {"Accept": "application/json"}
        if _same_origin(target, self.api_url):
            headers["X-API-Key"] = self.api_key
        request = urllib.request.Request(target, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                return response.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            raise DamError(f"GET {url} answered {error.code}", error.code) from error
        except urllib.error.URLError as error:
            raise DamError(f"GET {url} could not reach the DAM: {error.reason}") from error


def _same_origin(left: str, right: str) -> bool:
    """Whether two URLs are the same scheme, host and port."""
    try:
        a = urllib.parse.urlsplit(left)
        b = urllib.parse.urlsplit(right)
    except ValueError:
        return False
    return (a.scheme, a.hostname, a.port) == (b.scheme, b.hostname, b.port)
