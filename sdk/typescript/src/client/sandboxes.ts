/**
 * Sandbox compute, code execution, speculation, and suite evaluation helpers.
 */

import type { ThanatonClient } from "../client.js";
import type { Sandbox } from "../sandbox.js";
import { ThanatonError } from "../errors.js";
import type {
  CandidateSpec,
  CreateSandboxOptions,
  ExecResult,
  RunCodeOptions,
  SpeculativeRaceResult,
  WALRewindOptions,
  WALRewindResult,
} from "../types.js";
import { assertExecutionMode } from "./validation.js";


export async function deployCode(client: ThanatonClient, options: import("../types.js").DeployCodeOptions): Promise<import("../types.js").DeployResult> {
  // Accepted slug aliases: slug ?? projectSlug ?? projectId (project_id also tolerated).
  const slugInput = options?.slug || options?.projectSlug || options?.projectId || (options as any)?.project_id;
  if (slugInput == null || String(slugInput).trim() === "") {
    throw new ThanatonError("deployCode requires a project slug: provide one of 'slug', 'projectSlug', or 'projectId' (options.slug ?? options.projectSlug ?? options.projectId).");
  }
  if (!options.code || typeof options.code !== "string") {
    throw new ThanatonError("deployCode requires non-empty source code in field 'code' (options.code).");
  }
  const execMode = options.executionMode ?? (options as any).execution_mode;
  assertExecutionMode(execMode);
  const slug = String(slugInput);
  return client.request<import("../types.js").DeployResult>("POST", `/api/v1/projects/${encodeURIComponent(slug)}/deploy`, {
    code: options.code,
    filename: options.filename || (options.runtime === "nodejs" ? "server.js" : "app.py"),
    runtime: options.runtime || "python",
    execution_mode: execMode || "sandbox",
    environment: options.environment || "production",
    branch: options.branch,
  });
}

export async function runCode(client: ThanatonClient, options: RunCodeOptions): Promise<ExecResult> {
  if (!options || typeof (options as any).code !== "string" || !(options as any).code) {
    throw new ThanatonError("runCode requires a non-empty 'code' field (options.code).");
  }
  const normalized: RunCodeOptions = {
    ...options,
    language: typeof options.language === "string" && options.language ? options.language : "python",
  };
  const sbx = await client.sandboxes.create({ runtime: "silicon", memoryMb: 256 });
  try {
    return await sbx.runCode(normalized);
  } finally {
    await sbx.destroy().catch(() => {});
  }
}

export async function listGoldenAMIs(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/api/v1/starters");
}

export async function createRAMSnapshot(client: ThanatonClient, _sandboxId: string, _warmPackages: string[] = []): Promise<any> {
  throw new Error("ram-snapshot endpoint is not implemented by the control plane; use /api/v1/snapshots instead");
}

export async function restoreRAMSnapshot(client: ThanatonClient, _snapshotId: string, _sandboxId?: string): Promise<any> {
  throw new Error("ram-snapshot/restore endpoint is not implemented by the control plane");
}

export async function configureSecretShield(client: ThanatonClient, _sandboxId: string, _options: { action?: "get" | "enable" | "disable" } = {}): Promise<any> {
  throw new Error("sandboxes/shield endpoint is not implemented by the control plane");
}

export async function captureBrowserDisplay(client: ThanatonClient, _sandboxId: string, _options: { format?: "jpeg" | "png" | "webp"; quality?: number } = {}): Promise<any> {
  throw new Error("sandboxes/display endpoint is not implemented by the control plane");
}

export async function upgradeToThanaton(client: ThanatonClient, 
  sessionOrState?: any,
  options: CreateSandboxOptions = {}
): Promise<Sandbox> {
  const sbx = await client.sandboxes.create({
    runtime: options.runtime ?? "silicon",
    executionMode: options.executionMode ?? "sandbox",
    isolationMode: options.isolationMode,
    memoryMb: options.memoryMb ?? 512,
    withDb: options.withDb ?? false,
    cpuQuotaPct: options.cpuQuotaPct ?? 100,
    tenantId: options.tenantId ?? client.getTenantContext() ?? "default",
  });

  let state: Record<string, any> = {};
  if (sessionOrState && typeof sessionOrState === "object") {
    if (sessionOrState.serializedState) {
      state = sessionOrState.serializedState;
    } else if (sessionOrState.env) {
      state = sessionOrState.env;
    } else {
      state = sessionOrState;
    }
  }

  if (Object.keys(state).length > 0) {
    const lines = ["# Re-hydrated Tier 0 State from Eschaton Session"];
    for (const [k, v] of Object.entries(state)) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) continue;
      let val = v;
      if (typeof v === "object" && v !== null && "type" in v && "value" in v) {
        val = (v as any).value;
      }
      lines.push(`${k} = ${JSON.stringify(val)}`);
    }
    await sbx.runCode({ code: lines.join("\n"), language: "python" }).catch(() => {});
  }

  return sbx;
}

