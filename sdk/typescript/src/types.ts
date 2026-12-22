/**
 * Thanaton & Ananke TypeScript SDK - Core Type Definitions
 */

export interface ClientOptions {
  /** Thanaton Control Plane Base URL (defaults to https://nephis.theeducode.com) */
  baseUrl?: string;
  /** Optional API Bearer Token for cloud/multi-tenant deployments */
  apiKey?: string;
  /** Global HTTP Request Timeout in ms (default: 30000) */
  timeoutMs?: number;
  /** Optional default X-Request-ID correlation header for outbound requests */
  requestId?: string;
  /** Optional observability debug hook called on request/response/error */
  debugHook?: import("./obs.js").DebugHook;
  /** Optional service label for errors/traces (defaults to "thanaton") */
  service?: string;
  /** Optional retry configuration for transient 429/502/503/504 and network errors */
  retry?: import("./retry.js").RetryOptions;
}

export type SandboxRuntime = "silicon" | "node" | "python";

/** Backend execution mode. The only supported value is "sandbox". */
export type ExecutionMode = "sandbox";

/**
 * Branch isolation mode accepted by the backend branch-creation routes
 * (POST /v1/projects/{id}/branches, POST /api/v1/projects/{id}/branches and
 * POST /api/v1/labs/{id}/branches). Free-tier keys are restricted to
 * "logical"; paid keys may use "logical" or "process". The restriction is
 * enforced by the backend; the SDK only validates the value locally.
 */
export type IsolationMode = "logical" | "process";

/** Course-lab and dedicated execution profile behind the unified B2B lab API. */
export type LabProfile = "browser_zero" | "request_pooled" | "checkpoint_lean" | "dedicated";

/** Lab grant names supported by the backend. */
export type LabGrant = "fork_read" | "fork_grade";

/** The six database env vars the backend injects selectively (only for engines the caller selected). */
export type DatabaseEnvVarName =
  | "DATABASE_URL"
  | "MYSQL_URL"
  | "MONGO_URL"
  | "REDIS_URL"
  | "SQLITE_PATH"
  | "QDRANT_URL";

/** Engine -> env var injected for that engine. MariaDB uses the MySQL var. */
export const DATABASE_ENV_VAR_BY_ENGINE: Record<string, DatabaseEnvVarName> = {
  postgres: "DATABASE_URL",
  mysql: "MYSQL_URL",
  mariadb: "MYSQL_URL",
  mongodb: "MONGO_URL",
  mongo: "MONGO_URL",
  redis: "REDIS_URL",
  sqlite: "SQLITE_PATH",
  qdrant: "QDRANT_URL",
};

/** Env var name the backend injects for an engine. Throws for unknown engines; never invents a var. */
export function databaseEnvVarName(engine: string): DatabaseEnvVarName {
  const name = DATABASE_ENV_VAR_BY_ENGINE[String(engine || "").toLowerCase()];
  if (!name) {
    throw new Error(`Unsupported database engine "${engine}"; supported engines are postgres, mysql, mongodb, redis, sqlite, qdrant.`);
  }
  return name;
}

export interface DatabaseBinding {
  engine: string;
  env_var_name: string;
  endpoint_url: string;
  branch_id?: string;
  isolation_mode?: IsolationMode | string;
  [key: string]: any;
}

/**
 * Build the selective env map from server-returned bindings: only engines in
 * `engines` (when given) are included, using the server-provided
 * env_var_name/endpoint_url values verbatim. Throws if a selected engine has
 * no binding instead of inventing a value.
 */
export function buildDatabaseEnv(
  bindings: DatabaseBinding[],
  engines?: string[]
): Record<string, string> {
  const wanted = engines ? engines.map((e) => String(e).toLowerCase()) : null;
  const byEngine = new Map<string, DatabaseBinding>();
  for (const b of bindings || []) {
    if (b && typeof b.engine === "string" && typeof b.endpoint_url === "string" && b.endpoint_url) {
      byEngine.set(b.engine.toLowerCase(), b);
    }
  }
  const env: Record<string, string> = {};
  if (wanted) {
    for (const eng of wanted) {
      const binding = byEngine.get(eng === "mongo" ? "mongodb" : eng === "mariadb" ? "mysql" : eng) || byEngine.get(eng);
      if (!binding) {
        throw new Error(`No database binding returned for selected engine "${eng}"; refusing to invent an env value.`);
      }
      env[binding.env_var_name || databaseEnvVarName(binding.engine)] = binding.endpoint_url;
    }
    return env;
  }
  for (const binding of byEngine.values()) {
    env[binding.env_var_name || databaseEnvVarName(binding.engine)] = binding.endpoint_url;
  }
  return env;
}

export interface CreateBranchOptions {
  /** New branch name (backend field `name`). */
  name?: string;
  /** Alias for `name`. */
  branch?: string;
  /** Alias for `name` (camelCase). */
  branchName?: string;
  /** Alias for `name` (snake_case, accepted by POST /api/v1/labs/{id}/branches). */
  branch_name?: string;
  parentBranch?: string;
  /** "logical" or "process"; free tier is restricted to "logical" by the backend. */
  isolationMode?: IsolationMode;
  /** Only "sandbox" is supported. Defaults to "sandbox" when sent by the SDK. */
  executionMode?: ExecutionMode;
  /** Selective database engines to bind/inject for this branch (subset of the six engines). */
  databases?: string[];
  /** Lab grants for this branch: "fork_read" and/or "fork_grade". */
  grants?: LabGrant[];
  /** Unified course-lab profile (defaults to "checkpoint_lean" on createLabBranch). */
  labProfile?: LabProfile;
  /** Snake-case alias for labProfile. */
  lab_profile?: LabProfile;
  [key: string]: any;
}

export type CreateLabBranchOptions = CreateBranchOptions;

