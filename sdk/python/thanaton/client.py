"""Thanaton HTTP Client using standard library urllib (zero external dependencies)."""

import json
import os
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Callable, Dict, List, Optional

from thanaton._obs import (
    attach_warnings,
    build_safe_url,
    emit_debug_event,
    extract_error_fields,
    extract_warnings,
    generate_request_id,
    get_header_ci,
)
from thanaton._retry import (
    RetryConfig,
    compute_retry_delay,
    is_method_retryable,
    should_retry_http_status,
)
from thanaton._validation import (
    AGENT_ENV_DB_ENGINES,
    DATABASE_ENGINES,
    FRONTEND_MODES,
    GRADER_MODES,
    ISOLATION_MODES,
    LAB_GRANTS,
    LAB_PROFILES,
    MAX_FILES_DIFF_ENTRIES,
    MAX_FILES_DIFF_PATH_LEN,
    MAX_FILES_DIFF_TOTAL_BYTES,
    SQL_LOGICAL_PRACTICAL_GRADE_COMMAND,
    _DEFAULT_SSL_CTX,
    _FORBIDDEN_DIFF_SEGMENTS,
    _PROTECTED_DIFF_TOP_DIRS,
    _assert_agent_env_databases,
    _assert_databases,
    _assert_execution_mode,
    _assert_frontend_mode,
    _assert_grader_mode,
    _assert_isolation_mode,
    _assert_lab_grants,
    _assert_lab_profile,
    _branch_payload,
    _build_ssl_context,
    _validate_files_diff,
)
from thanaton.admin_ops import AdminOpsMixin
from thanaton.cohorts import CohortsMixin
from thanaton.exceptions import (
    APIError,
    AuthenticationError,
    EgressPolicyViolationError,
    EscalationRequiredException,
    EschatonFuelExhaustedError,
    GatewayTimeoutError,
    InsufficientCreditsError,
    InsufficientStorageError,
    SQLError,
    SSRFSecurityViolationError,
    SandboxNotFoundError,
    ThanatonCapacityError,
    ThanatonConnectionError,
    ThanatonRateLimitError,
    ThanatonTimeoutError,
)
from thanaton.labs import LabsMixin
from thanaton.projects import BillingManager, ProjectManager, ProjectsMixin
from thanaton.sandbox import ExecResult, Sandbox
from thanaton.sandboxes import (
    AgentEnvManager,
    SandboxManager,
    SandboxesMixin,
    SecretsManager,
    VolumeManager,
)


