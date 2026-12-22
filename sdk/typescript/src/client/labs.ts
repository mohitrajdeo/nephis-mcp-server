/**
 * Course-lab lifecycle, branching, grading, X-Ray, warm-pool, and row-diff helpers.
 */

import { validateDiffFilePath } from "../browserReact.js";
import { randomUUID } from "node:crypto";
import { ThanatonError } from "../errors.js";
import type { ThanatonClient } from "../client.js";
import {
  assertDatabases,
  assertExecutionMode,
  assertIsolationMode,
  assertLabGrants,
  assertLabProfile,
  buildBranchPayload,
} from "./validation.js";


export async function createLab(client: ThanatonClient, options: import("../types.js").CreateLabOptions): Promise<Record<string, any>> {
  const execMode = options.executionMode ?? options.execution_mode;
  assertExecutionMode(execMode);
  assertDatabases(options.databases);
  const labProfile = assertLabProfile(options.labProfile ?? options.lab_profile);
  const payload: Record<string, any> = {
    name: options.name,
    execution_mode: execMode ?? "sandbox",
  };
  if (options.slug !== undefined) payload.slug = options.slug;
  const branchName = options.branchName ?? options.branch_name;
  if (branchName !== undefined) payload.branch_name = branchName;
  if (labProfile !== undefined) payload.lab_profile = labProfile;
  const idleFreeze = options.idleFreezeSeconds ?? options.idle_freeze_seconds;
  if (idleFreeze !== undefined) payload.idle_freeze_seconds = idleFreeze;
  if (options.databases !== undefined) payload.databases = options.databases;
  const starterFiles = options.starterFiles ?? options.starter_files;
  if (starterFiles !== undefined) payload.starter_files = starterFiles;
  const starterArchiveKey =
    options.starterArchiveStorageKey ??
    options.starter_archive_storage_key ??
    options.storageKey ??
    options.storage_key;
  if (starterArchiveKey !== undefined) payload.starter_archive_storage_key = starterArchiveKey;
  const writablePaths = options.studentWritablePaths ?? options.student_writable_paths;
  if (writablePaths !== undefined) payload.student_writable_paths = writablePaths;
  const gradeCmd = options.gradeCommand ?? options.grade_command ?? options.command;
  if (gradeCmd !== undefined) payload.grade_command = gradeCmd;
  const httpPath = options.httpPath ?? options.http_path;
  if (httpPath !== undefined) payload.http_path = httpPath;
  const httpAssertions = options.httpAssertions ?? options.http_assertions;
  if (httpAssertions !== undefined) payload.http_assertions = httpAssertions;
  const sqlAssertions = options.sqlAssertions ?? options.sql_assertions;
  if (sqlAssertions !== undefined) {
    payload.sql_assertions = sqlAssertions.map((a: any) => {
      if (!a || typeof a !== "object") return a;
      const norm = { ...a };
      if (norm.expectedEquals !== undefined && norm.expected_equals === undefined) {
        norm.expected_equals = norm.expectedEquals;
        delete norm.expectedEquals;
      }
      return norm;
    });
  }
  const seedSql = options.seedSql ?? options.seed_sql;
  if (seedSql !== undefined) payload.seed_sql = seedSql;
  const seedMySql = options.seedMySqlSql ?? options.seedMysqlSql ?? options.seedSqlMysql ?? options.seed_mysql_sql ?? options.seed_sql_mysql;
  if (seedMySql !== undefined) payload.seed_mysql_sql = seedMySql;
  const webhookUrl = options.webhookUrl ?? options.webhook_url;
  if (webhookUrl !== undefined) payload.webhook_url = webhookUrl;
  const graderDir = options.graderDir ?? options.grader_dir;
  if (graderDir !== undefined) payload.grader_dir = graderDir;
  if (options.services !== undefined) {
    payload.services = options.services.map((svc: any) => {
      const s: Record<string, any> = {
        role: svc.role,
        runtime: svc.runtime,
      };
      if (svc.port !== undefined) s.port = svc.port;
      const initCmd = svc.initCommand ?? svc.init_command;
      if (initCmd !== undefined) s.init_command = initCmd;
      const startCmd = svc.startCommand ?? svc.start_command;
      if (startCmd !== undefined) s.start_command = startCmd;
      const autoStart = svc.autoStart ?? svc.auto_start;
      if (autoStart !== undefined) s.auto_start = autoStart;
      const svcFiles = svc.starterFiles ?? svc.starter_files;
      if (svcFiles !== undefined) s.starter_files = svcFiles;
      return s;
    });
  }
  if (options.spec !== undefined) payload.spec = options.spec;
  const idemKey = options.idempotencyKey ?? options.idempotency_key;
  const extraHeaders = idemKey ? { "Idempotency-Key": String(idemKey) } : undefined;
  return client.request<Record<string, any>>("POST", "/api/v1/labs", payload, extraHeaders);
}