export interface BranchCreateResult {
  name?: string;
  branch?: string;
  branch_name?: string;
  lab_id?: string;
  lab_profile?: LabProfile | string;
  isolation_mode?: IsolationMode | string;
  execution_mode?: string;
  preview_url?: string;
  domain?: string;
  db_bindings?: DatabaseBinding[];
  service_branches?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface LabResetOptions {
  /** Perform a hard reset back to the lab checkpoint snapshot. */
  hard?: boolean;
  /** Optional explicit snapshot ID to restore. */
  snapshotId?: string;
  snapshot_id?: string;
  [key: string]: any;
}

export interface LabResetResult {
  lab_id?: string;
  branch?: string;
  state?: string;
  reset?: boolean;
  [key: string]: any;
}

export type FrontendMode = "browser_react" | "server";
export type FrontendProfile = "browser_zero" | "checkpoint_lean";

export interface LabGradeReceipt {
  receipt_id: string;
  algorithm: string;
  timestamp: string;
  signature?: string;
  webhook_dispatched: boolean;
  webhook_status?: number;
  webhook_error?: string;
}

export interface LabGradeOptions {
  /** Test-runner command allowed by the backend (e.g. "pytest -q" or "npx playwright test --reporter=json"). */
  command?: string;
  serviceRole?: string;
  service_role?: string;
  timeoutSec?: number;
  timeout_sec?: number;
  httpPath?: string;
  http_path?: string;
  httpAssertions?: any;
  http_assertions?: any;
  sqlAssertions?: any;
  sql_assertions?: any;
  /** Compact map of student-modified relative file paths to contents. */
  filesDiff?: Record<string, string>;
  files_diff?: Record<string, string>;
  /** Optional content-addressed ref for client-side compiled bundle. */
  clientBundleRef?: string;
  client_bundle_ref?: string;
  frontendMode?: FrontendMode;
  frontend_mode?: FrontendMode;
  graderMode?: "external_diff" | "pytest" | "playwright" | "sql";
  grader_mode?: "external_diff" | "pytest" | "playwright" | "sql";
  studentWritablePaths?: string[];
  student_writable_paths?: string[];
  idempotencyKey?: string;
  profile?: FrontendProfile;
  webhookUrl?: string;
  webhook_url?: string;
  /** Enqueue grading asynchronously (POST .../grade?mode=async, returns 202 with job_id). */
  async?: boolean;
  mode?: "sync" | "async";
  [key: string]: any;
}

export type GradeJobStatus = "queued" | "running" | "completed" | "failed";

export interface LabGradeJob {
  job_id: string;
  lab_id: string;
  branch: string;
  status: GradeJobStatus | string;
  queue_depth?: number;
  retry_after?: number;
  poll_url?: string;
  stream_url?: string;
  created_at?: string;
  started_at?: string;
  completed_at?: string;
  result?: LabGradeResult;
  error?: string;
  [key: string]: any;
}

export interface LabGradeResult {
  lab_id: string;
  branch: string;
  passed: boolean;
  score: number;
  total_checks: number;
  passed_checks: number;
  exit_code?: number;
  stdout?: string;
  stderr?: string;
  wall_ms?: number;
  tests_passed?: number;
  tests_total?: number;
  grader_mode?: "external_diff" | "pytest" | "playwright" | "sql" | string;
  files_diff_applied?: number;
  receipt?: LabGradeReceipt;
  job_id?: string;
  status?: GradeJobStatus | string;
  poll_url?: string;
  stream_url?: string;
  results: Array<{
    kind: string;
    target?: string;
    passed: boolean;
    exit_code?: number;
    duration_ms?: number;
    error?: string;
    [key: string]: any;
  }>;
  [key: string]: any;
}

export type SandboxState = "running" | "sleeping" | "frozen" | "stopped" | "unknown";

export interface CreateSandboxOptions {
  /** Sandbox runtime engine: 'silicon' (Isolate), 'node', 'python'. */
  runtime?: SandboxRuntime;
  /** Execution mode: only 'sandbox' is supported (backend default). */
  executionMode?: ExecutionMode;
  /** Branch isolation mode where the route accepts it: 'logical' or 'process'. */
  isolationMode?: IsolationMode;
  /** Selective database engines to inject env vars for (subset of postgres, mysql, mongodb, redis, sqlite, qdrant). */
  databases?: string[];
  /** Whether to bundle an embedded PostgreSQL instance in the sandbox */
  withDb?: boolean;
  /** Memory allocated to the sandbox in MiB (e.g. 128, 256, 512, 1024, 2048) */
  memoryMb?: number;
  /** CPU limit percentage (100 = 1 full core) */
  cpuQuotaPct?: number;
  /** Optional Tenant / Organization identifier */
  tenantId?: string;
  /** Startup timeout in milliseconds */
  timeoutMs?: number;
}

export interface CreateProjectOptions {
  name: string;
  slug?: string;
  runtime?: "nodejs" | "python" | "go" | "rust" | "docker";
  executionMode?: ExecutionMode;
  appPort?: number;
}

export interface ProjectMetadata {
  id: string;
  name: string;
  slug: string;
  runtime: string;
  execution_mode: ExecutionMode;
  app_port: number;
  full_domain: string;
  preview_domain: string;
  state?: string;
  created_at?: string;
}

export interface DeployCodeOptions {
  /** Project slug. One of `slug`, `projectSlug`, or `projectId` is required (aliases, checked in that order). */
  projectSlug?: string;
  /** Alias for `projectSlug`: options.slug ?? options.projectSlug ?? options.projectId */
  slug?: string;
  /** Alias for `projectSlug`: options.slug ?? options.projectSlug ?? options.projectId */
  projectId?: string;
  /** Snake-case alias for `projectSlug` (tolerated at runtime). */
  project_id?: string;
  code?: string;
  filename?: string;
  runtime?: "nodejs" | "python";
  executionMode?: ExecutionMode;
  environment?: "production" | "staging";
  branch?: string;
}

export interface DeployResult {
  success: boolean;
  status: string;
  assigned_port?: number;
  primary_url?: string;
  custom_url?: string;
}

export interface SandboxMetadata {
  id: string;
  tenant_id: string;
  runtime: string;
  box_id?: number;
  pid?: number;
  has_db: boolean;
  db_port?: number;
  db_url?: string;
  cgroup_path?: string;
  state: SandboxState;
  created_at: string;
  last_active_at: string;
  boot_duration_ms: number;
}

export interface ExecOptions {
  /** Execution timeout in milliseconds (default: 15000) */
  timeoutMs?: number;
  /** Environment variables to pass into the guest process */
  env?: Record<string, string>;
  /** Working directory inside the guest filesystem */
  cwd?: string;
}

export interface ExecResult {
  /** Standard output */
  stdout: string;
  /** Standard error */
  stderr: string;
  /** Process exit code (0 for success) */
  exitCode: number;
  /** True if exitCode === 0 */
  ok: boolean;
  /** Execution duration in milliseconds */
  durationMs: number;
}

export interface RunCodeOptions {
  /** Complete source code block (required) */
  code: string;
  /** Language runtime (runtime defaults to "python" when absent for untyped callers; kept required here for structural compatibility) */
  language: "python" | "javascript" | "typescript" | "go" | "rust" | "c" | "cpp" | "bash";
  /** Execution timeout in milliseconds */
  timeoutMs?: number;
}

export type NephisTier = "community" | "pro" | "enterprise";

export interface LicenseStatus {
  tier: NephisTier;
  tenant_id: string;
  is_valid: boolean;
  expires_at?: number | null;
}

export interface WebhookDispatchOptions {
  url: string;
  payload: string;
  secret?: string;
  retries?: number;
}

export interface FinOpsScanOptions {
  regions?: string;
  dryRun?: boolean;
}

export interface StoragePipeBenchOptions {
  sizeMb?: number;
  partSizeMb?: number;
  concurrency?: number;
}

export interface PTYInfo {
  sandbox_id: string;
  pty_endpoint?: string;
  terminal: string;
  cols?: number;
  rows?: number;
  websocket?: boolean;
  transport?: string;
  status: string;
}

export interface PortForwarding {
  sandbox_id: string;
  service_name: string;
  guest_port: number;
  host_port: number;
  connection_string: string;
  status: string;
  created_at: string;
}

export interface CandidateSpec {
  id: string;
  command?: string;
  code?: string;
  language?: string;
}

export interface CandidateRaceResult {
  candidate_id: string;
  status: "WINNER" | "REAPED" | "FAILED" | "TIMEOUT";
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
}

export interface SpeculativeRaceResult {
  problem_id?: string;
  winner_id?: string | null;
  winner_candidate_id?: string | null;
  total_candidates?: number;
  race_duration_ms: number;
  strategy: string;
  branches?: CandidateRaceResult[];
  results?: CandidateRaceResult[];
}

export interface WALRewindOptions {
  sandboxId?: string;
  projectId?: string;
  targetTime?: string;
  targetLsn?: string;
}

export interface WALRewindResult {
  status: string;
  sandbox_id?: string;
  project_id?: string;
  branch_id: string;
  target_time?: string;
  target_lsn?: string;
  db_url?: string;
  connection_string?: string;
  replay_duration?: number;
  rewind_latency_ms?: number;
  message: string;
}

export interface TwoPhasePromoteResult {
  status: "COMMITTED" | "ABORTED";
  promoted_branch_id: string;
  pruned_branches: string[];
  commit_duration_ms: number;
  message: string;
}

export interface VolumeAttachment {
  id: string;
  sandbox_id: string;
  mount_path: string;
  size_bytes: number;
  format: string;
  persist_at_scale: boolean;
  status: string;
  created_at: string;
}

export interface DualProbeResult {
  status: string;
  probe_mode: string;
  target: string;
  liveness: boolean;
  message: string;
  status_code?: number;
}

// -------------------------------------------------------------
// Eschaton Multi-Suite Assessment & Dynamic Evaluation Types
// -------------------------------------------------------------

export interface TestCaseSpec {
  id?: number | string;
  stdin?: string;
  expected_output?: string;
  schema_sql?: string;
  files?: Record<string, string>;
  output_file?: string;
}

export interface TestCaseResult {
  id?: number | string;
  test_case_id: number;
  stdin?: string;
  expected_output?: string | null;
  actual_output?: string;
  stdout: string;
  stderr: string;
  compile_output?: string;
  status?: string;
  status_id: number;
  exit_code?: number | null;
  execution_time_ms?: number;
  memory_kb?: number;
  time: number;
  memory: number;
  passed: boolean;
  [key: string]: any;
}

export type DatabaseEngine = "postgres" | "mysql" | "mariadb" | "mongodb" | "redis" | "sqlite" | "qdrant" | string;

export interface ExecuteSuiteOptions {
  sourceCode?: string;
  sourceFiles?: Record<string, string>;
  source_files?: Record<string, string>;
  languageId?: number;
  /**
   * Execution suite: Apex, Void (in-memory), FastBatch (canonicalized to Apex),
   * Complexity, Sanitizer, MemoryProfile, FileIO, DBMS, or SpecialJudge.
   */
  suite?: "Apex" | "Void" | "FastBatch" | "Complexity" | "Sanitizer" | "MemoryProfile" | "FileIO" | "DBMS" | "SpecialJudge" | string;
  testCases?: TestCaseSpec[];
  /** Supported database engines: postgres, mysql, mariadb, mongodb, redis, sqlite, qdrant */
  database?: DatabaseEngine;
  checkerCode?: string;
  checkerLanguageId?: number;
  verbose?: boolean | 0 | 1;
  /** Execution mode: only "sandbox" is supported. */
  executionMode?: ExecutionMode;
  execution_mode?: ExecutionMode;
  /** Stable caller-generated key; reuse it when retrying the same request. */
  idempotencyKey?: string;
}

export interface ExecuteSuiteResult {
  Results: TestCaseResult[];
  Error?: string;
  PassedCount?: number;
  TotalCount?: number;
}

export interface ComplexityProfileOptions {
  sourceCode: string;
  languageId?: number;
  stdin?: string;
}

export interface ComplexityProfileResult {
  Results: Array<{
    test_case_id: number;
    /** Under Complexity, `time` carries the Valgrind guest instruction
     *  count (not wall-clock seconds) for compatibility; prefer
     *  `instructions_executed`. No `complexity_class` is computed
     *  server-side from a single run. */
    time: number;
    memory: number;
    stdout: string;
    stderr: string;
    passed: boolean;
    status_id: number;
    instructions_executed?: number;
    read_accesses?: number;
    write_accesses?: number;
    complexity_class?: string;
  }>;
  Error?: string;
}

export interface SanitizeCheckOptions {
  sourceCode: string;
  languageId?: number;
  stdin?: string;
}

export interface SanitizeCheckResult {
  Results: Array<{
    test_case_id: number;
    time: number;
    memory: number;
    stdout: string;
    stderr: string;
    passed: boolean;
    status_id: number;
    asan_report?: string;
    memory_leaks?: boolean;
    use_after_free?: boolean;
    buffer_overflow?: boolean;
  }>;
  Error?: string;
}

export interface DBMSEvalOptions {
  sourceCode: string;
  schemaSql: string;
  /** Supported database engines: postgres, mysql, mariadb, mongodb, redis, sqlite, qdrant */
  database?: DatabaseEngine;
  expectedOutput?: string;
  stdin?: string;
}

export interface DBMSEvalResult {
  Results: Array<{
    test_case_id: number;
    time: number;
    memory: number;
    stdout: string;
    stderr: string;
    passed: boolean;
    status_id: number;
    schema_applied?: boolean;
    tuples_affected?: number;
  }>;
  Error?: string;
}

export interface FileIOEvalOptions {
  sourceCode: string;
  inputFilename?: string;
  inputContent?: string;
  outputFilename?: string;
  expectedOutput?: string;
  languageId?: number;
}

export interface FileIOEvalResult {
  Results: Array<{
    test_case_id: number;
    time: number;
    memory: number;
    stdout: string;
    stderr: string;
    passed: boolean;
    status_id: number;
    file_matched?: boolean;
  }>;
  Error?: string;
}

export interface SpecialJudgeOptions {
  sourceCode: string;
  checkerCode: string;
  languageId?: number;
  checkerLanguageId?: number;
  stdin?: string;
  expectedOutput?: string;
}

export interface SpecialJudgeResult {
  Results: Array<{
    test_case_id: number;
    time: number;
    memory: number;
    stdout: string;
    stderr: string;
    passed: boolean;
    status_id: number;
    checker_verdict?: string;
  }>;
  Error?: string;
}

export interface BatchExecuteOptions {
  sourceCode?: string;
  sourceFiles?: Record<string, string>;
  source_files?: Record<string, string>;
  tests: TestCaseSpec[];
  /** Execution suite: Apex, Void, or FastBatch (canonicalized to Apex). */
  suite?: "Apex" | "Void" | "FastBatch" | string;
  languageId?: number;
  idempotencyKey?: string;
}

export interface BatchExecuteResult {
  Results: TestCaseResult[];
  Error?: string;
}

// -------------------------------------------------------------
// Unified BaaS Multi-Tenant Auth & RLS Policy Types
// -------------------------------------------------------------

export type UnifiedKeyType = "publishable" | "secret" | "tenant_token";

export interface TenantAuthContext {
  tenantId: string;
  apiKey?: string;
  role?: "anon" | "authenticated" | "service_role";
  publishableKey?: string;
  secretKey?: string;
}

export interface RLSPolicyOptions {
  tenantId: string;
  table: string;
  policyName?: string;
  expression?: string;
  forAction?: "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "ALL";
}

export interface RLSPolicyResult {
  success: boolean;
  tenant_id: string;
  table: string;
  policy_name: string;
  sql_executed: string;
  duration_ms: number;
}

export interface CheckpointOptions {
  sandboxId: string;
  name?: string;
  snapshotType?: "ram" | "disk" | "full";
}

export interface CheckpointResult {
  snapshot_id: string;
  sandbox_id: string;
  name: string;
  size_bytes: number;
  duration_ms: number;
  created_at: string;
}

// -------------------------------------------------------------
// Mnemon 6-Engine Multi-Database Substrate Types
// (PostgreSQL, MySQL/MariaDB, MongoDB, Redis, SQLite, Qdrant)
// -------------------------------------------------------------

export interface CreateDatabaseOptions {
  engine?: DatabaseEngine;
  memoryMb?: number;
  vcpus?: number;
  parentBranch?: string;
}

export interface RedisCommandOptions {
  tenantId: string;
  command: string;
  args?: (string | number)[];
}

export interface RedisCommandResult {
  status: string;
  tenant_id: string;
  command: string;
  result: any;
  duration_ms: number;
}

export interface MongoQueryOptions {
  tenantId: string;
  collection: string;
  action?: "find" | "findOne" | "insertOne" | "insertMany" | "aggregate" | "count";
  filter?: Record<string, any>;
  projection?: Record<string, any>;
  pipeline?: any[];
  document?: Record<string, any>;
  documents?: Record<string, any>[];
}

export interface MongoQueryResult {
  status: string;
  tenant_id: string;
  collection: string;
  documents?: any[];
  inserted_id?: string;
  count?: number;
  duration_ms: number;
}

export interface VectorSearchOptions {
  tenantId: string;
  collection: string;
  vector: number[];
  limit?: number;
  filter?: Record<string, any>;
  withPayload?: boolean;
}

export interface VectorSearchResult {
  status: string;
  tenant_id: string;
  collection: string;
  points: Array<{
    id: string | number;
    score: number;
    payload?: Record<string, any>;
  }>;
  duration_ms: number;
}

export interface VectorUpsertOptions {
  tenantId: string;
  collection: string;
  points: Array<{
    id: string | number;
    vector: number[];
    payload?: Record<string, any>;
  }>;
}

export interface VectorUpsertResult {
  status: string;
  tenant_id: string;
  collection: string;
  upserted_count: number;
  duration_ms: number;
}






export interface DeploymentItem {
  id: string;
  project_id: string;
  environment: "production" | "staging";
  branch?: string;
  commit_hash?: string;
  status: "BUILDING" | "READY" | "FAILED" | "ROLLBACK";
  build_duration_ms?: number;
  bundle_size_bytes?: number;
  worker_node?: string;
  created_at: string;
}

export interface DeploymentsListResult {
  project_id: string;
  count: number;
  deployments: DeploymentItem[];
}

export interface DeploymentStatusResult {
  id: string;
  status: string;
  build_ms: number;
  size_bytes: number;
  node: string;
}

export interface SetPreviewOptions {
  projectId: string;
  deploymentId: string;
}

export interface ProjectMetricsResult {
  project_id: string;
  tenant: string;
  requests_per_minute: number;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
  p99_latency_ms: number | null;
  http_2xx_count: number;
  http_4xx_count: number;
  http_5xx_count: number;
  bandwidth_bytes: number;
  active_connections: number;
  source?: string;
  timeline_24h?: Array<Record<string, any>>;
  cost_saved_usd?: number | null;
}

export interface HealthStatus {
  status: string;
  score?: number;
  upstream_brain?: string;
  thanaton_hypervisor?: string;
  mnemon_db?: string;
  event_journal?: string;
  supported_languages_count?: number;
  http_status?: number;
  request_id?: string;
  [key: string]: any;
}

export interface ReadyzStatus {
  ready: boolean;
  upstreams?: Record<string, any>;
  http_status: number;
  request_id?: string;
  [key: string]: any;
}

export interface LivezStatus {
  alive: boolean;
  timestamp?: string;
  http_status?: number;
  request_id?: string;
  [key: string]: any;
}

export interface ReliabilityReport {
  scope: string;
  tenant_id: string;
  request_id?: string;
  overall_system_verdict: "UP" | "DEGRADED" | "DOWN" | "UNCONFIGURED" | string;
  cached?: boolean;
  system_status: Array<{
    service: string;
    status: string;
    status_reason?: string;
    latency_ms: number;
    tier1_passed: number;
    tier1_total: number;
    tier2_passed?: number;
    tier2_total?: number;
    observed_at: string;
  }>;
  tenant_request_summary: Record<string, any>;
  recent_requests: Array<Record<string, any>>;
  upstream_analytics?: any;
  active_system_alerts?: Array<Record<string, any>>;
  observed_at: string;
}

export interface AccountInfo {
  tenant_id?: string;
  active: boolean;
  is_credits_expired?: boolean;
  tier?: string;
  [key: string]: any;
}

export interface AccountUsage {
  balance_credits: number;
  daily_limit_cr: number;
  daily_usage_cr: number;
  [key: string]: any;
}

export interface AccountActivityEntry {
  id: string;
  tenant_id: string;
  user_id: string;
  api_key_id: string;
  api_key_prefix: string;
  service: "gateway" | "thanaton" | "mnemon" | "eschaton" | string;
  action: string;
  method: string;
  path: string;
  target?: string;
  status_code: number;
  outcome: string;
  duration_ms: number;
  credits_charged: number;
  client_ip?: string;
  request_id?: string;
  error_message?: string;
  observed_at: string;
}

export interface AccountActivityResponse {
  tenant_id: string;
  user_id: string;
  activities: AccountActivityEntry[];
  count: number;
  next_cursor?: string;
  source: string;
  fetched_at: string;
}

export interface APIKeyActionCount {
  action: string;
  count: number;
}

export interface APIKeyUsageRollup {
  api_key_id: string;
  api_key_prefix: string;
  user_id: string;
  total_requests: number;
  status_2xx: number;
  status_4xx: number;
  status_5xx: number;
  last_used_at: string;
  top_actions: APIKeyActionCount[];
  p95_latency_ms: number;
  credits_consumed: number;
}

export interface APIKeyUsageResponse {
  tenant_id: string;
  user_id: string;
  since: string;
  keys: APIKeyUsageRollup[];
  count: number;
  source: string;
  fetched_at: string;
}

export interface ClientLogPayload {
  level: "INFO" | "WARN" | "ERROR" | "DEBUG" | string;
  message: string;
  portal?: string;
  request_id?: string;
  method?: string;
  url?: string;
  status?: number;
  latency_ms?: number;
  error?: string;
  meta?: Record<string, string>;
}

export interface DoctorCheck {
  name: string;
  status: "PASS" | "WARN" | "FAIL" | "SKIP";
  http_status: number | null;
  latency_ms: number;
  request_id: string | null;
  observed_at: string;
  detail: any;
  raw_error: string | null;
  remediation: string | null;
}

export interface DoctorReport {
  overall_verdict: "HEALTHY" | "DEGRADED" | "FAIL";
  base_url: string;
  observed_at: string;
  checks: DoctorCheck[];
  endpoints?: any;
}

export interface SandboxTelemetryResult {
  sandbox_id: string;
  tenant_id: string;
  source: string;
  observed_events: number;
  status: string | null;
  timings: {
    stage_us: number | null;
    boot_us: number | null;
    init_us: number | null;
    exec_us: number | null;
    flush_us: number | null;
    total_duration_us: number | null;
  };
  timings_source: string;
  compute: {
    vcpu_cores_allocated: number;
    max_memory_mb: number;
    peak_memory_mb: number | null;
    io_read_bytes: number | null;
    io_write_bytes: number | null;
  };
  quota_source: string;
  cpu_percent?: number;
  rss_bytes?: number;
  network_rx_bytes?: number;
  network_tx_bytes?: number;
  disk_io_bytes?: number;
}

export interface ClusterMetricsResult {
  host_cpu_percent: number;
  ram_used_gb: number;
  ram_total_gb: number;
  swap_used_mb: number;
  pps: number;
  active_sandboxes: number;
  engine_score: number;
}

// ============================================================================
// Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Node Mesh
// ============================================================================

export type RuntimeProfileMode = "warm_pool" | "elastic";

export interface PrewarmCohortOptions {
  cohortId?: string;
  name?: string;
  count: number;
  template?: string;
  runtime?: string;
  dbEngine?: string;
  profile?: RuntimeProfileMode;
  externalIds?: string[];
  webhookUrl?: string;
  webhookSecret?: string;
  idempotencyKey?: string;
}

export interface CohortSlot {
  slot_id: string;
  index: number;
  external_id?: string;
  sandbox_id?: string;
  slug: string;
  thanaton_node?: string;
  preview_url?: string;
  preview_token?: string;
  branch_id?: string;
  db_engine?: string;
  mnemon_node?: string;
  db_uri?: string;
  state: string;
  error?: string;
}

export interface CohortRecord {
  cohort_id: string;
  tenant_id: string;
  name: string;
  profile: string;
  template: string;
  runtime: string;
  db_engine?: string;
  count: number;
  ready_count: number;
  failed_count: number;
  state: "PROVISIONING" | "READY" | "DEGRADED" | "TORN_DOWN" | string;
  created_at: string;
  slots: CohortSlot[];
}

export interface CohortFleetSlot extends CohortSlot {
  live_metrics: Record<string, any> | null;
}

export interface CohortFleetResult {
  cohort_id: string;
  profile: string;
  state: string;
  slots: CohortFleetSlot[];
}

export interface CohortTeardownResult {
  cohort_id: string;
  state: string;
  errors?: string[] | null;
}

export interface SubmitJobOptions {
  cohortId?: string;
  externalId?: string;
  kind?: "code" | "dbms" | "api";
  targetUrl?: string;
  payload?: any;
  webhookUrl?: string;
  webhookSecret?: string;
  idempotencyKey?: string;
}

export interface SubmitJobResult {
  job_id: string;
  status: string;
}

export interface GradingJob {
  job_id: string;
  tenant_id?: string;
  cohort_id?: string;
  external_id?: string;
  kind: string;
  status: "QUEUED" | "RUNNING" | "PASSED" | "FAILED" | string;
  target_url?: string;
  payload?: any;
  stdout?: string;
  stderr?: string;
  exit_code: number;
  duration_ms: number;
  score: number;
  error?: string;
  created_at: string;
  started_at?: string;
  completed_at?: string;
}

export interface JobsLeaderboardResult {
  cohort_id: string;
  total: number;
  leaderboard: GradingJob[];
}

export interface RuntimeProfile {
  profile: RuntimeProfileMode | string;
  idle_sleep_sec: number;
  lock_packages: boolean;
  grading_queue?: boolean;
  updated_at?: string;
}

export interface SetRuntimeProfileResult {
  profile: RuntimeProfile;
  cohort_id?: string;
  node_results: Array<Record<string, any>>;
}

export interface MeshNode {
  node_id: string;
  kind: "thanaton" | "mnemon" | "eschaton" | string;
  vcn_addr: string;
  free_ram_mb?: number;
  active_slots?: number;
  cpu_pct?: number;
  last_seen?: string;
}

export interface SlotLiveMetricsResult {
  project_id?: string;
  pid?: number;
  state: string;
  pss_bytes?: number;
  pss_mb?: number;
  cpu_pct?: number;
  [key: string]: any;
}

export type MnemonRecoveryMode = "wal_pitr" | "snapshot_restore" | string;

export interface PitrTimelinesResponse {
  recovery_mode?: MnemonRecoveryMode | null;
  retention_days?: number;
  current_lsn?: number;
  earliest_lsn?: number;
  earliest_time?: string;
  latest_time?: string;
  timelines?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface SnapshotRestoreOptions {
  targetBranch?: string;
  target_branch?: string;
  engine?: "postgres" | "mysql" | "sqlite" | "redis" | "mongodb" | "qdrant";
}

export interface KillQueryOptions {
  pid?: number;
  opId?: string | number;
  op_id?: string | number;
  clientId?: string | number;
  client_id?: string | number;
  branch?: string;
  projectId?: string;
  project_id?: string;
  engine?: "postgres" | "mysql" | "sqlite" | "redis" | "mongodb" | "qdrant";
  queryId?: string;
  query_id?: string;
  durationSec?: number;
  duration_sec?: number;
}

export interface PacingMetricsResponse {
  status?: string;
  pacing?: Record<string, any>;
  [key: string]: any;
}

export interface AdminWafPowOptions {
  difficulty?: number;
  enabled?: boolean;
}

export interface MaintenanceShieldOptions {
  enabled: boolean;
  message?: string;
  allowlist_ips?: string[];
  allowlistIps?: string[];
}

// ── Wave 9 Thanaton, Mnemon & Admin/Observability Contracts ──────────────────

export interface BranchDBBindingSummary {
  engine: string;
  mnemon_project_id?: string;
  mnemon_branch_id?: string;
  env_var_name?: string;
  isolation_mode?: string;
  state?: string;
  endpoint_redacted?: string;
}

export interface BranchLineageNode {
  branch_id: string;
  name: string;
  parent_branch_id?: string;
  state: string;
  isolation_mode?: string;
}

export interface BranchXRayResponse {
  lab_id: string;
  lab_name: string;
  lab_slug: string;
  service_role: string;
  project_id: string;
  branch: string;
  branch_id: string;
  status: string;
  autofreeze_state: string;
  freeze_mode?: string;
  idle_ram_bytes: number | null;
  files_diff: Record<string, string>;
  file_count: number;
  files_diff_bytes: number | null;
  diff_hash?: string;
  diff_updated_at?: string;
  frozen_at?: string;
  db_binding: BranchDBBindingSummary | null;
  db_bindings?: BranchDBBindingSummary[];
  isolation_mode: string;
  execution_mode: string;
  lab_profile: string;
  preview_url?: string;
  last_reset_ms: number | null;
  last_reset_at?: string;
  parent_lineage: BranchLineageNode[];
  checkpoints_count: number;
  observed_at: string;
}

export interface BranchCheckpoint {
  id: string;
  sequence: number;
  kind:
    | "branch_created"
    | "diff_patched"
    | "diff_frozen"
    | "branch_reset"
    | "branch_woken"
    | "grade_completed"
    | string;
  timestamp: string;
  summary: string;
  file_count: number;
  diff_bytes?: number | null;
  diff_hash?: string;
  duration_ms?: number | null;
  idle_ram_bytes?: number | null;
  files_diff?: Record<string, string>;
}

export interface LabBranchCheckpointsResponse {
  lab_id: string;
  branch: string;
  checkpoints: BranchCheckpoint[];
  count: number;
  observed_at: string;
}

export type CompareProbeMode = "http" | "sql";

export interface CompareProbeRequest {
  branch: string;
  service_role?: string;
  mode?: CompareProbeMode;
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
  sql?: string;
  timeout_sec?: number;
}

export interface CompareProbeSide {
  branch: string;
  branch_id: string;
  reachable: boolean;
  status_code?: number;
  duration_ms: number;
  headers?: Record<string, string>;
  body?: string;
  content_type?: string;
  error?: string;
  worker_slot?: string;
}

export interface CompareJSONDiffEntry {
  path: string;
  kind: "added" | "removed" | "changed" | string;
  main?: any;
  branch?: any;
}

export interface CompareTextDiffLine {
  op: "equal" | "add" | "remove" | string;
  line: string;
}

export interface CompareProbeDiff {
  identical: boolean;
  status_delta: boolean;
  latency_delta_ms: number | null;
  format: "json" | "text" | string;
  json_changes?: CompareJSONDiffEntry[];
  text_diff_lines?: CompareTextDiffLine[];
}

export interface CompareProbeResponse {
  lab_id: string;
  branch: string;
  mode: CompareProbeMode | string;
  method?: string;
  path?: string;
  sql?: string;
  main: CompareProbeSide;
  target: CompareProbeSide;
  diff: CompareProbeDiff;
  observed_at: string;
}

export interface KernelOnionRing {
  key: string;
  ring_index: number;
  label: string;
  status: "enforced" | "not_enforced" | "unavailable" | string;
  value: string;
  detail?: string;
  parameters?: Record<string, string>;
}

export interface PsiPressureTelemetry {
  some_avg10: number | null;
  some_avg60: number | null;
  some_avg300: number | null;
  some_total?: number | null;
  full_avg10: number | null;
  full_avg60: number | null;
  full_avg300: number | null;
  full_total?: number | null;
}

export interface MemoryEventsTelemetry {
  low?: number | null;
  high?: number | null;
  max?: number | null;
  oom: number | null;
  oom_kill: number | null;
}

export interface CgroupV2Telemetry {
  available: boolean;
  cgroup_path?: string;
  controllers?: string[];
  memory_current_bytes: number | null;
  memory_high_bytes: number | null;
  memory_max_bytes: number | null;
  pids_current: number | null;
  pids_max: number | null;
  cpu_max?: string;
  io_max?: string;
  memory_events?: MemoryEventsTelemetry | null;
  cpu_psi?: PsiPressureTelemetry | null;
  memory_psi?: PsiPressureTelemetry | null;
  io_psi?: PsiPressureTelemetry | null;
}

export interface IsolationAuditEvent {
  id: string;
  timestamp: string;
  sandbox_id: string;
  rule: string;
  action: "blocked" | "allowed" | string;
  command: string;
  status: string;
  source?: string;
}

export interface SandboxIsolationResponse {
  sandbox_id: string;
  available: boolean;
  reason?: string;
  execution_mode: string;
  autofreeze_state: string;
  idle_ram_bytes: number | null;
  files_diff_bytes: number | null;
  files_diff_count: number;
  last_hydrate_ms?: number | null;
  idle_sleep_sec?: number | null;
  overlayfs: string;
  pivot_root: string;
  landlock_abi: string;
  seccomp_bpf: string;
  netns: string;
  netns_ip?: string;
  cgroup_v2: CgroupV2Telemetry;
  memory_events?: MemoryEventsTelemetry | null;
  cpu_psi?: PsiPressureTelemetry | null;
  memory_psi?: PsiPressureTelemetry | null;
  io_psi?: PsiPressureTelemetry | null;
  egress_blocked_count: number | null;
  egress_events?: IsolationAuditEvent[];
  rings: KernelOnionRing[];
  observed_at: string;
}

export interface WarmPoolEngineSummary {
  engine: string;
  active: boolean;
  ready: number;
  leased: number;
  warming: number;
  total_capacity: number;
  avg_acquire_ms: number | null;
}

export interface RoleHardeningSummary {
  noinherit: boolean;
  nocreatedb: boolean;
  nocreaterole: boolean;
  noreplication: boolean;
  nobypassrls: boolean;
  temp_file_limit: string;
  statement_timeout_ms: number;
  lock_timeout_ms: number;
  idle_in_tx_timeout_ms: number;
  work_mem: string;
}

export interface PooledSchemaSlot {
  schema_name?: string;
  role_name?: string;
  created_at?: string;
  [key: string]: any;
}

export interface WarmPoolStatusResponse {
  project_id: string;
  parent_branch: string;
  engine: string;
  isolation_mode: string;
  ready: number;
  leased: number;
  warming: number;
  total_capacity: number;
  avg_acquire_ms: number | null;
  last_acquire_ms: number | null;
  slot_pressure: number | null;
  pool_hits: number;
  pool_misses: number;
  drops_pending: number;
  drops_done: number;
  slots: PooledSchemaSlot[];
  engines: Record<string, WarmPoolEngineSummary>;
  role_hardening?: RoleHardeningSummary | null;
  circuit_tripped: boolean;
  last_error?: string;
}

export interface BranchRowDiffRequest {
  parent_branch?: string;
  table?: string;
  collection?: string;
  key_prefix?: string;
  key_column?: string;
  limit?: number;
}

export interface RowDiffEntry {
  key: string;
  status: "inserted" | "modified" | "deleted" | "unchanged" | string;
  left_row: Record<string, any> | null;
  right_row: Record<string, any> | null;
  changed_columns: string[];
}

export interface RowDiffSummaryPayload {
  inserted: number;
  modified: number;
  deleted: number;
  unchanged: number;
  total_compared: number;
}

export interface RowDiffSQLGateMeta {
  allowed: boolean;
  circuit_tripped: boolean;
  mode: string;
}

export interface RowDiffResponse {
  project_id: string;
  engine: string;
  parent_branch: string;
  branch: string;
  target: string;
  limit: number;
  truncated: boolean;
  key_column: string;
  columns: string[];
  summary: RowDiffSummaryPayload;
  parent_duration_ms: number;
  branch_duration_ms: number;
  entries: RowDiffEntry[];
  sqlgate: RowDiffSQLGateMeta;
}

export interface AdminTraceSpan {
  service?: string;
  method?: string;
  path?: string;
  status_code?: number;
  duration_ms?: number;
  timestamp?: string;
  [key: string]: any;
}

export interface AdminTraceResponse {
  request_id: string;
  status?: string;
  spans?: AdminTraceSpan[];
  events?: Array<Record<string, any>>;
  [key: string]: any;
}

export interface QuotaLeaseItem {
  lease_id?: string;
  tenant_id?: string;
  resource?: string;
  active?: number;
  limit?: number;
  expires_at?: string;
  [key: string]: any;
}

export interface QuotaLeasesResponse {
  leases: QuotaLeaseItem[];
  count?: number;
  observed_at?: string;
  [key: string]: any;
}

export interface WebhookDeliveryItem {
  id?: string;
  lab_id?: string;
  url?: string;
  status_code?: number;
  attempts?: number;
  delivered_at?: string;
  signature_header?: string;
  error?: string;
  [key: string]: any;
}

export interface WebhookDeliveriesResponse {
  deliveries: WebhookDeliveryItem[];
  count?: number;
  observed_at?: string;
  [key: string]: any;
}

/** Canonical grade command for the sql-logical-practical lab pack. */
export const SQL_LOGICAL_PRACTICAL_GRADE_COMMAND = "python3 -m unittest grade.run_sql_grader";

export interface LabServiceSpec {
  role: string;
  runtime: string;
  port?: number;
  init_command?: string;
  initCommand?: string;
  start_command?: string;
  startCommand?: string;
  auto_start?: boolean;
  autoStart?: boolean;
  starter_files?: Record<string, string>;
  starterFiles?: Record<string, string>;
}

export interface SQLAssertionSpec {
  engine?: string;
  query: string;
  contains?: string;
  expected_equals?: string;
  expectedEquals?: string;
  [key: string]: any;
}

export interface HTTPAssertionSpec {
  path?: string;
  method?: string;
  status?: number;
  contains?: string;
  [key: string]: any;
}

export interface CreateLabOptions {
  name: string;
  slug?: string;
  branch_name?: string;
  branchName?: string;
  execution_mode?: ExecutionMode;
  executionMode?: ExecutionMode;
  lab_profile?: LabProfile;
  labProfile?: LabProfile;
  idle_freeze_seconds?: number;
  idleFreezeSeconds?: number;
  databases?: string[];
  starter_files?: Record<string, string>;
  starterFiles?: Record<string, string>;
  starter_archive_storage_key?: string;
  starterArchiveStorageKey?: string;
  storage_key?: string;
  storageKey?: string;
  student_writable_paths?: string[];
  studentWritablePaths?: string[];
  grade_command?: string;
  gradeCommand?: string;
  command?: string;
  http_path?: string;
  httpPath?: string;
  http_assertions?: HTTPAssertionSpec[];
  httpAssertions?: HTTPAssertionSpec[];
  sql_assertions?: SQLAssertionSpec[];
  sqlAssertions?: SQLAssertionSpec[];
  seed_sql?: string;
  seedSql?: string;
  seed_mysql_sql?: string;
  seedMySqlSql?: string;
  seed_sql_mysql?: string;
  webhook_url?: string;
  webhookUrl?: string;
  grader_dir?: string;
  graderDir?: string;
  services?: LabServiceSpec[];
  spec?: Record<string, any>;
  idempotencyKey?: string;
  idempotency_key?: string;
  [key: string]: any;
}
