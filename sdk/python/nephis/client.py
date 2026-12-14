"""Ananke HTTP Client using standard library urllib."""

import json
import time
import os
import urllib.error
import urllib.parse
import urllib.request
import ssl
from typing import Any, Dict, List, Optional


def _build_ssl_context() -> ssl.SSLContext:
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context()


_DEFAULT_SSL_CTX = _build_ssl_context()

ISOLATION_MODES = ("logical", "process")
LAB_GRANTS = ("fork_read", "fork_grade")
DATABASE_ENGINES = ("postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant")


def _assert_isolation_mode(value: Optional[str]) -> None:
    if value is not None and value not in ISOLATION_MODES:
        raise ValueError('invalid isolation_mode; must be "logical" or "process"')


def _assert_execution_mode(value: Optional[str]) -> None:
    if value is not None and value != "sandbox":
        raise ValueError(f'execution_mode must be "sandbox"; got {value!r}.')


def _assert_lab_grants(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(g not in LAB_GRANTS for g in value)):
        raise ValueError(f'grants must be a subset of ["fork_read", "fork_grade"]; got {value!r}.')


def _assert_databases(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(str(d).lower() not in DATABASE_ENGINES for d in value)):
        raise ValueError(f'databases must be a subset of ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]; got {value!r}.')


def _branch_payload(
    name: Optional[str] = None,
    parent_branch: Optional[str] = None,
    isolation_mode: Optional[str] = None,
    execution_mode: Optional[str] = None,
    databases: Optional[List[str]] = None,
    grants: Optional[List[str]] = None,
) -> Dict[str, Any]:
    _assert_isolation_mode(isolation_mode)
    _assert_execution_mode(execution_mode)
    _assert_lab_grants(grants)
    _assert_databases(databases)
    payload: Dict[str, Any] = {}
    if name is not None:
        payload["name"] = name
    if parent_branch is not None:
        payload["parent_branch"] = parent_branch
    if isolation_mode is not None:
        payload["isolation_mode"] = isolation_mode
    if execution_mode is not None:
        payload["execution_mode"] = execution_mode
    if databases is not None:
        payload["databases"] = databases
    if grants is not None:
        payload["grants"] = grants
    return payload

from .exceptions import (
    APIError,
    AuthenticationError,
    InsufficientCreditsError,
    RateLimitError,
    ServiceUnavailableError,
    RequestTimeoutError,
    AnankeConnectionError,
    EscalationRequiredException,
    SQLError,
    SandboxNotFoundError,
)
from .sandbox import ExecResult, Sandbox
from .license import LicenseAuthority, LicenseToken
from .webhooks import WebhookManager
from .finops import FinOpsManager
from .diagnostics import DiagnosticsManager
from ._obs import (
    DebugHook,
    attach_warnings,
    emit_debug_event,
    extract_error_fields,
    extract_warnings,
    generate_request_id,
    get_header_ci,
)
from .bus import SpeculationBus
from .speculate import SpeculationEngine, SpeculationResult



class SandboxManager:
    """Manages creation, retrieval, and listing of Ananke sandboxes."""

    def __init__(self, client: "Client"):
        self._client = client

    def create(
        self,
        runtime: str = "silicon",
        with_db: bool = False,
        memory_mb: int = 512,
        cpu_quota_pct: int = 100,
        tenant_id: Optional[str] = None,
        execution_mode: str = "sandbox",
        isolation_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
    ) -> Sandbox:
        """Provision a new isolated sandbox instance. execution_mode is "sandbox" only."""
        _assert_execution_mode(execution_mode)
        _assert_isolation_mode(isolation_mode)
        _assert_databases(databases)
        payload: Dict[str, Any] = {
            "runtime": runtime,
            "execution_mode": execution_mode,
            "with_db": with_db,
            "memory_mb": memory_mb,
            "cpu_quota_pct": cpu_quota_pct,
            "tenant_id": tenant_id or "default"
        }
        if isolation_mode is not None:
            payload["isolation_mode"] = isolation_mode
        if databases is not None:
            payload["databases"] = databases
        data = self._client._request("POST", "/v1/sandboxes", body=payload)
        return Sandbox(self._client, data)

    def get(self, sandbox_id: str) -> Sandbox:
        """Retrieve an existing sandbox by ID."""
        data = self._client._request("GET", f"/v1/sandboxes/{urllib.parse.quote(str(sandbox_id), safe='')}")
        return Sandbox(self._client, data)

    def list(self) -> List[Sandbox]:
        """List all active, frozen, or managed sandboxes."""
        data = self._client._request("GET", "/v1/sandboxes")
        if isinstance(data, dict):
            raw_items = data.get("sandboxes") or data.get("projects") or data.get("items") or []
            items = raw_items if isinstance(raw_items, list) else []
        elif isinstance(data, list):
            items = data
        else:
            items = []
        return [Sandbox(self._client, item) for item in items if isinstance(item, dict)]

    def destroy(self, sandbox_id: str) -> Dict[str, Any]:
        """Destroy a sandbox by ID."""
        return self._client._request("DELETE", f"/v1/sandboxes/{urllib.parse.quote(str(sandbox_id), safe='')}")


