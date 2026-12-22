"""Ananke / Nephis SDK Exceptions (unified hierarchy with thanaton.exceptions)."""

from typing import List, Optional

from thanaton.exceptions import (
    APIError as _ThanatonAPIError,
    AuthenticationError as _ThanatonAuthenticationError,
    EscalationRequiredException as _ThanatonEscalationRequiredException,
    ExecutionTimeoutError as _ThanatonExecutionTimeoutError,
    GatewayTimeoutError as _ThanatonGatewayTimeoutError,
    InsufficientCreditsError as _ThanatonInsufficientCreditsError,
    InsufficientStorageError as _ThanatonInsufficientStorageError,
    SQLError as _ThanatonSQLError,
    SandboxNotFoundError as _ThanatonSandboxNotFoundError,
    ThanatonCapacityError as _ThanatonCapacityError,
    ThanatonConnectionError as _ThanatonConnectionError,
    ThanatonError as _ThanatonError,
    ThanatonRateLimitError as _ThanatonRateLimitError,
    ThanatonTimeoutError as _ThanatonTimeoutError,
)


def remediation_for_status(status_code: Optional[int]) -> str:
    if status_code is None or status_code == 0:
        return "Check network connectivity and NEPHIS_BASE_URL configuration."
    if status_code == 400:
        return "Validation error. Verify request parameters (execution_mode='sandbox', isolation_mode='logical'|'process', grants=['fork_read'|'fork_grade']) and retry."
    if status_code == 401:
        return "Invalid or missing API key. Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify via `nephisctl whoami`."
    if status_code == 402:
        return "Credits exhausted (402 payment_required). Inspect balance via `nephisctl balance` or GET /v1/account/usage and top up credits."
    if status_code == 403:
        return "Forbidden (403). Verify tenant permissions, grant scope (grading requires 'fork_grade', not 'fork_read'), or tier limits (ISOLATION_MODE_FORBIDDEN: isolation_mode='process' on free tier returns HTTP 403; use 'logical' or upgrade)."
    if status_code == 404:
        return "Resource or endpoint not found. Verify project, lab, branch, or sandbox IDs and endpoint path."
    if status_code == 409:
        return "Resource conflict (e.g., branch or project slug already exists). Choose a unique name or delete/reuse the existing resource."
    if status_code == 410:
        return "Gone (410 PITR_DROPPED, 0 CR charged): PITR / point-in-time recovery is dropped from the offering. Use explicit Mnemon CoW branches or snapshots instead."
    if status_code == 429:
        return "Rate limit exceeded. Wait for Retry-After before retrying."
    if status_code == 501:
        return "Not implemented / FEATURE_DISABLED (501, 0 CR charged): this engine or capability is disabled on this deployment. Do not retry; switch to an enabled engine/mode such as Postgres or 'sandbox'."
    if status_code == 503:
        return "Service unavailable (503): upstream degraded, transient database recovery, capacity saturated, or telemetry_unavailable. Honor Retry-After or inspect GET /readyz / `nephisctl reliability`."
    if status_code == 504:
        return "Gateway timeout (504 GATEWAY_TIMEOUT): upstream query or execution timed out. Optimize query/workload or retry with an explicit Idempotency-Key."
    if status_code == 507:
        return "Insufficient storage (507 INSUFFICIENT_STORAGE): database storage quota or disk capacity reached. Free space, prune branches, or upgrade storage tier."
    if status_code >= 500:
        return "Upstream server error. Capture request_id and check `nephisctl reliability`."
    return "Verify request parameters and try again."


class AnankeError(_ThanatonError):
    """Base exception for all Ananke / Nephis SDK errors."""

    status_code: Optional[int] = None
    error_code: str = ""
    request_id: str = ""
    service: str = "nephis"
    remediation: str = ""
    warnings: List[str] = []


class APIError(AnankeError, _ThanatonAPIError):
    """Raised when the Ananke / Nephis API returns an HTTP error."""

    def __init__(
        self,
        message: str,
        status_code: int = 500,
        response_body: str = "",
        request_id: str = "",
        error_code: str = "",
        retry_after: Optional[int] = None,
        remediation: str = "",
        service: str = "nephis",
        warnings: Optional[List[str]] = None,
    ):
        trace_part = (
            f" [request_id={request_id}]"
            if request_id and f"request_id={request_id}" not in message
            else ""
        )
        Exception.__init__(self, f"[{status_code}]{trace_part} {message}")
        self.status_code = status_code
        self.message = message
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.service = service or "nephis"
        self.remediation = remediation or remediation_for_status(status_code)
        self.warnings = list(warnings) if warnings else []


class AuthenticationError(APIError, _ThanatonAuthenticationError):
    """Raised on HTTP 401/403 authentication or authorization failures."""

    pass