export async function createLabBranch(client: ThanatonClient, labId: string, options: import("../types.js").CreateLabBranchOptions = {}): Promise<import("../types.js").BranchCreateResult> {
  const payload = buildBranchPayload({
    labProfile: "checkpoint_lean",
    ...options,
  });
  const filesDiff = (options as any).filesDiff ?? (options as any).files_diff;
  if (filesDiff !== undefined) {
    const { validateFilesDiff } = await import("../browserReact.js");
    try {
      payload.files_diff = validateFilesDiff(filesDiff);
    } catch (err: any) {
      throw new ThanatonError(err?.message || "Invalid files_diff");
    }
  }
  const idemKey = (options as any).idempotencyKey ?? (options as any).idempotency_key;
  const extraHeaders = idemKey ? { "Idempotency-Key": String(idemKey) } : undefined;
  return client.request<import("../types.js").BranchCreateResult>(
    "POST",
    `/api/v1/labs/${encodeURIComponent(labId)}/branches`,
    payload,
    extraHeaders
  );
}

export async function resetLabBranch(client: ThanatonClient, labId: string, branch: string, options: import("../types.js").LabResetOptions = {}): Promise<import("../types.js").LabResetResult> {
  const payload: Record<string, any> = { ...options };
  if (options.hard !== undefined) payload.hard = Boolean(options.hard);
  const snapshotId = options.snapshotId ?? options.snapshot_id;
  if (snapshotId !== undefined) payload.snapshot_id = snapshotId;
  delete payload.snapshotId;
  const filesDiff = (options as any).filesDiff ?? (options as any).files_diff;
  if (filesDiff !== undefined) {
    const { validateFilesDiff } = await import("../browserReact.js");
    try {
      payload.files_diff = validateFilesDiff(filesDiff);
    } catch (err: any) {
      throw new ThanatonError(err?.message || "Invalid files_diff");
    }
  }
  delete payload.filesDiff;
  const idemKey = (options as any).idempotencyKey ?? (options as any).idempotency_key;
  const extraHeaders = idemKey ? { "Idempotency-Key": String(idemKey) } : undefined;
  delete payload.idempotencyKey;
  delete payload.idempotency_key;
  return client.request<import("../types.js").LabResetResult>(
    "POST",
    `/api/v1/labs/${encodeURIComponent(labId)}/branches/${encodeURIComponent(branch)}/reset`,
    payload,
    extraHeaders
  );
}

