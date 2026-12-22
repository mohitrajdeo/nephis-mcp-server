"""Unified Nephis HTTP Client (canonical implementation shared by nephis.NephisClient and nephis.client.Client)."""

import os
import urllib.parse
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
from thanaton.client import Client as ThanatonClient
from thanaton.sandboxes import AgentEnvManager, SandboxManager

from nephis.auth import resolve_api_key, resolve_base_url
from nephis.bus import SpeculationBus
from nephis.diagnostics import DiagnosticsManager
from nephis.exceptions import (
    APIError,
    AnankeConnectionError,
    AnankeError,
    AuthenticationError,
    GatewayTimeoutError,
    InsufficientCreditsError,
    InsufficientStorageError,
    NotImplementedAPIError,
    RateLimitError,
    RequestTimeoutError,
    SandboxNotFoundError,
    ServiceUnavailableError,
)
from nephis.finops import FinOpsManager
from nephis.license import LicenseAuthority, LicenseToken
from nephis.retry import RetryConfig
from nephis.sandbox import ExecResult, Sandbox
from nephis.speculate import SpeculationEngine, SpeculationResult
from nephis.wave9_types import (
    AdminTraceResponse,
    BranchRowDiffRequest,
    BranchXRayResponse,
    CompareProbeRequest,
    CompareProbeResponse,
    LabBranchCheckpointsResponse,
    QuotaLeasesResponse,
    RowDiffResponse,
    SandboxIsolationResponse,
    WarmPoolStatusResponse,
    WebhookDeliveriesResponse,
)
from nephis.webhooks import (
    WebhookManager,
    sign_webhook_payload,
    verify_webhook_signature,
)

DebugHook = Callable[[Dict[str, Any]], None]


class AdminManager:
    """Cluster administration & emergency security killswitch manager."""

    def __init__(self, client: "NephisClient"):
        self.client = client

    def quarantine(
        self,
        tenant_id: str,
        reason: str = "Emergency security isolation trigger",
        freeze_sandboxes: bool = True,
    ) -> Dict[str, Any]:
        return self.client._request(
            "POST",
            "/api/v1/admin/tenants/quarantine",
            body={
                "tenant_id": tenant_id,
                "reason": reason,
                "operator": "nephis-python-sdk",
                "freeze_sandbox": freeze_sandboxes,
            },
        )

    def unquarantine(self, tenant_id: str) -> Dict[str, Any]:
        return self.client._request(
            "POST", "/api/v1/admin/tenants/unquarantine", body={"tenant_id": tenant_id}
        )

    def list_quarantined(self) -> List[str]:
        result = self.client._request("GET", "/api/v1/admin/tenants/quarantined")
        tenants = result.get("quarantined_tenants", []) if isinstance(result, dict) else []
        return [str(item) for item in tenants]

    def list_nodes(self) -> List[Dict[str, Any]]:
        raise NotImplementedError("The provider API does not expose a node inventory endpoint.")


class SpecBoxManager:
    """Green Paper 10 (ATC '25 SpecBox): Token-Stream Interception Sandbox Pre-warming."""

    def __init__(self, client: "NephisClient"):
        self.client = client

    def warm(
        self, language: str = "python", memory_mb: int = 128, tenant_id: str = "tenant-default"
    ) -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose a SpecBox warm endpoint.")


class OZZManager:
    """Green Paper 11 (SOSP '24 OZZ Best Paper): In-Vivo PMU Permutation Fuzzing for Concurrency Races."""

    def __init__(self, client: "NephisClient"):
        self.client = client

    def fuzz(
        self,
        target_command: str = "go test -race ./...",
        iterations: int = 50,
        thread_count: int = 4,
    ) -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose an OZZ fuzz endpoint.")


