"""Ananke / Nephis SDK Exceptions."""

from typing import List, Optional


def remediation_for_status(status_code: Optional[int]) -> str:
    if status_code is None or status_code == 0:
        return "Check network connectivity and NEPHIS_BASE_URL configuration."
    if status_code == 400:
        return "Validation error. Verify request parameters (execution_mode='sandbox', isolation_mode='logical'|'process', grants=['fork_read'|'fork_grade']) and retry."
    if status_code == 401:
        return "Invalid or missing API key. Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify via `nephisctl whoami`."
    if status_code == 402:
        return "Credits exhausted or tier upgrade required (isolation_mode='process' requires a paid tier; use 'logical' on free tier or upgrade). Inspect balance via `nephisctl balance` or GET /v1/account/usage."
    if status_code == 403:
        return "Forbidden. Verify tenant permissions, grant scope (grading requires 'fork_grade', not 'fork_read'), or tier limits (isolation_mode='process' is restricted to paid tiers)."
    if status_code == 404:
        return "Resource or endpoint not found. Verify project, lab, branch, or sandbox IDs and endpoint path."
    if status_code == 409:
        return "Resource conflict (e.g., branch or project slug already exists). Choose a unique name or delete/reuse the existing resource."
    if status_code == 429:
        return "Rate limit exceeded. Wait for Retry-After before retrying."
    if status_code == 503:
        return "Service unavailable or upstream degraded. Inspect GET /readyz or `nephisctl reliability`."
    if status_code >= 500:
        return "Upstream server error. Capture request_id and check `nephisctl reliability`."
    return "Verify request parameters and try again."


class AnankeError(Exception):
    """Base exception for all Ananke / Nephis SDK errors."""

    status_code: Optional[int] = None
    error_code: str = ""
    request_id: str = ""
    service: str = "nephis"
    remediation: str = ""
    warnings: List[str] = []


class APIError(AnankeError):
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
        trace_part = f" [request_id={request_id}]" if request_id and f"request_id={request_id}" not in message else ""
        super().__init__(f"[{status_code}]{trace_part} {message}")
        self.status_code = status_code
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.service = service or "nephis"
        self.remediation = remediation or remediation_for_status(status_code)
        self.warnings = list(warnings) if warnings else []


class AuthenticationError(APIError):
    """Raised on HTTP 401/403 authentication or authorization failures."""
    pass


class InsufficientCreditsError(APIError):
    """Raised on HTTP 402 when tenant credits or quota are exhausted."""
    pass


class RateLimitError(APIError):
    """Raised on HTTP 429 rate limiting, preserving Retry-After."""
    pass


class ServiceUnavailableError(APIError):
    """Raised on HTTP 503 when an upstream or event journal is unavailable."""
    pass


class RequestTimeoutError(APIError):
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
        AnankeError.__init__(self, message)
        self.status_code = None
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or "REQUEST_TIMEOUT"
        self.retry_after = None
        self.service = service or "nephis"
        self.remediation = remediation or "Increase client timeout or check gateway latency via `nephisctl doctor`."
        self.warnings = []


class SandboxNotFoundError(APIError):
    """Raised when the requested sandbox does not exist."""
    pass


class SQLError(APIError):
    """Raised when an embedded PostgreSQL query fails."""
    pass


class ExecutionTimeoutError(AnankeError):
    """Raised when an executed command exceeds its timeout limit."""

    def __init__(
        self,
        message: str,
        request_id: str = "",
        error_code: str = "EXECUTION_TIMEOUT",
        service: str = "nephis",
        remediation: str = "",
    ):
        super().__init__(message)
        self.status_code = None
        self.request_id = request_id or ""
        self.error_code = error_code or "EXECUTION_TIMEOUT"
        self.service = service or "nephis"
        self.remediation = remediation or "Increase command timeout or optimize workload execution time."
        self.warnings = []


class AnankeConnectionError(AnankeError):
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
        super().__init__(msg)
        self.url = url
        self.reason = reason
        self.status_code = 0
        self.request_id = request_id or ""
        self.error_code = error_code or "CONNECTION_ERROR"
        self.service = service or "nephis"
        self.remediation = remediation or "Check network connectivity and NEPHIS_BASE_URL."
        self.warnings = []


class EscalationRequiredException(AnankeError):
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
        super().__init__(
            f"EscalationRequired [{capability}]: Attempted `{attempted}` ({reason}). "
            f"Upgrade to Thanaton sandbox using: `{upgrade_code}`"
        )
