/**
 * @nephis/sdk & nephis - Official TypeScript & Node.js SDK
 * KVM MicroVM Sandboxes, Zero-Copy Database Branching, and Execution Fabric for AI Coding Agents.
 */

export {
  ThanatonClient,
  ThanatonClient as NephisClient,
  ThanatonClient as Nephis,
  SandboxManager,
  CDCManager,
  WebhookManager,
  FinOpsManager,
  DiagnosticsManager,
  ChaosManager,
  PoolManager,
  StoragePipeManager,
  RootfsManager,
  DNSManager,
  AgentEnvManager,
} from "./client.js";
export type {
  AgentEnvUpOptions,
  AgentEnvUpResult,
  AgentEnvCheckpointResult,
  AgentEnvRollbackResult,
  AgentEnvSpeculateCandidate,
  AgentEnvSpeculateOptions,
  AgentEnvSpeculateResult,
} from "./client.js";

export { Sandbox } from "./sandbox.js";

export {
  ThanatonError,
  ThanatonError as NephisError,
  ThanatonConnectionError as NephisConnectionError,
  ThanatonAPIError as NephisAPIError,
  ThanatonAPIError,
  ThanatonTimeoutError,
  ThanatonRateLimitError,
  ThanatonCapacityError,
  EschatonFuelExhaustedError,
  ThanatonConnectionError,
  EscalationRequiredError,
} from "./errors.js";

export {
  MnemonClient,
  MnemonError,
} from "./mnemon.js";

export {
  EschatonClient,
  EschatonError,
} from "./eschaton.js";

export type {
  EschatonClientOptions,
  RoutedExecutionOptions,
  RoutedExecutionResult,
} from "./eschaton.js";

export type {
  MnemonClientOptions,
  TenantStatus,
  QueryResult,
  SchemaDiffResult,
  SearchResult,
  TimeTravelResult,
} from "./mnemon.js";

export type {
  ClientOptions,
  CreateSandboxOptions,
  ExecOptions,
  ExecResult,
  RunCodeOptions,
  SandboxMetadata,
  SandboxRuntime,
  SandboxState,
  WebhookDispatchOptions,
  FinOpsScanOptions,
  StoragePipeBenchOptions,
  PTYInfo,
  PortForwarding,
  CandidateSpec,
  CandidateRaceResult,
  SpeculativeRaceResult,
  WALRewindOptions,
  WALRewindResult,
  TestCaseSpec,
  TestCaseResult,
  ExecuteSuiteOptions,
  ExecuteSuiteResult,
  ComplexityProfileOptions,
  ComplexityProfileResult,
  SanitizeCheckOptions,
  SanitizeCheckResult,
  DBMSEvalOptions,
  DBMSEvalResult,
  FileIOEvalOptions,
  FileIOEvalResult,
  SpecialJudgeOptions,
  SpecialJudgeResult,
  BatchExecuteOptions,
  BatchExecuteResult,
  UnifiedKeyType,
  TenantAuthContext,
  RLSPolicyOptions,
  RLSPolicyResult,
  CheckpointOptions,
  CheckpointResult,
  DatabaseEngine,
  CreateDatabaseOptions,
  RedisCommandOptions,
  RedisCommandResult,
  MongoQueryOptions,
  MongoQueryResult,
  VectorSearchOptions,
  VectorSearchResult,
  VectorUpsertOptions,
  VectorUpsertResult,
  DeployCodeOptions,
  DeploymentItem,
  DeploymentsListResult,
  DeploymentStatusResult,
  SetPreviewOptions,
  ProjectMetricsResult,
  SandboxTelemetryResult,
  ClusterMetricsResult,
  CreateProjectOptions,
  ProjectMetadata,
  RuntimeProfileMode,
  PrewarmCohortOptions,
  CohortSlot,
  CohortRecord,
  CohortFleetSlot,
  CohortFleetResult,
  CohortTeardownResult,
  SubmitJobOptions,
  SubmitJobResult,
  GradingJob,
  JobsLeaderboardResult,
  RuntimeProfile,
  SetRuntimeProfileResult,
  MeshNode,
  SlotLiveMetricsResult,
} from "./types.js";

export { ThanatonClient as default } from "./client.js";
