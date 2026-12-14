"""
Nephis SDK: ephemeral execution substrate for isolated compute & database work.
Execution is code in -> execute -> done; copies/branches are created on demand
from a base/parent and released after use (Nephis Execute for ephemeral runs;
Nephis Preview for hosted copies). Same features on trial and paid keys;
only credit balance and limits differ.
Provides native bindings for sandboxing, deterministic storage, and speculative execution.
"""

import os
from typing import Optional, Dict, Any, List

from thanaton.client import Client as ThanatonClient, Sandbox as ThanatonSandbox
from thanaton.exceptions import (
    ThanatonError,
    ThanatonConnectionError,
    APIError,
    ExecutionTimeoutError,
    SandboxNotFoundError,
    SQLError,
    EscalationRequiredException,
)

from nephis.client import AgentEnvManager
from nephis.auth import (
    resolve_base_url,
    resolve_api_key,
    load_stored_credentials,
    save_credentials,
    bootstrap_agent_key,
)

__version__ = "1.1.1"

class AdminManager:
    """Cluster administration & emergency security killswitch manager."""
    def __init__(self, client: 'NephisClient'):
        self.client = client

    def quarantine(self, tenant_id: str, reason: str = "Emergency security isolation trigger", freeze_sandboxes: bool = True) -> Dict[str, Any]:
        return self.client._request("POST", "/api/v1/admin/tenants/quarantine", body={
            "tenant_id": tenant_id,
            "reason": reason,
            "operator": "nephis-python-sdk",
            "freeze_sandbox": freeze_sandboxes,
        })

    def unquarantine(self, tenant_id: str) -> Dict[str, Any]:
        return self.client._request("POST", "/api/v1/admin/tenants/unquarantine", body={"tenant_id": tenant_id})

    def list_quarantined(self) -> List[str]:
        result = self.client._request("GET", "/api/v1/admin/tenants/quarantined")
        tenants = result.get("quarantined_tenants", []) if isinstance(result, dict) else []
        return [str(item) for item in tenants]

    def list_nodes(self) -> List[Dict[str, Any]]:
        raise NotImplementedError("The provider API does not expose a node inventory endpoint.")


class SpecBoxManager:
    """Green Paper 10 (ATC '25 SpecBox): Token-Stream Interception Sandbox Pre-warming."""
    def __init__(self, client: 'NephisClient'):
        self.client = client

    def warm(self, language: str = "python", memory_mb: int = 128, tenant_id: str = "tenant-default") -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose a SpecBox warm endpoint.")


class OZZManager:
    """Green Paper 11 (SOSP '24 OZZ Best Paper): In-Vivo PMU Permutation Fuzzing for Concurrency Races."""
    def __init__(self, client: 'NephisClient'):
        self.client = client

    def fuzz(self, target_command: str = "go test -race ./...", iterations: int = 50, thread_count: int = 4) -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose an OZZ fuzz endpoint.")


class LazyLogManager:
    """Green Paper 12 (SOSP '24 LazyLog Best Paper): Decoupled WAL Ingest Ring Buffer."""
    def __init__(self, client: 'NephisClient'):
        self.client = client

    def append(self, tenant_id: str, record_type: str = "WAL_RECORD_TX_COMMIT", payload: str = "") -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose a LazyLog append endpoint.")


class AnvilManager:
    """Green Paper 13 (OSDI '24 Anvil Best Paper): Formally Bounded Ranked Controller Liveness."""
    def __init__(self, client: 'NephisClient'):
        self.client = client

    def verify(self, controller_name: str = "nephis-sandbox-reconciler", initial_rank: int = 8) -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose an Anvil verification endpoint.")


class ResearchManager:
    """Research Paper Verification Manager for 13 Commodity Green Systems Papers."""
    def __init__(self, client: 'NephisClient'):
        self.client = client

    def verify(self) -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose a research verification endpoint.")


