import { randomUUID } from "node:crypto";
import {
  attachResponseWarnings,
  buildSafeUrl,
  emitDebugEvent,
  extractResponseWarnings,
  generateRequestId,
  getHeaderCI,
  parseErrorMeta,
  type DebugHook,
} from "./obs.js";
import {
  resolveRetryConfig,
  shouldRetryHttpStatus,
  type RetryOptions,
  type ResolvedRetryConfig,
} from "./retry.js";
/**
 * Eschaton TypeScript SDK - Stateless Code Execution & Assessment Client
 *
 * Provides native bindings for:
 *  - synchronous untrusted code execution across supported compilers
 *  - evaluation suites (Apex, Void, Complexity, Sanitizer, etc.)
 *  - preflight safety checks via POST /v1/execute/preflight
 *  - Parallel batch testing matrices and custom competitive programming checkers
 *  - Latency: Not measured / Not published. We measure on your workload and share raw p50/p95.
 */

import type {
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
  TestCaseSpec,
} from "./types.js";

declare const process: any;

export interface EschatonClientOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  requestId?: string;
  debugHook?: DebugHook;
  retry?: RetryOptions;
}

export interface RoutedExecutionOptions {
  sourceCode: string;
  languageId?: number;
  suite?: string;
  testCases?: TestCaseSpec[];
  dbBackend?: string;
  tenantId?: string;
  sql?: string;
  thanatonClient?: { runCode(options: { code: string; language: string }): Promise<any> };
  mnemonClient?: { query(tenantId: string, sql: string): Promise<any> };
}

export interface RoutedExecutionResult {
  routedTo: "eschaton" | "thanaton_sandbox" | "mnemon";
  preflight: any;
  result: any;
}

export class EschatonError extends Error {
  public requestId: string;
  public retryAfter?: number;
  public errorCode?: string;
  public service: string;
  public remediation: string;
  public warnings: string[];

  constructor(
    message: string,
    public statusCode?: number,
    public responseBody?: string,
    meta: { requestId?: string; retryAfter?: number; errorCode?: string; remediation?: string; service?: string; warnings?: string[] } = {}
  ) {
    super(message);
    this.name = "EschatonError";
    this.requestId = meta.requestId || "";
    this.retryAfter = meta.retryAfter;
    this.errorCode = meta.errorCode;
    this.service = meta.service || "eschaton";
    this.warnings = meta.warnings ? [...meta.warnings] : [];
    this.remediation = meta.remediation || (statusCode === 400
      ? "Validation error. Verify language_id, suite parameters, and execution payload."
      : statusCode === 401
        ? "Invalid or missing API key. Check ESCHATON_API_KEY or NEPHIS_API_KEY."
        : statusCode === 403
          ? "Forbidden. Verify tenant permissions or grant scope (grading requires 'fork_grade', not 'fork_read')."
          : statusCode === 402
            ? "Credits exhausted or tier upgrade required. Inspect balance via /v1/account/usage."
            : statusCode === 404
              ? "Endpoint or grading target not found. Verify IDs and path."
              : statusCode === 429
                ? "Rate limit exceeded. Wait for Retry-After."
                : statusCode !== undefined && statusCode >= 500
                  ? "Eschaton backend error. Capture requestId and inspect gateway health."
                  : "Verify request parameters and check gateway health.");
  }

  get status_code(): number | undefined {
    return this.statusCode;
  }
  get error_code(): string {
    return this.errorCode || "";
  }
  get request_id(): string {
    return this.requestId;
  }
  get retry_after(): number | undefined {
    return this.retryAfter;
  }
}