class LazyLogManager:
    """Green Paper 12 (SOSP '24 LazyLog Best Paper): Decoupled WAL Ingest Ring Buffer."""

    def __init__(self, client: "NephisClient"):
        self.client = client

    def append(
        self, tenant_id: str, record_type: str = "WAL_RECORD_TX_COMMIT", payload: str = ""
    ) -> Dict[str, Any]:
        raise NotImplementedError("The provider API does not expose a LazyLog append endpoint.")


class AnvilManager:
    """Green Paper 13 (OSDI '24 Anvil Best Paper): Formally Bounded Ranked Controller Liveness."""

    def __init__(self, client: "NephisClient"):
        self.client = client

    def verify(
        self, controller_name: str = "nephis-sandbox-reconciler", initial_rank: int = 8
    ) -> Dict[str, Any]:
        raise NotImplementedError(
            "The provider API does not expose an Anvil verification endpoint."
        )


class ResearchManager:
    """Research Paper Verification Manager for 13 Commodity Green Systems Papers."""

    def __init__(self, client: "NephisClient"):
        self.client = client

    def verify(self) -> Dict[str, Any]:
        raise NotImplementedError(
            "The provider API does not expose a research verification endpoint."
        )


class LabsFacade:
    """Unified labs facade on NephisClient (create_branch, reset, grade, checkpoints, xray, compare, webhook_receipts)."""

    def __init__(self, client: "NephisClient"):
        self._client = client

    def create(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.create_lab(*args, **kwargs)

    def create_branch(self, lab_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.create_lab_branch(lab_id, *args, **kwargs)

    def reset(self, lab_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.reset_lab_branch(lab_id, *args, **kwargs)

    def grade(self, lab_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.grade_lab_branch(lab_id, *args, **kwargs)

    def checkpoints(self, lab_id: str, branch_id: str) -> Dict[str, Any]:
        return self._client.get_lab_branch_checkpoints(lab_id, branch_id)

    def xray(self, lab_id: str, branch_id: str) -> Dict[str, Any]:
        return self._client.get_lab_branch_xray(lab_id, branch_id)

    def compare(self, lab_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.compare_lab_probe(lab_id, *args, **kwargs)

    def webhook_receipts(self, lab_id: str) -> Dict[str, Any]:
        return self._client.get_lab_webhook_receipts(lab_id)


class GradeFacade:
    """Unified grading facade on NephisClient (lab_branch, submit, get_job, leaderboard)."""

    def __init__(self, client: "NephisClient"):
        self._client = client

    def lab_branch(self, lab_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.grade_lab_branch(lab_id, *args, **kwargs)

    def submit(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.submit_job(*args, **kwargs)

    def get_job(self, job_id: str) -> Dict[str, Any]:
        return self._client.get_job(job_id)

    def leaderboard(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.get_jobs_leaderboard(*args, **kwargs)


class CohortsFacade:
    """Unified cohorts facade on NephisClient (prewarm, list, get, fleet, teardown)."""

    def __init__(self, client: "NephisClient"):
        self._client = client

    def prewarm(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
        return self._client.prewarm_cohort(*args, **kwargs)

    def list(self) -> Any:
        return self._client.list_cohorts()

    def get(self, cohort_id: str) -> Dict[str, Any]:
        return self._client.get_cohort(cohort_id)

    def fleet(self, cohort_id: str) -> Dict[str, Any]:
        return self._client.get_cohort_fleet(cohort_id)

    def teardown(self, cohort_id: str) -> Dict[str, Any]:
        return self._client.teardown_cohort(cohort_id)


class NephisClient(ThanatonClient):
    """Canonical unified Nephis client (shared by nephis.NephisClient and nephis.client.Client)."""

    _service_name: str = "nephis"

    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout: float = 120.0,
        admin_secret: Optional[str] = None,
        license_key: Optional[str] = None,
        request_id: Optional[str] = None,
        debug_hook: Optional[DebugHook] = None,
        retry_config: Optional[RetryConfig] = None,
    ):
        resolved_base_url = resolve_base_url(base_url)
        resolved_api_key = resolve_api_key(api_key, base_url=resolved_base_url)
        super().__init__(
            base_url=resolved_base_url,
            api_key=resolved_api_key,
            timeout=timeout,
            admin_secret=admin_secret,
            request_id=request_id,
            debug_hook=debug_hook,
            retry_config=retry_config,
        )
        self.authority = LicenseAuthority(
            token=license_key
            or os.environ.get("NEPHIS_LICENSE_KEY", os.environ.get("ANANKE_LICENSE_KEY"))
        )
        self.admin = AdminManager(self)
        self.specbox = SpecBoxManager(self)
        self.ozz = OZZManager(self)
        self.lazylog = LazyLogManager(self)
        self.anvil = AnvilManager(self)
        self.research = ResearchManager(self)
        self.agentEnv = self.agent_env
        self.execute = self.eschaton
        self.labs = LabsFacade(self)
        self.grade = GradeFacade(self)
        self.cohorts = CohortsFacade(self)
        self.webhooks = WebhookManager(self, self.authority)
        self.finops = FinOpsManager(self, self.authority)
        self.diagnostics = DiagnosticsManager(self, self.authority)
        self.bus = SpeculationBus()
        self.speculation_engine = SpeculationEngine(self.bus)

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
            message,
            status_code=status_code,
            response_body=response_body,
            request_id=request_id,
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
        if status_code in (401, 403):
            raise AuthenticationError(
                err_body,
                status_code=status_code,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code,
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 402:
            raise InsufficientCreditsError(
                err_body,
                status_code=402,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code,
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 404 and "sandbox" in path:
            raise SandboxNotFoundError(
                f"Sandbox not found ({path}): {err_body}",
                status_code=404,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code or "SANDBOX_NOT_FOUND",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 429:
            raise RateLimitError(
                err_body,
                status_code=429,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code or "RATE_LIMITED",
                retry_after=retry_after,
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 501:
            raise NotImplementedAPIError(
                err_body,
                status_code=501,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code or "FEATURE_DISABLED",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 503:
            raise ServiceUnavailableError(
                err_body,
                status_code=503,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code or "SERVICE_UNAVAILABLE",
                retry_after=retry_after,
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 504:
            raise GatewayTimeoutError(
                err_body,
                status_code=504,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code or "GATEWAY_TIMEOUT",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        if status_code == 507:
            raise InsufficientStorageError(
                err_body,
                status_code=507,
                response_body=err_body,
                request_id=req_id,
                error_code=err_code or "INSUFFICIENT_STORAGE",
                remediation=remediation,
                service=svc,
                warnings=warnings,
            ) from cause
        raise APIError(
            err_body,
            status_code=status_code,
            response_body=err_body,
            request_id=req_id,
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
            raise RequestTimeoutError(
                f"Request timed out after {self.timeout}s: {path}",
                request_id=request_id,
                service=self._service_name,
            ) from cause
        raise AnankeConnectionError(
            url=url,
            reason=reason,
            request_id=request_id,
            service=self._service_name,
        ) from cause

    def stream_url(self, scope: str = "logs:stream") -> str:
        """Build an authenticated SSE URL with a fresh single-use ticket appended."""
        ticket = self.create_stream_ticket(scope).get("ticket", "")
        path = (
            "/api/v1/telemetry/stream"
            if scope == "telemetry:stream"
            else "/api/v1/logs/stream"
        )
        return f"{self.base_url}{path}?ticket={urllib.parse.quote(ticket, safe='')}"

    def fast_batch(
        self, language_id: int, source_code: str, tests: List[Dict[str, str]]
    ) -> Dict[str, Any]:
        """Executes up to 50 testcases through the metered /v1/execute endpoint."""
        if not 1 <= len(tests) <= 50:
            raise ValueError("tests must contain between 1 and 50 test cases")
        tests_slice = tests[:50]
        return self.eschaton.batch_execute(
            source_code=source_code,
            tests=tests_slice,
            language_id=language_id,
        )


# Canonical alias so nephis.client.Client and nephis.NephisClient are identical
Client = NephisClient
