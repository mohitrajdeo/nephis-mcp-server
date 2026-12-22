"""
Nephis SDK: ephemeral execution substrate for isolated compute & database work.
Execution is code in -> execute -> done; copies/branches are created on demand
from a base/parent and released after use (Nephis Execute for ephemeral runs;
Nephis Preview for hosted copies). Same features on trial and paid keys;
only credit balance and limits differ.
Provides native bindings for sandboxing, deterministic storage, and speculative execution.
"""

from thanaton._obs import build_safe_url
from thanaton.client import (
    Client as ThanatonClient,
    SQL_LOGICAL_PRACTICAL_GRADE_COMMAND,
    Sandbox as ThanatonSandbox,
)
from thanaton.exceptions import (
    APIError,
    EscalationRequiredException,
    ExecutionTimeoutError,
    GatewayTimeoutError,
    InsufficientStorageError,
    SQLError,
    SandboxNotFoundError,
    ThanatonConnectionError,
    ThanatonError,
)

from nephis.auth import (
    bootstrap_agent_key,
    load_stored_credentials,
    resolve_api_key,
    resolve_base_url,
    save_credentials,
)
from nephis.client import (
    AdminManager,
    AgentEnvManager,
    AnvilManager,
    Client,
    CohortsFacade,
    GradeFacade,
    LabsFacade,
    LazyLogManager,
    NephisClient,
    OZZManager,
    ResearchManager,
    SpecBoxManager,
)
from nephis.retry import RetryConfig
from nephis.webhooks import (
    WebhookManager,
    sign_webhook_payload,
    verifyWebhookSignature,
    verify_webhook_signature,
)

__version__ = "1.1.1"

# Canonical NEPHIS aliases
NephisError = ThanatonError
NephisConnectionError = ThanatonConnectionError
NephisAPIError = APIError

# Try optional sub-engine imports for unified convenience
try:
    from mnemon import MnemonClient, MnemonException, QueryResult, TenantStatus
except ImportError:
    pass

try:
    from eschaton import (
        ESCHATON_VALIDATION_ERROR_CODES,
        EschatonClient,
        EschatonError,
        EschatonValidationError,
        TestCaseResult,
    )
except ImportError:
    pass

from .wave9_types import (
    AdminTraceResponse,
    BranchCheckpoint,
    BranchDBBindingSummary,
    BranchLineageNode,
    BranchRowDiffRequest,
    BranchXRayResponse,
    CgroupV2Telemetry,
    CompareJSONDiffEntry,
    CompareProbeDiff,
    CompareProbeRequest,
    CompareProbeResponse,
    CompareProbeSide,
    CompareTextDiffLine,
    IsolationAuditEvent,
    KernelOnionRing,
    LabBranchCheckpointsResponse,
    MemoryEventsTelemetry,
    PsiPressureTelemetry,
    QuotaLeasesResponse,
    RoleHardeningSummary,
    RowDiffEntry,
    RowDiffResponse,
    RowDiffSQLGateMeta,
    RowDiffSummaryPayload,
    SandboxIsolationResponse,
    WarmPoolEngineSummary,
    WarmPoolStatusResponse,
    WebhookDeliveriesResponse,
)

__all__ = [
    "NephisClient",
    "Client",
    "ThanatonClient",
    "ThanatonSandbox",
    "AgentEnvManager",
    "EschatonClient",
    "EschatonError",
    "EschatonValidationError",
    "ESCHATON_VALIDATION_ERROR_CODES",
    "TestCaseResult",
    "GatewayTimeoutError",
    "InsufficientStorageError",
    "SQL_LOGICAL_PRACTICAL_GRADE_COMMAND",
    "build_safe_url",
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
    "AdminTraceResponse",
    "BranchCheckpoint",
    "BranchDBBindingSummary",
    "BranchLineageNode",
    "BranchRowDiffRequest",
    "BranchXRayResponse",
    "CgroupV2Telemetry",
    "CompareJSONDiffEntry",
    "CompareProbeDiff",
    "CompareProbeRequest",
    "CompareProbeResponse",
    "CompareProbeSide",
    "CompareTextDiffLine",
    "IsolationAuditEvent",
    "KernelOnionRing",
    "LabBranchCheckpointsResponse",
    "MemoryEventsTelemetry",
    "PsiPressureTelemetry",
    "QuotaLeasesResponse",
    "RoleHardeningSummary",
    "RowDiffEntry",
    "RowDiffResponse",
    "RowDiffSQLGateMeta",
    "RowDiffSummaryPayload",
    "SandboxIsolationResponse",
    "WarmPoolEngineSummary",
    "WarmPoolStatusResponse",
    "WebhookDeliveriesResponse",
    "LabsFacade",
    "GradeFacade",
    "CohortsFacade",
    "WebhookManager",
    "verify_webhook_signature",
    "verifyWebhookSignature",
    "sign_webhook_payload",
    "RetryConfig",
    "__version__",
]