export const ESCHATON_VALIDATION_ERROR_CODES = new Set<string>([
  "VOID_ENTRYPOINT_REQUIRED",
  "VOID_UNSUPPORTED_LANGUAGE",
  "TEST_CASES_REQUIRED",
  "CHECKER_CODE_REQUIRED",
  "UNSUPPORTED_CHECKER_LANGUAGE",
  "INVALID_DBMS_BACKEND",
  "INVALID_SUITE",
  "SUITE_UNSUPPORTED_LANGUAGE",
  "LIMIT_EXCEEDED",
  "INVALID_JSON",
  "MISSING_SOURCE_CODE",
  "PAYLOAD_TOO_LARGE",
  "EXAM_SNAPSHOT_CONFLICT",
  "EXAM_SNAPSHOT_UNAVAILABLE",
]);

export class EschatonValidationError extends EschatonError {
  public code: string;
  public hint: string;

  constructor(
    code: string,
    message: string,
    hint: string = "",
    meta: {
      statusCode?: number;
      responseBody?: string;
      requestId?: string;
      retryAfter?: number;
      remediation?: string;
      service?: string;
      warnings?: string[];
    } = {}
  ) {
    const statusCode = meta.statusCode ?? 400;
    super(message, statusCode, meta.responseBody, {
      requestId: meta.requestId,
      retryAfter: meta.retryAfter,
      errorCode: code,
      remediation: meta.remediation || hint || undefined,
      service: meta.service || "eschaton",
      warnings: meta.warnings,
    });
    this.name = "EschatonValidationError";
    this.code = code;
    this.hint = hint;
  }
}

export class EschatonClient {
  public baseUrl: string;
  public apiKey: string;
  public timeoutMs: number;
  public defaultRequestId?: string;
  public debugHook?: DebugHook;
  public lastRequestId: string = "";
  public lastWarnings: string[] = [];
  private retryConfig: ResolvedRetryConfig;

  constructor(options: EschatonClientOptions = {}) {
    const envUrl = typeof process !== "undefined" && process.env
      ? (process.env.ESCHATON_GATEWAY_URL || process.env.NEPHIS_BASE_URL)
      : undefined;
    const envKey = typeof process !== "undefined" && process.env
      ? (process.env.ESCHATON_API_KEY || process.env.NEPHIS_API_KEY)
      : undefined;

    this.baseUrl = (options.baseUrl || envUrl || "https://nephis.theeducode.com").replace(/\/+$/, "");
    this.apiKey = options.apiKey || envKey || "";
    this.timeoutMs = options.timeoutMs || 120000;
    this.defaultRequestId = options.requestId;
    this.debugHook = options.debugHook;
    this.retryConfig = resolveRetryConfig(options.retry);
  }

