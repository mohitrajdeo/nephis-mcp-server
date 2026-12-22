/**
 * Thanaton & Ananke TypeScript SDK - Main Client
 *
 * Core entry point for provisioning, managing, and connecting to
 * Thanaton sandboxes (copy deployment; design-partner preview) and Ananke infrastructure engines.
 * Domain implementations live in ./client/*.ts; all public exports and signatures remain 100% compatible.
 */

import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";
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
import { resolveRetryConfig, shouldRetryHttpStatus, isMethodRetryable, computeRetryDelayMs } from "./retry.js";
import type { ResolvedRetryConfig } from "./retry.js";
import type { Sandbox } from "./sandbox.js";
import { MnemonClient } from "./mnemon.js";
import { EschatonClient } from "./eschaton.js";
import {
  ThanatonAPIError,
  AuthenticationError,
  InsufficientCreditsError,
  NotImplementedError,
  ServiceUnavailableError,
  GatewayTimeoutError,
  InsufficientStorageError,
  ThanatonTimeoutError,
  ThanatonRateLimitError,
  ThanatonCapacityError,
  EschatonFuelExhaustedError,
  ThanatonConnectionError,
  EscalationRequiredError,
  ThanatonError,
} from "./errors.js";
import type {
  ClientOptions,
  CreateSandboxOptions,
  ExecResult,
  RunCodeOptions,
  CandidateSpec,
  SpeculativeRaceResult,
  WALRewindOptions,
  WALRewindResult,
} from "./types.js";
import {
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
} from "./client/managers.js";
import { AgentEnvManager } from "./client/agent_env.js";
import * as projectsHelpers from "./client/projects.js";
import * as labsHelpers from "./client/labs.js";
import * as sandboxesHelpers from "./client/sandboxes.js";
import * as cohortsHelpers from "./client/cohorts.js";
import * as opsHelpers from "./client/ops.js";

export {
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
} from "./client/managers.js";
export { AgentEnvManager } from "./client/agent_env.js";
export type {
  AgentEnvUpOptions,
  AgentEnvUpResult,
  AgentEnvCheckpointResult,
  AgentEnvRollbackResult,
  AgentEnvSpeculateCandidate,
  AgentEnvSpeculateOptions,
  AgentEnvSpeculateResult,
} from "./client/agent_env.js";

declare const process: any;

export class ThanatonClient {
  public baseUrl: string;
  public apiKey?: string;
  public tenantId?: string;
  public keyType: import("./types.js").UnifiedKeyType = "secret";
  public timeoutMs: number;

  public sandboxes: SandboxManager;
  public cdc: CDCManager;
  public webhooks: WebhookManager;
  public finops: FinOpsManager;
  public diagnostics: DiagnosticsManager;
  public chaos: ChaosManager;
  public pool: PoolManager;
  public storagePipe: StoragePipeManager;
  public rootfs: RootfsManager;
  public dns: DNSManager;
  public mnemon: MnemonClient;
  public db: MnemonClient;
  public eschaton: EschatonClient;
  public execute: EschatonClient;
  public agentEnv: AgentEnvManager;
  public labs: any;
  public grade: any;
  public cohorts: any;
  public retryConfig: ResolvedRetryConfig;
  public defaultRequestId?: string;
  public debugHook?: DebugHook;
  public service: string;
  public lastRequestId: string = "";
  public lastWarnings: string[] = [];


  constructor(options: ClientOptions & { tenantId?: string } = {}) {
    this.baseUrl = (options.baseUrl || (typeof process !== "undefined" ? (process.env?.NEPHIS_BASE_URL || process.env?.NEPHIS_API_URL || process.env?.CIEL_BASE_URL || process.env?.THANATON_API_URL) : "") || "https://nephis.theeducode.com").replace(/\/$/, "");
    this.apiKey = options.apiKey || (typeof process !== "undefined" ? (process.env?.NEPHIS_API_KEY || process.env?.ESCHATON_API_KEY || process.env?.CIEL_API_KEY || process.env?.THANATON_API_KEY) : undefined);
    this.tenantId = options.tenantId || (typeof process !== "undefined" ? (process.env?.NEPHIS_TENANT_ID || process.env?.TENANT_ID) : undefined);

    if (this.apiKey) {
      if (this.apiKey.startsWith("pk_live_") || this.apiKey.startsWith("pk_test_")) {
        this.keyType = "publishable";
      } else if (this.apiKey.startsWith("st_live_") || this.apiKey.startsWith("st_test_")) {
        this.keyType = "tenant_token";
      } else {
        this.keyType = "secret";
      }
    }

    if (!this.apiKey && typeof process !== "undefined") {
      try {
        const credPath = path.join(os.homedir(), ".nephis", "credentials.json");
        if (fs.existsSync(credPath)) {
          const creds = JSON.parse(fs.readFileSync(credPath, "utf-8"));
          if (creds && creds.api_key) {
            this.apiKey = creds.api_key;
            if (creds.tenant_id && !this.tenantId) {
              this.tenantId = creds.tenant_id;
            }
          }
        }
      } catch {}
    }
    this.timeoutMs = options.timeoutMs || 120000;
    this.defaultRequestId = options.requestId;
    this.debugHook = options.debugHook;
    this.service = options.service || "thanaton";

    this.sandboxes = new SandboxManager(this);
    this.cdc = new CDCManager(this);
    this.webhooks = new WebhookManager(this);
    this.finops = new FinOpsManager(this);
    this.diagnostics = new DiagnosticsManager(this);
    this.chaos = new ChaosManager(this);
    this.pool = new PoolManager(this);
    this.storagePipe = new StoragePipeManager(this);
    this.rootfs = new RootfsManager(this);
    this.dns = new DNSManager(this);

    const mnemonUrl = typeof process !== "undefined" && process.env?.MNEMON_API_URL
      ? process.env.MNEMON_API_URL
      : `${this.baseUrl}/v1/db`;
    this.mnemon = new MnemonClient({
      apiUrl: mnemonUrl,
      apiKey: this.apiKey,
      requestId: this.defaultRequestId,
      debugHook: this.debugHook,
    });
    this.db = this.mnemon;
    this.eschaton = new EschatonClient({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      timeoutMs: this.timeoutMs,
      requestId: this.defaultRequestId,
      debugHook: this.debugHook,
      retry: options.retry,
    });
    this.execute = this.eschaton;
    this.agentEnv = new AgentEnvManager(this);
    this.retryConfig = resolveRetryConfig(options.retry);
    this.labs = {
      create: (opts: any = {}) => this.createLab(opts),
      createBranch: (labId: string, opts: any = {}) => this.createLabBranch(labId, opts),
      reset: (labId: string, opts: any = {}) => this.resetLabBranch(labId, opts),
      grade: (labId: string, opts: any = {}) => this.gradeLabBranch(labId, opts),
      checkpoints: (labId: string, branchId: string) => this.getLabBranchCheckpoints(labId, branchId),
      xray: (labId: string, branchId: string) => this.getLabBranchXray(labId, branchId),
      compare: (labId: string, opts: any = {}) => this.compareLabProbe(labId, opts),
      webhookReceipts: (labId: string) => this.getLabWebhookReceipts(labId),
    };
    this.grade = {
      labBranch: (labId: string, opts: any = {}) => this.gradeLabBranch(labId, opts),
      submit: (opts: any) => this.submitJob(opts),
      getJob: (jobId: string) => this.getJob(jobId),
      leaderboard: (opts?: any) => this.getJobsLeaderboard(opts),
    };
    this.cohorts = {
      prewarm: (opts: any) => this.prewarmCohort(opts),
      get: (cohortId: string) => this.getCohort(cohortId),
      fleet: (cohortId: string) => this.getCohortFleet(cohortId),
      teardown: (cohortId: string) => this.teardownCohort(cohortId),
    };
  }

