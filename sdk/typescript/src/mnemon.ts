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
import { NotImplementedError } from "./errors.js";
/**
 * Mnemon-DB TypeScript SDK - High-Throughput Serverless PostgreSQL Client
 *
 * Provides native bindings for:
 *  - Zero-Copy XFS Reflink Branching
 *  - Schema Diff (501/not implemented per API_REFERENCE) & Branch Reset
 *  - ParadeDB BM25 & PostgreSQL tsvector Full-Text Search
 *  - Managed PostgREST RESTful Data API Engine (/rest/v1/...)
 *  - Branching S3-Compatible Copy-on-Write Object Storage (/storage/v1/...)
 *  - Scale-to-Zero (wakeup latency: Not measured; no fixed figure published)
 */

declare const process: any;

export interface MnemonClientOptions {
  apiUrl?: string;
  baseUrl?: string;
  apiKey?: string;
  adminSecret?: string;
  proxyHost?: string;
  proxyPort?: number;
  timeoutMs?: number;
  requestId?: string;
  debugHook?: DebugHook;
  retry?: RetryOptions;
}

export interface TenantStatus {
  tenant_id: string;
  state: string;
  port: number;
  pid: number;
  wake_count: number;
  active_conns: number;
  last_active: string;
  cgroup_path: string;
}

export interface QueryResult {
  status?: string;
  output?: string;
  rows?: Record<string, any>[];
  row_count?: number;
  result?: any;
  duration_ms: number;
  error?: string;
}

export interface SchemaDiffResult {
  diff: string;
  migration_ddl?: string;
}

export interface SearchResult {
  rows: any[];
  index_mode: "bm25" | "tsvector";
  query: string;
}

export interface TimeTravelResult {
  status: string;
  branch_id: string;
  database_url: string;
  duration_ms: number;
}

export class MnemonError extends Error {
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
    this.name = "MnemonError";
    this.requestId = meta.requestId || "";
    this.retryAfter = meta.retryAfter;
    this.errorCode = meta.errorCode;
    this.service = meta.service || "mnemon";
    this.warnings = meta.warnings ? [...meta.warnings] : [];
    this.remediation = meta.remediation || (statusCode === 400
      ? "Validation error. Verify isolation_mode ('logical'|'process'), execution_mode ('sandbox'), engine, and request payload."
      : statusCode === 401
        ? "Invalid or missing API key. Check MNEMON_API_KEY or NEPHIS_API_KEY."
        : statusCode === 402
          ? "Credits exhausted or tier upgrade required (isolation_mode='process' requires a paid tier; use 'logical' on free tier or upgrade). Inspect balance via /v1/account/usage."
          : statusCode === 403
            ? "Forbidden. Verify tenant permissions, grant scope, or tier limits (isolation_mode='process' requires a paid tier)."
            : statusCode === 404
              ? "Project, tenant, or branch not found. Verify IDs and endpoint path."
              : statusCode === 409
                ? "Branch or resource already exists. Choose a unique name or delete the existing branch."
                : statusCode === 429
                  ? "Rate limit exceeded. Wait for Retry-After."
                  : statusCode === 501
                    ? "Feature disabled (501 FEATURE_DISABLED, 0 CR charged): non-Postgres engine or capability is disabled on this deployment. Do not retry."
                    : statusCode === 503
                      ? "Service unavailable (503): transient database recovery or capacity exceeded. Honor Retry-After before retrying."
                      : statusCode === 504
                        ? "Gateway timeout (504 GATEWAY_TIMEOUT): upstream database query timed out. Optimize query or retry with an explicit Idempotency-Key."
                        : statusCode === 507
                          ? "Insufficient storage (507 INSUFFICIENT_STORAGE): database storage quota or disk capacity exceeded. Free space or upgrade tier."
                          : statusCode !== undefined && statusCode >= 500
                            ? "Mnemon backend error. Capture requestId and inspect gateway/daemon health."
                            : "Verify request parameters and check Mnemon service status.");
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
}

/**
 * Two ID spaces share this client (historical naming kept for compatibility):
 * - Engine tenant IDs (from createDatabase) work with /v1/tenants/* methods
 *   (query, branchDatabase, freeze, getPooler, listExtensions, ...).
 * - Control-plane project IDs (mn_prj_..., from POST /v1/projects) are required
 *   by methods routing to /v1/projects/* (listTables, getScaling, snapshots,
 *   promoteBranch, ...). Their first parameter is named `tenantId` in those
 *   methods but must be a project ID; passing an engine tenant ID there 404s.
 */
export class MnemonClient {
  private apiUrl: string;
  private apiKey?: string;
  private adminSecret?: string;
  private proxyHost: string;
  private proxyPort: number;
  private timeoutMs: number;
  public defaultRequestId?: string;
  public debugHook?: DebugHook;
  public lastRequestId: string = "";
  public lastWarnings: string[] = [];
  private retryConfig: ResolvedRetryConfig;

  constructor(options: MnemonClientOptions = {}) {
    const envUrl = typeof process !== "undefined" && process.env ? process.env.MNEMON_API_URL : undefined;
    const envKey = typeof process !== "undefined" && process.env
      ? (process.env.MNEMON_API_KEY || process.env.NEPHIS_API_KEY)
      : undefined;

    this.apiUrl = (options.apiUrl || options.baseUrl || envUrl || "https://db.theeducode.com").replace(/\/+$/, "");
    this.apiKey = options.apiKey || envKey;
    this.adminSecret = options.adminSecret;
    this.proxyHost = options.proxyHost || (() => { try { return new URL(this.apiUrl).hostname || "127.0.0.1"; } catch { return "127.0.0.1"; } })();
    this.proxyPort = options.proxyPort || 5432;
    this.timeoutMs = options.timeoutMs || 120000;
    this.defaultRequestId = options.requestId;
    this.debugHook = options.debugHook;
    this.retryConfig = resolveRetryConfig(options.retry);
  }

