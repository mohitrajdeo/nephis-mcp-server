"""Thanaton Exception Classes."""

from typing import List, Optional


def _remediation_for_status(status_code: Optional[int]) -> str:
    if status_code is None or status_code == 0:
        return "Check network connectivity and NEPHIS_BASE_URL / THANATON_URL."
    if status_code == 400:
        return "Validation error. Verify request parameters (execution_mode='sandbox', isolation_mode='logical'|'process', grants=['fork_read'|'fork_grade']) and retry."
    if status_code == 401:
        return "Invalid or missing API key. Check NEPHIS_API_KEY / THANATON_API_KEY and verify via `thanaton whoami`."
    if status_code == 402:
        return "Credits exhausted (402 payment_required). Inspect balance via GET /v1/account/usage and top up credits."
    if status_code == 403:
        return "Forbidden (403). Verify tenant permissions, grant scope (grading requires 'fork_grade', not 'fork_read'), or tier limits (ISOLATION_MODE_FORBIDDEN: isolation_mode='process' on free tier returns HTTP 403; use 'logical' or upgrade)."
    if status_code == 404:
        return "Resource or endpoint not found. Verify project, lab, branch, or sandbox IDs and endpoint path."
    if status_code == 409:
        return "Resource conflict (e.g., branch or project slug already exists). Choose a unique name or delete/reuse the existing resource."
    if status_code == 410:
        return "Gone (410 PITR_DROPPED, 0 CR charged): PITR / point-in-time recovery is dropped from the offering. Use explicit Mnemon CoW branches or snapshots instead."
    if status_code == 429:
        return "Rate limit or max_concurrent_branches limit exceeded. Wait for Retry-After before retrying."
    if status_code == 501:
        return "Feature disabled / not implemented (501 FEATURE_DISABLED, 0 CR charged). Do not retry; use an enabled engine or execution_mode='sandbox'."
    if status_code == 503:
        return "Service unavailable (503): transient upstream recovery, capacity saturation, or maintenance shield. Honor Retry-After with 1-2 jittered retries."
    if status_code == 504:
        return "Gateway timeout (504 GATEWAY_TIMEOUT). Inspect query/command latency or increase timeout before retrying."
    if status_code == 507:
        return "Insufficient storage (507 INSUFFICIENT_STORAGE). Reap expired branches/databases or free storage quota before retrying."
    if status_code >= 500:
        return "Upstream server error. Capture request_id and check `nephisctl reliability`."
    return "Verify request parameters and try again."