class Client:
    """Ananke Control Plane Client."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        timeout: float = 120.0,
        api_key: Optional[str] = None,
        license_key: Optional[str] = None,
        request_id: Optional[str] = None,
        debug_hook: Optional[DebugHook] = None,
    ):
        from nephis.auth import resolve_base_url, resolve_api_key
        self.base_url = resolve_base_url(base_url)
        self.timeout = timeout
        self.api_key = resolve_api_key(api_key, base_url=self.base_url)
        self.authority = LicenseAuthority(token=license_key or os.environ.get("NEPHIS_LICENSE_KEY", os.environ.get("ANANKE_LICENSE_KEY")))
        self.default_request_id = request_id
        self.debug_hook = debug_hook
        self.last_request_id: str = ""
        self.last_warnings: List[str] = []
        
        # Core MicroVM Sandboxes
        self.sandboxes = SandboxManager(self)
        try:
            from eschaton.client import EschatonClient
            self.eschaton = EschatonClient(
                base_url=self.base_url,
                api_key=self.api_key,
                timeout=self.timeout,
                request_id=self.default_request_id,
                debug_hook=self.debug_hook,
            )
        except Exception:
            self.eschaton = None
        self.execute = self.eschaton
        self.agentEnv = AgentEnvManager(self)
        self.agent_env = self.agentEnv
        
        # Ananke Series Infrastructure Engines
        self.webhooks = WebhookManager(self, self.authority)
        self.finops = FinOpsManager(self, self.authority)
        self.diagnostics = DiagnosticsManager(self, self.authority)

        # Architectural Glue: Speculation Bus and Multiverse DSL
        self.bus = SpeculationBus()
        self.speculation_engine = SpeculationEngine(self.bus)

    def get_events(self, target: Optional[str] = None, limit: int = 50) -> Any:
        """Return the tenant's server-measured command journal, unchanged.

        Fields that were not measured are returned as null by the server; this
        method never substitutes a placeholder value.
        """
        params: Dict[str, str] = {"limit": str(max(1, min(int(limit), 200)))}
        if target:
            params["target"] = target
        return self._request("GET", "/v1/events?" + urllib.parse.urlencode(params))

    def reliability(self, limit: int = 25) -> Dict[str, Any]:
        """Fetch real-time tenant-scoped platform reliability, upstream Tier 1/2 status, and recent request traces."""
        clamped = max(1, min(100, int(limit)))
        return self._request("GET", f"/v1/user/reliability?limit={clamped}")

    def user_metrics(self) -> Dict[str, Any]:
        """Fetch tenant-scoped usage metrics and execution analytics."""
        return self._request("GET", "/v1/user/metrics")

    def health(self) -> Dict[str, Any]:
        """Probe public gateway health (GET /healthz)."""
        return self.diagnostics.health()

    def readyz(self, refresh: bool = False) -> Dict[str, Any]:
        """Probe gateway readiness (GET /readyz). Never discards 503 JSON payloads."""
        return self.diagnostics.readyz(refresh=refresh)

    def livez(self) -> Dict[str, Any]:
        """Probe gateway liveness (GET /livez)."""
        return self._request("GET", "/livez")

    def whoami(self) -> Dict[str, Any]:
        """Inspect current authenticated identity and tenant ceilings (GET /api/v1/auth/whoami)."""
        return self._request("GET", "/api/v1/auth/whoami")

    def get_account(self) -> Dict[str, Any]:
        """Fetch authenticated tenant account status (GET /v1/account)."""
        return self._request("GET", "/v1/account")

    def get_account_usage(self) -> Dict[str, Any]:
        """Fetch authenticated tenant credit balance and daily quota usage (GET /v1/account/usage)."""
        return self._request("GET", "/v1/account/usage")

    def get_user_quotas(self) -> Dict[str, Any]:
        """Fetch tenant resource quotas (GET /api/v1/user/quotas)."""
        return self._request("GET", "/api/v1/user/quotas")

    def get_recent_logs(self, project: Optional[str] = None, limit: Optional[int] = None) -> Any:
        """Fetch recent tenant-scoped gateway logs (GET /api/v1/logs/recent).

        The server requires a project query parameter; pass project= (slug or id) to use it.
        """
        params: Dict[str, str] = {}
        if project: params["project"] = project
        if limit is not None: params["limit"] = str(limit)
        qs = "?" + urllib.parse.urlencode(params) if params else ""
        return self._request("GET", f"/api/v1/logs/recent{qs}")

    def get_endpoints(self) -> Any:
        """Discover public gateway endpoint catalog (GET /v1/endpoints)."""
        return self._request("GET", "/v1/endpoints")

    def get_rate_card(self) -> Any:
        """Fetch billing rate card (GET /v1/billing/rate-card)."""
        return self._request("GET", "/v1/billing/rate-card")

    def get_sandbox_telemetry(self, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        """Fetch sandbox telemetry (GET /api/v1/user/sandboxes/telemetry)."""
        qs = f"?sandbox_id={urllib.parse.quote(sandbox_id)}" if sandbox_id else ""
        return self._request("GET", f"/api/v1/user/sandboxes/telemetry{qs}")

    def get_project_metrics(self, project_id: str) -> Dict[str, Any]:
        """Fetch tenant-scoped project analytics (GET /api/v1/analytics/overview)."""
        return self._request("GET", f"/api/v1/analytics/overview?project_id={urllib.parse.quote(project_id)}")

    def report_client_log(
        self,
        level: str,
        message: str,
        *,
        portal: str = "",
        error: str = "",
        request_id: str = "",
        status: int = 0,
        method: str = "",
        url: str = "",
        latency_ms: int = 0,
        meta: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """Submit a client-side diagnostic log (POST /v1/telemetry/client-logs)."""
        return self.diagnostics.report_client_log(
            level,
            message,
            portal=portal,
            error=error,
            request_id=request_id,
            status=status,
            method=method,
            url=url,
            latency_ms=latency_ms,
            meta=meta,
        )

    def doctor(self, *, refresh: bool = False, include_endpoints: bool = False) -> Dict[str, Any]:
        """Run the 7-step non-admin, zero-credit diagnostic matrix."""
        return self.diagnostics.doctor(refresh=refresh, include_endpoints=include_endpoints)

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        extra_headers: Optional[Dict[str, str]] = None,
        request_id: Optional[str] = None,
    ) -> Any:
        url = f"{self.base_url}{path}"
        data = None
        headers = {
            "Accept": "application/json",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
            headers["X-API-Key"] = str(self.api_key)
        if extra_headers:
            headers.update(extra_headers)

        sent_req_id = (
            request_id
            or get_header_ci(headers, "X-Request-ID")
            or getattr(self, "default_request_id", None)
            or generate_request_id("nephis")
        )
        headers["X-Request-ID"] = sent_req_id
        self.last_request_id = sent_req_id
        self.last_warnings = []

        if method.upper() == "POST" and "Idempotency-Key" not in headers and "idempotency-key" not in headers:
            import uuid as _uuid
            headers["Idempotency-Key"] = str(_uuid.uuid4())
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        started = time.monotonic()
        emit_debug_event(
            getattr(self, "debug_hook", None),
            {"phase": "request", "service": "nephis", "method": method.upper(), "url": url, "request_id": sent_req_id},
        )

        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=_DEFAULT_SSL_CTX) as response:
                duration_ms = int((time.monotonic() - started) * 1000)
                resp_req_id = get_header_ci(response.headers, "X-Request-ID") or sent_req_id
                self.last_request_id = resp_req_id
                resp_bytes = response.read()
                if not resp_bytes:
                    warnings = extract_warnings(headers=response.headers)
                    self.last_warnings = warnings
                    emit_debug_event(
                        getattr(self, "debug_hook", None),
                        {"phase": "response", "service": "nephis", "method": method.upper(), "url": url, "status_code": response.status, "duration_ms": duration_ms, "request_id": resp_req_id, "warnings": warnings},
                    )
                    return {"_warnings": warnings} if warnings else {}
                parsed = json.loads(resp_bytes.decode("utf-8"))
                warnings = extract_warnings(headers=response.headers, body=parsed)
                self.last_warnings = warnings
                attach_warnings(parsed, warnings)
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {"phase": "response", "service": "nephis", "method": method.upper(), "url": url, "status_code": response.status, "duration_ms": duration_ms, "request_id": resp_req_id, "warnings": warnings},
                )
                return parsed
        except urllib.error.HTTPError as e:
            duration_ms = int((time.monotonic() - started) * 1000)
            err_body = e.read().decode("utf-8", errors="replace")
            info = extract_error_fields(e.code, err_body, headers=e.headers, sent_request_id=sent_req_id, service="nephis")
            err_msg = info["message"] or err_body
            err_code = info["error_code"]
            req_id = info["request_id"]
            retry_after = info["retry_after"]
            remediation = info["remediation"]
            warnings = info["warnings"]
            self.last_request_id = req_id
            self.last_warnings = warnings
            emit_debug_event(
                getattr(self, "debug_hook", None),
                {"phase": "error", "service": "nephis", "method": method.upper(), "url": url, "status_code": e.code, "duration_ms": duration_ms, "request_id": req_id, "error_code": err_code, "warnings": warnings},
            )

            common_kwargs = dict(
                response_body=err_body,
                request_id=req_id,
                error_code=err_code,
                remediation=remediation,
                service="nephis",
                warnings=warnings,
            )
            if e.code == 404 and "sandbox" in path:
                raise SandboxNotFoundError(err_msg, status_code=404, **common_kwargs) from e
            elif "sql" in path and e.code != 200:
                raise SQLError(err_msg, status_code=e.code, **common_kwargs) from e
            elif e.code in (401, 403):
                raise AuthenticationError(err_msg, status_code=e.code, **common_kwargs) from e
            elif e.code == 402:
                raise InsufficientCreditsError(err_msg, status_code=402, **common_kwargs) from e
            elif e.code == 429:
                raise RateLimitError(err_msg, status_code=429, retry_after=retry_after, **common_kwargs) from e
            elif e.code == 503:
                raise ServiceUnavailableError(err_msg, status_code=503, **common_kwargs) from e
            else:
                raise APIError(err_msg, status_code=e.code, retry_after=retry_after, **common_kwargs) from e
        except urllib.error.URLError as e:
            duration_ms = int((time.monotonic() - started) * 1000)
            is_to = "timed out" in str(e.reason).lower()
            emit_debug_event(
                getattr(self, "debug_hook", None),
                {"phase": "error", "service": "nephis", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": duration_ms, "request_id": sent_req_id, "error_code": "REQUEST_TIMEOUT" if is_to else "CONNECTION_ERROR"},
            )
            if is_to:
                raise RequestTimeoutError(f"Request timed out after {self.timeout}s: {path}", request_id=sent_req_id, service="nephis") from e
            raise AnankeConnectionError(url=url, reason=str(e.reason), request_id=sent_req_id, service="nephis") from e
        except TimeoutError as e:
            duration_ms = int((time.monotonic() - started) * 1000)
            emit_debug_event(
                getattr(self, "debug_hook", None),
                {"phase": "error", "service": "nephis", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": duration_ms, "request_id": sent_req_id, "error_code": "REQUEST_TIMEOUT"},
            )
            raise RequestTimeoutError(f"Request timed out after {self.timeout}s: {path}", request_id=sent_req_id, service="nephis") from e

    def run_code(self, code: str, language: str = "python") -> ExecResult:
        """Helper to run code in an ephemeral sandbox and destroy it immediately."""
        import base64
        lang = language.lower()
        b64 = base64.b64encode(code.encode("utf-8")).decode("ascii")
        runners = {
            "python": f"python3 -c \"import base64; exec(base64.b64decode('{b64}').decode('utf-8'))\"",
            "py": f"python3 -c \"import base64; exec(base64.b64decode('{b64}').decode('utf-8'))\"",
            "javascript": f"node -e \"eval(Buffer.from('{b64}','base64').toString('utf-8'))\"",
            "node": f"node -e \"eval(Buffer.from('{b64}','base64').toString('utf-8'))\"",
            "js": f"node -e \"eval(Buffer.from('{b64}','base64').toString('utf-8'))\"",
            "typescript": f"printf '%s' '{b64}' | base64 -d > /tmp/main.ts && npx -y tsx /tmp/main.ts",
            "ts": f"printf '%s' '{b64}' | base64 -d > /tmp/main.ts && npx -y tsx /tmp/main.ts",
            "bash": f"printf '%s' '{b64}' | base64 -d | bash",
            "sh": f"printf '%s' '{b64}' | base64 -d | sh",
            "c": f"printf '%s' '{b64}' | base64 -d > /tmp/main.c && gcc -O2 /tmp/main.c -o /tmp/a.out && /tmp/a.out",
            "cpp": f"printf '%s' '{b64}' | base64 -d > /tmp/main.cpp && g++ -O2 -std=c++20 /tmp/main.cpp -o /tmp/a.out && /tmp/a.out",
            "go": f"printf '%s' '{b64}' | base64 -d > /tmp/main.go && go run /tmp/main.go",
            "rust": f"printf '%s' '{b64}' | base64 -d > /tmp/main.rs && rustc -O /tmp/main.rs -o /tmp/a.out && /tmp/a.out",
            "java": f"printf '%s' '{b64}' | base64 -d > /tmp/Main.java && javac /tmp/Main.java && java -cp /tmp Main",
        }
        cmd = runners.get(lang)
        if not cmd:
            raise ValueError(f"Unsupported sandbox language: {language!r}")
        sbx = self.sandboxes.create(runtime="silicon", memory_mb=256)
        try:
            return sbx.exec(cmd)
        finally:
            try:
                sbx.destroy()
            except Exception:
                pass

    def upgrade_to_thanaton(
        self,
        session_or_state: Optional[Any] = None,
        runtime: str = "silicon",
        memory_mb: int = 512,
        with_db: bool = False,
        **kwargs
    ) -> Sandbox:
        """Seamlessly transitions execution from an in-memory Tier 0 session to an isolated Thanaton sandbox,
        re-hydrating preserved session state (variables, memory) inside the new sandbox."""
        sbx = self.sandboxes.create(runtime=runtime, memory_mb=memory_mb, with_db=with_db, **kwargs)

        state = {}
        if isinstance(session_or_state, dict):
            state = session_or_state
        elif hasattr(session_or_state, "serialized_state"):
            state = getattr(session_or_state, "serialized_state", {})
        elif hasattr(session_or_state, "env"):
            state = getattr(session_or_state, "env", {})

        if state:
            import shlex
            prelude_code = self._generate_state_hydration_code(state)
            sbx.exec(f"python3 -c {shlex.quote(prelude_code)}")

        return sbx

    @staticmethod
    def _generate_state_hydration_code(state: Dict[str, Any]) -> str:
        """Serializes session state dictionary into executable guest Python definitions."""
        lines = ["# Re-hydrated Tier 0 State from Eschaton Session"]
        for k, v in state.items():
            if not k.isidentifier():
                continue
            if isinstance(v, dict) and "type" in v and "value" in v:
                val = v["value"]
            else:
                val = v
            lines.append(f"{k} = {repr(val)}")
        return "\n".join(lines)


    def speculate(
        self,
        candidates: List[Any],
        test_command: str = "pytest",
        repo: Optional[str] = None,
        base_commit: Optional[str] = None,
        base_snapshot: Optional[str] = None,
        timeout_ms: int = 10000,
        strategy: str = "FASTEST_PASSING",
        auto_hot_swap: bool = False,
    ) -> Dict[str, Any]:
        """Physical-State MCTS: Evaluates candidate code patches across parallel sandboxes
        and CoW database branches. Timing is reported per run; no fixed latency is published."""
        normalized_candidates = []
        for i, c in enumerate(candidates):
            if isinstance(c, str):
                normalized_candidates.append({"id": f"patch_{i+1}", "patch": c, "strategy": "default"})
            elif isinstance(c, dict):
                cand_id = c.get("id", f"patch_{i+1}")
                patch = c.get("patch", c.get("code", ""))
                strat = c.get("strategy", "default")
                normalized_candidates.append({"id": str(cand_id), "patch": patch, "strategy": strat})

        payload = {
            "repo": repo or "workspace",
            "base_commit": base_commit or "HEAD",
            "base_snapshot": base_snapshot or "db_base",
            "candidates": normalized_candidates,
            "test_command": test_command,
            "timeout_ms": timeout_ms,
            "strategy": strategy,
            "auto_hot_swap": auto_hot_swap,
        }

        try:
            return self._request("POST", "/api/v1/speculate", body=payload)
        except Exception as exc:
            raise RuntimeError("speculate failed: %s. No result was measured." % exc)
    # -------------------------------------------------------------
    # 5 Commercial Production Avenues (v2.0 Full Suite)
    # -------------------------------------------------------------

    def ci_accelerate(
        self,
        changed_symbols: Optional[List[str]] = None,
        test_suite_size: int = 500,
        enable_quarantine: bool = True,
        vm_snapshot_key: Optional[str] = None
    ) -> Dict[str, Any]:
        """Avenue 1: CI/CD Integration Test Accelerator v2.0"""
        payload = {
            "changed_symbols": changed_symbols or ["service.DBConnect"],
            "test_suite_size": test_suite_size,
            "enable_quarantine": enable_quarantine,
            "vm_snapshot_key": vm_snapshot_key or "snap-ci-default"
        }
        raise NotImplementedError("ci/accelerate endpoint is not implemented by the control plane")
    def db_branch(
        self,
        tenant_id: str = "tenant-enterprise-prod",
        target_lsn: str = "16/B374D848",
        mask_pii: bool = True,
        reap_ttl_hours: int = 2
    ) -> Dict[str, Any]:
        """Avenue 2: Self-Hosted On-Prem Database Branching v2.0"""
        payload = {
            "tenant_id": tenant_id,
            "target_lsn": target_lsn,
            "mask_pii": mask_pii,
            "reap_ttl_hours": reap_ttl_hours
        }
        raise NotImplementedError("db/branch endpoint is not implemented by the control plane; use MnemonClient.branch_database()")
    def socket_handover(
        self,
        canary_weight_pct: int = 15,
        in_flight_requests: int = 25,
        listen_sockets: int = 8
    ) -> Dict[str, Any]:
        """Avenue 3: Socket Handover & Hot-Reload Fabric v2.0"""
        payload = {
            "canary_weight_pct": canary_weight_pct,
            "in_flight_requests": in_flight_requests,
            "listen_sockets": listen_sockets
        }
        raise NotImplementedError("socket/handover endpoint is not implemented by the control plane")
    def microvm_runner(
        self,
        guest_ram_mb: int = 64,
        sandboxes_count: int = 120,
        subcore_quota_milli: int = 100
    ) -> Dict[str, Any]:
        """Avenue 4: Serverless sandbox runner v2.0 (timing reported per run)"""
        payload = {
            "guest_ram_mb": guest_ram_mb,
            "sandboxes_count": sandboxes_count,
            "subcore_quota_milli": subcore_quota_milli
        }
        raise NotImplementedError("runner/execute endpoint is not implemented by the control plane")
    def finops_optimize(
        self,
        traffic_tb: float = 10.0,
        volumes_count: int = 2
    ) -> Dict[str, Any]:
        """Avenue 5: Cloud Platform FinOps & Wire Matrix v2.0"""
        payload = {
            "traffic_tb": traffic_tb,
            "volumes_count": volumes_count
        }
        raise NotImplementedError("finops/optimize endpoint is not implemented by the control plane")
    # -------------------------------------------------------------
    # 8 Frontier Research Breakthroughs (P0, P1, P2, P3 Full Suite)
    # -------------------------------------------------------------

    def catalyzer_fork(self, template_id: str = "tpl-python-3.12", sandbox_count: int = 120) -> Dict[str, Any]:
        """P0 Thanaton: Catalyzer Physical Frame Sharing (SOSP '24).
        Deduplicates immutable physical memory pages across sandboxes. Memory benefit: Not measured."""
        payload = {"template_id": template_id, "sandbox_count": sandbox_count}
        raise NotImplementedError("frontier/catalyzer/fork endpoint is not implemented by the control plane")
    def ktls_sockmap_handover(self, conn_id: str = "sockmap-live-tls-01", target_gen: str = "gen-v2") -> Dict[str, Any]:
        """P0 Acheron: In-Kernel kTLS + eBPF SockMap Splicing (NSDI '25 / USENIX ATC '25).
        Migrates active TLS 1.3 TCP streams inside kernel; dropped packets / TLS renegotiation: Not measured (no fixed figure published)."""
        payload = {"conn_id": conn_id, "target_gen": target_gen}
        raise NotImplementedError("frontier/ktls/handover endpoint is not implemented by the control plane")
    def deltabranch_fork(self, tenant_id: str = "tenant-core-prod", branch_count: int = 20, lsn: int = 5000) -> Dict[str, Any]:
        """P1 Mnemon-DB: B-Tree Delta Trails & Warm Buffer Pool Grafting (VLDB '25 / SIGMOD '24 Neon).
        Copy-on-branch database branches graft parent shared buffer pools for forks; disk I/O: Not measured (no fixed figure published)."""
        payload = {"tenant_id": tenant_id, "branch_count": branch_count, "lsn": lsn}
        raise NotImplementedError("frontier/deltabranch/fork endpoint is not implemented by the control plane")
    def rdt_partition_cache(self, sandbox_count: int = 120, arch: str = "auto") -> Dict[str, Any]:
        """P1 Hyperion: NUMA-Aware Intel RDT / ARM MPAM L3 Cache Partitioning (EuroSys '25 Cachier).
        Aims to limit stall latency by carving dedicated L3 cache ways and memory bandwidth; stall latency: Not measured (no fixed figure published)."""
        payload = {"sandbox_count": sandbox_count, "arch": arch}
        raise NotImplementedError("frontier/rdt/partition endpoint is not implemented by the control plane")
    def nvme_predicate_pushdown(self, tenant_id: str = "tenant-analytics", rows: int = 500000, value: int = 42) -> Dict[str, Any]:
        """P2 Lethe: In-Storage eBPF Predicate Pushdown via io_uring_cmd (SIGMOD '25 PushdownStorage).
        Direct columnar block filtering pushes SQL WHERE evaluation into NVMe controllers (> throughput)."""
        payload = {"tenant_id": tenant_id, "rows": rows, "value": value}
        raise NotImplementedError("frontier/nvme/pushdown endpoint is not implemented by the control plane")
    def specfuzz_synthesize(self, vector_count: int = 100000) -> Dict[str, Any]:
        """P2: Coverage-Guided Evolutionary Micro-Fuzzing with 64KB AFL Bitmap (OSDI '24 SpecFuzz).
        Synthesizes evolutionary test vectors in < ."""
        payload = {"vector_count": vector_count}
        raise NotImplementedError("frontier/specfuzz/synthesize endpoint is not implemented by the control plane")
    def vdso_deterministic_schedule(self, sandbox_id: str = "sbx-kronos-01", seed: int = 9876543210, thread_count: int = 8) -> Dict[str, Any]:
        """P3 Kronos: VDSO Unmapping & Concurrency Thread Permuter (OSDI '24 Hermit).
        Forces all time reads through hypervisor trap table and permutes mutex sequences for race reproduction."""
        payload = {"sandbox_id": sandbox_id, "seed": seed, "thread_count": thread_count}
        raise NotImplementedError("frontier/vdso/schedule endpoint is not implemented by the control plane")
    def rdma_cluster_commit(self, node_count: int = 100, tx_count: int = 10) -> Dict[str, Any]:
        """P3 atomic Coordinator: RDMA One-Sided Cluster Coordination (OSDI '24 FaRM v3 / FastCommit).
        Executes distributed two-phase commits across cloud nodes; timing is reported only if measured by the provider."""
        payload = {"node_count": node_count, "tx_count": tx_count}
        raise NotImplementedError("frontier/rdma/commit endpoint is not implemented by the control plane")
    def race(
        self,
        candidates: List[Dict[str, Any]],
        problem_id: str = "patch-race",
        strategy: str = "FASTEST_PASSING",
        timeout_ms: int = 15000,
    ) -> Dict[str, Any]:
        """Execute parallel multi-candidate speculative branch race across ephemeral sandboxes.
        The fastest passing candidate wins and commits; losing candidate branches are instantly reaped."""
        payload = {
            "problem_id": problem_id,
            "strategy": strategy,
            "timeout_ms": timeout_ms,
            "candidates": candidates,
        }
        try:
            return self._request("POST", "/api/v1/speculate/race", body=payload)
        except Exception as exc:
            raise RuntimeError("race failed: %s. No result was measured." % exc)
    def rewind_database(
        self,
        target_lsn: str = "16/B374D848",
        tenant_id: Optional[str] = None,
        target_time: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Fork an isolated database branch from historical PostgreSQL WAL in (point-in-time recovery)."""
        payload: Dict[str, Any] = {"target_lsn": target_lsn}
        if tenant_id:
            payload["tenant_id"] = tenant_id
        if target_time:
            payload["target_time"] = target_time
        try:
            return self._request("POST", "/v1/sandboxes/wal/rewind", body=payload)
        except Exception as exc:
            raise RuntimeError("rewind_database failed: %s. No result was measured." % exc)

    # ------------------------------------------------------------------
    # Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Mesh
    # ------------------------------------------------------------------

    def prewarm_cohort(
        self,
        count: int,
        name: Optional[str] = None,
        template: str = "python",
        runtime: str = "python",
        db_engine: Optional[str] = None,
        profile: Optional[str] = None,
        external_ids: Optional[List[str]] = None,
        webhook_url: Optional[str] = None,
        webhook_secret: Optional[str] = None,
        cohort_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"count": count, "template": template, "runtime": runtime}
        if cohort_id:
            payload["cohort_id"] = cohort_id
        if name:
            payload["name"] = name
        if db_engine:
            payload["db_engine"] = db_engine
        if profile:
            payload["profile"] = profile
        if external_ids is not None:
            payload["external_ids"] = external_ids
        if webhook_url:
            payload["webhook_url"] = webhook_url
        if webhook_secret:
            payload["webhook_secret"] = webhook_secret
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request("POST", "/v1/cohorts/prewarm", body=payload, extra_headers=headers)

    def get_cohort(self, cohort_id: str) -> Dict[str, Any]:
        return self._request("GET", f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}")

    def get_cohort_fleet(self, cohort_id: str) -> Dict[str, Any]:
        return self._request("GET", f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}/fleet")

    def cohort_slot_action(self, cohort_id: str, slot_id: str, action: str) -> Dict[str, Any]:
        return self._request(
            "POST",
            f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}/slots/{urllib.parse.quote(slot_id, safe='')}/{urllib.parse.quote(action, safe='')}",
        )

    def teardown_cohort(self, cohort_id: str) -> Dict[str, Any]:
        return self._request("POST", f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}/teardown")

    def submit_job(
        self,
        kind: str = "code",
        payload: Optional[Dict[str, Any]] = None,
        cohort_id: Optional[str] = None,
        external_id: Optional[str] = None,
        target_url: Optional[str] = None,
        webhook_url: Optional[str] = None,
        webhook_secret: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"kind": kind}
        if payload is not None:
            body["payload"] = payload
        if cohort_id:
            body["cohort_id"] = cohort_id
        if external_id:
            body["external_id"] = external_id
        if target_url:
            body["target_url"] = target_url
        if webhook_url:
            body["webhook_url"] = webhook_url
        if webhook_secret:
            body["webhook_secret"] = webhook_secret
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request("POST", "/v1/jobs/submit", body=body, extra_headers=headers)

    def get_job(self, job_id: str) -> Dict[str, Any]:
        return self._request("GET", f"/v1/jobs/{urllib.parse.quote(job_id, safe='')}")

    def get_jobs_leaderboard(self, cohort_id: Optional[str] = None, limit: Optional[int] = None) -> Dict[str, Any]:
        params = {}
        if cohort_id:
            params["cohort_id"] = cohort_id
        if limit is not None:
            params["limit"] = str(limit)
        qs = f"?{urllib.parse.urlencode(params)}" if params else ""
        return self._request("GET", f"/v1/jobs/leaderboard{qs}")

    @staticmethod
    def _admin_secret_or_raise(path: str, admin_secret: Optional[str] = None) -> Dict[str, str]:
        secret = admin_secret or os.environ.get("THANATON_ADMIN_SECRET") or os.environ.get("NEPHIS_ADMIN_SECRET")
        if not secret:
            raise NotImplementedError(f"Capability '{path}' requires admin credentials (admin_secret / THANATON_ADMIN_SECRET); no operation was performed.")
        return {"X-Admin-Secret": secret}

    def get_runtime_profile(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        headers = self._admin_secret_or_raise("/v1/admin/profile", admin_secret)
        return self._request("GET", "/v1/admin/profile", extra_headers=headers)

    def set_runtime_profile(
        self,
        profile: str,
        cohort_id: Optional[str] = None,
        admin_secret: Optional[str] = None,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"profile": profile}
        if cohort_id:
            body["cohort_id"] = cohort_id
        headers = self._admin_secret_or_raise("/v1/admin/profile", admin_secret)
        return self._request("POST", "/v1/admin/profile", body=body, extra_headers=headers)

    def list_mesh_nodes(self, kind: Optional[str] = None, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        headers = self._admin_secret_or_raise("/v1/internal/nodes", admin_secret)
        qs = f"?kind={urllib.parse.quote(kind, safe='')}" if kind else ""
        return self._request("GET", f"/v1/internal/nodes{qs}", extra_headers=headers)

    def get_slot_live_metrics(self, slug: str) -> Dict[str, Any]:
        return self._request("GET", f"/api/v1/projects/{urllib.parse.quote(slug, safe='')}/metrics")

    def reset_project_workspace(self, slug: str) -> Dict[str, Any]:
        return self._request("POST", f"/api/v1/projects/{urllib.parse.quote(slug, safe='')}/reset-workspace")

    # ── Self-Service Auth, API Keys, Stream Tickets & GitHub OAuth ─────────

    def list_api_keys(self) -> Dict[str, Any]:
        return self._request("GET", "/v1/auth/keys")

    def create_api_key(
        self,
        name: str,
        environment: Optional[str] = None,
        rate_limit_rps: Optional[int] = None,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"name": name}
        if environment:
            body["environment"] = environment
        if rate_limit_rps is not None:
            body["rate_limit_rps"] = rate_limit_rps
        return self._request("POST", "/v1/auth/keys", body=body)

    def revoke_api_key(self, key_id: str) -> Dict[str, Any]:
        return self._request("DELETE", f"/v1/auth/keys/{urllib.parse.quote(key_id, safe='')}")

    def refresh_session(self) -> Dict[str, Any]:
        return self._request("POST", "/v1/auth/session/refresh")

    def create_stream_ticket(self, scope: str = "*") -> Dict[str, Any]:
        return self._request("POST", "/v1/auth/stream-ticket", body={"scope": scope})

    def list_github_repos(self) -> Any:
        return self._request("GET", "/v1/github/repos")

    def list_github_branches(self, owner: str, repo: str) -> Any:
        return self._request(
            "GET",
            f"/v1/github/repos/{urllib.parse.quote(owner, safe='')}/{urllib.parse.quote(repo, safe='')}/branches",
        )

    def create_project_branch(
        self,
        project_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /api/v1/projects/{id}/branches."""
        return self._request(
            "POST",
            f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/branches",
            body=_branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants),
        )

    def create_project_branch_v1(
        self,
        project_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /v1/projects/{id}/branches."""
        return self._request(
            "POST",
            f"/v1/projects/{urllib.parse.quote(project_id, safe='')}/branches",
            body=_branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants),
        )

    def create_lab_branch(
        self,
        lab_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a lab branch via POST /api/v1/labs/{id}/branches. grants may contain "fork_read" and/or "fork_grade"."""
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches",
            body=_branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants),
        )

    def grade_lab_branch(
        self,
        lab_id: str,
        branch: str,
        command: Optional[str] = None,
        http_path: Optional[str] = None,
        http_assertions: Optional[Any] = None,
        sql_assertions: Optional[Any] = None,
        **extra: Any,
    ) -> Dict[str, Any]:
        """Grade a lab branch via POST /api/v1/labs/{id}/branches/{branch}/grade."""
        payload: Dict[str, Any] = dict(extra)
        if command is not None:
            payload["command"] = command
        if http_path is not None:
            payload["http_path"] = http_path
        if http_assertions is not None:
            payload["http_assertions"] = http_assertions
        if sql_assertions is not None:
            payload["sql_assertions"] = sql_assertions
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches/{urllib.parse.quote(branch, safe='')}/grade",
            body=payload,
        )


class AgentEnvManager:
    """Composite Speculative Parallel Agent Sandbox (Code + 6-DB + Eschaton Grader)."""

    def __init__(self, client: "Client"):
        self.client = client

    def up(
        self,
        *,
        name: Optional[str] = None,
        base_env_id: Optional[str] = None,
        project_id: Optional[str] = None,
        parent_branch: Optional[str] = None,
        branch_name: Optional[str] = None,
        runtime: Optional[str] = None,
        template: Optional[str] = None,
        databases: Optional[List[str]] = None,
        db_projects: Optional[Dict[str, str]] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        _assert_isolation_mode(isolation_mode)
        _assert_execution_mode(execution_mode)
        _assert_lab_grants(grants)
        _assert_databases(databases)
        payload: Dict[str, Any] = {}
        if name:
            payload["name"] = name
        if base_env_id:
            payload["base_env_id"] = base_env_id
        if project_id:
            payload["project_id"] = project_id
        if parent_branch:
            payload["parent_branch"] = parent_branch
        if branch_name:
            payload["branch_name"] = branch_name
        if runtime:
            payload["runtime"] = runtime
        if template:
            payload["template"] = template
        if databases is not None:
            payload["databases"] = databases
        if db_projects is not None:
            payload["db_projects"] = db_projects
        if isolation_mode is not None:
            payload["isolation_mode"] = isolation_mode
        if execution_mode is not None:
            payload["execution_mode"] = execution_mode
        if grants is not None:
            payload["grants"] = grants
        return self.client._request("POST", "/v1/agent-env/up", body=payload)

    def checkpoint(self, env_id: str) -> Dict[str, Any]:
        return self.client._request(
            "POST",
            f"/v1/agent-env/{urllib.parse.quote(env_id, safe='')}/checkpoint",
            body={},
        )

    def rollback(self, env_id: str, checkpoint_id: str) -> Dict[str, Any]:
        return self.client._request(
            "POST",
            f"/v1/agent-env/{urllib.parse.quote(env_id, safe='')}/rollback",
            body={"checkpoint_id": checkpoint_id},
        )

    def speculate(
        self,
        base_env_id: str,
        candidates: List[Dict[str, Any]],
        *,
        verify_command: Optional[str] = None,
        eschaton_suite: Optional[str] = None,
        keep_winner: bool = True,
        timeout_sec: int = 30,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "base_env_id": base_env_id,
            "candidates": candidates,
            "keep_winner": keep_winner,
            "timeout_sec": timeout_sec,
        }
        if verify_command:
            payload["verify_command"] = verify_command
        if eschaton_suite:
            payload["eschaton_suite"] = eschaton_suite
        return self.client._request("POST", "/v1/agent-env/speculate", body=payload)
