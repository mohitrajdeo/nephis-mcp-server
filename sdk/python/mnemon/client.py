import os
import json
import re
import time
from typing import Union, Any, Callable, Dict, List, Optional
from nephis.retry import RetryConfig, should_retry_http_status, is_method_retryable, compute_retry_delay
from nephis._obs import (
    attach_warnings,
    build_safe_url,
    emit_debug_event,
    extract_error_fields,
    extract_warnings,
    generate_request_id,
    get_header_ci,
    remediation_for_status,
)
from urllib.parse import quote, urlparse
import uuid

import requests


def _resolve_verify():
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ca_bundle
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return False
    return True


_session = requests.Session()
_session.verify = _resolve_verify()

ISOLATION_MODES = ("logical", "process")
LAB_GRANTS = ("fork_read", "fork_grade")
DATABASE_ENGINES = ("postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant")

DATABASE_ENV_VAR_BY_ENGINE = {
    "postgres": "DATABASE_URL",
    "mysql": "MYSQL_URL",
    "mariadb": "MYSQL_URL",
    "mongodb": "MONGO_URL",
    "mongo": "MONGO_URL",
    "redis": "REDIS_URL",
    "sqlite": "SQLITE_PATH",
    "qdrant": "QDRANT_URL",
}


def normalize_isolation_mode(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    norm = str(value).strip().lower()
    if norm == "database":
        norm = "logical"
    if norm not in ISOLATION_MODES:
        raise ValueError('invalid isolation_mode; must be "logical" or "process"')
    return norm


def assert_isolation_mode(value: Optional[str]) -> None:
    normalize_isolation_mode(value)


def assert_execution_mode(value: Optional[str]) -> None:
    if value is not None and value != "sandbox":
        raise ValueError(f'execution_mode must be "sandbox"; got {value!r}.')


def assert_lab_grants(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(g not in LAB_GRANTS for g in value)):
        raise ValueError(f'grants must be a subset of ["fork_read", "fork_grade"]; got {value!r}.')


def assert_databases(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(str(d).lower() not in DATABASE_ENGINES for d in value)):
        raise ValueError(f'databases must be a subset of ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]; got {value!r}.')


def database_env_var_name(engine: str) -> str:
    """Env var the backend injects for an engine. Raises for unknown engines; never invents a var."""
    name = DATABASE_ENV_VAR_BY_ENGINE.get(str(engine or "").lower())
    if not name:
        raise ValueError(f'Unsupported database engine "{engine}"; supported engines are postgres, mysql, mongodb, redis, sqlite, qdrant.')
    return name


def build_database_env(bindings: List[Dict[str, Any]], engines: Optional[List[str]] = None) -> Dict[str, str]:
    """Selective env map from server-returned bindings.

    Only engines in ``engines`` (when given) are included, using the
    server-provided env_var_name/endpoint_url values verbatim. Raises when a
    selected engine has no binding instead of inventing a value.
    """
    by_engine: Dict[str, Dict[str, Any]] = {}
    for binding in bindings or []:
        if isinstance(binding, dict) and isinstance(binding.get("engine"), str) and binding.get("endpoint_url"):
            by_engine[binding["engine"].lower()] = binding
    env: Dict[str, str] = {}
    if engines is not None:
        for eng in engines:
            key = str(eng).lower()
            binding = by_engine.get(key) or by_engine.get("mongodb" if key == "mongo" else "mysql" if key == "mariadb" else key)
            if binding is None:
                raise ValueError(f'No database binding returned for selected engine "{eng}"; refusing to invent an env value.')
            env[binding.get("env_var_name") or database_env_var_name(binding["engine"])] = binding["endpoint_url"]
        return env
    for binding in by_engine.values():
        env[binding.get("env_var_name") or database_env_var_name(binding["engine"])] = binding["endpoint_url"]
    return env


class MnemonException(Exception):
    """Raised when a Mnemon-DB API call fails."""

    def __init__(
        self,
        message: str,
        status_code: Optional[int] = None,
        response_body: Optional[str] = None,
        request_id: Optional[str] = None,
        error_code: Optional[str] = None,
        retry_after: Optional[int] = None,
        remediation: Optional[str] = None,
        service: str = "mnemon",
        warnings: Optional[List[str]] = None,
    ):
        trace_part = f" [request_id={request_id}]" if request_id and f"request_id={request_id}" not in message else ""
        super().__init__(f"{message}{trace_part}")
        self.status_code = status_code
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.service = service or "mnemon"
        self.remediation = remediation or remediation_for_status(status_code, response_body or "", service="mnemon")
        self.warnings = list(warnings) if warnings else []


class QueryResult:
    def __init__(self, output: str, duration_ms: float, error: Optional[str] = None):
        self.output = output
        self.duration_ms = duration_ms
        self.error = error

    def __repr__(self):
        return f"<QueryResult duration_ms={self.duration_ms:.2f}ms error={self.error}>"


class TenantStatus:
    def __init__(self, data: Any):
        if isinstance(data, str):
            data = {"tenant_id": data}
        elif not isinstance(data, dict):
            data = {}
        self.tenant_id: str = data.get("tenant_id") or data.get("id") or data.get("name") or ""
        self.state: str = data.get("state") or data.get("status") or "ACTIVE"
        self.port: int = data.get("port", 0)
        self.pid: int = data.get("pid", 0)
        self.wake_count: int = data.get("wake_count", 0)
        self.active_conns: int = data.get("active_conns") or data.get("active_connections") or 0
        self.last_active: str = data.get("last_active", "")
        self.cgroup_path: str = data.get("cgroup_path", "")

    def is_frozen(self) -> bool:
        return self.state in ("paused", "stopped")

    def __repr__(self):
        status = "FROZEN ()" if self.is_frozen() else "RUNNING"
        return f"<Tenant '{self.tenant_id}' [{status}] port={self.port}>"


class MnemonClient:
    """Official Python SDK for Mnemon-DB Multi-Tenant Serverless PostgreSQL Platform.

    Supports:
      - Zero-Copy XFS Reflink Branching
      - Schema Diff (501/not implemented per API_REFERENCE) & Branch Reset
      - Continuous Point-in-Time Recovery (PITR) via Lethe WAL Replay
      - ParadeDB BM25 & PostgreSQL tsvector Full-Text Search
      - Managed PostgREST RESTful Data API Engine (/rest/v1/...)
      - Branching S3-Compatible Copy-on-Write Object Storage (/storage/v1/...)
      - Scale-to-Zero (wakeup latency: Not measured; no fixed figure published)
    """

    def __init__(
        self,
        api_url: Optional[str] = None,
        api_key: Optional[str] = None,
        proxy_host: Optional[str] = None,
        proxy_port: int = 5432,
        timeout: Optional[float] = None,
        admin_secret: Optional[str] = None,
        request_id: Optional[str] = None,
        debug_hook: Optional[Callable[[Dict[str, Any]], None]] = None,
        retry_config: Optional[RetryConfig] = None,
    ):
        self.api_url = (api_url or os.getenv("MNEMON_API_URL") or "https://db.theeducode.com").rstrip("/")
        self.api_key = api_key or os.getenv("MNEMON_API_KEY") or os.getenv("NEPHIS_API_KEY")
        # Default to the API host, not loopback: 127.0.0.1 is only correct for
        # an explicit local tunnel and poisoned external connection strings.
        self.proxy_host = proxy_host or urlparse(self.api_url).hostname or "127.0.0.1"
        self.proxy_port = proxy_port
        self.timeout = timeout
        self.admin_secret = admin_secret or os.getenv("MNEMON_ADMIN_SECRET")
        self.default_request_id = request_id
        self.debug_hook = debug_hook
        self.last_request_id: str = ""
        self.last_warnings: List[str] = []
        self.retry_config: RetryConfig = retry_config or RetryConfig()

    def _t(self, default: float) -> float:
        """Per-call timeout floor: an explicit client timeout raises the floor."""
        return max(default, self.timeout) if self.timeout else default

    def _guard_admin(self, path: str) -> Dict[str, str]:
        # Admin-only /v1/admin/* surface (kill/reap/quarantine): fail closed
        # locally unless an admin secret is configured, instead of a raw 403.
        if not self.admin_secret:
            raise NotImplementedError(f"Capability '{path}' requires admin credentials (MnemonClient admin_secret); no operation was performed.")
        headers = self._idem_headers()
        headers["X-Admin-Secret"] = self.admin_secret
        return headers

    def _idem_headers(self) -> Dict[str, str]:
        headers = self._headers()
        headers["Idempotency-Key"] = str(uuid.uuid4())
        return headers

    def close(self) -> None:
        """Close underlying HTTP resources if owned by this client."""
        return None

    def __enter__(self) -> "MnemonClient":
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.close()

    def _headers(self, extra: Optional[Dict[str, str]] = None, request_id: Optional[str] = None) -> Dict[str, str]:
        headers = {
            "User-Agent": "Mnemon-SDK/2.0.0 (Windows NT 10.0; Win64; x64) Nephis/Unified",
            "Accept": "application/json"
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
            headers["X-API-Key"] = self.api_key
        if extra:
            headers.update(extra)
        sent_req_id = (
            request_id
            or get_header_ci(headers, "X-Request-ID")
            or getattr(self, "default_request_id", None)
            or generate_request_id("mnemon")
        )
        headers["X-Request-ID"] = sent_req_id
        self.last_request_id = sent_req_id
        return headers

    def _send(self, method: str, url: str, **kwargs) -> requests.Response:
        # Deduplicate single-valued gateway scope query params (HPP -> 403)
        if kwargs.get("params") is not None or "?" in url:
            extra_params = kwargs.pop("params", None)
            if isinstance(extra_params, dict):
                # Preserve base URL + deduplicated query string
                parsed_u = urlparse(url)
                base_part = f"{parsed_u.scheme}://{parsed_u.netloc}" if parsed_u.scheme else ""
                rel_part = parsed_u.path + (f"?{parsed_u.query}" if parsed_u.query else "")
                url = build_safe_url(base_part, rel_part, extra_params) if base_part else build_safe_url("", rel_part, extra_params)
            elif extra_params is not None:
                kwargs["params"] = extra_params
        hdrs = dict(kwargs.get("headers") or self._headers())
        sent_req_id = get_header_ci(hdrs, "X-Request-ID") or getattr(self, "default_request_id", None) or generate_request_id("mnemon")
        hdrs["X-Request-ID"] = sent_req_id
        _explicit_empty_idem = any(
            k.lower() == "idempotency-key" and not str(v).strip()
            for k, v in hdrs.items()
        )
        if _explicit_empty_idem:
            for k in list(hdrs.keys()):
                if k.lower() == "idempotency-key":
                    del hdrs[k]
        elif method.upper() == "POST" and not get_header_ci(hdrs, "Idempotency-Key"):
            hdrs["Idempotency-Key"] = str(uuid.uuid4())
        kwargs["headers"] = hdrs
        self.last_request_id = sent_req_id
        self.last_warnings = []
        retry_cfg = getattr(self, "retry_config", None) or RetryConfig()
        max_attempts = max(1, int(retry_cfg.max_retries) + 1)
        resp = None
        duration_ms = 0
        for attempt in range(max_attempts):
            started = time.monotonic()
            emit_debug_event(
                getattr(self, "debug_hook", None),
                {"phase": "request", "service": "mnemon", "method": method.upper(), "url": url, "request_id": sent_req_id, "attempt": attempt + 1},
            )
            try:
                resp = getattr(_session, method.lower())(url, **kwargs)
            except requests.Timeout as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {"phase": "error", "service": "mnemon", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": duration_ms, "request_id": sent_req_id, "error_code": "REQUEST_TIMEOUT"},
                )
                raise MnemonException(
                    f"Mnemon request timed out: {e}",
                    status_code=0,
                    request_id=sent_req_id,
                    error_code="REQUEST_TIMEOUT",
                    service="mnemon",
                ) from e
            except requests.RequestException as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {"phase": "error", "service": "mnemon", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": duration_ms, "request_id": sent_req_id, "error_code": "CONNECTION_ERROR"},
                )
                if attempt < retry_cfg.max_retries and is_method_retryable(method, hdrs):
                    delay = compute_retry_delay(attempt, config=retry_cfg)
                    if delay is not None:
                        retry_cfg.sleep_fn(delay)
                        continue
                raise MnemonException(
                    f"Mnemon connection error: {e}",
                    status_code=0,
                    request_id=sent_req_id,
                    error_code="CONNECTION_ERROR",
                    service="mnemon",
                ) from e
            duration_ms = int((time.monotonic() - started) * 1000)
            retry_after_hdr = get_header_ci(resp.headers, "Retry-After")
            delay = (
                None
                if resp.status_code in (501, 504, 507)
                else should_retry_http_status(
                    resp.status_code,
                    method,
                    hdrs,
                    attempt,
                    config=retry_cfg,
                    retry_after=retry_after_hdr,
                )
            )
            if delay is not None:
                retry_cfg.sleep_fn(delay)
                continue
            break
        resp_req_id = get_header_ci(resp.headers, "X-Request-ID") or sent_req_id
        self.last_request_id = resp_req_id
        setattr(resp, "_mnemon_sent_request_id", sent_req_id)
        parsed_body = None
        try:
            parsed_body = resp.json()
        except Exception:
            parsed_body = None
        warnings = extract_warnings(headers=resp.headers, body=parsed_body)
        self.last_warnings = warnings
        emit_debug_event(
            getattr(self, "debug_hook", None),
            {
                "phase": "response" if resp.ok else "error",
                "service": "mnemon",
                "method": method.upper(),
                "url": url,
                "status_code": resp.status_code,
                "duration_ms": duration_ms,
                "request_id": resp_req_id,
                "warnings": warnings,
            },
        )
        return resp

    def list_databases(self) -> List[TenantStatus]:
        """List all managed tenant database instances and their runtime states."""
        resp = self._send("GET", f"{self.api_url}/v1/projects", headers=self._headers(), timeout=self._t(10))
        if resp.status_code in (404, 405):
            resp = self._send("GET", f"{self.api_url}/api/v1/projects", headers=self._headers(), timeout=self._t(10))
        if resp.status_code in (404, 405):
            resp = self._send("GET", f"{self.api_url}/v1/status", headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error(f"Failed to list databases", resp)
        data = resp.json()
        if isinstance(data, dict):
            raw_items = data.get("projects") or data.get("tenants") or data.get("items") or []
            items = raw_items if isinstance(raw_items, list) else [data]
        elif isinstance(data, list):
            items = data
        else:
            items = []
        return [TenantStatus(item) for item in items if isinstance(item, (dict, str))]

    def create_database(
        self,
        tenant_id: str,
        memory_mb: int = 256,
        vcpus: int = 2,
        engine: str = "postgres",
        expires_at: Optional[str] = None,
        ttl_seconds: Optional[int] = None,
        metadata: Optional[Dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Provision a tenant on any supported engine via the live daemon API.
        Defaults Postgres reservation to 256 MB and supports expires_at (RFC3339 UTC)
        or ttl_seconds (persisted into metadata.expires_at for automatic reaping).
        """
        eng = engine.lower()
        meta: Dict[str, Any] = dict(metadata) if metadata else {}
        resolved_expires_at = expires_at or meta.get("expires_at")
        if resolved_expires_at:
            meta["expires_at"] = resolved_expires_at
        if eng == "sqlite":
            path = "/v1/sqlite/tenants"
            payload: Dict[str, Any] = {"tenant_id": tenant_id}
        elif eng == "redis":
            path = "/v1/redis/tenants"
            payload = {"tenant_id": tenant_id, "max_memory_mb": memory_mb}
        elif eng == "mongodb":
            path = "/v1/mongodb/tenants"
            payload = {"tenant_id": tenant_id, "memory_max_mb": memory_mb}
        elif eng == "qdrant":
            path = "/v1/qdrant/tenants"
            payload = {"tenant_id": tenant_id}
        else:
            path = "/v1/tenants/provision"
            payload = {
                "tenant_id": tenant_id,
                "engine": eng,
                "memory_mb": memory_mb,
                "vcpus": vcpus,
            }
        if resolved_expires_at:
            payload["expires_at"] = resolved_expires_at
        if ttl_seconds is not None:
            payload["ttl_seconds"] = ttl_seconds
        if meta:
            payload["metadata"] = meta
        extra = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        resp = self._send(
            "POST",
            f"{self.api_url}{path}",
            json=payload,
            headers=self._headers(extra),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Provision failed", resp)
        data = resp.json()
        return data

    def create_project(
        self,
        name: str,
        engine: str = "postgres",
        memory_mb: Optional[int] = None,
        expires_at: Optional[str] = None,
        ttl_seconds: Optional[int] = None,
        metadata: Optional[Dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a Mnemon control-plane project via POST /v1/projects.
        Defaults Postgres reservation to 256 MB and supports expires_at / ttl_seconds
        for automatic capacity reaping by ReapFailedOrExpiredProjects.
        """
        eng = str(engine or "postgres").strip().lower()
        resolved_mem = memory_mb if memory_mb is not None else (256 if eng == "postgres" else None)
        payload: Dict[str, Any] = {"name": name, "engine": eng}
        if resolved_mem is not None:
            payload["memory_mb"] = resolved_mem
        meta: Dict[str, Any] = dict(metadata) if metadata else {}
        resolved_expires_at = expires_at or meta.get("expires_at")
        if resolved_expires_at:
            payload["expires_at"] = resolved_expires_at
            meta["expires_at"] = resolved_expires_at
        if ttl_seconds is not None:
            payload["ttl_seconds"] = ttl_seconds
        if meta:
            payload["metadata"] = meta
        extra = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        resp = self._send(
            "POST",
            f"{self.api_url}/v1/projects",
            json=payload,
            headers=self._headers(extra),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error("Create project failed", resp)
        return resp.json()

    def project_sql(
        self,
        project_id: str,
        query: str,
        branch: Optional[str] = None,
        branch_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Execute unified SQL (postgres, mysql, sqlite) via POST /v1/projects/{id}/sql
        (routes through /v1/db/v1/projects/{id}/sql on Nephis Gateway).
        Accepts both `branch` and `branch_id` aliases.
        """
        resolved_branch = branch or branch_id
        payload: Dict[str, Any] = {"query": query}
        if resolved_branch:
            payload["branch"] = resolved_branch
            payload["branch_id"] = resolved_branch
        extra = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        resp = self._send(
            "POST",
            f"{self.api_url}/v1/projects/{quote(project_id, safe='')}/sql",
            json=payload,
            headers=self._headers(extra),
            timeout=self._t(60),
        )
        if not resp.ok:
            self._raise_http_error("Project SQL query failed", resp)
        return resp.json()

    def delete_database(self, tenant_id: str) -> Dict[str, Any]:
        """Delete a provisioned tenant database."""
        encoded_id = quote(tenant_id, safe="")
        resp = self._send("DELETE", 
            f"{self.api_url}/v1/tenants/{encoded_id}",
            headers=self._headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Delete failed", resp)
        return resp.json()

    @staticmethod
    def _lsn_to_int(target_lsn: Any) -> int:
        if isinstance(target_lsn, str) and "/" in target_lsn:
            hi, lo = target_lsn.split("/", 1)
            return (int(hi, 16) << 32) | int(lo, 16)
        return int(target_lsn, 0) if isinstance(target_lsn, str) else int(target_lsn)

    def branch_database(
        self,
        tenant_id: str,
        new_branch: str,
        parent_branch: str = "main",
        mask_pii: bool = False,
        target_lsn: Optional[str] = None,
        engine: str = "postgres",
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a block-level Copy-on-Write (CoW) database branch via the tenant route POST /v1/tenants/branch.

        ``isolation_mode`` is "logical" or "process" (free tier: "logical"
        only, enforced by the backend); ``execution_mode`` is "sandbox" only;
        ``databases`` selectively binds engines for env injection; ``grants``
        may contain "fork_read" and/or "fork_grade". Optional fields are sent
        only when provided. For control-plane project IDs use
        create_project_branch() (POST /v1/projects/{id}/branches) instead.
        Branch-creation latency: Not measured; no fixed figure published.
        Billable: credit-metered per request.
        """
        eng = str(engine or "postgres").strip().lower()
        if eng == "postgresql":
            eng = "postgres"
        elif eng == "mariadb":
            eng = "mysql"
        if eng not in ("postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"):
            raise ValueError(
                f'Unsupported database engine "{engine}"; supported engines are postgres, mysql, mongodb, redis, sqlite, qdrant.'
            )
        norm_iso = normalize_isolation_mode(isolation_mode)
        assert_execution_mode(execution_mode)
        assert_lab_grants(grants)
        assert_databases(databases)
        # Tenant route: create_database() provisions an engine tenant, not a
        # control-plane project, so route each engine to its daemon branch endpoint.
        if eng in ("mongodb", "redis", "sqlite", "qdrant"):
            payload: Dict[str, Any] = {
                "parent_tenant": tenant_id,
                "new_branch": new_branch,
            }
            if norm_iso is not None:
                payload["isolation_mode"] = norm_iso
            path = f"/v1/{eng}/tenants/branch"
        else:
            payload = {
                "tenant_id": tenant_id,
                "new_branch": new_branch,
                "parent_branch": parent_branch,
                "engine": eng,
            }
            if mask_pii:
                payload["mask_pii"] = True
            if target_lsn:
                payload["target_lsn"] = self._lsn_to_int(target_lsn)
            if norm_iso is not None:
                payload["isolation_mode"] = norm_iso
            if execution_mode is not None:
                payload["execution_mode"] = execution_mode
            if databases is not None:
                payload["databases"] = databases
            if grants is not None:
                payload["grants"] = grants
            path = "/v1/tenants/branch"
        resp = self._send(
            "POST",
            f"{self.api_url}{path}",
            json=payload,
            headers=self._idem_headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Branching failed", resp)
        data = resp.json()
        return data

    def branch_tenant_database(
        self,
        tenant_id: str,
        new_branch: str,
        parent_branch: str = "main",
        target_lsn: Optional[str] = None,
        engine: str = "postgres",
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Explicit alias for branch_database() (tenant route POST /v1/tenants/branch)."""
        return self.branch_database(
            tenant_id=tenant_id,
            new_branch=new_branch,
            parent_branch=parent_branch,
            target_lsn=target_lsn,
            engine=engine,
            isolation_mode=isolation_mode,
            execution_mode=execution_mode,
            databases=databases,
            grants=grants,
        )

    def create_project_branch(
        self,
        project_id: str,
        name: Optional[str] = None,
        *,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /v1/projects/{id}/branches (only provided fields are sent)."""
        norm_iso = normalize_isolation_mode(isolation_mode)
        assert_execution_mode(execution_mode)
        assert_lab_grants(grants)
        assert_databases(databases)
        payload: Dict[str, Any] = {}
        if name is not None:
            payload["name"] = name
        if parent_branch is not None:
            payload["parent_branch"] = parent_branch
        if norm_iso is not None:
            payload["isolation_mode"] = norm_iso
        if execution_mode is not None:
            payload["execution_mode"] = execution_mode
        if databases is not None:
            payload["databases"] = databases
        if grants is not None:
            payload["grants"] = grants
        parsed_api = urlparse(self.api_url)
        host_lower = (parsed_api.hostname or "").lower()
        prefix = "/v1/db" if (
            host_lower in ("nephis.theeducode.com", "api.nephis.theeducode.com")
            and not parsed_api.path.rstrip("/").endswith("/v1/db")
        ) else ""
        resp = self._send(
            "POST",
            f"{self.api_url}{prefix}/v1/projects/{quote(project_id, safe='')}/branches",
            json=payload,
            headers=self._idem_headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Branching failed", resp)
        return resp.json()

    def create_branch(
        self,
        tenant_id: str,
        new_branch: str,
        parent_branch: str = "main",
        mask_pii: bool = False,
        target_lsn: Optional[str] = None,
        engine: str = "postgres",
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Alias for branch_database()."""
        return self.branch_database(
            tenant_id=tenant_id,
            new_branch=new_branch,
            parent_branch=parent_branch,
            mask_pii=mask_pii,
            target_lsn=target_lsn,
            engine=engine,
            isolation_mode=isolation_mode,
            execution_mode=execution_mode,
            databases=databases,
            grants=grants,
        )

    def merge_branch(
        self,
        tenant_id: str,
        branch_id: str,
        parent_branch: str = "main",
    ) -> Dict[str, Any]:
        """Fast-forward merge schema migrations from a branch back to parent trunk. Warning: not implemented in this client (raises NotImplementedError; use promote_branch). Billable if/when available: credit-metered per request."""
        raise NotImplementedError("The configured Mnemon API exposes branch promotion, but not branch merge.")

    def schema_diff(self, tenant_id: str, branch_id: str, parent_branch: str = "main") -> Dict[str, Any]:
        """Calculate schema diff and generate migration DDL between a branch and its parent. Warning: endpoint returns 501/not implemented per API_REFERENCE."""
        if parent_branch != "main":
            raise NotImplementedError("The configured branch diff API compares against main only.")
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/branches/{quote(branch_id, safe='')}/diff",
            json={},
            headers=self._headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Schema diff failed", resp)
        return resp.json()

    def reset_branch(self, tenant_id: str, branch_id: str) -> Dict[str, Any]:
        """Reset a branch back to its parent branch state. Warning: destructive — unmerged modifications are discarded. Reset latency: Not measured (measured per request on your workload); no fixed figure published. Billable: credit-metered per request."""
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/branches/{quote(branch_id, safe='')}/reset",
            json={},
            headers=self._headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Branch reset failed", resp)
        return resp.json()

    def time_travel(
        self, tenant_id: str, new_branch: str, target_time: str, parent_branch: str = "main"
    ) -> Dict[str, Any]:
        """Deprecated: PITR / time-travel branch creation is dropped and returns HTTP 410 Gone (PITR_DROPPED). Use explicit Mnemon CoW branches or snapshots instead."""
        if parent_branch != "main":
            raise NotImplementedError("The configured point-in-time API creates branches from main only.")
        payload = {"branch_name": new_branch, "target_time": target_time}
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/branches/time-travel",
            json=payload,
            headers=self._headers(),
            timeout=self._t(60),
        )
        if not resp.ok:
            self._raise_http_error(f"Time travel branch creation failed", resp)
        return resp.json()

    def wal_rewind(self, tenant_id: str, target_lsn: str) -> Any:
        """Deprecated: WAL rewind is dropped; use create_snapshot/restore_snapshot/create_branch or wal_flush."""
        raise NotImplementedError(
            "Point-in-time recovery (PITR) / WAL rewind is deprecated and dropped; "
            "use Mnemon snapshots, CoW branches, or wal_flush instead."
        )

    def wal_flush(
        self,
        project_id: str,
        *,
        branch: str = "main",
        admin_secret: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Trigger a durable WAL flush via POST /v1/internal/wal/flush."""
        extra = {"X-Admin-Secret": admin_secret} if admin_secret else None
        resp = self._send(
            "POST",
            f"{self.api_url}/v1/internal/wal/flush",
            json={"project_id": project_id, "branch": branch},
            headers=self._headers(extra),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error("WAL flush failed", resp)
        return resp.json()

    def search(
        self, tenant_id: str, table: str, query: str, columns: Optional[List[str]] = None
    ) -> Dict[str, Any]:
        """Execute full-text BM25 search (ParadeDB pg_search) with automatic tsvector GIN fallback."""
        raise NotImplementedError("The configured Mnemon control plane does not expose full-text search yet.")

    def storage_put(
        self, tenant_id: str, branch: str, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> Dict[str, Any]:
        """Write an object to branch-isolated S3 Copy-on-Write storage."""
        headers = self._headers({"Content-Type": content_type})
        url = f"{self.api_url}/storage/v1/{quote(tenant_id, safe='')}/{quote(branch, safe='')}/object/{quote(key, safe='')}"
        resp = self._send("PUT", url, data=data, headers=headers, timeout=self._t(60))
        if not resp.ok:
            self._raise_http_error(f"Storage upload failed", resp)
        return resp.json()

    def storage_get(self, tenant_id: str, branch: str, key: str) -> bytes:
        """Read an object from branch-isolated S3 Copy-on-Write storage (reads CoW parent if unmutated)."""
        url = f"{self.api_url}/storage/v1/{quote(tenant_id, safe='')}/{quote(branch, safe='')}/object/{quote(key, safe='')}"
        resp = self._send("GET", url, headers=self._headers(), timeout=self._t(60))
        if not resp.ok:
            self._raise_http_error(f"Storage download failed", resp)
        return resp.content

    def storage_delete(self, tenant_id: str, branch: str, key: str) -> bool:
        """Delete an object from branch-isolated S3 Copy-on-Write storage."""
        url = f"{self.api_url}/storage/v1/{quote(tenant_id, safe='')}/{quote(branch, safe='')}/object/{quote(key, safe='')}"
        resp = self._send("DELETE", url, headers=self._headers(), timeout=self._t(30))
        return resp.ok

    def rest_query(
        self, tenant_id: str, table: str, params: Optional[Dict[str, str]] = None
    ) -> List[Dict[str, Any]]:
        """Query rows via managed PostgREST RESTful Data API engine."""
        url = f"{self.api_url}/rest/v1/{quote(tenant_id, safe='')}/{quote(table, safe='')}"
        resp = self._send("GET", url, params=params, headers=self._headers(), timeout=self._t(30))
        if not resp.ok:
            self._raise_http_error(f"PostgREST query failed", resp)
        try:
            return resp.json()
        except ValueError as e:
            raise MnemonException(f"PostgREST query returned non-JSON response: {resp.text[:200]}", status_code=resp.status_code, response_body=resp.text) from e

    def rest_insert(self, tenant_id: str, table: str, payload: Any) -> Any:
        """Insert rows via managed PostgREST RESTful Data API engine."""
        url = f"{self.api_url}/rest/v1/{quote(tenant_id, safe='')}/{quote(table, safe='')}"
        headers = self._headers({"Content-Type": "application/json"})
        resp = self._send("POST", url, json=payload, headers=headers, timeout=self._t(30))
        if not resp.ok:
            self._raise_http_error(f"PostgREST insert failed", resp)
        try:
            return resp.json()
        except ValueError as e:
            raise MnemonException(f"PostgREST insert returned non-JSON response: {resp.text[:200]}", status_code=resp.status_code, response_body=resp.text) from e

    def query(
        self,
        tenant_id: str,
        sql: str,
        as_of_lsn: Optional[str] = None,
        branch: Optional[str] = None,
        branch_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> QueryResult:
        """Execute SQL against one project. Historical queries need an explicit PITR branch."""
        if as_of_lsn:
            raise NotImplementedError("Historical SQL is not available on the project SQL endpoint; restore a PITR branch first.")
        payload: Dict[str, Any] = {"tenant_id": tenant_id, "query": sql}
        resolved_branch = branch or branch_id
        if resolved_branch:
            payload["branch"] = resolved_branch
            payload["branch_id"] = resolved_branch
        extra = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        resp = self._send(
            "POST",
            f"{self.api_url}/v1/tenants/sql",
            json=payload,
            headers=self._headers(extra),
            timeout=self._t(60),
        )
        if not resp.ok:
            self._raise_http_error(f"SQL query failed", resp)
        data = resp.json()
        if not isinstance(data, dict):
            raise MnemonException("SQL endpoint returned an invalid response")
        output = data.get("output")
        if output is None:
            output = json.dumps(data.get("rows", data), separators=(",", ":"), default=str)
        return QueryResult(
            output=str(output),
            duration_ms=data.get("duration_ms", 0.0),
            error=data.get("error"),
        )

    def freeze(self, tenant_id: str) -> bool:
        """Manually freeze a tenant to idle state via Cgroups v2."""
        resp = self._send("POST", f"{self.api_url}/v1/tenants/freeze", params={"tenant": tenant_id}, headers=self._idem_headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error("Freeze failed", resp)
        return True

    def _raise_http_error(self, prefix: str, resp: requests.Response) -> None:
        sent_req_id = getattr(resp, "_mnemon_sent_request_id", "") or self.last_request_id or ""
        info = extract_error_fields(
            resp.status_code,
            resp.text,
            headers=resp.headers,
            sent_request_id=sent_req_id,
            service="mnemon",
        )
        self.last_request_id = info["request_id"]
        self.last_warnings = info["warnings"]
        resolved_code = info["error_code"] or (
            "FEATURE_DISABLED"
            if resp.status_code == 501
            else "GATEWAY_TIMEOUT"
            if resp.status_code == 504
            else "INSUFFICIENT_STORAGE"
            if resp.status_code == 507
            else ""
        )
        raise MnemonException(
            f"{prefix} ({resp.status_code}): {resp.text}",
            status_code=resp.status_code,
            response_body=resp.text,
            request_id=info["request_id"],
            error_code=resolved_code,
            retry_after=info["retry_after"],
            remediation=info["remediation"],
            service="mnemon",
            warnings=info["warnings"],
        )

    def resume(self, tenant_id: str) -> float:
        """Unfreeze a tenant in pure silicon wakeup. Returns wake duration in ms."""
        resp = self._send("POST", f"{self.api_url}/v1/tenants/unfreeze", params={"tenant": tenant_id}, headers=self._idem_headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error(f"Resume failed", resp)
        return resp.json().get("duration_ms", 0.0)

    def promote_branch(self, tenant_id: str, branch_id: str) -> Dict[str, Any]:
        """Promote a preview branch to the primary production root with zero downtime. Warning: destructive — supersedes the previous primary branch. Billable: credit-metered per request."""
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/branches/{quote(branch_id, safe='')}/promote",
            headers=self._headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Branch promotion failed", resp)
        return resp.json()

    def get_pooler(self, tenant_id: str) -> Dict[str, Any]:
        """Inspect PgBouncer connection pooler state and mode."""
        resp = self._send("GET", f"{self.api_url}/v1/tenants/pooler", params={"tenant_id": tenant_id}, headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/pooler", headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error(f"Failed to get pooler", resp)
        return resp.json()

    def configure_pooler(self, tenant_id: str, pool_mode: str = "transaction", max_pool_size: int = 10) -> Dict[str, Any]:
        """Tune PgBouncer connection pooler parameters. Warning: POST pooler update returns 501 (operator reload); use get_pooler() to inspect status."""
        payload = {"pool_mode": pool_mode, "max_pool_size": max_pool_size}
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/pooler",
            json=payload,
            headers=self._headers(),
            timeout=self._t(10),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to configure pooler", resp)
        return resp.json()

    def list_tables(self, tenant_id: str) -> List[Dict[str, Any]]:
        """Introspect tables and columns for the database cluster."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/tables", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to list tables", resp)
        data = resp.json()
        return data.get("tables", []) if isinstance(data, dict) else data

    def list_extensions(self, tenant_id: str) -> List[Dict[str, Any]]:
        """List available and enabled PostgreSQL extensions (vector, pg_search, postgis)."""
        resp = self._send("GET", f"{self.api_url}/v1/tenants/extensions", params={"tenant": tenant_id}, headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/extensions", headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error(f"Failed to list extensions", resp)
        data = resp.json()
        return data.get("extensions", []) if isinstance(data, dict) else data

    def toggle_extension(self, tenant_id: str, name: str, action: str = "enable") -> Dict[str, Any]:
        """Enable or disable a PostgreSQL extension."""
        payload = {"name": name, "enabled": (action == "enable"), "action": action}
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/extensions",
            json=payload,
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to toggle extension '{name}'", resp)
        return resp.json()

    def get_slow_queries(self, tenant_id: str) -> List[Dict[str, Any]]:
        """Fetch slow query execution diagnostics and cache hit rates."""
        resp = self._send("GET", f"{self.api_url}/v1/tenants/queries/slow", params={"tenant_id": tenant_id}, headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/queries/slow", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to get slow queries", resp)
        data = resp.json()
        return data.get("slow_queries", []) if isinstance(data, dict) else data

    def get_scaling(self, tenant_id: str) -> Dict[str, Any]:
        """Fetch current Aurora Serverless v2 ACU capacity allocation and scale-to-zero state."""
        resp = self._send("GET", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/scaling",
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch scaling configuration", resp)
        return resp.json()

    def configure_ip_allowlist(
        self, tenant_id: str, enabled: bool = True, cidr_rules: Optional[List[Dict[str, str]]] = None
    ) -> Dict[str, Any]:
        """Configure CIDR IP firewall allowlist rules."""
        allowed_ips = []
        for rule in cidr_rules or []:
            cidr = rule.get("cidr") or rule.get("ip")
            if not cidr:
                raise ValueError("each CIDR rule must include a cidr or ip field")
            allowed_ips.append(str(cidr))
        payload = {"enabled": enabled, "allowed_ips": allowed_ips}
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/ip-allowlist",
            json=payload,
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to configure IP allowlist", resp)
        return resp.json()

    def list_webhooks(self, tenant_id: str) -> List[Dict[str, Any]]:
        """List active CDC event webhooks."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/webhooks", headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error(f"Failed to list webhooks", resp)
        data = resp.json()
        return data.get("webhooks", []) if isinstance(data, dict) else data

    def create_webhook(
        self, tenant_id: str, table_name: str, events: List[str], target_url: str, secret: str = ""
    ) -> Dict[str, Any]:
        """Subscribe to Change Data Capture (CDC) events on a table."""
        payload = {"table": table_name, "events": events, "url": target_url, "secret": secret}
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/webhooks",
            json=payload,
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to create webhook", resp)
        return resp.json()

    def get_cdc_stats(self, tenant_id: str) -> Dict[str, Any]:
        """Fetch live Lethe CDC buffer and throughput performance statistics."""
        resp = self._send("GET", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/cdc/stats",
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch CDC stats", resp)
        return resp.json()

    def publish_cdc(
        self,
        tenant_id: str,
        table: str,
        action: str,
        record: Dict[str, Any],
        old_record: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Publish a database row mutation directly to Lethe CDC stream."""
        payload = {
            "table": table,
            "action": action.upper(),
            "record": record,
            "old_record": old_record,
        }
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/cdc/publish",
            json=payload,
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to publish CDC event", resp)
        return resp.json()

    def publish_cdc_event(
        self,
        tenant_id: str,
        table: str,
        action: str,
        data: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Alias for publish_cdc providing 1:1 parameter parity with MCP mnemon_cdc_publish and TypeScript SDK."""
        return self.publish_cdc(tenant_id=tenant_id, table=table, action=action, record=data)

    def stream_cdc(
        self,
        tenant_id: str,
        table: str = "*",
        action: str = "*",
        replay_since: Optional[int] = None,
    ):
        """Yield real-time database mutations as a continuous SSE generator."""
        params = {"table": table, "action": action}
        if replay_since is not None:
            params["replay_since"] = str(replay_since)
        with self._send("GET", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/cdc/stream",
            params=params,
            headers={"Accept": "text/event-stream", **self._headers()},
            stream=True,
            timeout=(10, None),
        ) as resp:
            if not resp.ok:
                self._raise_http_error(f"Failed to connect to CDC stream", resp)
            for line in resp.iter_lines():
                if line:
                    decoded = line.decode("utf-8")
                    if decoded.startswith("data:"):
                        raw_data = decoded[5:].strip()
                        try:
                            yield json.loads(raw_data)
                        except Exception:
                            yield {"raw": raw_data}

    def get_connection_string(
        self, tenant_id: str, user: str = "postgres", password: Optional[str] = None, engine: str = "postgres"
    ) -> str:
        """Build a connection URI only when the caller supplies a real password."""
        eng = (engine or "postgres").lower()
        if eng in ("mysql", "mariadb"):
            if not password:
                raise ValueError("A real database password is required; the SDK will not invent one.")
            return f"mysql://{user}:{password}@{self.proxy_host}:17001/{tenant_id}"
        elif eng == "mongodb":
            return f"mongodb://{self.proxy_host}:27101/{tenant_id}"
        elif eng == "redis":
            return f"redis://{self.proxy_host}:18001"
        elif eng == "sqlite":
            return f"/var/lib/mnemon/sqlite/{tenant_id}/database.db"
        elif eng == "qdrant":
            return f"http://{self.proxy_host}:21001"
        else:
            if not password:
                raise ValueError("A real database password is required; the SDK will not invent one.")
            return f"postgresql://{user}:{password}@{self.proxy_host}:{self.proxy_port}/{tenant_id}?sslmode=require"

    def create_snapshot(self, tenant_id: str, name: Optional[str] = None, branch_id: str = "main") -> Dict[str, Any]:
        """Create a point-in-time snapshot of a database cluster branch."""
        payload = {"name": name or f"snap_{tenant_id}", "branch_id": branch_id}
        resp = self._send("POST", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/snapshots", json=payload, headers=self._idem_headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to create snapshot", resp)
        return resp.json()

    def list_snapshots(self, tenant_id: str) -> List[Dict[str, Any]]:
        """List all snapshots taken on a database cluster."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/snapshots", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to list snapshots", resp)
        return resp.json().get("snapshots", [])

    def restore_snapshot(
        self,
        tenant_id: str,
        snapshot_id: str,
        target_branch: Optional[str] = None,
        engine: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Restore a project snapshot (POST /v1/projects/{id}/snapshots/{snapshot_id}/restore)."""
        if not tenant_id or not str(tenant_id).strip():
            raise ValueError("tenant_id is required")
        if not snapshot_id or not str(snapshot_id).strip():
            raise ValueError("snapshot_id is required")
        payload: Dict[str, Any] = {}
        if target_branch:
            payload["target_branch"] = str(target_branch).strip()
        if engine:
            eng = str(engine).strip().lower()
            if eng not in ("postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"):
                raise ValueError(f"Unsupported engine {eng!r}; expected one of postgres, mysql, sqlite, redis, mongodb, qdrant")
            payload["engine"] = eng
        resp = self._send(
            "POST",
            f"{self.api_url}/v1/projects/{quote(str(tenant_id).strip(), safe='')}/snapshots/{quote(str(snapshot_id).strip(), safe='')}/restore",
            json=payload,
            headers=self._idem_headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error("Failed to restore snapshot", resp)
        return resp.json()

    def get_branch_lineage(self, tenant_id: str) -> Dict[str, Any]:
        """Display visual DAG tree and ancestry of database branches."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/branches/lineage", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch branch lineage", resp)
        return resp.json()

    def reconcile_schema(self, tenant_id: str, branch: str, target_branch: str = "main") -> Dict[str, Any]:
        """Perform 3-way schema reconciliation before merging branch into target."""
        payload = {"target_branch": target_branch}
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/branches/{quote(branch, safe='')}/reconcile",
            json=payload,
            headers=self._headers(),
            timeout=30
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to reconcile schema", resp)
        return resp.json()

    def get_query_advisor(self, tenant_id: str) -> Dict[str, Any]:
        """Inspect slow queries, circuit breaker status, and FinOps index recommendations."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/queries/advisor", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch query advisor", resp)
        return resp.json()

    def start_import(self, tenant_id: str, source_url: str) -> Dict[str, Any]:
        """Initiate database import from Neon or Supabase."""
        payload = {"source_url": source_url}
        resp = self._send("POST", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/import", json=payload, headers=self._idem_headers(), timeout=self._t(30))
        if not resp.ok:
            self._raise_http_error(f"Failed to initiate import", resp)
        return resp.json()

    def get_import_status(self, tenant_id: str) -> Dict[str, Any]:
        """Query current progress and replication lag of active database import."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/import/status", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch import status", resp)
        return resp.json()

    def cutover_import(self, tenant_id: str) -> Dict[str, Any]:
        """Complete cutover and route read/write traffic to Mnemon-DB."""
        resp = self._send("POST", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/import/cutover", headers=self._idem_headers(), timeout=self._t(30))
        if not resp.ok:
            self._raise_http_error(f"Failed to execute cutover", resp)
        return resp.json()

    def configure_vector_quantization(
        self,
        tenant_id: str,
        table: str,
        column: str,
        dimensions: int = 1536,
        quantization_type: str = "PQ",
        disk_spill: bool = True
    ) -> Dict[str, Any]:
        """Configure pgvector + HNSW-PQ vector quantization with disk-spill indexing."""
        payload = {
            "table": table,
            "column": column,
            "dimensions": dimensions,
            "quantization_type": quantization_type,
            "disk_spill": disk_spill
        }
        resp = self._send("POST", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/vector/quantize", json=payload, headers=self._idem_headers(), timeout=self._t(30))
        if not resp.ok:
            self._raise_http_error(f"Failed to configure vector quantization", resp)
        return resp.json()

    def get_vector_quantization_stats(self, tenant_id: str) -> Dict[str, Any]:
        """Fetch memory savings and vector indexing stats across cluster."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/vector/stats", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch vector quantization stats", resp)
        return resp.json()

    def configure_scaling(
        self,
        tenant_id: str,
        min_acu: float = 0.0,
        max_acu: float = 16.0,
        auto_freeze_sec: int = 300,
        scale_to_zero_enabled: Optional[bool] = None,
        tier: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Configure Aurora Serverless v2 ACU auto-scaling boundaries and idle stasis."""
        payload: Dict[str, Any] = {
            "min_acu": min_acu,
            "max_acu": max_acu,
            "idle_suspend_seconds": auto_freeze_sec,
        }
        if scale_to_zero_enabled is not None:
            payload["scale_to_zero_enabled"] = scale_to_zero_enabled
        if tier is not None:
            payload["tier"] = tier
        resp = self._send("POST", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/scaling", json=payload, headers=self._idem_headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to configure scaling", resp)
        return resp.json()

    def kill_query(
        self,
        pid: Optional[int] = None,
        op_id: Optional[Union[str, int]] = None,
        client_id: Optional[Union[str, int]] = None,
        branch: Optional[str] = None,
        project_id: Optional[str] = None,
        engine: Optional[str] = None,
        query_id: Optional[str] = None,
        duration_sec: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Terminate a running query/operation via POST /v1/admin/queries/kill.

        Accepts pid (Postgres/MySQL), op_id (MongoDB), or client_id (Redis),
        plus optional branch, project_id, engine, query_id, or duration_sec.
        """
        payload: Dict[str, Any] = {}
        if pid is not None:
            payload["pid"] = int(pid)
        if op_id is not None and str(op_id).strip() != "":
            payload["op_id"] = str(op_id).strip()
        if client_id is not None and str(client_id).strip() != "":
            payload["client_id"] = str(client_id).strip()
        if branch is not None and str(branch).strip() != "":
            payload["branch"] = str(branch).strip()
        if project_id is not None and str(project_id).strip() != "":
            payload["project_id"] = str(project_id).strip()
        if engine is not None and str(engine).strip() != "":
            eng = str(engine).strip().lower()
            if eng not in ("postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"):
                raise ValueError(f"Unsupported engine {eng!r}; expected one of postgres, mysql, sqlite, redis, mongodb, qdrant")
            payload["engine"] = eng
        if query_id:
            payload["query_id"] = query_id
        if duration_sec is not None:
            payload["duration_sec"] = duration_sec
        if not any(k in payload for k in ("pid", "op_id", "client_id", "query_id", "duration_sec")):
            raise ValueError("Specify at least one target: pid (Postgres/MySQL), op_id (MongoDB), client_id (Redis), query_id, or duration_sec")
        resp = self._send("POST", f"{self.api_url}/v1/admin/queries/kill", json=payload, headers=self._guard_admin("/v1/admin/queries/kill"), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error("Failed to terminate query", resp)
        return resp.json()

    def reap_branches(self, max_age_hours: int = 24, dry_run: bool = False) -> Dict[str, Any]:
        """Prune and reclaim storage extents from orphaned ephemeral branches."""
        payload = {"max_age_hours": max_age_hours, "dry_run": dry_run}
        resp = self._send("POST", f"{self.api_url}/v1/admin/branches/reap", json=payload, headers=self._guard_admin("/v1/admin/branches/reap"), timeout=self._t(30))
        if not resp.ok:
            self._raise_http_error(f"Failed to reap branches", resp)
        return resp.json()

    def quarantine_tenant(self, tenant_id: str, reason: str = "Emergency Security Quarantine", freeze_sandboxes: bool = True) -> Dict[str, Any]:
        """Isolate a tenant database cluster and revoke active tokens."""
        payload = {"reason": reason, "freeze_sandboxes": freeze_sandboxes}
        resp = self._send("POST", f"{self.api_url}/v1/admin/tenants/{quote(tenant_id, safe='')}/quarantine", json=payload, headers=self._guard_admin("/v1/admin/tenants/quarantine"), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to quarantine tenant", resp)
        return resp.json()

    def unquarantine_tenant(self, tenant_id: str) -> Dict[str, Any]:
        """Release a tenant database cluster from quarantine."""
        resp = self._send("POST", f"{self.api_url}/v1/admin/tenants/{quote(tenant_id, safe='')}/unquarantine", headers=self._guard_admin("/v1/admin/tenants/unquarantine"), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to unquarantine tenant", resp)
        return resp.json()

    def get_ip_allowlist(self, tenant_id: str) -> Dict[str, Any]:
        """Fetch network CIDR security allowlist for a database cluster."""
        resp = self._send("GET", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/ip-allowlist", headers=self._headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch IP allowlist", resp)
        return resp.json()

    def update_ip_allowlist(self, tenant_id: str, cidrs: List[str]) -> Dict[str, Any]:
        """Update network CIDR security allowlist for a database cluster."""
        payload = {"enabled": True, "allowed_ips": cidrs}
        resp = self._send("POST", f"{self.api_url}/v1/projects/{quote(tenant_id, safe='')}/ip-allowlist", json=payload, headers=self._idem_headers(), timeout=self._t(15))
        if not resp.ok:
            self._raise_http_error(f"Failed to update IP allowlist", resp)
        return resp.json()

    def set_tenant_context(self, tenant_id: str) -> Dict[str, Any]:
        """Persistent session context is unavailable through the request-scoped SQL API."""
        raise NotImplementedError("Tenant context is set per project by the control plane; session state cannot safely persist across pooled requests.")

    def create_rls_policy(
        self,
        tenant_id: str,
        table: str,
        policy_name: Optional[str] = None,
        expression: Optional[str] = None,
        action: str = "ALL"
    ) -> Dict[str, Any]:
        """Configure Row-Level Security (RLS) tenant isolation policy on a table."""
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", table):
            raise ValueError("table must be a simple SQL identifier")
        if action.upper() not in {"ALL", "SELECT", "INSERT", "UPDATE", "DELETE"}:
            raise ValueError("action must be ALL, SELECT, INSERT, UPDATE, or DELETE")
        pol_name = policy_name or f"tenant_isolation_{table}"
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", pol_name):
            raise ValueError("policy_name must be a simple SQL identifier")
        expr = expression or "tenant_id = current_setting('app.current_tenant', true)"
        sql_query = (
            f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY;\n'
            f'DROP POLICY IF EXISTS "{pol_name}" ON "{table}";\n'
            f'CREATE POLICY "{pol_name}" ON "{table}" FOR {action} USING ({expr}) WITH CHECK ({expr});'
        )
        res = self.query(tenant_id, sql_query)
        if res.error:
            raise MnemonException(f"RLS policy creation failed: {res.error}")
        return {
            "status": "RLS_POLICY_APPLIED",
            "tenant_id": tenant_id,
            "table": table,
            "policy_name": pol_name,
            "sql": sql_query.strip(),
            "result": res.output,
        }

    def redis_command(self, tenant_id: str, command: str, *args: Any) -> Dict[str, Any]:
        """Execute an atomic Redis command (GET, SET, INCR, HSET, EXPIRE) via Unix socket or TCP bridge."""
        payload = {
            "tenant_id": tenant_id,
            "command": [command.upper()] + [str(a) for a in args],
        }
        resp = self._send("POST", 
            f"{self.api_url}/v1/redis/tenants/query",
            json=payload,
            headers=self._headers(),
            timeout=self._t(10),
        )
        if not resp.ok:
            self._raise_http_error(f"Redis command failed", resp)
        return resp.json()

    def mongo_query(
        self,
        tenant_id: str,
        collection: str,
        action: str = "find",
        filter: Optional[Dict[str, Any]] = None,
        projection: Optional[Dict[str, Any]] = None,
        pipeline: Optional[List[Dict[str, Any]]] = None,
        document: Optional[Dict[str, Any]] = None,
        documents: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """Query or mutate a MongoDB collection with zero-copy WiredTiger B-Tree storage isolation."""
        if not re.fullmatch(r"[A-Za-z0-9_]+", collection):
            raise MnemonException("Invalid MongoDB collection name")
        flt = filter or {}
        if action == "insertOne":
            expression = f"db.{collection}.insertOne({json.dumps(document or {})})"
        elif action == "insertMany":
            expression = f"db.{collection}.insertMany({json.dumps(documents or [])})"
        elif action == "aggregate":
            expression = f"db.{collection}.aggregate({json.dumps(pipeline or [])}).toArray()"
        elif action == "findOne":
            expression = f"db.{collection}.findOne({json.dumps(flt)})"
        elif action == "count":
            expression = f"db.{collection}.countDocuments({json.dumps(flt)})"
        else:
            expression = f"db.{collection}.find({json.dumps(flt)}).toArray()"
        resp = self._send("POST", 
            f"{self.api_url}/v1/mongodb/tenants/query",
            json={"tenant_id": tenant_id, "query": expression},
            headers=self._headers(),
            timeout=self._t(20),
        )
        if not resp.ok:
            self._raise_http_error(f"Mongo query failed", resp)
        return resp.json()

    def _ensure_qdrant_collection(self, tenant_id: str, collection: str, vector_size: int) -> None:
        """Create the Qdrant collection if missing (409/already-exists and transport errors are ignored; the points call reports real errors)."""
        try:
            self._send("POST", 
                f"{self.api_url}/v1/qdrant/tenants/proxy",
                json={
                    "tenant_id": tenant_id,
                    "method": "PUT",
                    "path": f"/collections/{quote(collection, safe='')}",
                    "body": {"vectors": {"size": max(1, int(vector_size)), "distance": "Cosine"}},
                },
                headers=self._headers(),
                timeout=self._t(15),
            )
        except requests.RequestException:
            pass

    def vector_search(
        self,
        tenant_id: str,
        collection: str,
        vector: List[float],
        limit: int = 10,
        filter: Optional[Dict[str, Any]] = None,
        with_payload: bool = True,
    ) -> Dict[str, Any]:
        """Execute SIMD-accelerated HNSW vector similarity search on Qdrant with optional quantization."""
        try:
            self._send("POST", 
                f"{self.api_url}/v1/qdrant/tenants",
                json={"tenant_id": tenant_id, "max_memory_mb": 64},
                headers=self._headers(),
                timeout=self._t(15),
            )
        except requests.RequestException:
            pass  # already provisioned or unreachable; the proxy call reports real errors
        self._ensure_qdrant_collection(tenant_id, collection, len(vector) if vector else 3)
        body: Dict[str, Any] = {
            "vector": vector,
            "limit": limit,
            "with_payload": with_payload,
        }
        if filter is not None:
            body["filter"] = filter
        resp = self._send("POST", 
            f"{self.api_url}/v1/qdrant/tenants/proxy",
            json={
                "tenant_id": tenant_id,
                "method": "POST",
                "path": f"/collections/{quote(collection, safe='')}/points/search",
                "body": body,
            },
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Vector search failed", resp)
        return resp.json()

    def vector_upsert(
        self,
        tenant_id: str,
        collection: str,
        points: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """Upsert vector embeddings and associated payload metadata into a Qdrant vector collection."""
        try:
            self._send("POST", 
                f"{self.api_url}/v1/qdrant/tenants",
                json={"tenant_id": tenant_id, "max_memory_mb": 64},
                headers=self._headers(),
                timeout=self._t(15),
            )
        except requests.RequestException:
            pass
        _vsize = 3
        try:
            _first_vec = (points[0].get("vector") if points and isinstance(points[0], dict) else None)
            if _first_vec: _vsize = len(_first_vec)
        except Exception:
            pass
        self._ensure_qdrant_collection(tenant_id, collection, _vsize)
        resp = self._send("POST", 
            f"{self.api_url}/v1/qdrant/tenants/proxy",
            json={
                "tenant_id": tenant_id,
                "method": "PUT",
                "path": f"/collections/{quote(collection, safe='')}/points?wait=true",
                "body": {"points": points},
            },
            headers=self._headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Vector upsert failed", resp)
        return resp.json()

    def sqlite_provision(self, tenant_id: str) -> Dict[str, Any]:
        """Provision an isolated embedded SQLite tenant database."""
        resp = self._send("POST", 
            f"{self.api_url}/v1/sqlite/tenants",
            json={"tenant_id": tenant_id},
            headers=self._headers(),
            timeout=self._t(15),
        )
        if resp.status_code in (200, 201):
            return resp.json()
        self._raise_http_error(f"SQLite provision failed ({resp.status_code})", resp)

    def sqlite_query(self, tenant_id: str, sql: str, mask_pii: bool = False) -> Dict[str, Any]:
        """Execute an embedded SQLite query on an isolated single-file zero-daemon database branch."""
        payload = {
            "tenant_id": tenant_id,
            "query": sql,
            "mask_pii": mask_pii,
        }
        resp = self._send("POST", 
            f"{self.api_url}/v1/sqlite/tenants/query",
            json=payload,
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"SQLite query failed", resp)
        return resp.json()

    # ── 6-DB Project Studio Endpoints ──────────────────────────────────────

    def _project_studio_post(self, project_id: str, suffix: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        resp = self._send("POST", 
            f"{self.api_url}/v1/projects/{quote(project_id, safe='')}/{suffix}",
            json=payload,
            headers=self._headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Mnemon {suffix} failed ({resp.status_code})", resp)
        return resp.json()

    def _project_studio_get(self, project_id: str, suffix: str, branch: Optional[str] = None) -> Dict[str, Any]:
        params = {"branch": branch} if branch else None
        resp = self._send("GET", 
            f"{self.api_url}/v1/projects/{quote(project_id, safe='')}/{suffix}",
            params=params,
            headers=self._headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Mnemon {suffix} failed ({resp.status_code})", resp)
        return resp.json()

    def mysql_query(self, project_id: str, query: str, branch: Optional[str] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"query": query}
        if branch:
            body["branch"] = branch
        return self._project_studio_post(project_id, "mysql/query", body)

    def mysql_tables(self, project_id: str, branch: Optional[str] = None) -> Dict[str, Any]:
        return self._project_studio_get(project_id, "mysql/tables", branch=branch)

    def project_sqlite_query(self, project_id: str, query: str, branch: Optional[str] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"query": query}
        if branch:
            body["branch"] = branch
        return self._project_studio_post(project_id, "sqlite/query", body)

    def sqlite_tables(self, project_id: str, branch: Optional[str] = None) -> Dict[str, Any]:
        return self._project_studio_get(project_id, "sqlite/tables", branch=branch)

    def mongodb_query(self, project_id: str, query: str, branch: Optional[str] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"query": query}
        if branch:
            body["branch"] = branch
        return self._project_studio_post(project_id, "mongodb/query", body)

    def mongodb_collections(self, project_id: str, branch: Optional[str] = None) -> Dict[str, Any]:
        return self._project_studio_get(project_id, "mongodb/collections", branch=branch)

    def project_redis_command(self, project_id: str, command: Any, branch: Optional[str] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"query": command} if isinstance(command, str) else {"command": command}
        if branch:
            body["branch"] = branch
        return self._project_studio_post(project_id, "redis/command", body)

    def qdrant_query(
        self,
        project_id: str,
        query: Optional[str] = None,
        method: Optional[str] = None,
        path: Optional[str] = None,
        body: Any = None,
        branch: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {}
        if query is not None:
            payload["query"] = query
        if method is not None:
            payload["method"] = method
        if path is not None:
            payload["path"] = path
        if body is not None:
            payload["body"] = body
        if branch:
            payload["branch"] = branch
        return self._project_studio_post(project_id, "qdrant/query", payload)

    def qdrant_collections(self, project_id: str, branch: Optional[str] = None) -> Dict[str, Any]:
        return self._project_studio_get(project_id, "qdrant/collections", branch=branch)

    def get_metrics_catalog(self) -> Any:
        """Fetch Mnemon metrics catalog (GET /v1/metrics/catalog)."""
        resp = self._send("GET", f"{self.api_url}/v1/metrics/catalog", headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error("Failed to fetch metrics catalog", resp)
        return resp.json()

    def get_metrics_branches(self, tenant_id: Optional[str] = None) -> Any:
        """Fetch Mnemon branch metrics (GET /v1/metrics/branches)."""
        params = {"tenant_id": tenant_id} if tenant_id else {}
        resp = self._send("GET", f"{self.api_url}/v1/metrics/branches", params=params, headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error("Failed to fetch branch metrics", resp)
        return resp.json()

    def get_metrics_snapshots(self, tenant_id: Optional[str] = None) -> Any:
        """Fetch Mnemon snapshot metrics (GET /v1/metrics/snapshots)."""
        params = {"tenant_id": tenant_id} if tenant_id else {}
        resp = self._send("GET", f"{self.api_url}/v1/metrics/snapshots", params=params, headers=self._headers(), timeout=self._t(10))
        if not resp.ok:
            self._raise_http_error("Failed to fetch snapshot metrics", resp)
        return resp.json()

    def get_project_metrics(self, project_id: str) -> Dict[str, Any]:
        """Fetch project-level Mnemon metrics overview (GET /v1/projects/{id}/metrics/overview)."""
        resp = self._send("GET", 
            f"{self.api_url}/v1/projects/{quote(project_id, safe='')}/metrics/overview",
            headers=self._headers(),
            timeout=self._t(10),
        )
        if not resp.ok:
            self._raise_http_error("Failed to fetch project metrics", resp)
        return resp.json()

    def get_warm_pool(
        self,
        project_id: str,
        *,
        parent_branch: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Inspect live WarmSchemaPool counters for a project (GET /v1/projects/{id}/warm-pool)."""
        pid = str(project_id or "").strip()
        if not pid:
            raise ValueError("project_id must be a non-empty string")
        params = {"parent_branch": str(parent_branch).strip()} if parent_branch and str(parent_branch).strip() else None
        resp = self._send(
            "GET",
            f"{self.api_url}/v1/projects/{quote(pid, safe='')}/warm-pool",
            params=params,
            headers=self._headers(),
            timeout=self._t(15),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to fetch warm pool for project '{pid}'", resp)
        return resp.json()

    def get_branch_row_diff(
        self,
        project_id: str,
        branch: str,
        req: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Compute bounded read-only row diff between parent and target branch (POST /v1/projects/{id}/branches/{branch}/row-diff)."""
        pid = str(project_id or "").strip()
        br = str(branch or "").strip()
        if not pid:
            raise ValueError("project_id must be a non-empty string")
        if not br:
            raise ValueError("branch must be a non-empty string")
        if req is not None and not isinstance(req, dict):
            raise ValueError("req must be a dict payload or None")
        resp = self._send(
            "POST",
            f"{self.api_url}/v1/projects/{quote(pid, safe='')}/branches/{quote(br, safe='')}/row-diff",
            json=dict(req or {}),
            headers=self._idem_headers(),
            timeout=self._t(30),
        )
        if not resp.ok:
            self._raise_http_error(f"Failed to compute branch row diff for '{pid}/{br}'", resp)
        return resp.json()

    def doctor(self, *, refresh: bool = False, include_endpoints: bool = False) -> Dict[str, Any]:
        """Run the 7-step non-admin, zero-credit diagnostic matrix against the Nephis gateway."""
        from nephis.auth import resolve_base_url
        from nephis.diagnostics import run_doctor
        return run_doctor(resolve_base_url(), self.api_key or "", refresh=refresh, include_endpoints=include_endpoints)


Client = MnemonClient