export interface SpeculateOptions {
  candidates: Array<string | { id: string; patch?: string; code?: string; strategy?: string }>;
  testCommand?: string;
  repo?: string;
  baseCommit?: string;
  baseSnapshot?: string;
  timeoutMs?: number;
  strategy?: string;
  autoHotSwap?: boolean;
}

export interface SpeculateResult {
  success: boolean;
  winnerId?: string;
  durationMs: number;
  totalCandidates: number;
  prunedInMemory: number;
  sandboxesForked: number;
  dbClonesForked: number;
  branches: Array<{ id: string; status: string; exitCode: number; durationMs: number; stdout?: string }>;
  strategy: string;
}

export async function speculate(client: ThanatonClient, options: SpeculateOptions): Promise<SpeculateResult> {
  const candidates = (options as any)?.candidates ?? [];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new ThanatonError("speculate requires a non-empty 'candidates' array (options.candidates).");
  }
  const normalized = candidates.map((c: any, i: number) => {
    if (typeof c === "string") {
      return { id: `patch_${i + 1}`, patch: c, strategy: "default" };
    }
    const cand = c ?? {};
    return {
      id: cand.id || `patch_${i + 1}`,
      patch: cand.patch || cand.code || "",
      strategy: cand.strategy || "default",
    };
  });

  return await client.request<SpeculateResult>("POST", "/api/v1/speculate", {
    repo: options.repo || "workspace",
    base_commit: options.baseCommit || "HEAD",
    base_snapshot: options.baseSnapshot || "db_base",
    candidates: normalized,
    test_command: options.testCommand || "pytest",
    timeout_ms: options.timeoutMs || 10000,
    strategy: options.strategy || "FASTEST_PASSING",
    auto_hot_swap: options.autoHotSwap ?? false,
  });
}

export async function race(client: ThanatonClient, 
  candidates: CandidateSpec[],
  problemId: string = "default_problem",
  timeoutMs: number = 30000
): Promise<SpeculativeRaceResult> {
  const payload = {
    candidates,
    problem_id: problemId,
    timeout_ms: timeoutMs,
  };
  return client.request<SpeculativeRaceResult>("POST", "/api/v1/speculate/race", payload);
}

export async function rewindDatabase(client: ThanatonClient, options: WALRewindOptions = {}): Promise<WALRewindResult> {
  const payload = {
    tenant_id: (options as any).tenantId || options.projectId || options.sandboxId,
    sandbox_id: options.sandboxId,
    project_id: options.projectId,
    target_time: options.targetTime,
    target_lsn: options.targetLsn,
  };
  return client.request<WALRewindResult>("POST", "/v1/sandboxes/wal/rewind", payload);
}

export async function fastBatch(client: ThanatonClient, params: {
  language_id?: number;
  source_code: string;
  tests: Array<{ stdin: string; expected_output?: string }>;
}): Promise<any> {
  if (!params.tests || params.tests.length < 1 || params.tests.length > 50) {
    throw new RangeError("tests must contain between 1 and 50 test cases");
  }
  const testsSlice = (params.tests || []).slice(0, 50);
  const payload = {
    language_id: params.language_id ?? 54,
    source_code: params.source_code,
    suite: "Apex",
    test_cases: testsSlice.map((test, index) => ({ id: index + 1, ...test })),
  };
  return client.request<any>("POST", "/v1/execute", payload);
}

export async function executeSuite(client: ThanatonClient, params: import("../types.js").ExecuteSuiteOptions): Promise<import("../types.js").ExecuteSuiteResult> {
  const payload: Record<string, any> = {
    language_id: params.languageId ?? 71,
    source_code: params.sourceCode,
    suite: params.suite ?? "Apex",
    test_cases: params.testCases && params.testCases.length > 0
      ? params.testCases
      : [{ id: 1, stdin: "" }],
  };
  if (params.database) {
    payload.database = params.database;
  }
  if (params.checkerCode) {
    payload.checker_code = params.checkerCode;
    payload.checker_language_id = params.checkerLanguageId ?? params.languageId ?? 71;
  }
  if (params.verbose !== undefined) {
    payload.verbose = typeof params.verbose === "boolean" ? (params.verbose ? 1 : 0) : params.verbose;
  }
  const extra = params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : undefined;
  return client.request<import("../types.js").ExecuteSuiteResult>("POST", "/v1/execute", payload, extra);
}

export async function complexityProfile(client: ThanatonClient, params: import("../types.js").ComplexityProfileOptions): Promise<import("../types.js").ComplexityProfileResult> {
  const payload = {
    language_id: params.languageId ?? 202,
    source_code: params.sourceCode,
    suite: "Complexity",
    test_cases: [{ id: 1, stdin: params.stdin ?? "100" }],
  };
  return client.request<import("../types.js").ComplexityProfileResult>("POST", "/v1/execute", payload);
}