  private async request<T = any>(method: string, path: string, body?: any, extraHeaders: Record<string, string> = {}): Promise<T> {
    if (!this.apiKey) {
      throw new EschatonError(
        "Set ESCHATON_API_KEY or pass apiKey when creating EschatonClient.",
        401,
        undefined,
        { errorCode: "MISSING_API_KEY", service: "eschaton" }
      );
    }
    const url = buildSafeUrl(this.baseUrl, path);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "Eschaton-TypeScript-SDK/1.0",
    };

    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
      headers["X-API-Key"] = this.apiKey;
    }
    if (method.toUpperCase() === "POST" && !extraHeaders["Idempotency-Key"] && !extraHeaders["idempotency-key"]) {
      extraHeaders = { ...extraHeaders, "Idempotency-Key": randomUUID() };
    }
    Object.assign(headers, extraHeaders);
    const sentReqId =
      getHeaderCI(headers, "X-Request-ID") ||
      this.defaultRequestId ||
      generateRequestId("eschaton");
    headers["X-Request-ID"] = sentReqId;
    this.lastRequestId = sentReqId;
    this.lastWarnings = [];

    const retryCfg = this.retryConfig || resolveRetryConfig();
    const maxAttempts = Math.max(1, retryCfg.maxRetries + 1);
    let lastError: any = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      const started = Date.now();
      emitDebugEvent(this.debugHook, {
        phase: "request",
        service: "eschaton",
        method: method.toUpperCase(),
        url,
        requestId: sentReqId,
        attempt: attempt + 1,
      });

      try {
        const res = await fetch(url, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        const durationMs = Date.now() - started;

        if (!res.ok) {
          // Fallback from /v1/execute to /execute if 404/405
          if ((res.status === 404 || res.status === 405) && path === "/v1/execute") {
            clearTimeout(timeout);
            return this.request<T>(method, "/execute", body, extraHeaders);
          }
          const errText = await res.text();
          const meta = parseErrorMeta(res.headers, errText, sentReqId, "eschaton");
          this.lastRequestId = meta.requestId;
          this.lastWarnings = meta.warnings;
          emitDebugEvent(this.debugHook, {
            phase: "error",
            service: "eschaton",
            method: method.toUpperCase(),
            url,
            requestId: meta.requestId,
            statusCode: res.status,
            durationMs,
            errorCode: meta.errorCode,
            warnings: meta.warnings,
          });
          let parsedErr: any = null;
          try {
            parsedErr = errText ? JSON.parse(errText) : null;
          } catch {
            parsedErr = null;
          }
          const rawCode =
            (parsedErr && typeof parsedErr === "object"
              ? (parsedErr.error_code || parsedErr.code)
              : undefined) || meta.errorCode;
          const errCodeStr = rawCode ? String(rawCode) : "";
          const errHint =
            (parsedErr && typeof parsedErr === "object" && typeof parsedErr.hint === "string"
              ? parsedErr.hint
              : meta.hint) || "";
          const errMsg =
            parsedErr && typeof parsedErr === "object" && typeof parsedErr.error === "string"
              ? parsedErr.error
              : errText;

          // Structured validation errors (400 / 409 / 413 / EXAM_SNAPSHOT_UNAVAILABLE) never retry and throw typed EschatonValidationError
          if (res.status === 400 || (errCodeStr && ESCHATON_VALIDATION_ERROR_CODES.has(errCodeStr))) {
            throw new EschatonValidationError(
              errCodeStr || `HTTP_${res.status}`,
              errMsg || `Eschaton validation error [HTTP ${res.status}]`,
              errHint,
              {
                ...meta,
                statusCode: res.status,
                responseBody: errText,
              }
            );
          }

          const retryDelayMs =
            res.status === 501 || res.status === 507
              ? null
              : shouldRetryHttpStatus(
                  res.status,
                  method,
                  headers,
                  attempt,
                  retryCfg,
                  res.headers.get("retry-after") ?? meta.retryAfter
                );
          if (retryDelayMs !== null) {
            clearTimeout(timeout);
            await retryCfg.sleepFn(retryDelayMs);
            continue;
          }
          const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
          throw new EschatonError(
            `Eschaton API error [HTTP ${res.status}${tracePart}]: ${errText}`,
            res.status,
            errText,
            meta
          );
        }

        const respReqId = res.headers.get("x-request-id") || res.headers.get("X-Request-ID") || sentReqId;
        this.lastRequestId = respReqId;
        const parsed = await res.json();
        const warnings = extractResponseWarnings(res.headers, parsed);
        this.lastWarnings = warnings;
        attachResponseWarnings(parsed, warnings);
        emitDebugEvent(this.debugHook, {
          phase: "response",
          service: "eschaton",
          method: method.toUpperCase(),
          url,
          requestId: respReqId,
          statusCode: res.status,
          durationMs,
          warnings,
        });
        return parsed;
      } catch (err: any) {
        lastError = err;
        if (err instanceof EschatonError) {
          throw err;
        }
        if (attempt < 2 && err.name !== "AbortError" && !err.message?.includes("aborted") && (err.name === "TypeError" || err.message?.includes("fetch failed"))) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        const durationMs = Date.now() - started;
        const errCode = err?.name === "AbortError" ? "REQUEST_TIMEOUT" : "CONNECTION_ERROR";
        emitDebugEvent(this.debugHook, {
          phase: "error",
          service: "eschaton",
          method: method.toUpperCase(),
          url,
          requestId: sentReqId,
          statusCode: 0,
          durationMs,
          errorCode: errCode,
        });
        throw new EschatonError(
          `Eschaton request failed: ${err?.message || String(err)}`,
          0,
          undefined,
          { requestId: sentReqId, errorCode: errCode, service: "eschaton" }
        );
      } finally {
        clearTimeout(timeout);
      }
    }
    throw lastError;
  }

  /**
   * Run a single code execution synchronously.
   */
  async execute(params: {
    sourceCode?: string;
    source_code?: string;
    languageId?: number;
    language_id?: number;
    stdin?: string;
    expectedOutput?: string;
    expected_output?: string;
    suite?: string;
    idempotencyKey?: string;
  }): Promise<ExecuteSuiteResult> {
    const resolvedCode = params.sourceCode || params.source_code || "";
    const resolvedLang = params.languageId ?? params.language_id ?? 71;
    const tc: TestCaseSpec = { id: 1, stdin: params.stdin ?? "" };
    if (params.expectedOutput !== undefined) {
      tc.expected_output = params.expectedOutput;
    } else if (params.expected_output !== undefined) {
      tc.expected_output = params.expected_output;
    }
    return this.executeSuite({
      sourceCode: resolvedCode,
      languageId: resolvedLang,
      suite: params.suite ?? "Apex",
      testCases: [tc],
      idempotencyKey: params.idempotencyKey,
    });
  }

  /**
   * Dispatch against any of Eschaton's assessment suites:
   * Apex (multi-core, default), Void (in-memory microkernel suite),
   */
  async executeSuite(params: ExecuteSuiteOptions & { source_code?: string; language_id?: number; test_cases?: TestCaseSpec[] }): Promise<ExecuteSuiteResult> {
    const execMode = params.executionMode ?? params.execution_mode;
    if (execMode !== undefined && execMode !== "sandbox") {
      throw new EschatonError(`execution_mode must be "sandbox"; got ${JSON.stringify(execMode)}.`, 400, undefined, { errorCode: "INVALID_EXECUTION_MODE", service: "eschaton" });
    }
    const resolvedCode = params.sourceCode ?? params.source_code ?? "";
    const resolvedFiles = params.sourceFiles ?? params.source_files;
    const resolvedLang = params.languageId ?? params.language_id ?? 71;
    const resolvedCases = params.testCases !== undefined ? params.testCases : params.test_cases;
    const payload: Record<string, any> = {
      language_id: resolvedLang,
      source_code: resolvedCode,
      suite: params.suite ?? "Apex",
      test_cases: resolvedCases !== undefined
        ? resolvedCases
        : [{ id: 1, stdin: "" }],
    };
    if (resolvedFiles) payload.source_files = resolvedFiles;
    if (params.database) payload.database = params.database;
    if (params.checkerCode) {
      payload.checker_code = params.checkerCode;
      payload.checker_language_id = params.checkerLanguageId ?? resolvedLang;
    }
    if (params.verbose !== undefined) {
      payload.verbose = typeof params.verbose === "boolean" ? (params.verbose ? 1 : 0) : params.verbose;
    }
    const requestHeaders: Record<string, string> = params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {};
    return this.request<ExecuteSuiteResult>("POST", "/v1/execute", payload, requestHeaders);
  }

  /**
   * High-throughput batch execution via POST /v1/execute/fast-batch.
   * Supports FastBatch (canonicalized to Apex), Apex, and Void (>50 test cases),
   * as well as source_files-only submissions.
   */
  async fastBatchExecute(params: BatchExecuteOptions & { source_code?: string; language_id?: number; test_cases?: any[] }): Promise<BatchExecuteResult> {
    const resolvedCode = params.sourceCode ?? params.source_code ?? "";
    const resolvedFiles = params.sourceFiles ?? params.source_files;
    const resolvedLang = params.languageId ?? params.language_id ?? 71;
    const resolvedTests = params.tests ?? params.test_cases ?? [];
    const payload: Record<string, any> = {
      language_id: resolvedLang,
      suite: params.suite ?? "FastBatch",
      test_cases: resolvedTests,
    };
    if (resolvedCode) payload.source_code = resolvedCode;
    if (resolvedFiles) payload.source_files = resolvedFiles;
    const requestHeaders: Record<string, string> = params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {};
    return this.request<BatchExecuteResult>("POST", "/v1/execute/fast-batch", payload, requestHeaders);
  }

  /**
   * Parallel testcase matrix execution.
   */
  async batchExecute(params: BatchExecuteOptions & { source_code?: string; language_id?: number; test_cases?: any[] }): Promise<BatchExecuteResult> {
    const resolvedCode = params.sourceCode || params.source_code || "";
    const resolvedLang = params.languageId ?? params.language_id ?? 54;
    const resolvedTests = params.tests || params.test_cases || [];
    const payload = {
      language_id: resolvedLang,
      source_code: resolvedCode,
      suite: params.suite ?? "Apex",
      test_cases: resolvedTests,
    };
    const requestHeaders: Record<string, string> = params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {};
    return this.request<BatchExecuteResult>("POST", "/v1/execute", payload, requestHeaders);
  }

  /**
   * Algorithmic instruction count & Big-O verification via Valgrind lackey.
   */
  async complexityProfile(params: ComplexityProfileOptions): Promise<ComplexityProfileResult> {
    const payload = {
      language_id: params.languageId ?? 202,
      source_code: params.sourceCode,
      suite: "Complexity",
      test_cases: [{ id: 1, stdin: params.stdin ?? "100" }],
    };
    return this.request<ComplexityProfileResult>("POST", "/v1/execute", payload);
  }

  /**
   * AddressSanitizer (ASan) + UBSan memory safety audit.
   */
  async sanitizeCheck(params: SanitizeCheckOptions): Promise<SanitizeCheckResult> {
    const payload = {
      language_id: params.languageId ?? 202,
      source_code: params.sourceCode,
      suite: "Sanitizer",
      test_cases: [{ id: 1, stdin: params.stdin ?? "" }],
    };
    return this.request<SanitizeCheckResult>("POST", "/v1/execute", payload);
  }

  /**
   * AddressSanitizer memory-leak and safety profile (MemoryProfile suite).
   */
  async memoryProfile(params: SanitizeCheckOptions): Promise<SanitizeCheckResult> {
    const payload = {
      language_id: params.languageId ?? 202,
      source_code: params.sourceCode,
      suite: "MemoryProfile",
      test_cases: [{ id: 1, stdin: params.stdin ?? "" }],
    };
    return this.request<SanitizeCheckResult>("POST", "/v1/execute", payload);
  }

  /**
   * Automated SQL database grading with ephemeral schema injection across SQLite, Postgres, MySQL, Oracle.
   */
  async dbmsEval(params: DBMSEvalOptions): Promise<DBMSEvalResult> {
    let sourceCode = params.sourceCode;
    if ((params.database ?? "sqlite") === "sqlite" && !sourceCode.includes("import sqlite3") && !sourceCode.includes("def ")) {
      sourceCode = `import sqlite3
conn = sqlite3.connect('app.db')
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
    if (params.expectedOutput !== undefined) tc.expected_output = params.expectedOutput;
    const payload = {
      language_id: 204,
      source_code: sourceCode,
      suite: "DBMS",
      database: params.database ?? "sqlite",
      test_cases: [tc],
    };
    const res = await this.request<any>("POST", "/v1/execute", payload);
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

  /**
   * Isolated filesystem sandbox grading with custom input and output files.
   */
  async fileioEval(params: FileIOEvalOptions): Promise<FileIOEvalResult> {
    const inputFilename = params.inputFilename ?? "input.txt";
    const inputContent = params.inputContent ?? "DATA";
    const outputFilename = params.outputFilename ?? "output.txt";
    const tc: Record<string, any> = {
      id: 1,
      files: { [inputFilename]: inputContent },
      output_file: outputFilename,
    };
    if (params.expectedOutput !== undefined) tc.expected_output = params.expectedOutput;
    const payload = {
      language_id: params.languageId ?? 204,
      source_code: params.sourceCode,
      suite: "FileIO",
      test_cases: [tc],
    };
    return this.request<FileIOEvalResult>("POST", "/v1/execute", payload);
  }

  /**
   * Custom competitive programming checker binary validator.
   */
  async specialJudge(params: SpecialJudgeOptions): Promise<SpecialJudgeResult> {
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
    return this.request<SpecialJudgeResult>("POST", "/v1/execute", payload);
  }

  /**
   * List supported compilers and version manifests.
   */
  /**
   * Judge0 drop-in single submission (POST /v1/submissions).
   */
  async submitSubmission(params: {
    source_code: string;
    language_id: number;
    stdin?: string;
    expected_output?: string;
    base64_encoded?: boolean;
    wait?: boolean;
    callback_url?: string;
    cpu_time_limit?: number;
    wall_time_limit?: number;
    memory_limit?: number;
    idempotencyKey?: string;
  }): Promise<any> {
    const { base64_encoded = false, wait = true, idempotencyKey, ...body } = params;
    const qs = `?base64_encoded=${base64_encoded ? "true" : "false"}&wait=${wait ? "true" : "false"}`;
    const headers: Record<string, string> = idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {};
    return this.request("POST", `/v1/submissions${qs}`, body, headers);
  }

  /**
   * Judge0 drop-in submission status lookup (GET /v1/submissions/{token}).
   */
  async getSubmission(token: string, options: { base64_encoded?: boolean; fields?: string } = {}): Promise<any> {
    const qs = `?base64_encoded=${options.base64_encoded ? "true" : "false"}${options.fields ? `&fields=${encodeURIComponent(options.fields)}` : ""}`;
    return this.request("GET", `/v1/submissions/${encodeURIComponent(token)}${qs}`);
  }

  /**
   * Judge0 drop-in batch submission (POST /v1/submissions/batch).
   */
  async submitBatch(
    submissions: Array<Record<string, any>>,
    options: { base64_encoded?: boolean; wait?: boolean; idempotencyKey?: string } = {}
  ): Promise<any> {
    const qs = `?base64_encoded=${options.base64_encoded ? "true" : "false"}&wait=${options.wait === false ? "false" : "true"}`;
    const headers: Record<string, string> = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {};
    return this.request("POST", `/v1/submissions/batch${qs}`, { submissions }, headers);
  }

  /**
   * Judge0 drop-in batch status lookup (GET /v1/submissions/batch?tokens=...).
   */
  async getBatchSubmissions(tokens: string[], options: { base64_encoded?: boolean; fields?: string } = {}): Promise<any> {
    const tokenStr = tokens.map((t) => t.trim()).filter(Boolean).join(",");
    const qs = `?tokens=${encodeURIComponent(tokenStr)}&base64_encoded=${options.base64_encoded ? "true" : "false"}${options.fields ? `&fields=${encodeURIComponent(options.fields)}` : ""}`;
    return this.request("GET", `/v1/submissions/batch${qs}`);
  }

  /**
   * Judge0 drop-in status code catalog (GET /v1/statuses).
   */
  async listStatuses(): Promise<any[]> {
    return this.request("GET", "/v1/statuses");
  }

  /**
   * Judge0 drop-in engine metadata (GET /v1/about).
   */
  async about(): Promise<any> {
    return this.request("GET", "/v1/about");
  }

  async listLanguages(): Promise<any[]> {
    try {
      return await this.request("GET", "/v1/languages");
    } catch (err: any) {
      if (err instanceof EschatonError && err.statusCode === 404) {
        return await this.request("GET", "/languages");
      }
      throw err;
    }
  }

  /**
   * Request a preflight verdict via POST /v1/execute/preflight.
   */
  async preflightCheck(sourceCode: string, languageId: number = 71, suite?: string): Promise<any> {
    const payload: Record<string, any> = { source_code: sourceCode, language_id: languageId };
    if (suite) {
      payload.suite = suite;
    }
    return this.request("POST", "/v1/execute/preflight", payload);
  }

  /**
   * Execute with the Eschaton/Thanaton/Mnemon routing contract:
   * safe source stays in-process, OS-level source is routed to Thanaton,
   * and DBMS work with dbBackend="mnemon" goes to a real Mnemon database.
   */
  async executeRouted(params: RoutedExecutionOptions): Promise<RoutedExecutionResult> {
    const languageId = params.languageId ?? 71;
    const verdict = await this.preflightCheck(params.sourceCode, languageId);

    if (!verdict || verdict.allowed === false || verdict.verdict === "blocked") {
      const backend = verdict?.recommended_backend ?? "thanaton_sandbox";
      if (backend !== "thanaton_sandbox" && backend !== "thanaton_microvm") {
        throw new EschatonError(`unsupported routing backend ${backend}`);
      }
      let thanaton = params.thanatonClient;
      if (!thanaton) {
        const { ThanatonClient } = await import("./client.js");
        thanaton = new ThanatonClient({ baseUrl: this.baseUrl, apiKey: this.apiKey });
      }
      const result = await thanaton.runCode({
        code: params.sourceCode,
        language: this.thThanatonLanguage(languageId),
      });
      return { routedTo: "thanaton_sandbox", preflight: verdict, result };
    }

    const suite = params.suite ?? "Apex";
    if (suite.toLowerCase() === "dbms" && (params.dbBackend ?? "").toLowerCase() === "mnemon") {
      if (!params.tenantId) {
        throw new EschatonError("tenantId is required when dbBackend='mnemon'");
      }
      let mnemon = params.mnemonClient;
      if (!mnemon) {
        const { MnemonClient } = await import("./mnemon.js");
        mnemon = new MnemonClient({ apiKey: this.apiKey });
      }
      const result = await mnemon.query(params.tenantId, params.sql ?? params.sourceCode);
      return { routedTo: "mnemon", preflight: verdict, result };
    }

    const result = await this.executeSuite({
      sourceCode: params.sourceCode,
      languageId,
      suite,
      testCases: params.testCases,
    });
    return { routedTo: "eschaton", preflight: verdict, result };
  }

  private thThanatonLanguage(languageId: number): string {
    const lang = ({
      50: "c", 201: "c", 221: "c",
      54: "cpp", 202: "cpp", 222: "cpp",
      71: "python", 204: "python",
      62: "java", 205: "java", 215: "java",
      214: "kotlin", 218: "scala",
      63: "javascript", 206: "javascript", 207: "javascript",
      74: "typescript",
      60: "go", 209: "go", 73: "rust", 210: "rust",
      51: "csharp", 208: "csharp",
      211: "php", 216: "ruby", 212: "bash",
    } as Record<number, string>)[languageId];
    if (!lang) {
      throw new EschatonError(`unsupported language_id ${languageId} for thanaton_sandbox routing`);
    }
    return lang;
  }

  /**
   * Fetch active API key quota and remaining credits.
   */
  async getQuota(): Promise<any> {
    return this.request("GET", "/v1/account");
  }

  /**
   * Fetch live Eschaton pacing telemetry (GET /v1/metrics/pacing).
   * Propagates HTTP 503 telemetry_unavailable honestly without fabricating numbers.
   */
  async getPacingMetrics(): Promise<import("./types.js").PacingMetricsResponse> {
    return this.request("GET", "/v1/metrics/pacing");
  }
}
