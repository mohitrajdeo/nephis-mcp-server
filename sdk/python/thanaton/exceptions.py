"""Thanaton Exception Classes."""


def _remediation_for_status(status_code: int) -> str:
    if status_code in (401, 403):
        return "Check NEPHIS_API_KEY / THANATON_API_KEY and verify permissions via `thanaton whoami`."
    if status_code == 402:
        return "Credits exhausted or billing limit reached. Inspect balance via GET /v1/account/usage and top up."
    if status_code == 429:
        return "Rate limit exceeded. Wait for Retry-After before retrying."
    if status_code == 503:
        return "Service unavailable or upstream degraded. Inspect GET /readyz or `nephisctl reliability`."
    return "Verify request parameters and try again."


class ThanatonError(Exception):
    """Base exception for all Thanaton SDK errors."""
    pass


class APIError(ThanatonError):
    """Raised when the Thanaton Control Plane returns an HTTP error status."""
    def __init__(
        self,
        status_code: int,
        message: str,
        request_id: str = "",
        response_body: str = "",
        error_code: str = "",
        retry_after: int | None = None,
        remediation: str = "",
    ):
        trace_part = f", request_id={request_id}" if request_id else ""
        super().__init__(f"Thanaton API Error [{status_code}{trace_part}]: {message}")
        self.status_code = status_code
        self.message = message
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.remediation = remediation or _remediation_for_status(status_code)


class AuthenticationError(APIError):
    """Raised on HTTP 401/403 authentication or authorization failures."""
    pass


class InsufficientCreditsError(APIError):
    """Raised on HTTP 402 when tenant credits or quota are exhausted."""
    pass


class SandboxNotFoundError(ThanatonError):
    """Raised when referencing a non-existent or expired sandbox ID."""
    pass


class SQLError(ThanatonError):
    """Raised when a sandbox database query fails execution."""
    pass


class ExecutionTimeoutError(ThanatonError):
    """Raised when an in-sandbox command exceeds its specified timeout window."""
    pass


class EschatonFuelExhaustedError(ThanatonError):
    """Raised when bytecode/script execution exhausts allocated gas/fuel budget."""
    def __init__(self, message: str = "Execution halted: Eschaton gas/fuel budget exhausted"):
        super().__init__(f"EschatonFuelExhaustedError: {message}. Recommendation: Optimize computational complexity or increase initial execution fuel.")


class ThanatonCapacityError(ThanatonError):
    """Raised when the microVM control plane is temporarily at capacity (HTTP 503)."""
    def __init__(self, message: str = "Host capacity saturated", request_id: str = "", response_body: str = ""):
        trace_part = f" [request_id={request_id}]" if request_id else ""
        super().__init__(f"ThanatonCapacityError{trace_part}: {message}. Recommendation: Retry with exponential backoff and jitter.")
        self.status_code = 503
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.remediation = _remediation_for_status(503)


class ThanatonRateLimitError(ThanatonError):
    """Raised when tenant rate limit is exceeded (HTTP 429)."""
    def __init__(self, retry_after: int = 5, message: str = "Rate limit quota exceeded", request_id: str = "", response_body: str = ""):
        trace_part = f" [request_id={request_id}]" if request_id else ""
        super().__init__(f"ThanatonRateLimitError{trace_part}: {message} (Retry after {retry_after}s)")
        self.status_code = 429
        self.retry_after = retry_after
        self.request_id = request_id or ""
        self.response_body = response_body or message
        self.remediation = _remediation_for_status(429)


class ThanatonTimeoutError(ThanatonError):
    """Raised when control plane HTTP request times out."""
    pass


class ThanatonConnectionError(ThanatonError):
    """Raised when the client cannot connect to the Thanaton control plane daemon."""
    def __init__(self, url: str, reason: str):
        msg = (
            f"Cannot connect to Thanaton Daemon at {url} ({reason}).\n"
            "  -> If using managed cloud: Set base_url='https://nephis.theeducode.com' and api_key='mrd_live_...' (from NEPHIS_API_KEY)\n"
            "  -> Quickstart guide: https://nephis.theeducode.com/docs"
        )
        super().__init__(msg)
        self.url = url
        self.reason = reason


class SSRFSecurityViolationError(ThanatonError):
    """Raised when sandbox execution attempts prohibited access to cloud metadata (169.254.169.254) or private networks."""
    def __init__(self, message: str = "Access to cloud metadata IP (169.254.169.254) prohibited"):
        super().__init__(f"SSRFSecurityViolationError: {message}")


class EgressPolicyViolationError(ThanatonError):
    """Raised when sandbox execution attempts unauthorized outbound networking under locked or allowlisted egress policies."""
    def __init__(self, message: str = "Outbound network access prohibited by egress policy"):
        super().__init__(f"EgressPolicyViolationError: {message}")


class EscalationRequiredException(ThanatonError):
    """Raised when an in-memory Tier 0 verifier operation requires hardware MicroVM escalation."""
    def __init__(
        self,
        capability: str,
        attempted: str,
        reason: str,
        upgrade_code: str = "sandbox = client.upgrade_to_thanaton(session)",
        serialized_state: dict = None,
    ):
        self.capability = capability
        self.attempted = attempted
        self.reason = reason
        self.upgrade_code = upgrade_code
        self.serialized_state = serialized_state or {}
        super().__init__(
            f"EscalationRequired [{capability}]: Attempted `{attempted}` ({reason}). "
            f"Upgrade to Thanaton MicroVM using: `{upgrade_code}`"
        )
