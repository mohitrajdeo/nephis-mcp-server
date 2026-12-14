import urllib.parse
"""Sandbox representation and execution methods."""

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Dict, List, Optional

if TYPE_CHECKING:
    from .client import Client


@dataclass
class ExecResult:
    """Result of a command executed inside an Ananke sandbox."""
    stdout: str
    stderr: str
    exit_code: int
    duration_ms: float

    @property
    def ok(self) -> bool:
        return self.exit_code == 0


class Sandbox:
    """An isolated Ananke execution sandbox (Silicon Isolate or copy-deployment runtime)."""

    def __init__(self, client: "Client", data: Dict[str, Any]):
        self._client = client
        self._update_from_data(data)

    def _update_from_data(self, data: Dict[str, Any]) -> None:
        self.id: str = data.get("id", "")
        self.tenant_id: str = data.get("tenant_id", "")
        self.runtime: str = data.get("runtime", "silicon")
        self.box_id: int = data.get("box_id", 0)
        self.pid: int = data.get("pid", 0)
        self.has_db: bool = data.get("has_db", False)
        self.db_port: Optional[int] = data.get("db_port")
        self.db_url: Optional[str] = data.get("db_url")
        self.cgroup_path: str = data.get("cgroup_path", "")
        self.state: str = data.get("state", "unknown")
        self.created_at: str = data.get("created_at", "")
        self.last_active_at: str = data.get("last_active_at", "")
        self.boot_duration_ms: float = float(data.get("boot_duration_ms", 0.0))

    def exec(
        self,
        command: str,
        timeout_ms: int = 10000,
        env: Optional[Dict[str, str]] = None,
        cwd: Optional[str] = None,
    ) -> ExecResult:
        """Execute a shell command inside the sandbox."""
        payload: Dict[str, Any] = {
            "command": command,
            "timeout_ms": timeout_ms,
        }
        if env is not None:
            payload["env"] = env
        if cwd is not None:
            payload["cwd"] = cwd
        res = self._client._request("POST", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}/exec", body=payload)
        if "exit_code" not in res or res["exit_code"] is None:
            raise RuntimeError(f"Sandbox exec response missing exit_code: {res}")
        if "duration_ms" not in res or res["duration_ms"] is None:
            raise RuntimeError(f"Sandbox exec response missing duration_ms: {res}")
        return ExecResult(
            stdout=res.get("stdout", ""),
            stderr=res.get("stderr", ""),
            exit_code=int(res["exit_code"]),
            duration_ms=float(res["duration_ms"])
        )

    def freeze(self) -> Dict[str, Any]:
        """Freeze execution via Cgroups v2 (pauses all threads, consumption)."""
        res = self._client._request("POST", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}/freeze")
        self.state = "frozen"
        return res

    def unfreeze(self) -> Dict[str, Any]:
        """Resume execution via wake/unfreeze."""
        res = self._client._request("POST", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}/wake")
        self.state = "running"
        return res

    def refresh(self) -> "Sandbox":
        """Refresh current sandbox state from the daemon."""
        data = self._client._request("GET", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}")
        self._update_from_data(data)
        return self

    def pty_info(self) -> Dict[str, Any]:
        """Fetch interactive PTY terminal connection metadata and WebSocket endpoint."""
        try:
            return self._client._request("GET", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}/pty")
        except Exception as exc:
            raise RuntimeError(
                "pty_info failed: %s. No PTY session is confirmed." % exc
            )

    def expose_port(self, guest_port: int, protocol: str = "tcp", service_name: Optional[str] = None) -> Dict[str, Any]:
        """Expose a guest port via Layer 4 raw TCP forwarding (e.g. Postgres port 5432)."""
        payload: Dict[str, Any] = {"guest_port": guest_port, "protocol": protocol}
        if service_name:
            payload["service_name"] = service_name
        return self._client._request("POST", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}/ports", body=payload)

    def list_ports(self) -> List[Dict[str, Any]]:
        """List all active Layer 4 TCP port mappings for this sandbox."""
        res = self._client._request("GET", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}/ports")
        return res.get("ports", []) if isinstance(res, dict) else []

    def close_port(self, host_port: int) -> Dict[str, Any]:
        """Close an active Layer 4 TCP port mapping."""
        return self._client._request("DELETE", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}/ports/{int(host_port)}")

    def sql(self, query: str) -> List[Dict[str, Any]]:
        """Execute SQL against the sandbox's attached Mnemon PostgreSQL database."""
        raise NotImplementedError("Sandbox-scoped SQL is not exposed by the gateway; use MnemonClient.query() instead.")

    def destroy(self) -> Dict[str, Any]:
        """Terminate processes, clean up database, and release sandbox cgroups/ports."""
        res = self._client._request("DELETE", f"/v1/sandboxes/{urllib.parse.quote(str(self.id), safe='')}")
        self.state = "stopped"
        return res

    def __enter__(self) -> "Sandbox":
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        try:
            self.destroy()
        except Exception:
            pass

    def __repr__(self) -> str:
        db_info = f", db_port={self.db_port}" if self.has_db else ""
        return f"<Sandbox id='{self.id}' runtime='{self.runtime}' state='{self.state}'{db_info}>"