export async function gradeLabBranch(client: ThanatonClient, labId: string, branch: string, options: import("../types.js").LabGradeOptions = {}): Promise<import("../types.js").LabGradeResult> {
  const payload: Record<string, any> = { ...options };
  if (options.command !== undefined) payload.command = options.command;
  const serviceRole = options.serviceRole ?? options.service_role;
  if (serviceRole !== undefined) payload.service_role = serviceRole;
  const timeoutSec = options.timeoutSec ?? options.timeout_sec;
  if (timeoutSec !== undefined) payload.timeout_sec = timeoutSec;
  const httpPath = options.httpPath ?? options.http_path;
  if (httpPath !== undefined) payload.http_path = httpPath;
  const httpAssertions = options.httpAssertions ?? options.http_assertions;
  if (httpAssertions !== undefined) payload.http_assertions = httpAssertions;
  const sqlAssertions = options.sqlAssertions ?? options.sql_assertions;
  if (sqlAssertions !== undefined) payload.sql_assertions = sqlAssertions;
  const filesDiff = options.filesDiff ?? options.files_diff;
  if (filesDiff !== undefined) {
    const { validateFilesDiff, validateDiffFilePath } = await import("../browserReact.js");
    void validateDiffFilePath;
    try {
      const validated = validateFilesDiff(filesDiff);
      payload.files_diff = validated;
    } catch (err: any) {
      throw new ThanatonError(err?.message || "Invalid files_diff");
    }
  }
  const clientBundleRef = options.clientBundleRef ?? options.client_bundle_ref;
  if (clientBundleRef !== undefined) payload.client_bundle_ref = clientBundleRef;
  const frontendMode = options.frontendMode ?? options.frontend_mode;
  if (frontendMode !== undefined) {
    if (frontendMode !== "browser_react" && frontendMode !== "server") {
      throw new ThanatonError(`Invalid frontend_mode "${frontendMode}": must be "browser_react" or "server".`);
    }
    payload.frontend_mode = frontendMode;
  }
  const graderMode = options.graderMode ?? options.grader_mode;
  if (graderMode !== undefined) {
    if (!["external_diff", "pytest", "playwright", "sql"].includes(graderMode)) {
      throw new ThanatonError(`Invalid grader_mode "${graderMode}": must be one of external_diff, pytest, playwright, sql.`);
    }
    payload.grader_mode = graderMode;
  }
  const studentWritablePaths = options.studentWritablePaths ?? options.student_writable_paths;
  if (studentWritablePaths !== undefined) payload.student_writable_paths = studentWritablePaths;
  const webhookUrl = options.webhookUrl ?? options.webhook_url;
  if (webhookUrl !== undefined) payload.webhook_url = webhookUrl;

  delete payload.serviceRole;
  delete payload.timeoutSec;
  delete payload.httpPath;
  delete payload.httpAssertions;
  delete payload.sqlAssertions;
  delete payload.filesDiff;
  delete payload.clientBundleRef;
  delete payload.frontendMode;
  delete payload.webhookUrl;
  delete payload.graderMode;
  delete payload.studentWritablePaths;
  const idemKey = options.idempotencyKey ?? (options as any).idempotency_key;
  const extraHeaders = idemKey ? { "Idempotency-Key": String(idemKey) } : undefined;
  delete payload.idempotencyKey;
  delete payload.idempotency_key;
  const isAsync = options.async === true || options.mode === "async";
  if (isAsync) {
    payload.async = true;
    payload.mode = "async";
  }
  const qs = isAsync ? "?mode=async" : "";
  return client.request<import("../types.js").LabGradeResult>(
    "POST",
    `/api/v1/labs/${encodeURIComponent(labId)}/branches/${encodeURIComponent(branch)}/grade${qs}`,
    payload,
    extraHeaders
  );
}

export async function updateLabBranchFilesDiff(client: ThanatonClient, 
  labId: string,
  branch: string,
  filesDiff: Record<string, string | null>,
  opts: { studentWritablePaths?: string[]; idempotencyKey?: string } = {}
): Promise<Record<string, any>> {
  const { validateFilesDiff } = await import("../browserReact.js");
  let cleanDiff: Record<string, string | null>;
  try {
    cleanDiff = validateFilesDiff(filesDiff);
  } catch (err: any) {
    throw new ThanatonError(err?.message || "Invalid files_diff");
  }
  const payload: Record<string, any> = { files_diff: cleanDiff };
  if (opts.studentWritablePaths) payload.student_writable_paths = opts.studentWritablePaths;
  const headers = opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : undefined;
  return client.request<Record<string, any>>(
    "PUT",
    `/api/v1/labs/${encodeURIComponent(labId)}/branches/${encodeURIComponent(branch)}/files-diff`,
    payload,
    headers
  );
}

export async function getLabWebhookReceipts(client: ThanatonClient, labId: string): Promise<Record<string, any>> {
  return client.request<Record<string, any>>(
    "GET",
    `/api/v1/labs/${encodeURIComponent(labId)}/webhooks/receipts`
  );
}

export async function getLabBranchXray(client: ThanatonClient, 
  labId: string,
  branch: string,
  options: { serviceRole?: string } = {}
): Promise<import("../types.js").BranchXRayResponse> {
  if (!labId || !String(labId).trim()) {
    throw new ThanatonError("getLabBranchXray requires a non-empty labId");
  }
  if (!branch || !String(branch).trim()) {
    throw new ThanatonError("getLabBranchXray requires a non-empty branch");
  }
  const qs = options.serviceRole ? `?service_role=${encodeURIComponent(options.serviceRole)}` : "";
  return client.request<import("../types.js").BranchXRayResponse>(
    "GET",
    `/api/v1/labs/${encodeURIComponent(labId)}/branches/${encodeURIComponent(branch)}/xray${qs}`
  );
}