  /**
   * Set the active tenant context for all downstream database queries, sandbox allocations, and RLS policies.
   */
  setTenantContext(tenantId: string): void {
    this.tenantId = tenantId;
  }

  /**
   * Get the active tenant ID context.
   */
  getTenantContext(): string | undefined {
    return this.tenantId;
  }

  /**
   * Retired snapshot capability: accessing this property fails closed cleanly.
   */
  get createCheckpoint(): never {
    throw new Error(
      "Capability 'createCheckpoint' is not enabled on the current deployment. It is not available for use and must not be relied on in a purchase decision."
    );
  }

  async request<T>(method: string, path: string, body?: any, extraHeaders?: Record<string, string>): Promise<T> {
    // Gated-methods guard (narrow, by design): paths that are admin-only at
    // the gateway or have no route at all fail closed locally with a clear
    // message instead of a raw 403/404. Tenant-callable routes that are
    // merely gated in the MCP allowlist (e.g. /v1/events, /v1/metrics/*,
    // project waf/domains/scaling) intentionally remain callable here -- they
    // hit real routes and surface real errors, never fabricated success; the
    // MCP server remains the gate for the MCP surface. Admin paths pass when
    // an X-Admin-Secret credential is supplied for this call.
    const pathOnly = path.split("?")[0];
    // /v1/sandboxes/wal/rewind is a real tenant-callable Thanaton CP route
    // (server.go handleSandboxWALRewind), so it is NOT blocked here.
    const alwaysBlocked = ["/v1/admin/autofreeze/stats", "/api/v1/health/dual-probe"].some((p) => pathOnly === p || pathOnly.startsWith(p + "/"));
    const isAdminPath = pathOnly.startsWith("/api/v1/admin/") || pathOnly.startsWith("/api/v1/metrics/fleet/") || pathOnly.startsWith("/v1/admin/");
    const hasAdminSecret = !!(extraHeaders?.["X-Admin-Secret"] || extraHeaders?.["X-Admin-Key"]);
    if (alwaysBlocked || (isAdminPath && !hasAdminSecret)) {
      throw new ThanatonError(`Capability '${pathOnly}' is not enabled on the current deployment for tenant credentials; no operation was performed. Admin paths require an admin secret.`);
    }
    const url = buildSafeUrl(this.baseUrl, path);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      ...extraHeaders,
    };

    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
      headers["X-API-Key"] = this.apiKey;
    }
    const explicitEmptyIdem = Object.entries(extraHeaders || {}).some(
      ([k, v]) => k.toLowerCase() === "idempotency-key" && !String(v || "").trim()
    );
    if (explicitEmptyIdem) {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === "idempotency-key") {
          delete headers[k];
        }
      }
    } else if (method.toUpperCase() === "POST" && !headers["Idempotency-Key"] && !headers["idempotency-key"]) {
      headers["Idempotency-Key"] = randomUUID();
    }
    if (this.tenantId && !headers["X-Tenant-ID"]) {
      headers["X-Tenant-ID"] = this.tenantId;
    }
    delete headers["X-User-Tier"];

    const sentReqId =
      getHeaderCI(headers, "X-Request-ID") ||
      this.defaultRequestId ||
      generateRequestId(this.service);
    headers["X-Request-ID"] = sentReqId;
    this.lastRequestId = sentReqId;
    this.lastWarnings = [];

    const retryCfg = this.retryConfig || resolveRetryConfig();
    const maxAttempts = Math.max(1, retryCfg.maxRetries + 1);
    let lastErr: any;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      const started = Date.now();
      emitDebugEvent(this.debugHook, {
        phase: "request",
        service: this.service,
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
        clearTimeout(timeout);
        const durationMs = Date.now() - started;

        if (!res.ok) {
          const errText = await res.text();
          const meta = parseErrorMeta(res.headers, errText, sentReqId, this.service);
          this.lastRequestId = meta.requestId;
          this.lastWarnings = meta.warnings;
          emitDebugEvent(this.debugHook, {
            phase: "error",
            service: this.service,
            method: method.toUpperCase(),
            url,
            requestId: meta.requestId,
            statusCode: res.status,
            durationMs,
            errorCode: meta.errorCode,
            warnings: meta.warnings,
          });
          const retryDelayMs = shouldRetryHttpStatus(
            res.status,
            method,
            headers,
            attempt,
            retryCfg,
            res.headers.get("retry-after") ?? meta.retryAfter
          );
          if (retryDelayMs !== null) {
            await retryCfg.sleepFn(retryDelayMs);
            continue;
          }
          if (res.status === 401 || res.status === 403) {
            throw new AuthenticationError(res.status, errText, meta);
          } else if (res.status === 402) {
            throw new InsufficientCreditsError(errText, meta);
          } else if (res.status === 429) {
            const retryAfter = meta.retryAfter || 5;
            throw new ThanatonRateLimitError(retryAfter, errText, meta);
          } else if (res.status === 501) {
            throw new NotImplementedError(errText, meta);
          }
          if (res.status === 503) {
            throw new ServiceUnavailableError(errText, meta);
          } else if (res.status === 504) {
            throw new GatewayTimeoutError(errText, meta);
          } else if (res.status === 507) {
            throw new InsufficientStorageError(errText, meta);
          } else if (res.status === 400 && (errText.toLowerCase().includes("fuel") || errText.toLowerCase().includes("budget"))) {
            throw new EschatonFuelExhaustedError(errText, meta);
          }
          throw new ThanatonAPIError(res.status, errText, meta);
        }

        const reqId = res.headers.get("x-request-id") || res.headers.get("X-Request-ID") || sentReqId;
        this.lastRequestId = reqId;
        const text = await res.text();
        if (!text || !text.trim()) {
          const warnings = extractResponseWarnings(res.headers);
          this.lastWarnings = warnings;
          emitDebugEvent(this.debugHook, {
            phase: "response",
            service: this.service,
            method: method.toUpperCase(),
            url,
            requestId: reqId,
            statusCode: res.status,
            durationMs,
            warnings,
          });
          return (warnings.length ? { _warnings: warnings } : {}) as T;
        }
        try {
          const parsed = JSON.parse(text);
          const warnings = extractResponseWarnings(res.headers, parsed);
          this.lastWarnings = warnings;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            attachResponseWarnings(parsed, warnings);
            if (reqId && !parsed.request_id && !parsed._request_id) {
              Object.defineProperty(parsed, "_request_id", { value: reqId, enumerable: false, configurable: true });
            }
          }
          emitDebugEvent(this.debugHook, {
            phase: "response",
            service: this.service,
            method: method.toUpperCase(),
            url,
            requestId: reqId,
            statusCode: res.status,
            durationMs,
            warnings,
          });
          return parsed as T;
        } catch (parseErr: any) {
          const contentType = (res.headers.get("content-type") || "").toLowerCase();
          const warnings = extractResponseWarnings(res.headers);
          this.lastWarnings = warnings;
          if (contentType.includes("text/plain")) {
            emitDebugEvent(this.debugHook, {
              phase: "response",
              service: this.service,
              method: method.toUpperCase(),
              url,
              requestId: reqId,
              statusCode: res.status,
              durationMs,
              warnings,
            });
            return text as unknown as T;
          }
          emitDebugEvent(this.debugHook, {
            phase: "error",
            service: this.service,
            method: method.toUpperCase(),
            url,
            requestId: reqId,
            statusCode: res.status,
            durationMs,
            errorCode: "INVALID_JSON",
            warnings,
          });
          throw new ThanatonAPIError(res.status, `Malformed JSON response: ${parseErr?.message || "parse error"} (${text.slice(0, 200)})`, {
            requestId: reqId,
            errorCode: "INVALID_JSON",
            service: this.service,
            warnings,
          });
        }
      } catch (err: any) {
        clearTimeout(timeout);
        lastErr = err;
        if (err instanceof ThanatonError && !(err instanceof ThanatonConnectionError)) {
          throw err;
        }
        const isAbort = err && err.name === "AbortError";
        const canRetry = !isAbort && attempt < retryCfg.maxRetries && isMethodRetryable(method, headers);
        if (canRetry) {
          const delayMs = computeRetryDelayMs(attempt, null, retryCfg);
          if (delayMs !== null) {
            await retryCfg.sleepFn(delayMs);
            continue;
          }
        }
        const durationMs = Date.now() - started;
        if (err.name === "AbortError") {
          emitDebugEvent(this.debugHook, {
            phase: "error",
            service: this.service,
            method: method.toUpperCase(),
            url,
            requestId: sentReqId,
            statusCode: 0,
            durationMs,
            errorCode: "REQUEST_TIMEOUT",
          });
          throw new ThanatonTimeoutError(this.timeoutMs, `${method} ${path}`, { requestId: sentReqId, service: this.service });
        }
        if (err instanceof ThanatonError) {
          throw err;
        }
        if (err.code === "ECONNREFUSED" || err.message?.includes("fetch failed") || err.message?.includes("connect")) {
          emitDebugEvent(this.debugHook, {
            phase: "error",
            service: this.service,
            method: method.toUpperCase(),
            url,
            requestId: sentReqId,
            statusCode: 0,
            durationMs,
            errorCode: "CONNECTION_ERROR",
          });
          throw new ThanatonConnectionError(url, err.message || "Connection refused", { requestId: sentReqId, service: this.service });
        }
        throw err;
      }
    }
    throw lastErr;
  }

  /** @internal */
  async probeRaw(
    path: string,
    options: { method?: string; body?: any; withAuth?: boolean } = {}
  ): Promise<{
    ok: boolean;
    httpStatus: number;
    latencyMs: number;
    requestId: string;
    rawBody: string;
    data: any;
    networkError?: string;
  }> {
    const url = `${this.baseUrl}${path}`;
    const sentReqId = this.defaultRequestId || generateRequestId(this.service);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Request-ID": sentReqId,
    };
    if (options.withAuth !== false && this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
      headers["X-API-Key"] = this.apiKey;
    }
    const started = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 15000));
    emitDebugEvent(this.debugHook, {
      phase: "request",
      service: this.service,
      method: options.method || "GET",
      url,
      requestId: sentReqId,
      headers,
    });
    try {
      const res = await fetch(url, {
        method: options.method || "GET",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const latencyMs = Date.now() - started;
      const requestId = res.headers.get("x-request-id") || res.headers.get("X-Request-ID") || sentReqId;
      const rawBody = await res.text().catch(() => "");
      let data: any = null;
      try {
        data = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        data = null;
      }
      const warnings = extractResponseWarnings(res.headers, data);
      this.lastRequestId = requestId;
      this.lastWarnings = warnings;
      emitDebugEvent(this.debugHook, {
        phase: "response",
        service: this.service,
        method: options.method || "GET",
        url,
        requestId,
        statusCode: res.status,
        durationMs: latencyMs,
        warnings,
      });
      return { ok: res.ok, httpStatus: res.status, latencyMs, requestId, rawBody, data };
    } catch (err: any) {
      return {
        ok: false,
        httpStatus: 0,
        latencyMs: Date.now() - started,
        requestId: "",
        rawBody: "",
        data: null,
        networkError: err?.message || String(err),
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /** @internal */
  resolveAdminHeaders(adminSecret?: string): Record<string, string> {
    const secret = String(adminSecret || process.env.NEPHIS_ADMIN_SECRET || process.env.THANATON_ADMIN_SECRET || process.env.X_ADMIN_SECRET || "").trim();
    if (!secret) {
      throw new ThanatonError("Admin secret is required for gateway admin levers (pass adminSecret or set NEPHIS_ADMIN_SECRET).");
    }
    return { "X-Admin-Secret": secret, "X-Admin-Key": secret };
  }

  async listProjects(): Promise<import("./types.js").ProjectMetadata[]> {
    return projectsHelpers.listProjects(this);
  }

  async createProject(options: import("./types.js").CreateProjectOptions): Promise<import("./types.js").ProjectMetadata> {
    return projectsHelpers.createProject(this, options);
  }

  async stopProject(projectId: string): Promise<{ status: string; state: string; project_id: string }> {
    return projectsHelpers.stopProject(this, projectId);
  }

  async startProject(projectId: string): Promise<{ status: string; state: string; project_id: string }> {
    return projectsHelpers.startProject(this, projectId);
  }

  async stopProjectBranch(projectId: string, branchId: string): Promise<{ status: string; state: string; project_id: string; branch_id: string }> {
    return projectsHelpers.stopProjectBranch(this, projectId, branchId);
  }

  async startProjectBranch(projectId: string, branchId: string): Promise<{ status: string; state: string; project_id: string; branch_id: string }> {
    return projectsHelpers.startProjectBranch(this, projectId, branchId);
  }

  async createProjectBranch(projectId: string, options: import("./types.js").CreateBranchOptions = {}): Promise<import("./types.js").BranchCreateResult> {
    return projectsHelpers.createProjectBranch(this, projectId, options);
  }

  async createProjectBranchV1(projectId: string, options: import("./types.js").CreateBranchOptions = {}): Promise<import("./types.js").BranchCreateResult> {
    return projectsHelpers.createProjectBranchV1(this, projectId, options);
  }

  async createLab(options: import("./types.js").CreateLabOptions): Promise<Record<string, any>> {
    return labsHelpers.createLab(this, options);
  }

  async createLabBranch(labId: string, options: import("./types.js").CreateLabBranchOptions = {}): Promise<import("./types.js").BranchCreateResult> {
    return labsHelpers.createLabBranch(this, labId, options);
  }

  async resetLabBranch(labId: string, branch: string, options: import("./types.js").LabResetOptions = {}): Promise<import("./types.js").LabResetResult> {
    return labsHelpers.resetLabBranch(this, labId, branch, options);
  }

  async gradeLabBranch(labId: string, branch: string, options: import("./types.js").LabGradeOptions = {}): Promise<import("./types.js").LabGradeResult> {
    return labsHelpers.gradeLabBranch(this, labId, branch, options);
  }

  async updateLabBranchFilesDiff(
    labId: string,
    branch: string,
    filesDiff: Record<string, string | null>,
    opts: { studentWritablePaths?: string[]; idempotencyKey?: string } = {}
  ): Promise<Record<string, any>> {
    return labsHelpers.updateLabBranchFilesDiff(this, labId, branch, filesDiff, opts);
  }

  async getLabWebhookReceipts(labId: string): Promise<Record<string, any>> {
    return labsHelpers.getLabWebhookReceipts(this, labId);
  }

  async getLabBranchXray(
    labId: string,
    branch: string,
    options: { serviceRole?: string } = {}
  ): Promise<import("./types.js").BranchXRayResponse> {
    return labsHelpers.getLabBranchXray(this, labId, branch, options);
  }

  async compareLabProbe(
    labId: string,
    req: import("./types.js").CompareProbeRequest
  ): Promise<import("./types.js").CompareProbeResponse> {
    return labsHelpers.compareLabProbe(this, labId, req);
  }

  async getSandboxIsolation(sandboxId: string): Promise<import("./types.js").SandboxIsolationResponse> {
    return labsHelpers.getSandboxIsolation(this, sandboxId);
  }

  async getLabBranchCheckpoints(
    labId: string,
    branch: string,
    options: { serviceRole?: string } = {}
  ): Promise<import("./types.js").LabBranchCheckpointsResponse> {
    return labsHelpers.getLabBranchCheckpoints(this, labId, branch, options);
  }

  async getWarmPool(
    projectId: string,
    options: { parentBranch?: string } = {}
  ): Promise<import("./types.js").WarmPoolStatusResponse> {
    return labsHelpers.getWarmPool(this, projectId, options);
  }

  async getBranchRowDiff(
    projectId: string,
    branch: string,
    req: import("./types.js").BranchRowDiffRequest = {}
  ): Promise<import("./types.js").RowDiffResponse> {
    return labsHelpers.getBranchRowDiff(this, projectId, branch, req);
  }

  async createCohortReservation(
    reservation: Record<string, any>,
    opts: { idempotencyKey?: string } = {}
  ): Promise<Record<string, any>> {
    return cohortsHelpers.createCohortReservation(this, reservation, opts);
  }

  async getGradeJob(labId: string, branch: string, jobId: string): Promise<import("./types.js").LabGradeJob> {
    return labsHelpers.getGradeJob(this, labId, branch, jobId);
  }

  async waitForGradeJob(
    labId: string,
    branch: string,
    jobId: string,
    opts: { pollIntervalMs?: number; timeoutMs?: number } = {}
  ): Promise<import("./types.js").LabGradeJob> {
    return labsHelpers.waitForGradeJob(this, labId, branch, jobId, opts);
  }

  async deployCode(options: import("./types.js").DeployCodeOptions): Promise<import("./types.js").DeployResult> {
    return sandboxesHelpers.deployCode(this, options);
  }

  async runCode(options: RunCodeOptions): Promise<ExecResult> {
    return sandboxesHelpers.runCode(this, options);
  }

  async listGoldenAMIs(): Promise<any> {
    return sandboxesHelpers.listGoldenAMIs(this);
  }

  async createRAMSnapshot(_sandboxId: string, _warmPackages: string[] = []): Promise<any> {
    return sandboxesHelpers.createRAMSnapshot(this, _sandboxId, _warmPackages);
  }

  async restoreRAMSnapshot(_snapshotId: string, _sandboxId?: string): Promise<any> {
    return sandboxesHelpers.restoreRAMSnapshot(this, _snapshotId, _sandboxId);
  }

  async configureSecretShield(_sandboxId: string, _options: { action?: "get" | "enable" | "disable" } = {}): Promise<any> {
    return sandboxesHelpers.configureSecretShield(this, _sandboxId, _options);
  }

  async captureBrowserDisplay(_sandboxId: string, _options: { format?: "jpeg" | "png" | "webp"; quality?: number } = {}): Promise<any> {
    return sandboxesHelpers.captureBrowserDisplay(this, _sandboxId, _options);
  }

  async upgradeToThanaton(
    sessionOrState?: any,
    options: CreateSandboxOptions = {}
  ): Promise<Sandbox> {
    return sandboxesHelpers.upgradeToThanaton(this, sessionOrState, options);
  }

  async speculate(options: {
    candidates: Array<string | { id: string; patch?: string; code?: string; strategy?: string }>;
    testCommand?: string;
    repo?: string;
    baseCommit?: string;
    baseSnapshot?: string;
    timeoutMs?: number;
    strategy?: string;
    autoHotSwap?: boolean;
  }): Promise<any> {
    return sandboxesHelpers.speculate(this, options);
  }

  async race(
    candidates: CandidateSpec[],
    problemId: string = "default_problem",
    timeoutMs: number = 30000
  ): Promise<SpeculativeRaceResult> {
    return sandboxesHelpers.race(this, candidates, problemId, timeoutMs);
  }

  async rewindDatabase(options: WALRewindOptions = {}): Promise<WALRewindResult> {
    return sandboxesHelpers.rewindDatabase(this, options);
  }

  async promoteBranch2PC(branchId: string, projectId: string = "default"): Promise<import("./types.js").TwoPhasePromoteResult> {
    return projectsHelpers.promoteBranch2PC(this, branchId, projectId);
  }

  async getEnvironments(projectId: string): Promise<any> {
    return projectsHelpers.getEnvironments(this, projectId);
  }

  async getDiff(projectId: string, fromTag?: string, toTag?: string): Promise<any> {
    return projectsHelpers.getDiff(this, projectId, fromTag, toTag);
  }

  async promote(projectId: string, options?: { atomic?: boolean; skipHealthGate?: boolean }): Promise<any> {
    return projectsHelpers.promote(this, projectId, options);
  }

  async rollback(projectId: string, deploymentId?: string, options?: { atomic?: boolean }): Promise<any> {
    return projectsHelpers.rollback(this, projectId, deploymentId, options);
  }

  async promoteAtomic(projectId: string, skipHealthGate: boolean = false): Promise<any> {
    return projectsHelpers.promoteAtomic(this, projectId, skipHealthGate);
  }

  async rollbackAtomic(projectId: string, targetDeploymentId?: string): Promise<any> {
    return projectsHelpers.rollbackAtomic(this, projectId, targetDeploymentId);
  }

  async fastBatch(params: {
    language_id?: number;
    source_code: string;
    tests: Array<{ stdin: string; expected_output?: string }>;
  }): Promise<any> {
    return sandboxesHelpers.fastBatch(this, params);
  }

  async listDeployments(projectId: string): Promise<import("./types.js").DeploymentsListResult> {
    return projectsHelpers.listDeployments(this, projectId);
  }

  async getDeploymentStatus(deploymentId: string): Promise<import("./types.js").DeploymentStatusResult> {
    return projectsHelpers.getDeploymentStatus(this, deploymentId);
  }

  async setPreview(projectId: string, deploymentId: string): Promise<any> {
    return projectsHelpers.setPreview(this, projectId, deploymentId);
  }

  async getProjectMetrics(projectId: string): Promise<import("./types.js").ProjectMetricsResult> {
    return projectsHelpers.getProjectMetrics(this, projectId);
  }

  async getSandboxTelemetry(sandboxId?: string): Promise<import("./types.js").SandboxTelemetryResult> {
    return projectsHelpers.getSandboxTelemetry(this, sandboxId);
  }

  async getClusterMetrics(adminSecret?: string): Promise<import("./types.js").ClusterMetricsResult> {
    return projectsHelpers.getClusterMetrics(this, adminSecret);
  }

  async getMnemonMetricsCatalog(): Promise<any> {
    return projectsHelpers.getMnemonMetricsCatalog(this);
  }

  async getEvents(target?: string, limit = 50): Promise<any> {
    return projectsHelpers.getEvents(this, target, limit);
  }

  async getMnemonBranchMetrics(): Promise<any> {
    return projectsHelpers.getMnemonBranchMetrics(this);
  }

  async getMnemonSnapshotMetrics(): Promise<any> {
    return projectsHelpers.getMnemonSnapshotMetrics(this);
  }

  async getMnemonProjectMetrics(projectId: string): Promise<any> {
    return projectsHelpers.getMnemonProjectMetrics(this, projectId);
  }

  async getThanatonFleetMetrics(adminSecret?: string): Promise<any> {
    return projectsHelpers.getThanatonFleetMetrics(this, adminSecret);
  }

  async getThanatonFleetProjects(adminSecret?: string): Promise<any> {
    return projectsHelpers.getThanatonFleetProjects(this, adminSecret);
  }

  async getThanatonFleetDeployments(adminSecret?: string): Promise<any> {
    return projectsHelpers.getThanatonFleetDeployments(this, adminSecret);
  }

  async getThanatonFleetSnapshots(adminSecret?: string): Promise<any> {
    return projectsHelpers.getThanatonFleetSnapshots(this, adminSecret);
  }

  async inspectEnvironments(projectId: string): Promise<any> {
    return projectsHelpers.inspectEnvironments(this, projectId);
  }

  async diffDeployments(projectId: string, fromTag?: string, toTag?: string): Promise<any> {
    return projectsHelpers.diffDeployments(this, projectId, fromTag, toTag);
  }

  async executeSuite(params: import("./types.js").ExecuteSuiteOptions): Promise<import("./types.js").ExecuteSuiteResult> {
    return sandboxesHelpers.executeSuite(this, params);
  }

  async complexityProfile(params: import("./types.js").ComplexityProfileOptions): Promise<import("./types.js").ComplexityProfileResult> {
    return sandboxesHelpers.complexityProfile(this, params);
  }

  async sanitizeCheck(params: import("./types.js").SanitizeCheckOptions): Promise<import("./types.js").SanitizeCheckResult> {
    return sandboxesHelpers.sanitizeCheck(this, params);
  }

  async dbmsEval(params: import("./types.js").DBMSEvalOptions): Promise<import("./types.js").DBMSEvalResult> {
    return sandboxesHelpers.dbmsEval(this, params);
  }

  async fileioEval(params: import("./types.js").FileIOEvalOptions): Promise<import("./types.js").FileIOEvalResult> {
    return sandboxesHelpers.fileioEval(this, params);
  }

  async specialJudge(params: import("./types.js").SpecialJudgeOptions): Promise<import("./types.js").SpecialJudgeResult> {
    return sandboxesHelpers.specialJudge(this, params);
  }

  async batchExecute(params: import("./types.js").BatchExecuteOptions): Promise<import("./types.js").BatchExecuteResult> {
    return sandboxesHelpers.batchExecute(this, params);
  }

  async addDomain(projectId: string, domain: string): Promise<any> {
    return projectsHelpers.addDomain(this, projectId, domain);
  }

  async listDomains(projectId: string): Promise<any> {
    return projectsHelpers.listDomains(this, projectId);
  }

  async deleteDomain(projectId: string, domain: string): Promise<any> {
    return projectsHelpers.deleteDomain(this, projectId, domain);
  }

  async addCron(projectId: string, schedule: string, targetPath: string, options: Record<string, any> = {}): Promise<any> {
    return projectsHelpers.addCron(this, projectId, schedule, targetPath, options);
  }

  async listCrons(projectId: string): Promise<any> {
    return projectsHelpers.listCrons(this, projectId);
  }

  async deleteCron(projectId: string, cronId: string): Promise<any> {
    return projectsHelpers.deleteCron(this, projectId, cronId);
  }

  async createDeployHook(projectId: string, name: string = "default_hook", branch: string = "main"): Promise<any> {
    return projectsHelpers.createDeployHook(this, projectId, name, branch);
  }

  async listDeployHooks(projectId: string): Promise<any> {
    return projectsHelpers.listDeployHooks(this, projectId);
  }

  async deleteDeployHook(projectId: string, hookId: string): Promise<any> {
    return projectsHelpers.deleteDeployHook(this, projectId, hookId);
  }

  async addLogDrain(projectId: string, url: string, provider: string = "webhook", name: string = "default-drain", batchSize: number = 100): Promise<any> {
    return projectsHelpers.addLogDrain(this, projectId, url, provider, name, batchSize);
  }

  async listLogDrains(projectId: string): Promise<any> {
    return projectsHelpers.listLogDrains(this, projectId);
  }

  async deleteLogDrain(projectId: string, drainId: string): Promise<any> {
    return projectsHelpers.deleteLogDrain(this, projectId, drainId);
  }

  async getWallet(): Promise<any> {
    return opsHelpers.getWallet(this);
  }

  async listInvoices(orgSlug?: string): Promise<any> {
    return opsHelpers.listInvoices(this, orgSlug);
  }

  async configureWaf(projectId: string, config: { attackMode?: boolean; attack_mode?: boolean; rateLimitRps?: number; rate_limit_rps?: number; blockedIps?: string[]; blocked_ips?: string[]; blocklist?: string[] } = {}): Promise<any> {
    return projectsHelpers.configureWaf(this, projectId, config);
  }

  async getWaf(projectId: string): Promise<any> {
    return projectsHelpers.getWaf(this, projectId);
  }

  async configureScaling(projectId: string, config: { alwaysOn?: boolean; always_on?: boolean; idleTimeoutSeconds?: number; idle_timeout_seconds?: number; memoryMb?: number; memory_mb?: number; vcpuCount?: number; vcpu_count?: number } = {}): Promise<any> {
    return projectsHelpers.configureScaling(this, projectId, config);
  }

  async getScaling(projectId: string): Promise<any> {
    return projectsHelpers.getScaling(this, projectId);
  }

  async addRoute(projectId: string, route: { source: string; destination: string; type?: string }): Promise<any> {
    return projectsHelpers.addRoute(this, projectId, route);
  }

  async listRoutes(projectId: string): Promise<any> {
    return projectsHelpers.listRoutes(this, projectId);
  }

  async deleteRoute(projectId: string, routeId: string): Promise<any> {
    return projectsHelpers.deleteRoute(this, projectId, routeId);
  }

  async dualProbe(_target: string = "all"): Promise<never> {
    return opsHelpers.dualProbe(this, _target);
  }

  async health(): Promise<import("./types.js").HealthStatus> {
    return opsHelpers.health(this);
  }

  async readyz(options: { refresh?: boolean } = {}): Promise<import("./types.js").ReadyzStatus> {
    return opsHelpers.readyz(this, options);
  }

  async livez(): Promise<import("./types.js").LivezStatus> {
    return opsHelpers.livez(this);
  }

  async prewarmCohort(options: import("./types.js").PrewarmCohortOptions): Promise<import("./types.js").CohortRecord> {
    return cohortsHelpers.prewarmCohort(this, options);
  }

  async getCohort(cohortId: string): Promise<import("./types.js").CohortRecord> {
    return cohortsHelpers.getCohort(this, cohortId);
  }

  async getCohortFleet(cohortId: string): Promise<import("./types.js").CohortFleetResult> {
    return cohortsHelpers.getCohortFleet(this, cohortId);
  }

  async cohortSlotAction(cohortId: string, slotId: string, action: "restart" | "reset" | "kill"): Promise<any> {
    return cohortsHelpers.cohortSlotAction(this, cohortId, slotId, action);
  }

  async teardownCohort(cohortId: string): Promise<import("./types.js").CohortTeardownResult> {
    return cohortsHelpers.teardownCohort(this, cohortId);
  }

  async submitJob(options: import("./types.js").SubmitJobOptions): Promise<import("./types.js").SubmitJobResult> {
    return cohortsHelpers.submitJob(this, options);
  }

  async getJob(jobId: string): Promise<import("./types.js").GradingJob> {
    return cohortsHelpers.getJob(this, jobId);
  }

  async getJobsLeaderboard(options: { cohortId?: string; limit?: number } = {}): Promise<import("./types.js").JobsLeaderboardResult> {
    return cohortsHelpers.getJobsLeaderboard(this, options);
  }

  async getRuntimeProfile(adminSecret?: string): Promise<import("./types.js").RuntimeProfile> {
    return cohortsHelpers.getRuntimeProfile(this, adminSecret);
  }

  async setRuntimeProfile(
    profile: import("./types.js").RuntimeProfileMode,
    options: { cohortId?: string; adminSecret?: string } = {}
  ): Promise<import("./types.js").SetRuntimeProfileResult> {
    return cohortsHelpers.setRuntimeProfile(this, profile, options);
  }

  async listMeshNodes(options: { kind?: "thanaton" | "mnemon" | "eschaton"; adminSecret?: string } = {}): Promise<{ nodes: import("./types.js").MeshNode[] }> {
    return cohortsHelpers.listMeshNodes(this, options);
  }

  async getSlotLiveMetrics(slug: string): Promise<import("./types.js").SlotLiveMetricsResult> {
    return projectsHelpers.getSlotLiveMetrics(this, slug);
  }

  async resetProjectWorkspace(slug: string): Promise<{ status: string; project_id: string; project_slug: string }> {
    return projectsHelpers.resetProjectWorkspace(this, slug);
  }

  async preflightCheck(sourceCode: string, languageId: number = 204, suite?: string): Promise<any> {
    return sandboxesHelpers.preflightCheck(this, sourceCode, languageId, suite);
  }

  async executeRouted(
    params: import("./eschaton.js").RoutedExecutionOptions
  ): Promise<import("./eschaton.js").RoutedExecutionResult> {
    return sandboxesHelpers.executeRouted(this, params);
  }

  async getLogs(
    projectSlug: string,
    options: { stream?: boolean; branch?: string; onEvent?: (ev: any) => void; signal?: AbortSignal; maxEvents?: number } = {}
  ): Promise<any> {
    return projectsHelpers.getLogs(this, projectSlug, options);
  }

  async streamProjectLogs(
    projectSlug: string,
    onEvent?: (ev: any) => void,
    options: { branch?: string; signal?: AbortSignal; maxEvents?: number } = {}
  ): Promise<any[]> {
    return projectsHelpers.streamProjectLogs(this, projectSlug, onEvent, options);
  }

  async manageEnv(projectId: string, action: "list" | "set" | "delete" = "list", options: { key?: string; value?: string; environment?: string } = {}): Promise<any> {
    return projectsHelpers.manageEnv(this, projectId, action, options);
  }

  async streamUrl(scope: "logs:stream" | "telemetry:stream" = "logs:stream"): Promise<string> {
    return opsHelpers.streamUrl(this, scope);
  }

  async whoami(): Promise<any> {
    return opsHelpers.whoami(this);
  }

  async userMetrics(): Promise<any> {
    return opsHelpers.userMetrics(this);
  }

  async reliability(limit: number = 25): Promise<import("./types.js").ReliabilityReport> {
    return opsHelpers.reliability(this, limit);
  }

  async getAccount(): Promise<import("./types.js").AccountInfo> {
    return opsHelpers.getAccount(this);
  }

  async getAccountUsage(): Promise<import("./types.js").AccountUsage> {
    return opsHelpers.getAccountUsage(this);
  }

  async getAccountActivity(options: {
    api_key_id?: string;
    key_prefix?: string;
    service?: string;
    status?: string;
    since?: string;
    limit?: number;
    cursor?: string;
  } = {}): Promise<import("./types.js").AccountActivityResponse> {
    return opsHelpers.getAccountActivity(this, options);
  }

  async getApiKeyUsage(options: {
    api_key_id?: string;
    key_prefix?: string;
    since?: string;
  } = {}): Promise<import("./types.js").APIKeyUsageResponse> {
    return opsHelpers.getApiKeyUsage(this, options);
  }

  async getUserQuotas(): Promise<any> {
    return opsHelpers.getUserQuotas(this);
  }

  async getRecentLogs(project?: string, limit?: number): Promise<any> {
    return opsHelpers.getRecentLogs(this, project, limit);
  }

  async getEndpoints(): Promise<any> {
    return opsHelpers.getEndpoints(this);
  }

  async getRateCard(): Promise<any> {
    return opsHelpers.getRateCard(this);
  }

  async getPacingMetrics(): Promise<import("./types.js").PacingMetricsResponse> {
    return opsHelpers.getPacingMetrics(this);
  }

  async getAdminWafPow(adminSecret?: string): Promise<any> {
    return opsHelpers.getAdminWafPow(this, adminSecret);
  }

  async setAdminWafPow(options: import("./types.js").AdminWafPowOptions, adminSecret?: string): Promise<any> {
    return opsHelpers.setAdminWafPow(this, options, adminSecret);
  }

  async getAdminRateCard(adminSecret?: string): Promise<any> {
    return opsHelpers.getAdminRateCard(this, adminSecret);
  }

  async setAdminRateCard(rates: Record<string, any>, adminSecret?: string): Promise<any> {
    return opsHelpers.setAdminRateCard(this, rates, adminSecret);
  }

  async getMaintenanceShield(adminSecret?: string): Promise<any> {
    return opsHelpers.getMaintenanceShield(this, adminSecret);
  }

  async setMaintenanceShield(options: import("./types.js").MaintenanceShieldOptions, adminSecret?: string): Promise<any> {
    return opsHelpers.setMaintenanceShield(this, options, adminSecret);
  }

  async getAdminTrace(
    requestId: string,
    adminSecret?: string
  ): Promise<import("./types.js").AdminTraceResponse> {
    return opsHelpers.getAdminTrace(this, requestId, adminSecret);
  }

  async getQuotaLeases(
    options?: string | { tenantId?: string; adminSecret?: string }
  ): Promise<import("./types.js").QuotaLeasesResponse> {
    return opsHelpers.getQuotaLeases(this, options);
  }

  async getWebhookDeliveries(
    options?: string | { labId?: string; status?: string; limit?: number; adminSecret?: string }
  ): Promise<import("./types.js").WebhookDeliveriesResponse> {
    return opsHelpers.getWebhookDeliveries(this, options);
  }

  async reportClientLog(payload: import("./types.js").ClientLogPayload): Promise<any> {
    return opsHelpers.reportClientLog(this, payload);
  }

  async doctor(options: { refresh?: boolean; includeEndpoints?: boolean } = {}): Promise<import("./types.js").DoctorReport> {
    return opsHelpers.doctor(this, options);
  }

  async listApiKeys(): Promise<any> {
    return opsHelpers.listApiKeys(this);
  }

  async createApiKey(
    name: string,
    options: { environment?: string; rate_limit_rps?: number } = {}
  ): Promise<any> {
    return opsHelpers.createApiKey(this, name, options);
  }

  async revokeApiKey(keyId: string): Promise<any> {
    return opsHelpers.revokeApiKey(this, keyId);
  }

  async refreshSession(): Promise<any> {
    return opsHelpers.refreshSession(this);
  }

  async createStreamTicket(scope: "*" | "logs:stream" | "telemetry:stream" = "*"): Promise<{ ticket: string; expires_in?: number }> {
    return opsHelpers.createStreamTicket(this, scope);
  }

  async listGitHubRepos(): Promise<any> {
    return opsHelpers.listGitHubRepos(this);
  }

  async listGitHubBranches(owner: string, repo: string): Promise<any> {
    return opsHelpers.listGitHubBranches(this, owner, repo);
  }
}