class Client(ProjectsMixin, LabsMixin, SandboxesMixin, CohortsMixin, AdminOpsMixin):
    """Thanaton Control Plane Client."""

    _service_name: str = "thanaton"
    _user_agent: str = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Thanaton-CLI/2.0"
    )

    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout: float = 120.0,
        admin_secret: Optional[str] = None,
        api_url: Optional[str] = None,
        request_id: Optional[str] = None,
        debug_hook: Optional[Callable[[Dict[str, Any]], None]] = None,
        retry_config: Optional[RetryConfig] = None,
    ):
        target_url = (
            api_url
            or base_url
            or os.environ.get("NEPHIS_BASE_URL")
            or os.environ.get("THANATON_BASE_URL")
            or os.environ.get("THANATON_URL")
            or "https://nephis.theeducode.com"
        )
        self.base_url = target_url.rstrip("/")
        self.api_key = (
            api_key
            or os.environ.get("THANATON_API_KEY")
            or os.environ.get("NEPHIS_API_KEY")
            or os.environ.get("ANANKE_API_KEY")
        )
        self.admin_secret = admin_secret or os.environ.get("THANATON_ADMIN_SECRET")
        self.timeout = timeout
        self.default_request_id = request_id
        self.debug_hook = debug_hook
        self.last_request_id: str = ""
        self.last_warnings: List[str] = []
        self.retry_config: RetryConfig = retry_config or RetryConfig()
        self.sandboxes = SandboxManager(self)
        self.projects = ProjectManager(self)
        self.volumes = VolumeManager(self)
        self.secrets = SecretsManager(self)
        self.billing = BillingManager(self)
        self.agent_env = AgentEnvManager(self)

        # Unified Mnemon Serverless PostgreSQL Substrate Access
        try:
            from mnemon.client import MnemonClient

            mnemon_url = os.environ.get("MNEMON_API_URL", f"{self.base_url}/v1/db")
            proxy_h = self.base_url.split("://")[-1].split(":")[0]
            self.mnemon = MnemonClient(
                api_url=mnemon_url,
                api_key=self.api_key,
                proxy_host=proxy_h,
                request_id=self.default_request_id,
                debug_hook=self.debug_hook,
            )
            self.db = self.mnemon
        except Exception:
            self.mnemon = None
            self.db = None

        # Dedicated Eschaton Execution Substrate Access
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

    def _raise_json_error(
        self,
        *,
        status_code: int,
        message: str,
        request_id: str,
        response_body: str,
        cause: Exception,
    ) -> None:
        raise APIError(
            status_code=status_code,
            message=message,
            request_id=request_id,
            response_body=response_body,
            error_code="INVALID_JSON",
            service=self._service_name,
        ) from cause

    def _raise_http_error(
        self,
        *,
        status_code: int,
        path: str,
        err_body: str,
        req_id: str,
        err_code: str,
        retry_after: Optional[int],
        remediation: str,
        warnings: List[str],
        cause: Exception,
    ) -> None:
        svc = self._service_name
        if status_code == 403 and "SSRF_BLOCKED" in err_body:
            raise SSRFSecurityViolationError(
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "SSRF_BLOCKED",
                remediation=remediation,
                service=svc,
            ) from cause
        if status_code == 403 and (
            "EGRESS_BLOCKED" in err_body or "EGRESS_HOST_UNAUTHORIZED" in err_body
        ):
            raise EgressPolicyViolationError(
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "EGRESS_BLOCKED",
                remediation=remediation,
                service=svc,
            ) from cause
        if status_code in (401, 403):
            raise AuthenticationError(
                status_code=status_code,
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code,
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 402:
            raise InsufficientCreditsError(
                status_code=402,
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code,
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 404 and "sandbox" in path:
            raise SandboxNotFoundError(
                f"Sandbox not found ({path}) [request_id={req_id}]: {err_body}",
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "SANDBOX_NOT_FOUND",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 429:
            raise ThanatonRateLimitError(
                retry_after=retry_after if retry_after is not None else 5,
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "RATE_LIMITED",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 503:
            raise ThanatonCapacityError(
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "CAPACITY_SATURATED",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 504:
            raise GatewayTimeoutError(
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "GATEWAY_TIMEOUT",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 507:
            raise InsufficientStorageError(
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "INSUFFICIENT_STORAGE",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 400 and ("fuel" in err_body.lower() or "budget" in err_body.lower()):
            raise EschatonFuelExhaustedError(
                message=err_body,
                request_id=req_id,
                response_body=err_body,
                error_code=err_code or "FUEL_EXHAUSTED",
                remediation=remediation,
                service=svc,
            ) from cause
        raise APIError(
            status_code=status_code,
            message=err_body,
            request_id=req_id,
            response_body=err_body,
            error_code=err_code,
            retry_after=retry_after,
            remediation=remediation,
            service=svc,
            warnings=warnings,
        ) from cause

    def _raise_transport_error(
        self,
        *,
        is_timeout: bool,
        url: str,
        path: str,
        reason: str,
        request_id: str,
        cause: Exception,
    ) -> None:
        if is_timeout:
            raise ThanatonTimeoutError(
                f"Request timed out after {self.timeout}s: {path}",
                request_id=request_id,
                service=self._service_name,
            ) from cause
        raise ThanatonConnectionError(
            url=url,
            reason=reason,
            request_id=request_id,
            service=self._service_name,
        ) from cause

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
        extra_headers: Optional[Dict[str, str]] = None,
        request_id: Optional[str] = None,
    ) -> Any:
        url = build_safe_url(self.base_url, path)
        data = json.dumps(body).encode("utf-8") if body is not None else None
        merged_headers: Dict[str, str] = {}
        if headers:
            merged_headers.update(headers)
        if extra_headers:
            merged_headers.update(extra_headers)
        req_headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": self._user_agent,
        }
        if self.api_key:
            req_headers["Authorization"] = f"Bearer {self.api_key}"
            req_headers["X-API-Key"] = self.api_key
        if getattr(self, "admin_secret", None):
            req_headers["X-Admin-Secret"] = self.admin_secret
        if merged_headers:
            req_headers.update(merged_headers)
        svc = self._service_name
        sent_req_id = (
            request_id
            or get_header_ci(req_headers, "X-Request-ID")
            or getattr(self, "default_request_id", None)
            or generate_request_id(svc)
        )
        req_headers["X-Request-ID"] = sent_req_id
        self.last_request_id = sent_req_id
        self.last_warnings = []
        _explicit_empty_idem = any(
            k.lower() == "idempotency-key" and not str(v).strip()
            for k, v in merged_headers.items()
        )
        if _explicit_empty_idem:
            for k in list(req_headers.keys()):
                if k.lower() == "idempotency-key":
                    del req_headers[k]
        elif method.upper() == "POST" and not get_header_ci(req_headers, "Idempotency-Key"):
            req_headers["Idempotency-Key"] = str(uuid.uuid4())

        # Gated-methods guard (narrow, by design -- see TS ThanatonClient):
        # admin-only or route-less paths fail closed locally unless an admin
        # secret is configured/supplied. Tenant-callable routes gated only in
        # the MCP allowlist remain callable and surface real server errors.
        _path_only = path.split("?")[0]
        _always_blocked = any(
            _path_only == p or _path_only.startswith(p + "/")
            for p in ("/v1/admin/autofreeze/stats", "/api/v1/health/dual-probe")
        )
        _is_admin_path = _path_only.startswith(
            ("/api/v1/admin/", "/api/v1/metrics/fleet/", "/v1/admin/", "/v1/internal/admin/")
        )
        _has_admin = (
            bool(getattr(self, "admin_secret", None))
            or bool(merged_headers.get("X-Admin-Secret"))
            or bool(merged_headers.get("X-Admin-Key"))
        )
        if _always_blocked or (_is_admin_path and not _has_admin):
            raise NotImplementedError(
                f"Capability '{_path_only}' is not enabled on the current deployment for tenant credentials; "
                "no operation was performed. Admin paths require an admin secret."
            )

        retry_cfg = getattr(self, "retry_config", None) or RetryConfig()
        max_attempts = max(1, int(retry_cfg.max_retries) + 1)
        for attempt in range(max_attempts):
            req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
            started = time.monotonic()
            emit_debug_event(
                getattr(self, "debug_hook", None),
                {
                    "phase": "request",
                    "service": svc,
                    "method": method.upper(),
                    "url": url,
                    "request_id": sent_req_id,
                    "attempt": attempt + 1,
                },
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
                            {
                                "phase": "response",
                                "service": svc,
                                "method": method.upper(),
                                "url": url,
                                "status_code": response.status,
                                "duration_ms": duration_ms,
                                "request_id": resp_req_id,
                                "warnings": warnings,
                            },
                        )
                        return {"_warnings": warnings} if warnings else {}
                    raw_text = resp_bytes.decode("utf-8", errors="replace")
                    try:
                        parsed = json.loads(raw_text)
                    except ValueError as json_err:
                        self._raise_json_error(
                            status_code=response.status,
                            message=f"Malformed JSON response: {json_err}",
                            request_id=resp_req_id,
                            response_body=raw_text,
                            cause=json_err,
                        )
                    warnings = extract_warnings(headers=response.headers, body=parsed)
                    self.last_warnings = warnings
                    attach_warnings(parsed, warnings)
                    emit_debug_event(
                        getattr(self, "debug_hook", None),
                        {
                            "phase": "response",
                            "service": svc,
                            "method": method.upper(),
                            "url": url,
                            "status_code": response.status,
                            "duration_ms": duration_ms,
                            "request_id": resp_req_id,
                            "warnings": warnings,
                        },
                    )
                    return parsed
            except urllib.error.HTTPError as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                err_body = e.read().decode("utf-8", errors="replace")
                info = extract_error_fields(
                    e.code, err_body, headers=e.headers, sent_request_id=sent_req_id, service=svc
                )
                req_id = info["request_id"]
                err_code = info["error_code"]
                retry_after = info["retry_after"]
                remediation = info["remediation"]
                warnings = info["warnings"]
                self.last_request_id = req_id
                self.last_warnings = warnings
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {
                        "phase": "error",
                        "service": svc,
                        "method": method.upper(),
                        "url": url,
                        "status_code": e.code,
                        "duration_ms": duration_ms,
                        "request_id": req_id,
                        "error_code": err_code,
                        "warnings": warnings,
                    },
                )
                # In-Flight Transparent Replay Protocol (X-Nephis-Replay)
                if e.code == 503 and e.headers and e.headers.get("X-Nephis-Replay"):
                    replay_header = e.headers.get("X-Nephis-Replay")
                    replay_count = int(
                        merged_headers.get("X-Nephis-Replay-Count")
                        or e.headers.get("X-Nephis-Replay-Count", "1")
                    )
                    if replay_count <= 3:
                        target_addr = None
                        for part in replay_header.split(";"):
                            if part.strip().startswith("addr="):
                                target_addr = part.strip().split("=", 1)[1]
                        if target_addr and target_addr != self.base_url:
                            cur_parsed = urllib.parse.urlparse(self.base_url)
                            tgt_parsed = urllib.parse.urlparse(target_addr)
                            if (
                                tgt_parsed.scheme in ("https", cur_parsed.scheme)
                                and tgt_parsed.hostname == cur_parsed.hostname
                            ):
                                replay_client = type(self)(
                                    base_url=target_addr,
                                    api_key=self.api_key,
                                    timeout=self.timeout,
                                    admin_secret=self.admin_secret,
                                    request_id=sent_req_id,
                                    debug_hook=self.debug_hook,
                                )
                                next_headers = dict(merged_headers)
                                next_headers["X-Nephis-Replay-Count"] = str(replay_count + 1)
                                next_headers["X-Request-ID"] = sent_req_id
                                return replay_client._request(
                                    method, path, body=body, headers=next_headers
                                )

                if e.code not in (501, 504, 507):
                    delay = should_retry_http_status(
                        e.code,
                        method,
                        req_headers,
                        attempt,
                        config=retry_cfg,
                        retry_after=(get_header_ci(e.headers, "Retry-After") if e.headers else None)
                        or retry_after,
                    )
                    if delay is not None:
                        retry_cfg.sleep_fn(delay)
                        continue

                self._raise_http_error(
                    status_code=e.code,
                    path=path,
                    err_body=err_body,
                    req_id=req_id,
                    err_code=err_code,
                    retry_after=retry_after,
                    remediation=remediation,
                    warnings=warnings,
                    cause=e,
                )
            except (urllib.error.URLError, TimeoutError) as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                reason = getattr(e, "reason", str(e))
                is_to = isinstance(e, TimeoutError) or "timed out" in str(reason).lower()
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {
                        "phase": "error",
                        "service": svc,
                        "method": method.upper(),
                        "url": url,
                        "status_code": 0,
                        "duration_ms": duration_ms,
                        "request_id": sent_req_id,
                        "error_code": "REQUEST_TIMEOUT" if is_to else "CONNECTION_ERROR",
                    },
                )
                if not is_to and attempt < retry_cfg.max_retries and is_method_retryable(method, req_headers):
                    delay = compute_retry_delay(attempt, config=retry_cfg)
                    if delay is not None:
                        retry_cfg.sleep_fn(delay)
                        continue
                self._raise_transport_error(
                    is_timeout=is_to,
                    url=url,
                    path=path,
                    reason=str(reason),
                    request_id=sent_req_id,
                    cause=e,
                )


# Backwards-compatible aliases
ThanatonClient = Client
Thanaton = Client
