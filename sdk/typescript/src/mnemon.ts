/**
 * Mnemon-DB TypeScript SDK - High-Throughput Serverless PostgreSQL Client
 *
 * Provides native bindings for:
 *  - Zero-Copy XFS Reflink Branching
 *  - Schema Diff (501/not implemented per API_REFERENCE) & Branch Reset
 *  - Continuous Point-in-Time Recovery (PITR) via Lethe WAL Replay
 *  - ParadeDB BM25 & PostgreSQL tsvector Full-Text Search
 *  - Managed PostgREST RESTful Data API Engine (/rest/v1/...)
 *  - Branching S3-Compatible Copy-on-Write Object Storage (/storage/v1/...)
 *  - Scale-to-Zero (wakeup latency: Not measured; no fixed figure published)
 */

declare const process: any;

export interface MnemonClientOptions {
  apiUrl?: string;
  apiKey?: string;
  adminSecret?: string;
  proxyHost?: string;
  proxyPort?: number;
  timeoutMs?: number;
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
  public remediation: string;

  constructor(
    message: string,
    public statusCode?: number,
    public responseBody?: string,
    meta: { requestId?: string; retryAfter?: number; errorCode?: string; remediation?: string } = {}
  ) {
    super(message);
    this.name = "MnemonError";
    this.requestId = meta.requestId || "";
    this.retryAfter = meta.retryAfter;
    this.errorCode = meta.errorCode;
    this.remediation = meta.remediation || (statusCode === 401 || statusCode === 403
      ? "Check MNEMON_API_KEY or NEPHIS_API_KEY."
      : statusCode === 402
        ? "Credits exhausted. Inspect balance via /v1/account/usage."
        : statusCode === 429
          ? "Rate limit exceeded. Wait for Retry-After."
          : "Verify request parameters and check Mnemon service status.");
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

  constructor(options: MnemonClientOptions = {}) {
    const envUrl = typeof process !== "undefined" && process.env ? process.env.MNEMON_API_URL : undefined;
    const envKey = typeof process !== "undefined" && process.env
      ? (process.env.MNEMON_API_KEY || process.env.NEPHIS_API_KEY)
      : undefined;

    this.apiUrl = (options.apiUrl || envUrl || "https://db.theeducode.com").replace(/\/+$/, "");
    this.apiKey = options.apiKey || envKey;
    this.adminSecret = options.adminSecret;
    this.proxyHost = options.proxyHost || (() => { try { return new URL(this.apiUrl).hostname || "127.0.0.1"; } catch { return "127.0.0.1"; } })();
    this.proxyPort = options.proxyPort || 5432;
    this.timeoutMs = options.timeoutMs || 120000;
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
    let url = `${this.apiUrl}${path}`;
    if (options.params) {
      const sp = new URLSearchParams(options.params);
      url += `?${sp.toString()}`;
    }

    const headers = this.getHeaders(options.headers);
    if (method.toUpperCase() === "POST" && !headers["Idempotency-Key"] && !headers["idempotency-key"]) {
      headers["Idempotency-Key"] = crypto.randomUUID();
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

    let lastErr: any;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(url, {
          method,
          headers,
          body,
          signal: controller.signal,
        });

        if (!res.ok) {
          const errText = await res.text();
          const reqId = res.headers.get("x-request-id") || res.headers.get("X-Request-ID") || "";
          const retryAfterRaw = res.headers.get("retry-after") || res.headers.get("Retry-After");
          const retryAfter = retryAfterRaw ? Number(retryAfterRaw) : undefined;
          let errorCode: string | undefined;
          try {
            const parsedErr = JSON.parse(errText);
            errorCode = parsedErr?.error_code || parsedErr?.code;
          } catch {}
          const tracePart = reqId ? `, request_id=${reqId}` : "";
          throw new MnemonError(
            `Mnemon API error ${res.status}${tracePart}: ${errText}`,
            res.status,
            errText,
            { requestId: reqId, retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined, errorCode }
          );
        }

        if (options.binaryResponse) {
          const ab = await res.arrayBuffer();
          return new Uint8Array(ab) as any;
        }

        const text = await res.text();
        if (!text || text.trim() === "") {
          return {} as T;
        }
        try {
          return JSON.parse(text) as T;
        } catch {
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
        throw err;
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
    options: { memoryMb?: number; vcpus?: number; engine?: import("./types.js").DatabaseEngine } = {}
  ): Promise<any> {
    const engine = String(options.engine || "postgres").toLowerCase() as import("./types.js").DatabaseEngine;
    const memoryMb = options.memoryMb ?? 512;
    let res: any;
    if (engine === "sqlite") {
      res = await this.request("POST", "/v1/sqlite/tenants", { body: { tenant_id: tenantId } });
    } else if (engine === "redis") {
      res = await this.request("POST", "/v1/redis/tenants", { body: { tenant_id: tenantId, max_memory_mb: memoryMb } });
    } else if (engine === "mongodb") {
      res = await this.request("POST", "/v1/mongodb/tenants", { body: { tenant_id: tenantId, memory_max_mb: memoryMb } });
    } else if (engine === "qdrant") {
      res = await this.request("POST", "/v1/qdrant/tenants", { body: { tenant_id: tenantId } });
    } else {
      const payload = {
        tenant_id: tenantId,
        engine,
        memory_mb: memoryMb,
        vcpus: options.vcpus ?? 2,
        port: 0,
      };
      res = await this.request("POST", "/v1/tenants/provision", { body: payload });
    }
    res.engine = engine;
    if (!res.connection_string && (res.uri || res.dsn)) {
      res.connection_string = res.uri || res.dsn;
    }
    return res;
  }

  async deleteDatabase(tenantId: string): Promise<any> {
    return this.request("DELETE", `/v1/tenants/${encodeURIComponent(tenantId)}`);
  }

  async branchDatabase(
    tenantId: string,
    newBranch: string,
    options: string | { parentBranch?: string; maskPii?: boolean; targetLsn?: string; engine?: import("./types.js").DatabaseEngine } = "main"
  ): Promise<any> {
    const parentBranch = typeof options === "string" ? options : (options.parentBranch ?? "main");
    const maskPii = typeof options === "object" ? Boolean(options.maskPii) : false;
    const targetLsn = typeof options === "object" ? options.targetLsn : undefined;
    const engine = typeof options === "object" ? (options.engine || "postgres") : "postgres";

    const payload: any = {
      tenant_id: tenantId,
      new_branch: newBranch,
      parent_branch: parentBranch,
      mask_pii: maskPii,
      engine,
    };
    if (targetLsn) {
      payload.target_lsn = targetLsn;
    }
    const res = await this.request("POST", "/v1/tenants/branch", { body: payload });
    res.engine = engine;
    if (!res.connection_string && (res.uri || res.dsn)) {
      res.connection_string = res.uri || res.dsn;
    }
    return res;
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
   * Spawn a new branch from a historical timestamp via Lethe WAL replay (point-in-time recovery).
   * Warning: time-travel branch-creation endpoint returns 501/not implemented per API_REFERENCE.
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
    const res = await this.request<TimeTravelResult>("POST", "/v1/tenants/branch/time-travel", {
      body: payload,
    });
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

  async storagePut(
    tenantId: string,
    branch: string,
    key: string,
    data: Uint8Array | string,
    contentType: string = "application/octet-stream"
  ): Promise<any> {
    return this.request("PUT", `/storage/v1/${tenantId}/${branch}/object/${key}`, {
      body: data,
      headers: { "Content-Type": contentType },
    });
  }

  async storageGet(tenantId: string, branch: string, key: string): Promise<Uint8Array> {
    return this.request<Uint8Array>("GET", `/storage/v1/${tenantId}/${branch}/object/${key}`, {
      binaryResponse: true,
    });
  }

  async storageDelete(tenantId: string, branch: string, key: string): Promise<boolean> {
    try {
      await this.request("DELETE", `/storage/v1/${tenantId}/${branch}/object/${key}`);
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
    return this.request<any[]>("GET", `/rest/v1/${tenantId}/${table}`, { params });
  }

  async restInsert(tenantId: string, table: string, payload: any): Promise<any> {
    return this.request("POST", `/rest/v1/${tenantId}/${table}`, { body: payload });
  }

  async query(
    tenantId: string,
    sql: string,
    options: { asOfLsn?: string } = {}
  ): Promise<QueryResult> {
    const payload: any = {
      tenant_id: tenantId,
      query: sql,
    };
    if (options.asOfLsn) {
      payload.as_of_lsn = options.asOfLsn;
    }
    return this.request<QueryResult>("POST", "/v1/tenants/sql", { body: payload });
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

  async getPitrTimelines(tenantId: string): Promise<any> {
    return this.request("GET", `/v1/projects/${encodeURIComponent(tenantId)}/pitr/timelines`);
  }

  async restorePitr(tenantId: string, options: { targetBranch: string; targetLsn?: number }): Promise<any> {
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/pitr/restore`, {
      body: { target_branch: options.targetBranch, target_lsn: options.targetLsn },
    });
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

  async killQuery(options: { pid?: number; queryId?: string; durationSec?: number } = {}): Promise<any> {
    return this.request("POST", "/v1/admin/queries/kill", { body: options });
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
  async walRewind(tenantId: string, targetLsn: string): Promise<any> {
    const parsedLsn = Number(targetLsn);
    if (!Number.isFinite(parsedLsn) || parsedLsn < 0) {
      throw new Error(`Invalid targetLsn: ${targetLsn}`);
    }
    return this.request("POST", `/v1/projects/${encodeURIComponent(tenantId)}/pitr/restore`, {
      body: { target_branch: `rewind_${Date.now()}`, target_lsn: parsedLsn },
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
}