export async function sanitizeCheck(client: ThanatonClient, params: import("../types.js").SanitizeCheckOptions): Promise<import("../types.js").SanitizeCheckResult> {
  const payload = {
    language_id: params.languageId ?? 202,
    source_code: params.sourceCode,
    suite: "Sanitizer",
    test_cases: [{ id: 1, stdin: params.stdin ?? "" }],
  };
  return client.request<import("../types.js").SanitizeCheckResult>("POST", "/v1/execute", payload);
}

export async function dbmsEval(client: ThanatonClient, params: import("../types.js").DBMSEvalOptions): Promise<import("../types.js").DBMSEvalResult> {
  let sourceCode = params.sourceCode;
  if ((params.database ?? "sqlite") === "sqlite" && !sourceCode.includes("import sqlite3") && !sourceCode.includes("def ")) {
    sourceCode = `import sqlite3
conn = sqlite3.connect('app.db')
schema = ${JSON.stringify(params.schemaSql ?? "")}
if schema:
  conn.executescript(schema)
query = ${JSON.stringify(params.sourceCode)}
for row in conn.execute(query):
  print('|'.join(str(c) for c in row))
`;
  }
  const tc: Record<string, any> = {
    id: 1,
    schema_sql: params.schemaSql,
    stdin: params.stdin ?? "",
  };
  if (params.expectedOutput) {
    tc.expected_output = params.expectedOutput;
  }
  const payload = {
    language_id: 204,
    source_code: sourceCode,
    suite: "DBMS",
    database: params.database ?? "sqlite",
    test_cases: [tc],
  };
  const res = await client.request<any>("POST", "/v1/execute", payload);
  if (!res.Results && res.stdout !== undefined) {
    const authoritativePass =
      typeof res.passed === "boolean"
        ? res.passed
        : res.status && typeof res.status === "object"
          ? res.status.id === 3
          : undefined;
    res.Results = [{
      test_case_id: 1,
      passed: authoritativePass,
      stdout: res.stdout,
      stderr: res.stderr ?? "",
      time: res.time ?? 0,
      schema_applied: res.schema_applied,
    }];
  }
  return res;
}

export async function fileioEval(client: ThanatonClient, params: import("../types.js").FileIOEvalOptions): Promise<import("../types.js").FileIOEvalResult> {
  const inputFilename = params.inputFilename ?? "input.txt";
  const inputContent = params.inputContent ?? "DATA";
  const outputFilename = params.outputFilename ?? "output.txt";
  const tc: Record<string, any> = {
    id: 1,
    files: { [inputFilename]: inputContent },
    output_file: outputFilename,
  };
  if (params.expectedOutput) {
    tc.expected_output = params.expectedOutput;
  }
  const payload = {
    language_id: params.languageId ?? 204,
    source_code: params.sourceCode,
    suite: "FileIO",
    test_cases: [tc],
  };
  return client.request<import("../types.js").FileIOEvalResult>("POST", "/v1/execute", payload);
}

export async function specialJudge(client: ThanatonClient, params: import("../types.js").SpecialJudgeOptions): Promise<import("../types.js").SpecialJudgeResult> {
  const payload = {
    language_id: params.languageId ?? 202,
    source_code: params.sourceCode,
    suite: "SpecialJudge",
    checker_code: params.checkerCode,
    checker_language_id: params.checkerLanguageId ?? params.languageId ?? 202,
    test_cases: [
      {
        id: 1,
        stdin: params.stdin ?? "5.0",
        expected_output: params.expectedOutput ?? "2.5",
      },
    ],
  };
  return client.request<import("../types.js").SpecialJudgeResult>("POST", "/v1/execute", payload);
}

export async function batchExecute(client: ThanatonClient, params: import("../types.js").BatchExecuteOptions): Promise<import("../types.js").BatchExecuteResult> {
  const payload = {
    language_id: params.languageId ?? 54,
    source_code: params.sourceCode,
    suite: params.suite ?? "Apex",
    test_cases: params.tests,
  };
  const extra = params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : undefined;
  return client.request<import("../types.js").BatchExecuteResult>("POST", "/v1/execute", payload, extra);
}

export async function preflightCheck(client: ThanatonClient, sourceCode: string, languageId: number = 204, suite?: string): Promise<any> {
  return client.eschaton.preflightCheck(sourceCode, languageId, suite);
}

export async function executeRouted(client: ThanatonClient, 
  params: import("../eschaton.js").RoutedExecutionOptions
): Promise<import("../eschaton.js").RoutedExecutionResult> {
  return client.eschaton.executeRouted({
    ...params,
    thanatonClient: params.thanatonClient ?? client,
    mnemonClient: params.mnemonClient ?? client.mnemon,
  });
}