  private getHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
      headers["X-API-Key"] = this.apiKey;
    }
    if (this.adminSecret && !headers["X-Admin-Secret"]) {
      headers["X-Admin-Secret"] = this.adminSecret;
    }
    return headers;
  }

  private async request<T = any>(
    method: string,
    path: string,
    options: {
      body?: any;
      params?: Record<string, string>;
      headers?: Record<string, string>;
      binaryResponse?: boolean;
    } = {}
  ): Promise<T> {
    // Gated admin guard (see ThanatonClient.request): /v1/admin/* requires
    // an admin secret; without one, fail closed locally with a clear message.
    const pathOnly = path.split("?")[0];
    if (pathOnly.startsWith("/v1/admin/")) {
      const hdrs = this.getHeaders(options.headers);
      if (!hdrs["X-Admin-Secret"] && !hdrs["X-Admin-Key"]) {
        throw new MnemonError(`Capability '${pathOnly}' requires admin credentials (MnemonClient adminSecret option); no operation was performed.`);
      }
    }
    const url = buildSafeUrl(this.apiUrl, path, options.params);

    const headers = this.getHeaders(options.headers);
    const sentReqId =
      getHeaderCI(headers, "X-Request-ID") ||
      this.defaultRequestId ||
      generateRequestId("mnemon");
    headers["X-Request-ID"] = sentReqId;
    this.lastRequestId = sentReqId;
    this.lastWarnings = [];
    if (method.toUpperCase() === "POST" && !headers["Idempotency-Key"] && !headers["idempotency-key"]) {
      headers["Idempotency-Key"] = randomUUID();
    }
    let body: any = undefined;

    if (options.body !== undefined) {
      if (typeof options.body === "string" || options.body instanceof Uint8Array) {
        body = options.body;
      } else {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(options.body);
      }
    }

    const retryCfg = this.retryConfig || resolveRetryConfig();
    const maxAttempts = Math.max(1, retryCfg.maxRetries + 1);
    let lastErr: any;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      const started = Date.now();
      emitDebugEvent(this.debugHook, {
        phase: "request",
        service: "mnemon",
        method: method.toUpperCase(),
        url,
        requestId: sentReqId,
        attempt: attempt + 1,
      });
      try {
        const res = await fetch(url, {
          method,
          headers,
          body,
          signal: controller.signal,
        });
        const durationMs = Date.now() - started;

        if (!res.ok) {
          const errText = await res.text();
          const meta = parseErrorMeta(res.headers, errText, sentReqId, "mnemon");
          this.lastRequestId = meta.requestId;
          this.lastWarnings = meta.warnings;
          emitDebugEvent(this.debugHook, {
            phase: "error",
            service: "mnemon",
            method: method.toUpperCase(),
            url,
            requestId: meta.requestId,
            statusCode: res.status,
            durationMs,
            errorCode: meta.errorCode,
            warnings: meta.warnings,
          });
          // Never retry 501 FEATURE_DISABLED (0 CR) or 507 INSUFFICIENT_STORAGE; retry 503 with Retry-After jitter
          const shouldRetry =
            res.status !== 501 &&
            res.status !== 507 &&
            res.status !== 504;
          const retryDelayMs = shouldRetry
            ? shouldRetryHttpStatus(
                res.status,
                method,
                headers,
                attempt,
                retryCfg,
                res.headers.get("retry-after") ?? meta.retryAfter
              )
            : null;
          if (retryDelayMs !== null) {
            clearTimeout(timeout);
            await retryCfg.sleepFn(retryDelayMs);
            continue;
          }
          const resolvedCode =
            meta.errorCode ||
            (res.status === 501
              ? "FEATURE_DISABLED"
              : res.status === 504
                ? "GATEWAY_TIMEOUT"
                : res.status === 507
                  ? "INSUFFICIENT_STORAGE"
                  : undefined);
          const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
          throw new MnemonError(
            `Mnemon API error ${res.status}${tracePart}: ${errText}`,
            res.status,
            errText,
            { ...meta, errorCode: resolvedCode }
          );
        }

        const respReqId = res.headers.get("x-request-id") || res.headers.get("X-Request-ID") || sentReqId;
        this.lastRequestId = respReqId;

        if (options.binaryResponse) {
          const warnings = extractResponseWarnings(res.headers);
          this.lastWarnings = warnings;
          emitDebugEvent(this.debugHook, {
            phase: "response",
            service: "mnemon",
            method: method.toUpperCase(),
            url,
            requestId: respReqId,
            statusCode: res.status,
            durationMs,
            warnings,
          });
          const ab = await res.arrayBuffer();
          return new Uint8Array(ab) as any;
        }

        const text = await res.text();
        if (!text || text.trim() === "") {
          const warnings = extractResponseWarnings(res.headers);
          this.lastWarnings = warnings;
          emitDebugEvent(this.debugHook, {
            phase: "response",
            service: "mnemon",
            method: method.toUpperCase(),
            url,
            requestId: respReqId,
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
          attachResponseWarnings(parsed, warnings);
          emitDebugEvent(this.debugHook, {
            phase: "response",
            service: "mnemon",
            method: method.toUpperCase(),
            url,
            requestId: respReqId,
            statusCode: res.status,
            durationMs,
            warnings,
          });
          return parsed as T;
        } catch {
          const warnings = extractResponseWarnings(res.headers);
          this.lastWarnings = warnings;
          emitDebugEvent(this.debugHook, {
            phase: "response",
            service: "mnemon",
            method: method.toUpperCase(),
            url,
            requestId: respReqId,
            statusCode: res.status,
            durationMs,
            warnings,
          });
          return text as any;
        }
      } catch (err: any) {
        lastErr = err;
        if (err instanceof MnemonError) {
          throw err;
        }
        if (attempt === 0 && ["GET", "HEAD", "DELETE", "POST"].includes(method.toUpperCase())) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        const durationMs = Date.now() - started;
        const errCode = err?.name === "AbortError" ? "REQUEST_TIMEOUT" : "CONNECTION_ERROR";
        emitDebugEvent(this.debugHook, {
          phase: "error",
          service: "mnemon",
          method: method.toUpperCase(),
          url,
          requestId: sentReqId,
          statusCode: 0,
          durationMs,
          errorCode: errCode,
        });
        throw new MnemonError(
          `Mnemon request failed: ${err?.message || String(err)}`,
          0,
          undefined,
          { requestId: sentReqId, errorCode: errCode, service: "mnemon" }
        );
      } finally {
        clearTimeout(timeout);
      }
    }
    throw lastErr;
  }

  async listDatabases(): Promise<TenantStatus[]> {
    const res: any = await this.request<any>("GET", "/v1/projects");
    if (Array.isArray(res)) return res;
    if (res && Array.isArray(res.projects)) return res.projects;
    return [];
  }

  async createDatabase(
    tenantId: string,
    options: {
      memoryMb?: number;
      memory_mb?: number;
      vcpus?: number;
      engine?: import("./types.js").DatabaseEngine;
      expiresAt?: string;
      expires_at?: string;
      ttlSeconds?: number;
      ttl_seconds?: number;
      metadata?: Record<string, any>;
      idempotencyKey?: string;
    } = {}
  ): Promise<any> {
    const engine = String(options.engine || "postgres").toLowerCase() as import("./types.js").DatabaseEngine;
    const memoryMb = options.memoryMb ?? options.memory_mb ?? 256;
    const expiresAt = options.expiresAt ?? options.expires_at ?? options.metadata?.expires_at;
    const ttlSeconds = options.ttlSeconds ?? options.ttl_seconds;
    const extraMeta: Record<string, any> = options.metadata ? { ...options.metadata } : {};
    if (expiresAt) extraMeta.expires_at = expiresAt;
    const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
    const attachTtl = (p: any) => {
      if (expiresAt) p.expires_at = expiresAt;
      if (ttlSeconds !== undefined) p.ttl_seconds = ttlSeconds;
      if (Object.keys(extraMeta).length > 0) p.metadata = extraMeta;
      return p;
    };
    let res: any;
    if (engine === "sqlite") {
      res = await this.request("POST", "/v1/sqlite/tenants", { body: attachTtl({ tenant_id: tenantId }), headers });
    } else if (engine === "redis") {
      res = await this.request("POST", "/v1/redis/tenants", { body: attachTtl({ tenant_id: tenantId, max_memory_mb: memoryMb }), headers });
    } else if (engine === "mongodb") {
      res = await this.request("POST", "/v1/mongodb/tenants", { body: attachTtl({ tenant_id: tenantId, memory_max_mb: memoryMb }), headers });
    } else if (engine === "qdrant") {
      res = await this.request("POST", "/v1/qdrant/tenants", { body: attachTtl({ tenant_id: tenantId }), headers });
    } else {
      const payload = attachTtl({
        tenant_id: tenantId,
        engine,
        memory_mb: memoryMb,
        vcpus: options.vcpus ?? 2,
        port: 0,
      });
      res = await this.request("POST", "/v1/tenants/provision", { body: payload, headers });
    }
    res.engine = engine;
    if (!res.connection_string && (res.uri || res.dsn)) {
      res.connection_string = res.uri || res.dsn;
    }
    return res;
  }

  /**
   * Create a Mnemon control-plane project via POST /v1/projects.
   * Defaults Postgres reservation to 256 MB and supports expires_at (RFC3339 UTC) / ttl_seconds
   * for automatic capacity reaping by ReapFailedOrExpiredProjects.
   */
  async createProject(options: {
    name: string;
    engine?: import("./types.js").DatabaseEngine;
    memoryMb?: number;
    memory_mb?: number;
    expiresAt?: string;
    expires_at?: string;
    ttlSeconds?: number;
    ttl_seconds?: number;
    metadata?: Record<string, any>;
    idempotencyKey?: string;
  }): Promise<any> {
    const engine = String(options.engine || "postgres").toLowerCase();
    const memoryMb = options.memoryMb ?? options.memory_mb ?? (engine === "postgres" ? 256 : undefined);
    const expiresAt = options.expiresAt ?? options.expires_at ?? options.metadata?.expires_at;
    const ttlSeconds = options.ttlSeconds ?? options.ttl_seconds;
    const payload: Record<string, any> = {
      name: options.name,
      engine,
    };
    if (memoryMb !== undefined) payload.memory_mb = memoryMb;
    if (expiresAt) payload.expires_at = expiresAt;
    if (ttlSeconds !== undefined) payload.ttl_seconds = ttlSeconds;
    const meta: Record<string, any> = options.metadata ? { ...options.metadata } : {};
    if (expiresAt) meta.expires_at = expiresAt;
    if (Object.keys(meta).length > 0) payload.metadata = meta;
    const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
    return this.request("POST", "/v1/projects", { body: payload, headers });
  }

  /**
   * Execute unified SQL (postgres, mysql, sqlite) on a project via POST /v1/projects/{id}/sql
   * (routes through /v1/db/v1/projects/{id}/sql on Nephis Gateway).
   * Accepts both `branch` and `branchId`/`branch_id` aliases.
   */
  async projectSql(
    projectId: string,
    query: string,
    options: { branch?: string; branchId?: string; branch_id?: string; idempotencyKey?: string } = {}
  ): Promise<QueryResult> {
    const branch = options.branch ?? options.branchId ?? options.branch_id;
    const payload: Record<string, any> = { query };
    if (branch) {
      payload.branch = branch;
      payload.branch_id = branch;
    }
    const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
    return this.request<QueryResult>(
      "POST",
      `/v1/projects/${encodeURIComponent(projectId)}/sql`,
      { body: payload, headers }
    );
  }

  async deleteDatabase(tenantId: string): Promise<any> {
    return this.request("DELETE", `/v1/tenants/${encodeURIComponent(tenantId)}`);
  }

  async branchDatabase(
    tenantId: string,
    newBranch: string,
    options: string | { parentBranch?: string; maskPii?: boolean; targetLsn?: string; engine?: import("./types.js").DatabaseEngine; isolationMode?: import("./types.js").IsolationMode; isolation_mode?: import("./types.js").IsolationMode; executionMode?: import("./types.js").ExecutionMode; execution_mode?: import("./types.js").ExecutionMode; databases?: string[]; grants?: import("./types.js").LabGrant[] } = "main"
  ): Promise<any> {
    const parentBranch = typeof options === "string" ? options : (options.parentBranch ?? "main");
    const maskPii = typeof options === "object" ? Boolean(options.maskPii) : false;
    const targetLsn = typeof options === "object" ? options.targetLsn : undefined;
    const rawEngine = (typeof options === "object" ? (options.engine || "postgres") : "postgres").toLowerCase();
    const engine = rawEngine === "postgresql" ? "postgres" : rawEngine === "mariadb" ? "mysql" : rawEngine;
    if (!["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"].includes(engine)) {
      throw new Error(`Unsupported database engine "${rawEngine}"; supported engines are postgres, mysql, mongodb, redis, sqlite, qdrant.`);
    }
    const rawIso = typeof options === "object" ? (options.isolationMode || options.isolation_mode) : undefined;
    const isolationMode = rawIso === ("database" as any) ? "logical" : rawIso;
    const executionMode = typeof options === "object" ? (options.executionMode || options.execution_mode) : undefined;
    if (isolationMode !== undefined && isolationMode !== "logical" && isolationMode !== "process") {
      throw new Error(`invalid isolation_mode; must be "logical" or "process"`);
    }
    if (executionMode !== undefined && executionMode !== "sandbox") {
      throw new Error(`execution_mode must be "sandbox"; got ${JSON.stringify(executionMode)}.`);
    }
    if (typeof options === "object" && options.grants !== undefined &&
        (!Array.isArray(options.grants) || options.grants.some((g) => g !== "fork_read" && g !== "fork_grade"))) {
      throw new Error(`grants must be a subset of ["fork_read", "fork_grade"]; got ${JSON.stringify(options.grants)}.`);
    }

    let path = "/v1/tenants/branch";
    let payload: any;
    if (engine === "mongodb" || engine === "redis" || engine === "sqlite" || engine === "qdrant") {
      path = `/v1/${engine}/tenants/branch`;
      payload = {
        parent_tenant: tenantId,
        new_branch: newBranch,
      };
      if (isolationMode) {
        payload.isolation_mode = isolationMode;
      }
    } else {
      payload = {
        tenant_id: tenantId,
        new_branch: newBranch,
        parent_branch: parentBranch,
        mask_pii: maskPii,
        engine,
      };
      if (isolationMode) {
        payload.isolation_mode = isolationMode;
      }
      if (executionMode) {
        payload.execution_mode = executionMode;
      }
      if (typeof options === "object" && options.databases !== undefined) {
        payload.databases = options.databases;
      }
      if (typeof options === "object" && options.grants !== undefined) {
        payload.grants = options.grants;
      }
      if (targetLsn) {
        payload.target_lsn = targetLsn;
      }
    }
    const res = await this.request("POST", path, { body: payload });
    res.engine = engine;
    if (!res.connection_string && (res.uri || res.dsn)) {
      res.connection_string = res.uri || res.dsn;
    }
    return res;
  }

  /**
   * Create a project branch via POST /v1/projects/{id}/branches on this
   * client's Mnemon host. `isolationMode` is "logical" or "process"
   * (free tier: "logical" only, enforced by the backend); `databases`
   * selectively binds engines for env injection.
   */
  async createProjectBranch(
    projectId: string,
    options: import("./types.js").CreateBranchOptions = {}
  ): Promise<import("./types.js").BranchCreateResult> {
    const rawIso = options.isolationMode ?? (options as any).isolation_mode;
    const isolationMode = rawIso === ("database" as any) ? "logical" : rawIso;
    if (isolationMode !== undefined && isolationMode !== "logical" && isolationMode !== "process") {
      throw new Error(`invalid isolation_mode; must be "logical" or "process"`);
    }
    const executionMode = options.executionMode ?? (options as any).execution_mode;
    if (executionMode !== undefined && executionMode !== "sandbox") {
      throw new Error(`execution_mode must be "sandbox"; got ${JSON.stringify(executionMode)}.`);
    }
    if (options.grants !== undefined &&
        (!Array.isArray(options.grants) || options.grants.some((g) => g !== "fork_read" && g !== "fork_grade"))) {
      throw new Error(`grants must be a subset of ["fork_read", "fork_grade"]; got ${JSON.stringify(options.grants)}.`);
    }
    const payload: Record<string, any> = {};
    const name = options.name ?? options.branch ?? options.branchName ?? options.branch_name;
    if (name !== undefined) payload.name = name;
    const parent = options.parentBranch ?? (options as any).parent_branch;
    if (parent !== undefined) payload.parent_branch = parent;
    if (isolationMode !== undefined) payload.isolation_mode = isolationMode;
    if (executionMode !== undefined) payload.execution_mode = executionMode;
    if (options.databases !== undefined) payload.databases = options.databases;
    if (options.grants !== undefined) payload.grants = options.grants;
    const targetLsn = (options as any).targetLsn ?? (options as any).target_lsn;
    if (targetLsn !== undefined) payload.target_lsn = targetLsn;
    let prefix = "";
    try {
      const parsed = new URL(this.apiUrl);
      const host = parsed.hostname.toLowerCase();
      const isGateway = host === "nephis.theeducode.com" || host === "api.nephis.theeducode.com";
      if (isGateway && !parsed.pathname.replace(/\/+$/, "").endsWith("/v1/db")) {
        prefix = "/v1/db";
      }
    } catch {}
    return this.request<import("./types.js").BranchCreateResult>(
      "POST",
      `${prefix}/v1/projects/${encodeURIComponent(projectId)}/branches`,
      { body: payload }
    );
  }

  async mergeBranch(
    tenantId: string,
    branchId: string,
    parentBranch: string = "main"
  ): Promise<{ status: string; duration_ms: number; fast_forward: boolean; migration_sql?: string }> {
    return this.request("POST", "/v1/tenants/branch/promote", {
      body: { tenant_id: tenantId, branch_id: branchId, parent_branch: parentBranch },
    });
  }

  /**
   * Calculate schema diff and generate migration DDL between a branch and its parent.
   * Warning: endpoint returns 501/not implemented per API_REFERENCE.
   */
  async schemaDiff(
    tenantId: string,
    branchId: string,
    parentBranch: string = "main"
  ): Promise<SchemaDiffResult> {
    return this.request<SchemaDiffResult>("POST", "/v1/tenants/branch/diff", {
      body: {
        tenant_id: tenantId,
        branch_id: branchId,
        parent_branch: parentBranch,
      },
    });
  }

  /**
   * Reset a branch back to its parent branch state.
   * Warning: destructive — unmerged modifications are discarded. Billable: credit-metered per request. Reset latency: Not measured; no fixed figure published.
   */
  async resetBranch(
    tenantId: string,
    branchId: string
  ): Promise<{ status: string; duration_ms: number }> {
    return this.request("POST", "/v1/tenants/branch/reset", {
      body: { tenant_id: tenantId, branch_id: branchId },
    });
  }

  /**
   * @deprecated PITR / time-travel branch creation is dropped (returns HTTP 410 Gone / PITR_DROPPED).
   * Use `createSnapshot`, `restoreSnapshot`, `createBranch`, or `walFlush` instead.
   */
  async timeTravel(
    tenantId: string,
    newBranch: string,
    targetTime: string,
    parentBranch: string = "main"
  ): Promise<TimeTravelResult> {
    const payload = {
      tenant_id: tenantId,
      new_branch: newBranch,
      target_time: targetTime,
      parent_branch: parentBranch,
    };
    const res = await this.request<TimeTravelResult>(
      "POST",
      `/v1/projects/${encodeURIComponent(tenantId)}/branches/time-travel`,
      { body: payload }
    );
    res.database_url = this.getConnectionString(newBranch);
    return res;
  }

  async search(
    tenantId: string,
    table: string,
    query: string,
    columns?: string[]
  ): Promise<SearchResult> {
    const payload = {
      tenant_id: tenantId,
      table,
      query,
      columns: columns || [],
    };
    return this.request<SearchResult>("POST", "/v1/tenants/search", { body: payload });
  }

  private _encodeStorageKey(key: string): string {
    const segments = String(key).split("/").filter((s) => s.length > 0);
    if (segments.length === 0 || segments.some((s) => s === "." || s === "..")) {
      throw new MnemonError(`Invalid storage key '${key}': path traversal segments are not allowed.`, 400);
    }
    return segments.map((s) => encodeURIComponent(s)).join("/");
  }

  async storagePut(
    tenantId: string,
    branch: string,
    key: string,
    data: Uint8Array | string,
    contentType: string = "application/octet-stream"
  ): Promise<any> {
    const safeKey = this._encodeStorageKey(key);
    return this.request("PUT", `/storage/v1/${encodeURIComponent(tenantId)}/${encodeURIComponent(branch)}/object/${safeKey}`, {
      body: data,
      headers: { "Content-Type": contentType },
    });
  }

  async storageGet(tenantId: string, branch: string, key: string): Promise<Uint8Array> {
    const safeKey = this._encodeStorageKey(key);
    return this.request<Uint8Array>("GET", `/storage/v1/${encodeURIComponent(tenantId)}/${encodeURIComponent(branch)}/object/${safeKey}`, {
      binaryResponse: true,
    });
  }

  async storageDelete(tenantId: string, branch: string, key: string): Promise<boolean> {
    const safeKey = this._encodeStorageKey(key);
    try {
      await this.request("DELETE", `/storage/v1/${encodeURIComponent(tenantId)}/${encodeURIComponent(branch)}/object/${safeKey}`);
      return true;
    } catch (err: any) {
      if (err instanceof MnemonError && err.statusCode === 404) {
        return false;
      }
      throw err;
    }
  }

  async restQuery(
    tenantId: string,
    table: string,
    params?: Record<string, string>
  ): Promise<any[]> {
    return this.request<any[]>("GET", `/rest/v1/${encodeURIComponent(tenantId)}/${encodeURIComponent(table)}`, { params });
  }

  async restInsert(tenantId: string, table: string, payload: any): Promise<any> {
    return this.request("POST", `/rest/v1/${encodeURIComponent(tenantId)}/${encodeURIComponent(table)}`, { body: payload });
  }

  async query(
    tenantId: string,
    sql: string,
    options: { asOfLsn?: string; branch?: string; branchId?: string; branch_id?: string; idempotencyKey?: string } = {}
  ): Promise<QueryResult> {
    const payload: any = {
      tenant_id: tenantId,
      query: sql,
    };
    const branch = options.branch ?? options.branchId ?? options.branch_id;
    if (branch) {
      payload.branch = branch;
      payload.branch_id = branch;
    }
    if (options.asOfLsn) {
      payload.as_of_lsn = options.asOfLsn;
    }
    const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
    return this.request<QueryResult>("POST", "/v1/tenants/sql", { body: payload, headers });
  }

  async freeze(tenantId: string): Promise<boolean> {
    await this.request("POST", "/v1/tenants/freeze", { params: { tenant: tenantId } });
    return true;
  }

  async getMetricsCatalog(): Promise<any> {
    return this.request("GET", "/v1/metrics/catalog");
  }

  async getMetricsBranches(tenantId?: string): Promise<any> {
    return this.request("GET", "/v1/metrics/branches", tenantId ? { params: { tenant_id: tenantId } } : {});
  }

  async getMetricsSnapshots(tenantId?: string): Promise<any> {
    return this.request("GET", "/v1/metrics/snapshots", tenantId ? { params: { tenant_id: tenantId } } : {});
  }

  async getProjectMetrics(projectId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(projectId)}/metrics/overview`);
  }

  async resume(tenantId: string): Promise<number> {
    const res = await this.request<{ duration_ms: number }>("POST", "/v1/tenants/unfreeze", {
      params: { tenant: tenantId },
    });
    return res.duration_ms || 0.0;
  }

  getConnectionString(
    tenantId: string,
    user: string = "postgres",
    password: string = "",
    engine: import("./types.js").DatabaseEngine = "postgres"
  ): string {
    const auth = password ? `${user}:${password}` : user;
    const eng = (engine || "postgres").toLowerCase();
    switch (eng) {
      case "mysql":
      case "mariadb":
        return `mysql://${auth}@${this.proxyHost}:17001/${tenantId}`;
      case "mongodb":
        return `mongodb://${this.proxyHost}:27101/${tenantId}`;
      case "redis":
        return `redis://${this.proxyHost}:18001`;
      case "sqlite":
        return `/var/lib/mnemon/sqlite/${tenantId}/database.db`;
      case "qdrant":
        return `http://${this.proxyHost}:21001`;
      case "postgres":
      default:
        return `postgresql://${auth}@${this.proxyHost}:${this.proxyPort}/${tenantId}?sslmode=require`;
    }
  }

  async promoteBranch(tenantId: string, branch: string): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/branches/${encodeURIComponent(branch)}/promote`);
  }

  async getPooler(tenantId: string): Promise<any> {
    try {
      return await this.request("GET", "/v1/tenants/pooler", { params: { tenant_id: tenantId } });
    } catch {
      return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/pooler`);
    }
  }

  /**
   * Tune PgBouncer connection pooler parameters.
   * Warning: POST pooler update returns 501 (operator reload); use getPooler() to inspect status.
   */
  async configurePooler(
    tenantId: string,
    options: { poolMode?: string; defaultPoolSize?: number; maxClientConns?: number } = {}
  ): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/pooler`, { body: options });
  }

  async listTables(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/tables`);
  }

  async listExtensions(tenantId: string): Promise<any> {
    try {
      return await this.request("GET", "/v1/tenants/extensions", { params: { tenant: tenantId } });
    } catch {
      return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/extensions`);
    }
  }

  async toggleExtension(tenantId: string, extension: string, enable: boolean = true): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/extensions`, {
      body: { name: extension, enabled: enable, extension, action: enable ? "enable" : "disable" },
    });
  }

  async getSlowQueries(tenantId: string): Promise<any> {
    try {
      return await this.request("GET", "/v1/tenants/queries/slow", { params: { tenant_id: tenantId } });
    } catch {
      return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/queries/slow`);
    }
  }

  async getQueryAdvisor(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/queries/advisor`);
  }

  async getScaling(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/scaling`);
  }

  async configureScaling(
    tenantId: string,
    options: { minAcu?: number; maxAcu?: number; autoFreezeSec?: number; min_acu?: number; max_acu?: number; idle_timeout_sec?: number; idle_suspend_seconds?: number } = {}
  ): Promise<any> {
    const body = {
      min_acu: options.min_acu ?? options.minAcu,
      max_acu: options.max_acu ?? options.maxAcu,
      idle_suspend_seconds: options.idle_suspend_seconds ?? options.idle_timeout_sec ?? options.autoFreezeSec,
    };
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/scaling`, { body });
  }

  async createSnapshot(tenantId: string, options: { name?: string; branchId?: string } = {}): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/snapshots`, {
      body: { name: options.name || `snap_${tenantId}`, branch_id: options.branchId || "main" },
    });
  }

  async listSnapshots(tenantId: string): Promise<any[]> {
    const res = await this.request<{ snapshots: any[] }>("GET", `/v1/projects/${encodeURIComponent(tenantId)}/snapshots`);
    return res.snapshots || [];
  }

  async restoreSnapshot(
    tenantId: string,
    snapshotId: string,
    options: { targetBranch?: string; target_branch?: string; engine?: string } = {},
  ): Promise<any> {
    if (!tenantId || !String(tenantId).trim()) {
      throw new Error("tenantId is required");
    }
    if (!snapshotId || !String(snapshotId).trim()) {
      throw new Error("snapshotId is required");
    }
    const payload: Record<string, any> = {};
    const targetBranch = options.target_branch ?? options.targetBranch;
    if (targetBranch) payload.target_branch = String(targetBranch).trim();
    if (options.engine) {
      const eng = String(options.engine).trim().toLowerCase();
      if (!["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"].includes(eng)) {
        throw new Error(`Unsupported engine '${eng}'; expected one of postgres, mysql, sqlite, redis, mongodb, qdrant`);
      }
      payload.engine = eng;
    }
    return this.request(
      "POST",
      `/v1/projects/${encodeURIComponent(String(tenantId).trim())}/snapshots/${encodeURIComponent(String(snapshotId).trim())}/restore`,
      { body: payload },
    );
  }

  async getPitrTimelines(_tenantId: string): Promise<import("./types.js").PitrTimelinesResponse> {
    throw new NotImplementedError(
      "Point-in-time recovery (PITR) / WAL rewind is dropped and not supported; use Mnemon CoW branches or snapshots instead.",
      { errorCode: "DROPPED_SURFACE", service: "mnemon" },
    );
  }

  async restorePitr(_tenantId: string, _options: { targetBranch: string; targetLsn?: number }): Promise<any> {
    throw new NotImplementedError(
      "Point-in-time recovery (PITR) / WAL rewind is dropped and not supported; use Mnemon CoW branches or snapshots instead.",
      { errorCode: "DROPPED_SURFACE", service: "mnemon" },
    );
  }

  async getBranchLineage(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/branches/lineage`);
  }

  async reconcileSchema(tenantId: string, branch: string, sqlOrTarget: string = "main"): Promise<any> {
    try {
      return await this.request("POST", "/v1/tenants/branch/analyze-migration", {
        body: { tenant_id: tenantId, branch, sql: sqlOrTarget },
      });
    } catch {
      return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/branches/${encodeURIComponent(branch)}/reconcile`, {
        body: { target_branch: sqlOrTarget },
      });
    }
  }

  async cloneVectorIndex(
    tenantId: string,
    branch: string,
    _indexName: string,
    _dimensions: number = 1536
  ): Promise<any> {
    return this.request("POST", "/v1/qdrant/tenants/branch", {
      body: { parent_tenant: tenantId, new_branch: branch },
    });
  }

  async autoFreezePolicy(
    _tenantId?: string,
    options: { enabled?: boolean; idleSec?: number } = {}
  ): Promise<any> {
    throw new Error("autoFreezePolicy is not supported: no autofreeze stats/policy route exists on the Mnemon control plane or gateway.");
  }

  async startImport(tenantId: string, sourceUrl: string): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/import`, {
      body: { source_url: sourceUrl },
    });
  }

  async getImportStatus(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/import/status`);
  }

  async cutoverImport(tenantId: string): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/import/cutover`);
  }

  async configureVectorQuantization(
    tenantId: string,
    options: { table: string; column: string; dimensions?: number; quantizationType?: string; diskSpill?: boolean }
  ): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/vector/quantize`, {
      body: {
        table: options.table,
        column: options.column,
        dimensions: options.dimensions || 1536,
        quantization_type: options.quantizationType || "PQ",
        disk_spill: options.diskSpill !== false,
      },
    });
  }

  async getVectorStats(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/vector/stats`);
  }

  async getCdcStats(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/cdc/stats`);
  }

  async publishCdcEvent(
    tenantId: string,
    options: { table: string; action: string; data?: any; record?: any }
  ): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/cdc/publish`, {
      body: { table: options.table, action: options.action, record: options.record ?? options.data },
    });
  }

  async killQuery(options: import("./types.js").KillQueryOptions = {}): Promise<any> {
    const payload: Record<string, any> = {};
    if (options.pid !== undefined && options.pid !== null) payload.pid = Number(options.pid);
    const opId = options.op_id ?? options.opId;
    if (opId !== undefined && opId !== null && String(opId).trim() !== "") payload.op_id = String(opId).trim();
    const clientId = options.client_id ?? options.clientId;
    if (clientId !== undefined && clientId !== null && String(clientId).trim() !== "") payload.client_id = String(clientId).trim();
    if (options.branch && String(options.branch).trim() !== "") payload.branch = String(options.branch).trim();
    const projectId = options.project_id ?? options.projectId;
    if (projectId && String(projectId).trim() !== "") payload.project_id = String(projectId).trim();
    if (options.engine) {
      const eng = String(options.engine).trim().toLowerCase();
      if (!["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"].includes(eng)) {
        throw new Error(`Unsupported engine '${eng}'`);
      }
      payload.engine = eng;
    }
    const queryId = options.query_id ?? options.queryId;
    if (queryId && String(queryId).trim() !== "") payload.query_id = String(queryId).trim();
    const durationSec = options.duration_sec ?? options.durationSec;
    if (durationSec !== undefined && durationSec !== null) payload.duration_sec = Number(durationSec);
    if (
      payload.pid === undefined &&
      payload.op_id === undefined &&
      payload.client_id === undefined &&
      payload.query_id === undefined &&
      payload.duration_sec === undefined
    ) {
      throw new Error("Specify at least one target: pid (Postgres/MySQL), op_id (MongoDB), client_id (Redis), query_id, or duration_sec");
    }
    return this.request("POST", "/v1/admin/queries/kill", { body: payload });
  }

  async reapBranches(options: { maxAgeHours?: number; dryRun?: boolean } = {}): Promise<any> {
    return this.request("POST", "/v1/admin/branches/reap", {
      body: { max_age_hours: options.maxAgeHours || 24, dry_run: !!options.dryRun },
    });
  }

  /**
   * Set the active tenant context in PostgreSQL session (`SET LOCAL app.current_tenant = ...`)
   * for zero-leak Row-Level Security (RLS) enforcement.
   */
  async setTenantContext(tenantId: string): Promise<QueryResult> {
    const escaped = tenantId.replace(/'/g, "''");
    return this.query(tenantId, `SET LOCAL app.current_tenant = '${escaped}';`);
  }

  /**
   * Enforce PostgreSQL Row-Level Security (RLS) on a table with a tenant isolation policy.
   */
  async createRLSPolicy(
    tenantId: string,
    options: {
      table: string;
      policyName?: string;
      expression?: string;
      forAction?: "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "ALL";
    }
  ): Promise<{ success: boolean; tenant_id: string; table: string; policy_name: string; sql_executed: string; duration_ms: number }> {
    const table = options.table;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
      throw new Error("Invalid SQL table identifier for RLS policy");
    }
    const policyName = options.policyName || `tenant_isolation_${table}`;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(policyName)) {
      throw new Error("Invalid SQL policy name identifier");
    }
    const action = options.forAction || "ALL";
    if (!["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"].includes(action)) {
      throw new Error(`Invalid RLS action: ${action}`);
    }
    const expr = options.expression || `tenant_id = current_setting('app.current_tenant', true)`;

    const sql = `
      ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS "${policyName}" ON "${table}";
      CREATE POLICY "${policyName}" ON "${table}" FOR ${action} USING (${expr}) WITH CHECK (${expr});
    `;

    const start = Date.now();
    await this.query(tenantId, sql);
    return {
      success: true,
      tenant_id: tenantId,
      table,
      policy_name: policyName,
      sql_executed: sql.trim(),
      duration_ms: Date.now() - start,
    };
  }

  /**
   * Execute an atomic Redis command (GET, SET, INCR, HSET, EXPIRE) via Unix socket or TCP bridge.
   * Latency: Not measured (measured per request on your workload); no fixed figure published.
   */
  async redisCommand(
    tenantId: string,
    command: string,
    ...args: (string | number)[]
  ): Promise<import("./types.js").RedisCommandResult> {
    const payload = {
      tenant_id: tenantId,
      command: [command.toUpperCase(), ...args.map(String)],
    };
    return this.request<import("./types.js").RedisCommandResult>("POST", "/v1/redis/tenants/query", { body: payload });
  }

  /**
   * Query or mutate a MongoDB collection (find, findOne, insertOne, aggregate, count)
   * with zero-copy WiredTiger B-Tree storage isolation.
   */
  async mongoQuery(
    tenantId: string,
    options: import("./types.js").MongoQueryOptions
  ): Promise<import("./types.js").MongoQueryResult> {
    const collection = options.collection;
    if (!/^[A-Za-z0-9_]+$/.test(collection)) {
      throw new Error("Invalid MongoDB collection name");
    }
    const action = options.action || "find";
    const filter = options.filter || {};
    let query: string;
    if (action === "insertOne") query = `db.${collection}.insertOne(${JSON.stringify(options.document || {})})`;
    else if (action === "insertMany") query = `db.${collection}.insertMany(${JSON.stringify(options.documents || [])})`;
    else if (action === "aggregate") query = `db.${collection}.aggregate(${JSON.stringify(options.pipeline || [])}).toArray()`;
    else if (action === "findOne") query = `db.${collection}.findOne(${JSON.stringify(filter)})`;
    else if (action === "count") query = `db.${collection}.countDocuments(${JSON.stringify(filter)})`;
    else query = `db.${collection}.find(${JSON.stringify(filter)}).toArray()`;
    return this.request<import("./types.js").MongoQueryResult>("POST", "/v1/mongodb/tenants/query", {
      body: { tenant_id: tenantId, query },
    });
  }

  /**
   * Execute SIMD-accelerated HNSW vector similarity search on Qdrant with optional scalar/binary quantization.
   * Vector search latency: Not measured (measured per request on your workload); no fixed figure published.
   */
  async vectorSearch(
    tenantId: string,
    options: import("./types.js").VectorSearchOptions
  ): Promise<import("./types.js").VectorSearchResult> {
    try {
      await this.request("POST", "/v1/qdrant/tenants", { body: { tenant_id: tenantId, max_memory_mb: 64 } });
    } catch { /* already provisioned */ }
    return this.request<import("./types.js").VectorSearchResult>("POST", "/v1/qdrant/tenants/proxy", {
      body: {
        tenant_id: tenantId,
        method: "POST",
        path: `/collections/${encodeURIComponent(options.collection)}/points/search`,
        body: {
          vector: options.vector,
          limit: options.limit || 10,
          filter: options.filter,
          with_payload: options.withPayload !== false,
        },
      },
    });
  }

  /**
   * Upsert vector embeddings and associated payload metadata into a Qdrant vector collection.
   */
  async vectorUpsert(
    tenantId: string,
    options: import("./types.js").VectorUpsertOptions
  ): Promise<import("./types.js").VectorUpsertResult> {
    try {
      await this.request("POST", "/v1/qdrant/tenants", { body: { tenant_id: tenantId, max_memory_mb: 64 } });
    } catch { /* already provisioned */ }
    return this.request<import("./types.js").VectorUpsertResult>("POST", "/v1/qdrant/tenants/proxy", {
      body: {
        tenant_id: tenantId,
        method: "PUT",
        path: `/collections/${encodeURIComponent(options.collection)}/points?wait=true`,
        body: { points: options.points },
      },
    });
  }

  /**
   * Execute an embedded SQLite query on an isolated single-file zero-daemon database branch.
   * Branches in via raw FICLONE with 0 MB idle RAM footprint.
   */
  async sqliteQuery(tenantId: string, sql: string): Promise<QueryResult> {
    try {
      return await this.request<QueryResult>("POST", "/v1/sqlite/tenants/query", {
        body: { tenant_id: tenantId, query: sql },
      });
    } catch (err: any) {
      if (!(err instanceof MnemonError) || (err.statusCode !== 404 && !err.message.toLowerCase().includes("not found"))) {
        throw err;
      }
      try {
        await this.request("POST", "/v1/sqlite/tenants", { body: { tenant_id: tenantId } });
      } catch (provErr: any) {
        if (!(provErr instanceof MnemonError) || provErr.statusCode !== 409) {
          throw provErr;
        }
      }
      return this.request<QueryResult>("POST", "/v1/sqlite/tenants/query", {
        body: { tenant_id: tenantId, query: sql },
      });
    }
  }

  /**
   * Rewind a database branch to a historical WAL Log Sequence Number (LSN) via Lethe engine.
   */
  /**
   * @deprecated WAL rewind is deprecated and dropped; use snapshots, CoW branches, or `walFlush` instead.
   */
  async walRewind(_tenantId: string, _targetLsn: string): Promise<any> {
    throw new NotImplementedError(
      "Point-in-time recovery (PITR) / WAL rewind is deprecated and dropped; use Mnemon snapshots, CoW branches, or wal_flush instead.",
      { errorCode: "DROPPED_SURFACE", service: "mnemon" },
    );
  }

  /**
   * Trigger a durable WAL flush (POST /v1/internal/wal/flush).
   */
  async walFlush(
    projectId: string,
    options: { branch?: string; adminSecret?: string } = {}
  ): Promise<Record<string, any>> {
    const headers: Record<string, string> = {};
    if (options.adminSecret) {
      headers["X-Admin-Secret"] = options.adminSecret;
    }
    return this.request<Record<string, any>>("POST", "/v1/internal/wal/flush", {
      body: {
        project_id: projectId,
        branch: options.branch || "main",
      },
      headers,
    });
  }

  /**
   * Execute raw SQL on PostgreSQL (alias for query).
   */
  async executeSql(tenantId: string, sql: string, options: { asOfLsn?: string } = {}): Promise<QueryResult> {
    return this.query(tenantId, sql, options);
  }

  /**
   * Execute a SQL query on a Mnemon MySQL project.
   */
  async mysqlQuery(projectId: string, query: string, branch?: string): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(projectId)}/mysql/query`, {
      body: { query, ...(branch ? { branch } : {}) },
    });
  }

  /**
   * List tables and columns in a Mnemon MySQL project.
   */
  async mysqlTables(projectId: string, branch?: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(projectId)}/mysql/tables`, {
      params: branch ? { branch } : undefined,
    });
  }

  /**
   * Execute a SQL query on a Mnemon SQLite project.
   */
  async projectSqliteQuery(projectId: string, query: string, branch?: string): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(projectId)}/sqlite/query`, {
      body: { query, ...(branch ? { branch } : {}) },
    });
  }

  /**
   * List tables and columns in a Mnemon SQLite project.
   */
  async sqliteTables(projectId: string, branch?: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(projectId)}/sqlite/tables`, {
      params: branch ? { branch } : undefined,
    });
  }

  /**
   * Execute a query on a Mnemon MongoDB project.
   */
  async mongodbQuery(projectId: string, query: string, branch?: string): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(projectId)}/mongodb/query`, {
      body: { query, ...(branch ? { branch } : {}) },
    });
  }

  /**
   * List collections in a Mnemon MongoDB project.
   */
  async mongodbCollections(projectId: string, branch?: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(projectId)}/mongodb/collections`, {
      params: branch ? { branch } : undefined,
    });
  }

  /**
   * Execute a Redis command on a Mnemon Redis project.
   */
  async projectRedisCommand(projectId: string, command: string | string[], branch?: string): Promise<any> {
    const body = typeof command === "string"
      ? { query: command, ...(branch ? { branch } : {}) }
      : { command, ...(branch ? { branch } : {}) };
    return this.request("POST", `/v1/projects/${encodeURIComponent(projectId)}/redis/command`, { body });
  }

  /**
   * Execute a Qdrant query/REST operation on a Mnemon Qdrant project.
   */
  async qdrantQuery(
    projectId: string,
    payload: { query?: string; method?: string; path?: string; body?: unknown; branch?: string }
  ): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(projectId)}/qdrant/query`, {
      body: payload,
    });
  }

  /**
   * List collections in a Mnemon Qdrant project.
   */
  async qdrantCollections(projectId: string, branch?: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(projectId)}/qdrant/collections`, {
      params: branch ? { branch } : undefined,
    });
  }

  /**
   * Inspect live WarmSchemaPool counters for a Mnemon project (GET /v1/projects/{id}/warm-pool).
   */
  async getWarmPool(
    projectId: string,
    options: { parentBranch?: string } = {}
  ): Promise<import("./types.js").WarmPoolStatusResponse> {
    if (!projectId || !String(projectId).trim()) {
      throw new MnemonError("getWarmPool requires a non-empty projectId");
    }
    return this.request<import("./types.js").WarmPoolStatusResponse>(
      "GET",
      `/v1/projects/${encodeURIComponent(projectId)}/warm-pool`,
      {
        params: options.parentBranch ? { parent_branch: options.parentBranch } : undefined,
      }
    );
  }

  /**
   * Compute a bounded read-only row diff between parent and target branch
   * (POST /v1/projects/{id}/branches/{branch}/row-diff).
   */
  async getBranchRowDiff(
    projectId: string,
    branch: string,
    req: import("./types.js").BranchRowDiffRequest = {}
  ): Promise<import("./types.js").RowDiffResponse> {
    if (!projectId || !String(projectId).trim()) {
      throw new MnemonError("getBranchRowDiff requires a non-empty projectId");
    }
    if (!branch || !String(branch).trim()) {
      throw new MnemonError("getBranchRowDiff requires a non-empty branch");
    }
    return this.request<import("./types.js").RowDiffResponse>(
      "POST",
      `/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branch)}/row-diff`,
      { body: req || {} }
    );
  }
}