class NephisClient(ThanatonClient):
    """Nephis client for ephemeral execution, with multi-dock support and alias bridges."""
    def __init__(self, base_url: Optional[str] = None, api_key: Optional[str] = None, timeout: float = 120.0, admin_secret: Optional[str] = None, request_id: Optional[str] = None, debug_hook: Optional[Any] = None):
        resolved_base_url = resolve_base_url(base_url)
        resolved_api_key = resolve_api_key(api_key, base_url=resolved_base_url)
        super().__init__(base_url=resolved_base_url, api_key=resolved_api_key, timeout=timeout, admin_secret=admin_secret, request_id=request_id, debug_hook=debug_hook)
        self.admin = AdminManager(self)
        self.specbox = SpecBoxManager(self)
        self.ozz = OZZManager(self)
        self.lazylog = LazyLogManager(self)
        self.anvil = AnvilManager(self)
        self.research = ResearchManager(self)
        self.agentEnv = AgentEnvManager(self)
        self.agent_env = self.agentEnv
        self.execute = self.eschaton

    # ── Reliability, self-service keys, stream tickets, GitHub (parity with
    # nephis.client.Client, which NephisClient does not inherit) ──
    def reliability(self, limit: int = 25) -> Dict[str, Any]:
        return self._request("GET", f"/v1/user/reliability?limit={int(limit)}")

    def user_metrics(self) -> Dict[str, Any]:
        return self._request("GET", "/v1/user/metrics")

    def list_api_keys(self) -> Dict[str, Any]:
        return self._request("GET", "/v1/auth/keys")

    def create_api_key(self, name: str, environment: Optional[str] = None, rate_limit_rps: Optional[int] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"name": name}
        if environment:
            body["environment"] = environment
        if rate_limit_rps is not None:
            body["rate_limit_rps"] = rate_limit_rps
        return self._request("POST", "/v1/auth/keys", body=body)

    def revoke_api_key(self, key_id: str) -> Dict[str, Any]:
        import urllib.parse as _up
        return self._request("DELETE", f"/v1/auth/keys/{_up.quote(key_id, safe='')}")

    def refresh_session(self) -> Dict[str, Any]:
        return self._request("POST", "/v1/auth/session/refresh")

    def create_stream_ticket(self, scope: str = "*") -> Dict[str, Any]:
        return self._request("POST", "/v1/auth/stream-ticket", body={"scope": scope})

    def stream_url(self, scope: str = "logs:stream") -> str:
        """Build an authenticated SSE URL with a fresh single-use ticket appended."""
        import urllib.parse as _up
        ticket = self.create_stream_ticket(scope).get("ticket", "")
        path = "/api/v1/telemetry/stream" if scope == "telemetry:stream" else "/api/v1/logs/stream"
        return f"{self.base_url}{path}?ticket={_up.quote(ticket, safe='')}"

    def list_github_repos(self) -> Any:
        return self._request("GET", "/v1/github/repos")

    def list_github_branches(self, owner: str, repo: str) -> Any:
        import urllib.parse as _up
        return self._request("GET", f"/v1/github/repos/{_up.quote(owner, safe='')}/{_up.quote(repo, safe='')}/branches")

    def fast_batch(self, language_id: int, source_code: str, tests: List[Dict[str, str]]) -> Dict[str, Any]:
        """
        Executes up to 50 testcases through the metered /v1/execute endpoint.
        Returns the server's raw result and propagates API or billing errors.
        """
        if not 1 <= len(tests) <= 50:
            raise ValueError("tests must contain between 1 and 50 test cases")
        tests_slice = tests[:50]
        return self.eschaton.batch_execute(
            source_code=source_code,
            tests=tests_slice,
            language_id=language_id,
        )


# Canonical NEPHIS aliases
Client = NephisClient
NephisError = ThanatonError
NephisConnectionError = ThanatonConnectionError
NephisAPIError = APIError

# Try optional sub-engine imports for unified convenience
try:
    from mnemon import MnemonClient, TenantStatus, QueryResult, MnemonException
except ImportError:
    pass

try:
    from eschaton import EschatonClient, EschatonError
except ImportError:
    pass

__all__ = [
    "NephisClient",
    "Client",
    "ThanatonClient",
    "ThanatonSandbox",
    "EschatonClient",
    "EschatonError",
    "NephisError",
    "NephisConnectionError",
    "NephisAPIError",
    "AdminManager",
    "SpecBoxManager",
    "OZZManager",
    "LazyLogManager",
    "AnvilManager",
    "ResearchManager",
    "resolve_base_url",
    "resolve_api_key",
    "load_stored_credentials",
    "save_credentials",
    "bootstrap_agent_key",
    "__version__",
]