class InsufficientCreditsError(APIError, _ThanatonInsufficientCreditsError):
    """Raised on HTTP 402 when tenant credits or quota are exhausted."""

    pass


class RateLimitError(APIError, _ThanatonRateLimitError):
    """Raised on HTTP 429 rate limiting, preserving Retry-After."""

    pass


class NotImplementedAPIError(APIError):
    """Raised on HTTP 501 when a capability or runtime mode is not enabled on the deployment."""

    pass


class GatewayTimeoutError(APIError, _ThanatonGatewayTimeoutError):
    """Raised on HTTP 504 GATEWAY_TIMEOUT."""

    pass


class InsufficientStorageError(APIError, _ThanatonInsufficientStorageError):
    """Raised on HTTP 507 INSUFFICIENT_STORAGE."""

    pass


class ServiceUnavailableError(APIError, _ThanatonCapacityError):
    """Raised on HTTP 503 when an upstream or event journal is unavailable."""

    pass


class RequestTimeoutError(APIError, _ThanatonTimeoutError):
    """Raised when a client-side request times out (no server status exists)."""

    def __init__(
        self,
        message: str,
        response_body: str = "",
        request_id: str = "",
        error_code: str = "REQUEST_TIMEOUT",
        service: str = "nephis",
        remediation: str = "",
    ):
        Exception.__init__(self, message)
        self.status_code = None
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or "REQUEST_TIMEOUT"
        self.retry_after = None
        self.service = service or "nephis"
        self.remediation = (
            remediation or "Increase client timeout or check gateway latency via `nephisctl doctor`."
        )
        self.warnings = []


class SandboxNotFoundError(APIError, _ThanatonSandboxNotFoundError):
    """Raised when the requested sandbox does not exist."""

    pass


class SQLError(APIError, _ThanatonSQLError):
    """Raised when an embedded PostgreSQL query fails."""

    pass


class ExecutionTimeoutError(AnankeError, _ThanatonExecutionTimeoutError):
    """Raised when an executed command exceeds its timeout limit."""

    def __init__(
        self,
        message: str,
        request_id: str = "",
        error_code: str = "EXECUTION_TIMEOUT",
        service: str = "nephis",
        remediation: str = "",
    ):
        Exception.__init__(self, message)
        self.status_code = None
        self.request_id = request_id or ""
        self.error_code = error_code or "EXECUTION_TIMEOUT"
        self.service = service or "nephis"
        self.remediation = (
            remediation or "Increase command timeout or optimize workload execution time."
        )
        self.warnings = []


class AnankeConnectionError(AnankeError, _ThanatonConnectionError):
    """Raised when the client cannot connect to the Ananke control plane daemon."""

    def __init__(
        self,
        url: str,
        reason: str,
        request_id: str = "",
        error_code: str = "CONNECTION_ERROR",
        service: str = "nephis",
        remediation: str = "",
    ):
        msg = (
            f"Cannot connect to Ananke Daemon at {url} ({reason}).\n"
            "  -> Check the base URL (managed cloud: base_url='https://nephis.theeducode.com')\n"
            "  -> Set a valid API key, e.g. NEPHIS_API_KEY ('mrd_live_...' tenant key or 'esk_live_...' Eschaton key)\n"
            "  -> Quickstart guide: https://nephis.theeducode.com/docs"
        )
        Exception.__init__(self, msg)
        self.url = url
        self.reason = reason
        self.status_code = 0
        self.request_id = request_id or ""
        self.error_code = error_code or "CONNECTION_ERROR"
        self.service = service or "nephis"
        self.remediation = remediation or "Check network connectivity and NEPHIS_BASE_URL."
        self.warnings = []


class EscalationRequiredException(AnankeError, _ThanatonEscalationRequiredException):
    """Raised when an in-memory Tier 0 verifier operation requires escalation to an isolated Thanaton sandbox."""

    def __init__(
        self,
        capability: str,
        attempted: str,
        reason: str,
        upgrade_code: str = "sandbox = client.upgrade_to_thanaton(session)",
        serialized_state: Optional[dict] = None,
        request_id: str = "",
        service: str = "nephis",
    ):
        self.capability = capability
        self.attempted = attempted
        self.reason = reason
        self.upgrade_code = upgrade_code
        self.serialized_state = serialized_state or {}
        self.status_code = None
        self.error_code = "ESCALATION_REQUIRED"
        self.request_id = request_id or ""
        self.service = service or "nephis"
        self.remediation = f"Upgrade to Thanaton sandbox using: `{upgrade_code}`"
        self.warnings = []
        Exception.__init__(
            self,
            f"EscalationRequired [{capability}]: Attempted `{attempted}` ({reason}). "
            f"Upgrade to Thanaton sandbox using: `{upgrade_code}`",
        )