export async function compareLabProbe(client: ThanatonClient, 
  labId: string,
  req: import("../types.js").CompareProbeRequest
): Promise<import("../types.js").CompareProbeResponse> {
  if (!labId || !String(labId).trim()) {
    throw new ThanatonError("compareLabProbe requires a non-empty labId");
  }
  if (!req || typeof req !== "object" || !req.branch || !String(req.branch).trim()) {
    throw new ThanatonError("compareLabProbe requires req.branch (non-empty target branch)");
  }
  if (String(req.branch).trim().toLowerCase() === "main") {
    throw new ThanatonError("compareLabProbe requires a non-main target branch");
  }
  if (req.mode !== undefined && req.mode !== "http" && req.mode !== "sql") {
    throw new ThanatonError(`Invalid compareLabProbe mode '${req.mode}'. Allowed: http, sql`);
  }
  return client.request<import("../types.js").CompareProbeResponse>(
    "POST",
    `/api/v1/labs/${encodeURIComponent(labId)}/compare-probe`,
    req
  );
}

export async function getSandboxIsolation(client: ThanatonClient, sandboxId: string): Promise<import("../types.js").SandboxIsolationResponse> {
  if (!sandboxId || !String(sandboxId).trim()) {
    throw new ThanatonError("getSandboxIsolation requires a non-empty sandboxId");
  }
  return client.request<import("../types.js").SandboxIsolationResponse>(
    "GET",
    `/api/v1/sandboxes/${encodeURIComponent(sandboxId)}/isolation`
  );
}

export async function getLabBranchCheckpoints(client: ThanatonClient, 
  labId: string,
  branch: string,
  options: { serviceRole?: string } = {}
): Promise<import("../types.js").LabBranchCheckpointsResponse> {
  if (!labId || !String(labId).trim()) {
    throw new ThanatonError("getLabBranchCheckpoints requires a non-empty labId");
  }
  if (!branch || !String(branch).trim()) {
    throw new ThanatonError("getLabBranchCheckpoints requires a non-empty branch");
  }
  const qs = options.serviceRole ? `?service_role=${encodeURIComponent(options.serviceRole)}` : "";
  return client.request<import("../types.js").LabBranchCheckpointsResponse>(
    "GET",
    `/api/v1/labs/${encodeURIComponent(labId)}/branches/${encodeURIComponent(branch)}/checkpoints${qs}`
  );
}

export async function getWarmPool(client: ThanatonClient, 
  projectId: string,
  options: { parentBranch?: string } = {}
): Promise<import("../types.js").WarmPoolStatusResponse> {
  if (!projectId || !String(projectId).trim()) {
    throw new ThanatonError("getWarmPool requires a non-empty projectId");
  }
  const qs = options.parentBranch ? `?parent_branch=${encodeURIComponent(options.parentBranch)}` : "";
  return client.request<import("../types.js").WarmPoolStatusResponse>(
    "GET",
    `/v1/projects/${encodeURIComponent(projectId)}/warm-pool${qs}`
  );
}

export async function getBranchRowDiff(client: ThanatonClient, 
  projectId: string,
  branch: string,
  req: import("../types.js").BranchRowDiffRequest = {}
): Promise<import("../types.js").RowDiffResponse> {
  if (!projectId || !String(projectId).trim()) {
    throw new ThanatonError("getBranchRowDiff requires a non-empty projectId");
  }
  if (!branch || !String(branch).trim()) {
    throw new ThanatonError("getBranchRowDiff requires a non-empty branch");
  }
  return client.request<import("../types.js").RowDiffResponse>(
    "POST",
    `/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branch)}/row-diff`,
    req || {}
  );
}

export async function getGradeJob(client: ThanatonClient, labId: string, branch: string, jobId: string): Promise<import("../types.js").LabGradeJob> {
  if (!jobId || !String(jobId).trim()) {
    throw new ThanatonError("getGradeJob requires a non-empty jobId");
  }
  return client.request<import("../types.js").LabGradeJob>(
    "GET",
    `/api/v1/labs/${encodeURIComponent(labId)}/branches/${encodeURIComponent(branch)}/grade/${encodeURIComponent(jobId)}`
  );
}

export async function waitForGradeJob(client: ThanatonClient, 
  labId: string,
  branch: string,
  jobId: string,
  opts: { pollIntervalMs?: number; timeoutMs?: number } = {}
): Promise<import("../types.js").LabGradeJob> {
  const pollMs = Math.max(50, opts.pollIntervalMs ?? 500);
  const timeoutMs = Math.max(1000, opts.timeoutMs ?? 120_000);
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const job = await client.getGradeJob(labId, branch, jobId);
    if (job.status === "completed" || job.status === "failed") {
      return job;
    }
    if (Date.now() >= deadline) {
      throw new ThanatonError(`Timed out waiting for grade job ${jobId} (last status=${job.status})`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
