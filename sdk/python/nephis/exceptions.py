"""Ananke SDK Exceptions."""

def remediation_for_status(status_code: int) -> str:
    if status_code in (401, 403):
        return "Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify tenant permissions via `nephisctl whoami`."
    if status_code == 402:
        return "Credits exhausted or billing limit reached. Inspect balance via `nephisctl balance` or GET /v1/account/usage and top up."
    if status_code == 429:
        return "Rate limit exceeded. Wait for Retry-After before retrying."
    if status_code == 503:
        return "Service unavailable or upstream degraded. Inspect GET /readyz or `nephisctl reliability`."
    if status_code == 404:
        return "Resource or endpoint not found. Verify IDs and endpoint path."
    if status_code >= 500:
        return "Upstream server error. Capture request_id and check `nephisctl reliability`."
    return "Verify request parameters and try again."


class AnankeError(Exception):
    """Base exception for all Ananke SDK errors."""
    pass


class APIError(AnankeError):
    """Raised when the Ananke API returns an HTTP error."""

    def __init__(
        self,
        message: str,
        status_code: int = 500,
        response_body: str = "",
        request_id: str = "",
        error_code: str = "",
        retry_after: int | None = None,
        remediation: str = "",
    ):
        trace_part = f" [request_id={request_id}]" if request_id and f"request_id={request_id}" not in message else ""
        super().__init__(f"[{status_code}]{trace_part} {message}")
        self.status_code = status_code
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.remediation = remediation or remediation_for_status(status_code)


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

    def __init__(self, message: str, response_body: str = ""):
        AnankeError.__init__(self, message)
        self.status_code = None
        self.response_body = response_body


class SandboxNotFoundError(APIError):
    """Raised when the requested sandbox does not exist."""
    pass


class SQLError(APIError):
    """Raised when an embedded PostgreSQL query fails."""
    pass


class ExecutionTimeoutError(AnankeError):
    """Raised when an executed command exceeds its timeout limit."""
    pass


class AnankeConnectionError(AnankeError):
    """Raised when the client cannot connect to the Ananke control plane daemon."""
    def __init__(self, url: str, reason: str):
        msg = (
            f"Cannot connect to Ananke Daemon at {url} ({reason}).\n"
            "  -> Check the base URL (managed cloud: base_url='https://nephis.theeducode.com')\n"
            "  -> Set a valid API key, e.g. NEPHIS_API_KEY ('mrd_live_...' tenant key or 'esk_live_...' Eschaton key)\n"
            "  -> Quickstart guide: https://nephis.theeducode.com/docs"
        )
        super().__init__(msg)
        self.url = url
        self.reason = reason


class EscalationRequiredException(AnankeError):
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

