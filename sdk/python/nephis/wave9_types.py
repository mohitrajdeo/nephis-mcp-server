"""TypedDict definitions for Wave 9 Thanaton, Mnemon, and Admin/Observability endpoints."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, TypedDict


class BranchDBBindingSummary(TypedDict, total=False):
    engine: str
    mnemon_project_id: str
    mnemon_branch_id: str
    env_var_name: str
    isolation_mode: str
    state: str
    endpoint_redacted: str


class BranchLineageNode(TypedDict, total=False):
    branch_id: str
    name: str
    parent_branch_id: str
    state: str
    isolation_mode: str


class BranchXRayResponse(TypedDict, total=False):
    lab_id: str
    lab_name: str
    lab_slug: str
    service_role: str
    project_id: str
    branch: str
    branch_id: str
    status: str
    autofreeze_state: str
    freeze_mode: str
    idle_ram_bytes: Optional[int]
    files_diff: Dict[str, str]
    file_count: int
    files_diff_bytes: Optional[int]
    diff_hash: str
    diff_updated_at: str
    frozen_at: str
    db_binding: Optional[BranchDBBindingSummary]
    db_bindings: List[BranchDBBindingSummary]
    isolation_mode: str
    execution_mode: str
    lab_profile: str
    preview_url: str
    last_reset_ms: Optional[int]
    last_reset_at: str
    parent_lineage: List[BranchLineageNode]
    checkpoints_count: int
    observed_at: str


class BranchCheckpoint(TypedDict, total=False):
    id: str
    sequence: int
    kind: str
    timestamp: str
    summary: str
    file_count: int
    diff_bytes: Optional[int]
    diff_hash: str
    duration_ms: Optional[int]
    idle_ram_bytes: Optional[int]
    files_diff: Dict[str, str]


class LabBranchCheckpointsResponse(TypedDict, total=False):
    lab_id: str
    branch: str
    checkpoints: List[BranchCheckpoint]
    count: int
    observed_at: str


class CompareProbeRequest(TypedDict, total=False):
    branch: str
    service_role: str
    mode: str  # "http" | "sql"
    method: str
    path: str
    headers: Dict[str, str]
    body: str
    sql: str
    timeout_sec: int


class CompareProbeSide(TypedDict, total=False):
    branch: str
    branch_id: str
    reachable: bool
    status_code: int
    duration_ms: int
    headers: Dict[str, str]
    body: str
    content_type: str
    error: str
    worker_slot: str


class CompareJSONDiffEntry(TypedDict, total=False):
    path: str
    kind: str
    main: Any
    branch: Any


class CompareTextDiffLine(TypedDict, total=False):
    op: str
    line: str


class CompareProbeDiff(TypedDict, total=False):
    identical: bool
    status_delta: bool
    latency_delta_ms: Optional[int]
    format: str
    json_changes: List[CompareJSONDiffEntry]
    text_diff_lines: List[CompareTextDiffLine]


class CompareProbeResponse(TypedDict, total=False):
    lab_id: str
    branch: str
    mode: str
    method: str
    path: str
    sql: str
    main: CompareProbeSide
    target: CompareProbeSide
    diff: CompareProbeDiff
    observed_at: str


class KernelOnionRing(TypedDict, total=False):
    key: str
    ring_index: int
    label: str
    status: str
    value: str
    detail: str
    parameters: Dict[str, str]


class PsiPressureTelemetry(TypedDict, total=False):
    some_avg10: Optional[float]
    some_avg60: Optional[float]
    some_avg300: Optional[float]
    some_total: Optional[int]
    full_avg10: Optional[float]
    full_avg60: Optional[float]
    full_avg300: Optional[float]
    full_total: Optional[int]


class MemoryEventsTelemetry(TypedDict, total=False):
    low: Optional[int]
    high: Optional[int]
    max: Optional[int]
    oom: Optional[int]
    oom_kill: Optional[int]


class CgroupV2Telemetry(TypedDict, total=False):
    available: bool
    cgroup_path: str
    controllers: List[str]
    memory_current_bytes: Optional[int]
    memory_high_bytes: Optional[int]
    memory_max_bytes: Optional[int]
    pids_current: Optional[int]
    pids_max: Optional[int]
    cpu_max: str
    io_max: str
    memory_events: Optional[MemoryEventsTelemetry]
    cpu_psi: Optional[PsiPressureTelemetry]
    memory_psi: Optional[PsiPressureTelemetry]
    io_psi: Optional[PsiPressureTelemetry]


class IsolationAuditEvent(TypedDict, total=False):
    id: str
    timestamp: str
    sandbox_id: str
    rule: str
    action: str
    command: str
    status: str
    source: str


class SandboxIsolationResponse(TypedDict, total=False):
    sandbox_id: str
    available: bool
    reason: str
    execution_mode: str
    autofreeze_state: str
    idle_ram_bytes: Optional[int]
    files_diff_bytes: Optional[int]
    files_diff_count: int
    last_hydrate_ms: Optional[int]
    idle_sleep_sec: Optional[int]
    overlayfs: str
    pivot_root: str
    landlock_abi: str
    seccomp_bpf: str
    netns: str
    netns_ip: str
    cgroup_v2: CgroupV2Telemetry
    memory_events: Optional[MemoryEventsTelemetry]
    cpu_psi: Optional[PsiPressureTelemetry]
    memory_psi: Optional[PsiPressureTelemetry]
    io_psi: Optional[PsiPressureTelemetry]
    egress_blocked_count: Optional[int]
    egress_events: List[IsolationAuditEvent]
    rings: List[KernelOnionRing]
    observed_at: str


class WarmPoolEngineSummary(TypedDict, total=False):
    engine: str
    active: bool
    ready: int
    leased: int
    warming: int
    total_capacity: int
    avg_acquire_ms: Optional[float]


class RoleHardeningSummary(TypedDict, total=False):
    noinherit: bool
    nocreatedb: bool
    nocreaterole: bool
    noreplication: bool
    nobypassrls: bool
    temp_file_limit: str
    statement_timeout_ms: int
    lock_timeout_ms: int
    idle_in_tx_timeout_ms: int
    work_mem: str


class WarmPoolStatusResponse(TypedDict, total=False):
    project_id: str
    parent_branch: str
    engine: str
    isolation_mode: str
    ready: int
    leased: int
    warming: int
    total_capacity: int
    avg_acquire_ms: Optional[float]
    last_acquire_ms: Optional[float]
    slot_pressure: Optional[float]
    pool_hits: int
    pool_misses: int
    drops_pending: int
    drops_done: int
    slots: List[Dict[str, Any]]
    engines: Dict[str, WarmPoolEngineSummary]
    role_hardening: Optional[RoleHardeningSummary]
    circuit_tripped: bool
    last_error: str


class BranchRowDiffRequest(TypedDict, total=False):
    parent_branch: str
    table: str
    collection: str
    key_prefix: str
    key_column: str
    limit: int


class RowDiffEntry(TypedDict, total=False):
    key: str
    status: str
    left_row: Optional[Dict[str, Any]]
    right_row: Optional[Dict[str, Any]]
    changed_columns: List[str]


class RowDiffSummaryPayload(TypedDict, total=False):
    inserted: int
    modified: int
    deleted: int
    unchanged: int
    total_compared: int


class RowDiffSQLGateMeta(TypedDict, total=False):
    allowed: bool
    circuit_tripped: bool
    mode: str


class RowDiffResponse(TypedDict, total=False):
    project_id: str
    engine: str
    parent_branch: str
    branch: str
    target: str
    limit: int
    truncated: bool
    key_column: str
    columns: List[str]
    summary: RowDiffSummaryPayload
    parent_duration_ms: float
    branch_duration_ms: float
    entries: List[RowDiffEntry]
    sqlgate: RowDiffSQLGateMeta


class AdminTraceResponse(TypedDict, total=False):
    request_id: str
    status: str
    spans: List[Dict[str, Any]]
    events: List[Dict[str, Any]]


class QuotaLeasesResponse(TypedDict, total=False):
    leases: List[Dict[str, Any]]
    count: int
    observed_at: str


class WebhookDeliveriesResponse(TypedDict, total=False):
    deliveries: List[Dict[str, Any]]
    count: int
    observed_at: str