class ThanatonError(Exception):
    """Base exception for all Thanaton SDK errors."""

    def __init__(
        self,
        message: str = "",
        *,
        status_code: Optional[int] = None,
        response_body: Optional[str] = None,
        request_id: str = "",
        error_code: str = "",
        retry_after: Optional[int] = None,
        remediation: str = "",
        service: str = "thanaton",
        warnings: Optional[List[str]] = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.service = service or "thanaton"
        self.remediation = remediation or (_remediation_for_status(status_code) if status_code is not None else "")
        self.warnings = list(warnings) if warnings else []


class APIError(ThanatonError):
    """Raised when the Thanaton Control Plane returns an HTTP error status."""

    def __init__(
        self,
        status_code: int,
        message: str,
        request_id: str = "",
        response_body: str = "",
        error_code: str = "",
        retry_after: Optional[int] = None,
        remediation: str = "",
        service: str = "thanaton",
        warnings: Optional[List[str]] = None,
    ):
        trace_part = f", request_id={request_id}" if request_id else ""
        super().__init__(f"Thanaton API Error [{status_code}{trace_part}]: {message}")
        self.status_code = status_code
        self.message = message
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.service = service or "thanaton"
        self.remediation = remediation or _remediation_for_status(status_code)
        self.warnings = list(warnings) if warnings else []


class AuthenticationError(APIError):
    """Raised on HTTP 401/403 authentication or authorization failures."""
    pass


class InsufficientCreditsError(APIError):
    """Raised on HTTP 402 when tenant credits or quota are exhausted."""
    pass


class SandboxNotFoundError(ThanatonError):
    """Raised when referencing a non-existent or expired sandbox ID."""

    def __init__(
        self,
        message: str,
        request_id: str = "",
        response_body: str = "",
        error_code: str = "SANDBOX_NOT_FOUND",
        remediation: str = "",
        service: str = "thanaton",
        warnings: Optional[List[str]] = None,
    ):
        super().__init__(message)
        self.status_code = 404
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or "SANDBOX_NOT_FOUND"
        self.service = service or "thanaton"
        self.remediation = remediation or _remediation_for_status(404)
        self.warnings = list(warnings) if warnings else []


class SQLError(ThanatonError):
    """Raised when a sandbox database query fails execution."""

    def __init__(
        self,
        message: str,
        status_code: Optional[int] = None,
        request_id: str = "",
        error_code: str = "SQL_ERROR",
        remediation: str = "",
        service: str = "thanaton",
    ):
        super().__init__(message)
        self.status_code = status_code
        self.request_id = request_id or ""
        self.error_code = error_code or "SQL_ERROR"
        self.service = service or "thanaton"
        self.remediation = remediation or "Verify SQL syntax, table schema, and branch target."
        self.warnings = []


class ExecutionTimeoutError(ThanatonError):
    """Raised when an in-sandbox command exceeds its specified timeout window."""

    def __init__(
        self,
        message: str,
        request_id: str = "",
        error_code: str = "EXECUTION_TIMEOUT",
        remediation: str = "",
        service: str = "thanaton",
    ):
        super().__init__(message)
        self.status_code = None
        self.request_id = request_id or ""
        self.error_code = error_code or "EXECUTION_TIMEOUT"
        self.service = service or "thanaton"
        self.remediation = remediation or "Increase execution timeout or optimize the command."
        self.warnings = []


class EschatonFuelExhaustedError(ThanatonError):
    """Raised when bytecode/script execution exhausts allocated gas/fuel budget."""

    def __init__(
        self,
        message: str = "Execution halted: Eschaton gas/fuel budget exhausted",
        request_id: str = "",
        response_body: str = "",
        error_code: str = "FUEL_EXHAUSTED",
        remediation: str = "",
        service: str = "thanaton",
    ):
        super().__init__(f"EschatonFuelExhaustedError: {message}. Recommendation: Optimize computational complexity or increase initial execution fuel.")
        self.status_code = 400
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or "FUEL_EXHAUSTED"
        self.service = service or "thanaton"
        self.remediation = remediation or "Optimize computational complexity or increase initial execution fuel."
        self.warnings = []


class ThanatonCapacityError(ThanatonError):
    """Raised when the sandbox control plane is temporarily at capacity (HTTP 503)."""

    def __init__(
        self,
        message: str = "Host capacity saturated",
        request_id: str = "",
        response_body: str = "",
        error_code: str = "CAPACITY_SATURATED",
        remediation: str = "",
        service: str = "thanaton",
        warnings: Optional[List[str]] = None,
    ):
        trace_part = f" [request_id={request_id}]" if request_id else ""
        super().__init__(f"ThanatonCapacityError{trace_part}: {message}. Recommendation: Retry with exponential backoff and jitter.")
        self.status_code = 503
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or "CAPACITY_SATURATED"
        self.service = service or "thanaton"
        self.remediation = remediation or _remediation_for_status(503)
        self.warnings = list(warnings) if warnings else []


class ThanatonRateLimitError(ThanatonError):
    """Raised when tenant rate limit is exceeded (HTTP 429)."""

    def __init__(
        self,
        retry_after: int = 5,
        message: str = "Rate limit quota exceeded",
        request_id: str = "",
        response_body: str = "",
        error_code: str = "RATE_LIMITED",
        remediation: str = "",
        service: str = "thanaton",
        warnings: Optional[List[str]] = None,
    ):
        trace_part = f" [request_id={request_id}]" if request_id else ""
        super().__init__(f"ThanatonRateLimitError{trace_part}: {message} (Retry after {retry_after}s)")
        self.status_code = 429
        self.retry_after = retry_after
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or "RATE_LIMITED"
        self.service = service or "thanaton"
        self.remediation = remediation or _remediation_for_status(429)
        self.warnings = list(warnings) if warnings else []


class ThanatonTimeoutError(ThanatonError):
    """Raised when control plane HTTP request times out."""

    def __init__(
        self,
        message: str,
        request_id: str = "",
        error_code: str = "REQUEST_TIMEOUT",
        remediation: str = "",
        service: str = "thanaton",
    ):
        super().__init__(message)
        self.status_code = None
        self.request_id = request_id or ""
        self.error_code = error_code or "REQUEST_TIMEOUT"
        self.service = service or "thanaton"
        self.remediation = remediation or "Increase client timeout or inspect gateway latency via `thanaton doctor`."
        self.warnings = []


class ThanatonConnectionError(ThanatonError):
    """Raised when the client cannot connect to the Thanaton control plane daemon."""

    def __init__(
        self,
        url: str,
        reason: str,
        request_id: str = "",
        error_code: str = "CONNECTION_ERROR",
        remediation: str = "",
        service: str = "thanaton",
    ):
        msg = (
            f"Cannot connect to Thanaton Daemon at {url} ({reason}).\n"
            "  -> If using managed cloud: Set base_url='https://nephis.theeducode.com' and api_key='mrd_live_...' (from NEPHIS_API_KEY)\n"
            "  -> Quickstart guide: https://nephis.theeducode.com/docs"
        )
        super().__init__(msg)
        self.url = url
        self.reason = reason
        self.status_code = 0
        self.request_id = request_id or ""
        self.error_code = error_code or "CONNECTION_ERROR"
        self.service = service or "thanaton"
        self.remediation = remediation or "Check network connectivity and NEPHIS_BASE_URL / THANATON_URL."
        self.warnings = []


class SSRFSecurityViolationError(ThanatonError):
    """Raised when sandbox execution attempts prohibited access to cloud metadata (169.254.169.254) or private networks."""

    def __init__(
        self,
        message: str = "Access to cloud metadata IP (169.254.169.254) prohibited",
        request_id: str = "",
        response_body: str = "",
        error_code: str = "SSRF_BLOCKED",
        remediation: str = "",
        service: str = "thanaton",
    ):
        super().__init__(f"SSRFSecurityViolationError: {message}")
        self.status_code = 403
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or "SSRF_BLOCKED"
        self.service = service or "thanaton"
        self.remediation = remediation or "Use public non-metadata destinations; private/link-local targets are blocked."
        self.warnings = []


class EgressPolicyViolationError(ThanatonError):
    """Raised when sandbox execution attempts unauthorized outbound networking under locked or allowlisted egress policies."""

    def __init__(
        self,
        message: str = "Outbound network access prohibited by egress policy",
        request_id: str = "",
        response_body: str = "",
        error_code: str = "EGRESS_BLOCKED",
        remediation: str = "",
        service: str = "thanaton",
    ):
        super().__init__(f"EgressPolicyViolationError: {message}")
        self.status_code = 403
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or "EGRESS_BLOCKED"
        self.service = service or "thanaton"
        self.remediation = remediation or "Update the sandbox egress allowlist or disable locked egress for authorized hosts."
        self.warnings = []


class EscalationRequiredException(ThanatonError):
    """Raised when an in-memory Tier 0 verifier operation requires Thanaton sandbox escalation."""

    def __init__(
        self,
        capability: str,
        attempted: str,
        reason: str,
        upgrade_code: str = "sandbox = client.upgrade_to_thanaton(session)",
        serialized_state: Optional[dict] = None,
        request_id: str = "",
        service: str = "thanaton",
    ):
        self.capability = capability
        self.attempted = attempted
        self.reason = reason
        self.upgrade_code = upgrade_code
        self.serialized_state = serialized_state or {}
        self.status_code = None
        self.error_code = "ESCALATION_REQUIRED"
        self.request_id = request_id or ""
        self.service = service or "thanaton"
        self.remediation = f"Upgrade to Thanaton sandbox using: `{upgrade_code}`"
        self.warnings = []
        super().__init__(
            f"EscalationRequired [{capability}]: Attempted `{attempted}` ({reason}). "
            f"Upgrade to Thanaton sandbox using: `{upgrade_code}`"
        )


class GatewayTimeoutError(APIError):
    """Raised on HTTP 504 GATEWAY_TIMEOUT without flattening to 502."""

    def __init__(
        self,
        message: str = "Gateway timeout",
        *,
        status_code: int = 504,
        request_id: str = "",
        response_body: str = "",
        error_code: str = "GATEWAY_TIMEOUT",
        remediation: str = "",
        service: str = "thanaton",
        warnings: Optional[List[str]] = None,
    ):
        super().__init__(
            status_code=status_code,
            message=message,
            request_id=request_id,
            response_body=response_body,
            error_code=error_code or "GATEWAY_TIMEOUT",
            remediation=remediation or _remediation_for_status(504),
            service=service,
            warnings=warnings,
        )


class InsufficientStorageError(APIError):
    """Raised on HTTP 507 INSUFFICIENT_STORAGE without flattening to 502."""

    def __init__(
        self,
        message: str = "Insufficient storage",
        *,
        status_code: int = 507,
        request_id: str = "",
        response_body: str = "",
        error_code: str = "INSUFFICIENT_STORAGE",
        remediation: str = "",
        service: str = "thanaton",
        warnings: Optional[List[str]] = None,
    ):
        super().__init__(
            status_code=status_code,
            message=message,
            request_id=request_id,
            response_body=response_body,
            error_code=error_code or "INSUFFICIENT_STORAGE",
            remediation=remediation or _remediation_for_status(507),
            service=service,
            warnings=warnings,
        )
