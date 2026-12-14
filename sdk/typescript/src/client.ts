/**
 * Thanaton & Ananke TypeScript SDK - Main Client
 *
 * Core entry point for provisioning, managing, and connecting to
 * Thanaton sandboxes (copy deployment; design-partner preview) and Ananke infrastructure engines.
 */

import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import {
  attachResponseWarnings,
  emitDebugEvent,
  extractResponseWarnings,
  generateRequestId,
  getHeaderCI,
  parseErrorMeta,
  type DebugHook,
} from "./obs.js";
import { Sandbox } from "./sandbox.js";
import { MnemonClient } from "./mnemon.js";
import { EschatonClient } from "./eschaton.js";
import {
  ThanatonAPIError,
  AuthenticationError,
  InsufficientCreditsError,
  ServiceUnavailableError,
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
  SandboxMetadata,
  WebhookDispatchOptions,
  FinOpsScanOptions,
  StoragePipeBenchOptions,
  CandidateSpec,
  SpeculativeRaceResult,
  WALRewindOptions,
  WALRewindResult,
} from "./types.js";

declare const process: any;

const ISOLATION_MODES = ["logical", "process"];
const LAB_GRANTS = ["fork_read", "fork_grade"];
const DATABASE_ENGINES = ["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"];

/** execution_mode is "sandbox" only; fail locally instead of sending an unsupported value. */
function assertExecutionMode(value: unknown): void {
  if (value !== undefined && value !== "sandbox") {
    throw new ThanatonError(`execution_mode must be "sandbox"; got ${JSON.stringify(value)}.`);
  }
}

function assertIsolationMode(value: unknown): void {
  if (value !== undefined && !ISOLATION_MODES.includes(value as string)) {
    throw new ThanatonError(`invalid isolation_mode; must be "logical" or "process"`);
  }
}

function assertLabGrants(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((g) => !LAB_GRANTS.includes(g as string))) {
    throw new ThanatonError(`grants must be a subset of ["fork_read", "fork_grade"]; got ${JSON.stringify(value)}.`);
  }
}

function assertDatabases(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((d) => !DATABASE_ENGINES.includes(String(d).toLowerCase()))) {
    throw new ThanatonError(`databases must be a subset of ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]; got ${JSON.stringify(value)}.`);
  }
}

function buildBranchPayload(options: import("./types.js").CreateBranchOptions = {}): Record<string, any> {
  assertIsolationMode(options.isolationMode ?? (options as any).isolation_mode);
  assertExecutionMode(options.executionMode ?? (options as any).execution_mode);
  assertLabGrants(options.grants);
  assertDatabases(options.databases);
  const payload: Record<string, any> = {};
  const name = options.name ?? options.branch;
  if (name !== undefined) payload.name = name;
  const parent = options.parentBranch ?? (options as any).parent_branch;
  if (parent !== undefined) payload.parent_branch = parent;
  const isolationMode = options.isolationMode ?? (options as any).isolation_mode;
  if (isolationMode !== undefined) payload.isolation_mode = isolationMode;
  const executionMode = options.executionMode ?? (options as any).execution_mode;
  if (executionMode !== undefined) payload.execution_mode = executionMode;
  if (options.databases !== undefined) payload.databases = options.databases;
  if (options.grants !== undefined) payload.grants = options.grants;
  if ((options as any).targetLsn !== undefined) payload.target_lsn = (options as any).targetLsn;
  if ((options as any).target_lsn !== undefined) payload.target_lsn = (options as any).target_lsn;
  return payload;
}

/**
 * Manages the allocation, inspection, and destruction of Thanaton Sandboxes.
 */
export class SandboxManager {
  private client: ThanatonClient;

  constructor(client: ThanatonClient) {
    this.client = client;
  }

  async create(options: CreateSandboxOptions = {}): Promise<Sandbox> {
    const execMode = options.executionMode ?? (options as any).execution_mode;
    const isoMode = options.isolationMode ?? (options as any).isolation_mode;
    assertExecutionMode(execMode);
    assertIsolationMode(isoMode);
    assertDatabases(options.databases);
    const payload: Record<string, any> = {
      runtime: options.runtime ?? "silicon",
      execution_mode: execMode ?? "sandbox",
      with_db: options.withDb ?? false,
      memory_mb: options.memoryMb ?? 256,
      cpu_quota_pct: options.cpuQuotaPct ?? 100,
      tenant_id: options.tenantId ?? this.client.getTenantContext() ?? "default",
    };
    if (isoMode) {
      payload.isolation_mode = isoMode;
    }
    if (options.databases) {
      payload.databases = options.databases;
    }

    const data = await this.client.request<SandboxMetadata>("POST", "/v1/sandboxes", payload);
    return new Sandbox(this.client, data);
  }

  async get(id: string): Promise<Sandbox> {
    const data = await this.client.request<SandboxMetadata>("GET", `/v1/sandboxes/${encodeURIComponent(id)}`);
    return new Sandbox(this.client, data);
  }

  async list(): Promise<Sandbox[]> {
    const res = await this.client.request<
      SandboxMetadata[] | { sandboxes?: SandboxMetadata[]; projects?: SandboxMetadata[]; items?: SandboxMetadata[] }
    >("GET", "/v1/sandboxes");
    const list = Array.isArray(res) ? res : (res?.sandboxes ?? res?.projects ?? res?.items ?? []);
    return list.map((meta) => new Sandbox(this.client, meta));
  }

  async destroy(id: string): Promise<void> {
    await this.client.request("DELETE", `/v1/sandboxes/${encodeURIComponent(id)}`);
  }
}

/** #1: Debezium Without Kafka (walquet) */
export class CDCManager {
  constructor(private client: ThanatonClient) {}

  async bench(_options: { events?: number; batchSize?: number } = {}) {
    throw new Error("Capability 'cdc.bench' is not enabled on the current deployment; no benchmark was run and no result was measured.");
  }
}

/** #3: Outgoing Webhook Infra (hookq) */
export class WebhookManager {
  constructor(private client: ThanatonClient) {}

  async dispatch(options: WebhookDispatchOptions) {
    const rawUrl = options.url || "https://httpbin.org/post";
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`Invalid webhook target URL: ${rawUrl}`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`SSRF Blocked: unsupported protocol ${parsed.protocol}`);
    }

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    
    // Strict anti-SSRF validation: block loopback, private ranges, link-local, AWS/cloud metadata
    const isForbidden = (h: string): boolean => {
      if (h === "localhost" || h === "metadata.google.internal") return true;
      if (h === "0.0.0.0" || h === "127.0.0.1" || h === "::1" || h === "::") return true;

      const parts = h.split(".").map(p => Number(p));
      if (parts.length === 4 && parts.every(p => !isNaN(p) && p >= 0 && p <= 255)) {
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
        if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a === 192 && b === 168) return true; // 192.168.0.0/16
        if (a === 169 && b === 254) return true; // 169.254.0.0/16 (AWS/cloud metadata)
        if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT
      }

      // Decimal representation of IPv4
      if (/^\d+$/.test(h)) {
        const num = Number(h);
        if (num >= 0 && num <= 4294967295) return true;
      }

      // IPv6 private/link-local/ULA
      if (h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;

      return false;
    };

    if (isForbidden(host)) {
      throw new Error(`SSRF Blocked: target ${rawUrl} points to a protected internal address.`);
    }

    throw new Error("Capability 'webhooks.dispatch' is not enabled on the current deployment; no webhook was dispatched.");
  }
}

/** #5: AWS Zombie Resource Pruner (zombieprune) */
export class FinOpsManager {
  constructor(private client: ThanatonClient) {}

  async scan(_options: FinOpsScanOptions = {}) {
    throw new Error("Capability 'finops.scan' is not enabled on the current deployment; no cloud scan was run.");
  }
}

/** #7: Pre-OOM Flight Recorder (tombstone) */
export class DiagnosticsManager {
  constructor(private client: ThanatonClient) {}

  async record(_options: { cgroup?: string; thresholdMb?: number } = {}) {
    throw new Error("Capability 'diagnostics.record' is not enabled on the current deployment; no flight recorder data was captured.");
  }

  async health() {
    return this.client.health();
  }

  async readyz(options?: { refresh?: boolean }) {
    return this.client.readyz(options);
  }

  async livez() {
    return this.client.livez();
  }

  async reliability(limit: number = 25) {
    return this.client.reliability(limit);
  }

  async reportClientLog(payload: import("./types.js").ClientLogPayload) {
    return this.client.reportClientLog(payload);
  }

  async doctor(options?: { refresh?: boolean; includeEndpoints?: boolean }) {
    return this.client.doctor(options);
  }
}

/** #9: Deterministic Chaos Hypervisor (chronofault) */
export class ChaosManager {
  constructor(private client: ThanatonClient) {}

  async inject(_options: { seed?: number; steps?: number; nodes?: number } = {}) {
    throw new Error("Capability 'chaos.inject' is not enabled on the current deployment; no chaos experiment was run.");
  }
}

/** #11: eBPF Client-Side Connection Pooler (sockpool) */
export class PoolManager {
  constructor(private client: ThanatonClient) {}

  async probe(_options: { backend?: string; clients?: number; durationSec?: number } = {}) {
    throw new Error("Capability 'pool.probe' is not enabled on the current deployment; no connection-pool probe was run.");
  }
}

/** #13: Zero-Copy S3 Streaming Pipe (s3pipe) */
export class StoragePipeManager {
  constructor(private client: ThanatonClient) {}

  async bench(_options: StoragePipeBenchOptions = {}) {
    throw new Error("Capability 'storagePipe.bench' is not enabled on the current deployment; no storage benchmark was run.");
  }
}

/** #15: Zero-Download Lazy RootFS Streamer (nbdstream) */
export class RootfsManager {
  constructor(private client: ThanatonClient) {}

  async mount(_options: { rootfsPath?: string; targetDir?: string } = {}) {
    throw new Error("Capability 'rootfs.mount' is not enabled on the current deployment; no rootFS device was mounted.");
  }
}

/** #17: Sub-Microsecond Wildcard DNS (xdpdns) */
export class DNSManager {
  constructor(private client: ThanatonClient) {}

  async probe(_options: { domain?: string; qps?: number; durationSec?: number } = {}) {
    throw new Error("Capability 'dns.probe' is not enabled on the current deployment; no DNS probe was run.");
  }
}

/**
 * Thanaton & Ananke Cloud and Control Plane Client.
 */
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
    });
    this.execute = this.eschaton;
    this.agentEnv = new AgentEnvManager(this);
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
    const isAdminPath = pathOnly.startsWith("/api/v1/admin/") || pathOnly.startsWith("/api/v1/metrics/fleet/") || pathOnly === "/v1/admin/queries/kill" || pathOnly === "/v1/admin/branches/reap";
    const hasAdminSecret = !!(extraHeaders?.["X-Admin-Secret"] || extraHeaders?.["X-Admin-Key"]);
    if (alwaysBlocked || (isAdminPath && !hasAdminSecret)) {
      throw new ThanatonError(`Capability '${pathOnly}' is not enabled on the current deployment for tenant credentials; no operation was performed. Admin paths require an admin secret.`);
    }
    const url = `${this.baseUrl}${path}`;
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
    if (method.toUpperCase() === "POST" && !headers["Idempotency-Key"] && !headers["idempotency-key"]) {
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

    let lastErr: any;
    for (let attempt = 0; attempt < 2; attempt++) {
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
          if (res.status === 401 || res.status === 403) {
            throw new AuthenticationError(res.status, errText, meta);
          } else if (res.status === 402) {
            throw new InsufficientCreditsError(errText, meta);
          } else if (res.status === 429) {
            const retryAfter = meta.retryAfter || 5;
            throw new ThanatonRateLimitError(retryAfter, errText, meta);
          } else if (res.status === 503) {
            throw new ServiceUnavailableError(errText, meta);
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
        } catch {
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
          return text as unknown as T;
        }
      } catch (err: any) {
        clearTimeout(timeout);
        lastErr = err;
        if (err instanceof ThanatonError && !(err instanceof ThanatonConnectionError)) {
          throw err;
        }
        const canRetry = ["GET", "HEAD", "DELETE", "POST"].includes(method.toUpperCase());
        if (attempt === 0 && canRetry) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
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

  async listProjects(): Promise<import("./types.js").ProjectMetadata[]> {
    const res = await this.request<{ projects?: import("./types.js").ProjectMetadata[] }>("GET", "/api/v1/projects");
    return Array.isArray(res.projects) ? res.projects : (Array.isArray(res) ? res : []);
  }

  async createProject(options: import("./types.js").CreateProjectOptions): Promise<import("./types.js").ProjectMetadata> {
    const execMode = options.executionMode ?? (options as any).execution_mode;
    assertExecutionMode(execMode);
    return this.request<import("./types.js").ProjectMetadata>("POST", "/api/v1/projects", {
      name: options.name,
      slug: options.slug || "",
      runtime: options.runtime || "nodejs",
      execution_mode: execMode || "sandbox",
      app_port: options.appPort || 3000,
    });
  }

  async stopProject(projectId: string): Promise<{ status: string; state: string; project_id: string }> {
    return this.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/stop`);
  }

  async startProject(projectId: string): Promise<{ status: string; state: string; project_id: string }> {
    return this.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/start`);
  }

  async stopProjectBranch(projectId: string, branchId: string): Promise<{ status: string; state: string; project_id: string; branch_id: string }> {
    return this.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/stop`);
  }

  async startProjectBranch(projectId: string, branchId: string): Promise<{ status: string; state: string; project_id: string; branch_id: string }> {
    return this.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/start`);
  }

  /**
   * Create a project branch via POST /api/v1/projects/{id}/branches.
   * `isolationMode` is "logical" or "process" (free tier: "logical" only,
   * enforced by the backend). `databases` selectively binds the six
   * supported engines; env vars are injected only for selected engines.
   */
  async createProjectBranch(projectId: string, options: import("./types.js").CreateBranchOptions = {}): Promise<import("./types.js").BranchCreateResult> {
    return this.request<import("./types.js").BranchCreateResult>(
      "POST",
      `/api/v1/projects/${encodeURIComponent(projectId)}/branches`,
      buildBranchPayload(options)
    );
  }

  /**
   * Create a project branch via POST /v1/projects/{id}/branches (Mnemon-host
   * route, also routed by the gateway for mn_prj_-prefixed IDs).
   */
  async createProjectBranchV1(projectId: string, options: import("./types.js").CreateBranchOptions = {}): Promise<import("./types.js").BranchCreateResult> {
    return this.request<import("./types.js").BranchCreateResult>(
      "POST",
      `/v1/projects/${encodeURIComponent(projectId)}/branches`,
      buildBranchPayload(options)
    );
  }

  /**
   * Create a lab branch via POST /api/v1/labs/{id}/branches.
   * `grants` may contain "fork_read" and/or "fork_grade".
   */
  async createLabBranch(labId: string, options: import("./types.js").CreateLabBranchOptions = {}): Promise<import("./types.js").BranchCreateResult> {
    return this.request<import("./types.js").BranchCreateResult>(
      "POST",
      `/api/v1/labs/${encodeURIComponent(labId)}/branches`,
      buildBranchPayload(options)
    );
  }

  /**
   * Grade a lab branch via POST /api/v1/labs/{id}/branches/{branch}/grade.
   * Provide at least one of command, http_path, http_assertions or
   * sql_assertions in `options`; the backend validates the allowed
   * test-runner set for `command`.
   */
  async gradeLabBranch(labId: string, branch: string, options: import("./types.js").LabGradeOptions = {}): Promise<import("./types.js").LabGradeResult> {
    const payload: Record<string, any> = { ...options };
    if (options.command !== undefined) payload.command = options.command;
    const httpPath = options.httpPath ?? options.http_path;
    if (httpPath !== undefined) payload.http_path = httpPath;
    const httpAssertions = options.httpAssertions ?? options.http_assertions;
    if (httpAssertions !== undefined) payload.http_assertions = httpAssertions;
    const sqlAssertions = options.sqlAssertions ?? options.sql_assertions;
    if (sqlAssertions !== undefined) payload.sql_assertions = sqlAssertions;
    delete payload.httpPath;
    delete payload.httpAssertions;
    delete payload.sqlAssertions;
    return this.request<import("./types.js").LabGradeResult>(
      "POST",
      `/api/v1/labs/${encodeURIComponent(labId)}/branches/${encodeURIComponent(branch)}/grade`,
      payload
    );
  }

  async deployCode(options: import("./types.js").DeployCodeOptions): Promise<import("./types.js").DeployResult> {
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
    const slug = encodeURIComponent(String(slugInput));
    return this.request<import("./types.js").DeployResult>("POST", `/api/v1/projects/${encodeURIComponent(slug)}/deploy`, {
      code: options.code,
      filename: options.filename || (options.runtime === "nodejs" ? "server.js" : "app.py"),
      runtime: options.runtime || "python",
      execution_mode: execMode || "sandbox",
      environment: options.environment || "production",
      branch: options.branch,
    });
  }

  async runCode(options: RunCodeOptions): Promise<ExecResult> {
    if (!options || typeof (options as any).code !== "string" || !(options as any).code) {
      throw new ThanatonError("runCode requires a non-empty 'code' field (options.code).");
    }
    const normalized: RunCodeOptions = {
      ...options,
      language: typeof options.language === "string" && options.language ? options.language : "python",
    };
    const sbx = await this.sandboxes.create({ runtime: "silicon", memoryMb: 256 });
    try {
      return await sbx.runCode(normalized);
    } finally {
      await sbx.destroy().catch(() => {});
    }
  }

  /** List available starter templates (the control-plane equivalent of Golden AMIs). */
  async listGoldenAMIs(): Promise<any> {
    return this.request("GET", "/api/v1/starters");
  }

  /** Capture running guest RAM state (not implemented by control plane) */
  async createRAMSnapshot(_sandboxId: string, _warmPackages: string[] = []): Promise<any> {
    throw new Error("ram-snapshot endpoint is not implemented by the control plane; use /api/v1/snapshots instead");
  }

  /** Restore guest memory state from RAM snapshot (not implemented by control plane) */
  async restoreRAMSnapshot(_snapshotId: string, _sandboxId?: string): Promise<any> {
    throw new Error("ram-snapshot/restore endpoint is not implemented by the control plane");
  }

  /** Secret shield endpoint (not implemented by control plane) */
  async configureSecretShield(_sandboxId: string, _options: { action?: "get" | "enable" | "disable" } = {}): Promise<any> {
    throw new Error("sandboxes/shield endpoint is not implemented by the control plane");
  }

  /** Capture browser display endpoint (not implemented by control plane) */
  async captureBrowserDisplay(_sandboxId: string, _options: { format?: "jpeg" | "png" | "webp"; quality?: number } = {}): Promise<any> {
    throw new Error("sandboxes/display endpoint is not implemented by the control plane");
  }

  /**
   * Transitions execution from an in-memory Tier 0 session to an isolated Thanaton sandbox (copy deployment; design-partner preview),
   * re-hydrating preserved session state (variables, memory) inside the new sandbox.
   */
  async upgradeToThanaton(
    sessionOrState?: any,
    options: CreateSandboxOptions = {}
  ): Promise<Sandbox> {
    const sbx = await this.sandboxes.create({
      runtime: options.runtime ?? "silicon",
      executionMode: options.executionMode ?? "sandbox",
      isolationMode: options.isolationMode,
      memoryMb: options.memoryMb ?? 512,
      withDb: options.withDb ?? false,
      cpuQuotaPct: options.cpuQuotaPct ?? 100,
      tenantId: options.tenantId ?? this.getTenantContext() ?? "default",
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

  /**
   * Physical-State MCTS: evaluates candidate code patches across parallel sandboxes
   * and CoW database branches; any timing is reported by the provider if measured.
   */
  async speculate(options: {
    candidates: Array<string | { id: string; patch?: string; code?: string; strategy?: string }>;
    testCommand?: string;
    repo?: string;
    baseCommit?: string;
    baseSnapshot?: string;
    timeoutMs?: number;
    strategy?: string;
    autoHotSwap?: boolean;
  }): Promise<{
    success: boolean;
    winnerId?: string;
    durationMs: number;
    totalCandidates: number;
    prunedInMemory: number;
    sandboxesForked: number;
    dbClonesForked: number;
    branches: Array<{ id: string; status: string; exitCode: number; durationMs: number; stdout?: string }>;
    strategy: string;
  }> {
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

    try {
      return await this.request<{
        success: boolean;
        winnerId?: string;
        durationMs: number;
        totalCandidates: number;
        prunedInMemory: number;
        sandboxesForked: number;
        dbClonesForked: number;
        branches: Array<any>;
        strategy: string;
      }>("POST", "/api/v1/speculate", {
        repo: options.repo || "workspace",
        base_commit: options.baseCommit || "HEAD",
        base_snapshot: options.baseSnapshot || "db_base",
        candidates: normalized,
        test_command: options.testCommand || "pytest",
        timeout_ms: options.timeoutMs || 10000,
        strategy: options.strategy || "FASTEST_PASSING",
        auto_hot_swap: options.autoHotSwap ?? false,
      });
    } catch (err) {
      throw err;
    }
  }

  /**
   * Multi-Candidate Speculative Branch Racing (`/v1/speculate/race`).
   * Races multiple code patches in parallel ephemeral sandbox branches;
   * commits the fastest passing candidate and reaps losing branches immediately.
   */
  async race(
    candidates: CandidateSpec[],
    problemId: string = "default_problem",
    timeoutMs: number = 30000
  ): Promise<SpeculativeRaceResult> {
    const payload = {
      candidates,
      problem_id: problemId,
      timeout_ms: timeoutMs,
    };
    return this.request<SpeculativeRaceResult>("POST", "/api/v1/speculate/race", payload);
  }

  /**
   * Point-in-Time Recovery & WAL Rewind (`/v1/sandboxes/wal/rewind`).
   * Forks an isolated CoW PostgreSQL 16 branch from an arbitrary historical timestamp or LSN in .
   */
  async rewindDatabase(options: WALRewindOptions = {}): Promise<WALRewindResult> {
    const payload = {
      tenant_id: (options as any).tenantId || options.projectId || options.sandboxId,
      sandbox_id: options.sandboxId,
      project_id: options.projectId,
      target_time: options.targetTime,
      target_lsn: options.targetLsn,
    };
    return this.request<WALRewindResult>("POST", "/v1/sandboxes/wal/rewind", payload);
  }

  /**
   * Atomic Two-Phase Commit (2PC): Promotes the winning speculative branch
   * into production while dropping ephemeral loser branches.
   */
  async promoteBranch2PC(branchId: string, projectId: string = "default"): Promise<import("./types.js").TwoPhasePromoteResult> {
    return this.request<import("./types.js").TwoPhasePromoteResult>("POST", "/api/v1/projects/promote", {
      branch_id: branchId,
      project_id: projectId,
    });
  }

  /**
   * Inspect dual-slot environment state (Staging preview slot vs Production live slot) with Mnemon DB branches.
   */
  async getEnvironments(projectId: string): Promise<any> {
    return this.request<any>("GET", `/api/v1/projects/environments?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Pre-promotion Git commit log, physical code diff, and Mnemon zero-copy schema diff between snapshots.
   */
  async getDiff(projectId: string, fromTag?: string, toTag?: string): Promise<any> {
    let url = `/api/v1/projects/diff?project_id=${encodeURIComponent(projectId)}`;
    if (fromTag) url += `&from=${encodeURIComponent(fromTag)}`;
    if (toTag) url += `&to=${encodeURIComponent(toTag)}`;
    return this.request<any>("GET", url);
  }

  /**
   * Promote staging preview snapshot to production traffic. Defaults to atomic with health gate and watchdog.
   */
  async promote(projectId: string, options?: { atomic?: boolean; skipHealthGate?: boolean }): Promise<any> {
    const isAtomic = options?.atomic !== false;
    if (isAtomic) {
      return this.promoteAtomic(projectId, options?.skipHealthGate);
    }
    return this.request<any>("POST", "/api/v1/projects/promote", { project_id: projectId });
  }

  /**
   * Roll back production traffic to a previous snapshot. Defaults to atomic rollback.
   */
  async rollback(projectId: string, deploymentId?: string, options?: { atomic?: boolean }): Promise<any> {
    const isAtomic = options?.atomic !== false;
    if (isAtomic) {
      return this.rollbackAtomic(projectId, deploymentId);
    }
    return this.request<any>("POST", "/api/v1/projects/rollback", { project_id: projectId, deployment_id: deploymentId || "" });
  }

  /**
   * Atomic 2-Phase Commit (2PC) promotion of staging preview snapshot to 100% production traffic with health verification.
   */
  async promoteAtomic(projectId: string, skipHealthGate: boolean = false): Promise<any> {
    return this.request<any>("POST", "/api/v1/projects/promote-atomic", {
      project_id: projectId,
      skip_health_gate: skipHealthGate,
    });
  }

  /**
   * Atomic rollback of production traffic to a previous deployment snapshot.
   */
  async rollbackAtomic(projectId: string, targetDeploymentId?: string): Promise<any> {
    return this.request<any>("POST", "/api/v1/projects/rollback-atomic", {
      project_id: projectId,
      target_deployment_id: targetDeploymentId || "",
    });
  }

  /**
   * 50-Testcase Parallel Fast-Batch:
   * Dispatches up to 50 testcases in a single HTTP request to evaluate concurrently in parallel memory.
   * Returns aggregated result { total: 50, passed: 50, time: 0.038, status: "Accepted" }.
   */
  async fastBatch(params: {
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
    return this.request<any>("POST", "/v1/execute", payload);
  }

  /**
   * Execute code against any of Eschaton's execution suites:
   * Apex (multi-core, default), Void (in-memory microkernel),
   */
  
  /**
   * List deployment history for a Thanaton project with staging/production slots.
   */
  async listDeployments(projectId: string): Promise<import("./types.js").DeploymentsListResult> {
    return this.request<import("./types.js").DeploymentsListResult>("GET", `/api/v1/projects/deployments?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Inspect status, build duration, bundle size, and worker node of a specific deployment snapshot.
   */
  async getDeploymentStatus(deploymentId: string): Promise<import("./types.js").DeploymentStatusResult> {
    return this.request<import("./types.js").DeploymentStatusResult>("GET", `/api/v1/deployments/status?id=${encodeURIComponent(deploymentId)}`);
  }

  /**
   * Pin a deployment snapshot to the Staging Preview slot with synchronized zero-copy Mnemon database branch.
   */
  async setPreview(projectId: string, deploymentId: string): Promise<any> {
    return this.request<any>("POST", "/api/v1/projects/set-preview", {
      project_id: projectId,
      deployment_id: deploymentId,
    });
  }

  /**
   * Fetch live operational analytics for a Thanaton project (latency, status codes, requests/min).
   */
  async getProjectMetrics(projectId: string): Promise<import("./types.js").ProjectMetricsResult> {
    return this.request<import("./types.js").ProjectMetricsResult>("GET", `/api/v1/analytics/overview?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Fetch real-time telemetry for a Thanaton sandbox (CPU, RSS, network rx/tx, disk I/O).
   */
  async getSandboxTelemetry(sandboxId?: string): Promise<import("./types.js").SandboxTelemetryResult> {
    const query = sandboxId ? `?sandbox_id=${encodeURIComponent(sandboxId)}` : "";
    return this.request<import("./types.js").SandboxTelemetryResult>("GET", `/api/v1/user/sandboxes/telemetry${query}`);
  }

  /**
   * Fetch physical cluster host telemetry (CPU, RAM used/total, active sandboxes, PPS).
   */
  async getClusterMetrics(adminSecret?: string): Promise<import("./types.js").ClusterMetricsResult> {
    return this.request<import("./types.js").ClusterMetricsResult>("GET", "/api/v1/admin/metrics/live", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
  }

  /**
   * Mnemon inventory metrics. Every value carries unit, observed_at, source and
   * stale so a missing provider value is never shown as a measured zero.
   */
  async getMnemonMetricsCatalog(): Promise<any> {
    return this.request<any>("GET", "/v1/metrics/catalog");
  }

  /** Tenant-scoped command provenance from the append-only journal. */
  async getEvents(target?: string, limit = 50): Promise<any> {
    const params = new URLSearchParams({ limit: String(Math.max(1, Math.min(limit, 200))) });
    if (target) params.set("target", target);
    return this.request<any>("GET", `/v1/events?${params.toString()}`);
  }

  /** Per-branch timeline metrics from the Mnemon control plane. */
  async getMnemonBranchMetrics(): Promise<any> {
    return this.request<any>("GET", "/v1/metrics/branches");
  }

  /** Snapshot size and LSN metrics from the Mnemon control plane. */
  async getMnemonSnapshotMetrics(): Promise<any> {
    return this.request<any>("GET", "/v1/metrics/snapshots");
  }

  /** Measured values for one Mnemon project. */
  async getMnemonProjectMetrics(projectId: string): Promise<any> {
    return this.request<any>("GET", `/v1/projects/${encodeURIComponent(projectId)}/metrics/overview`);
  }

  /** Thanaton fleet aggregate metrics with provenance. */
  async getThanatonFleetMetrics(adminSecret?: string): Promise<any> {
    return this.request<any>("GET", "/api/v1/metrics/fleet/overview", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
  }

  /** Per-project records from the Thanaton fleet control plane. */
  async getThanatonFleetProjects(adminSecret?: string): Promise<any> {
    return this.request<any>("GET", "/api/v1/metrics/fleet/projects", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
  }

  /** Deployment build duration and snapshot size metrics. */
  async getThanatonFleetDeployments(adminSecret?: string): Promise<any> {
    return this.request<any>("GET", "/api/v1/metrics/fleet/deployments", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
  }

  /** Volume snapshot inventory and measured sizes. */
  async getThanatonFleetSnapshots(adminSecret?: string): Promise<any> {
    return this.request<any>("GET", "/api/v1/metrics/fleet/snapshots", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
  }

  /**
   * Inspect dual-slot environment state (Staging preview slot vs Production live slot). Alias for getEnvironments.
   */
  async inspectEnvironments(projectId: string): Promise<any> {
    return this.getEnvironments(projectId);
  }

  /**
   * Diff code, git commits, and Mnemon DB schema between snapshots. Alias for getDiff.
   */
  async diffDeployments(projectId: string, fromTag?: string, toTag?: string): Promise<any> {
    return this.getDiff(projectId, fromTag, toTag);
  }

async executeSuite(params: import("./types.js").ExecuteSuiteOptions): Promise<import("./types.js").ExecuteSuiteResult> {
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
    return this.request<import("./types.js").ExecuteSuiteResult>("POST", "/v1/execute", payload, extra);
  }

  /**
   * Algorithmic Complexity Profile via Valgrind Lackey:
   * Deterministic instruction counts, memory reads/writes, and Big-O verification.
   */
  async complexityProfile(params: import("./types.js").ComplexityProfileOptions): Promise<import("./types.js").ComplexityProfileResult> {
    const payload = {
      language_id: params.languageId ?? 202,
      source_code: params.sourceCode,
      suite: "Complexity",
      test_cases: [{ id: 1, stdin: params.stdin ?? "100" }],
    };
    return this.request<import("./types.js").ComplexityProfileResult>("POST", "/v1/execute", payload);
  }

  /**
   * AddressSanitizer (ASan) + UBSan Memory Safety & Leak Check:
   * Detects heap/stack buffer overflows, use-after-free, memory leaks, and null dereferences.
   */
  async sanitizeCheck(params: import("./types.js").SanitizeCheckOptions): Promise<import("./types.js").SanitizeCheckResult> {
    const payload = {
      language_id: params.languageId ?? 202,
      source_code: params.sourceCode,
      suite: "Sanitizer",
      test_cases: [{ id: 1, stdin: params.stdin ?? "" }],
    };
    return this.request<import("./types.js").SanitizeCheckResult>("POST", "/v1/execute", payload);
  }

  /**
   * Automated SQL Database Grading with Ephemeral Schema Injection:
   * Evaluates SQL queries across SQLite, PostgreSQL, MySQL, and Oracle.
   */
  async dbmsEval(params: import("./types.js").DBMSEvalOptions): Promise<import("./types.js").DBMSEvalResult> {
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
   * Isolated Filesystem Sandbox Grading with Custom Files:
   * Pre-populates files inside sandbox and asserts output file contents.
   */
  async fileioEval(params: import("./types.js").FileIOEvalOptions): Promise<import("./types.js").FileIOEvalResult> {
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
    return this.request<import("./types.js").FileIOEvalResult>("POST", "/v1/execute", payload);
  }

  /**
   * Custom Checker Validator for Competitive Programming:
   * Runs custom checker binary for floating-point tolerance, multiple valid solutions, and graph isomorphisms.
   */
  async specialJudge(params: import("./types.js").SpecialJudgeOptions): Promise<import("./types.js").SpecialJudgeResult> {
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
    return this.request<import("./types.js").SpecialJudgeResult>("POST", "/v1/execute", payload);
  }

  /**
   * Multi-Testcase Batch Evaluation across Apex, Void, or legacy suites.
   */
  async batchExecute(params: import("./types.js").BatchExecuteOptions): Promise<import("./types.js").BatchExecuteResult> {
    const payload = {
      language_id: params.languageId ?? 54,
      source_code: params.sourceCode,
      suite: params.suite ?? "Apex",
      test_cases: params.tests,
    };
    const extra = params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : undefined;
    return this.request<import("./types.js").BatchExecuteResult>("POST", "/v1/execute", payload, extra);
  }

  // --------------------------------------------------------------------------
  // SaaS Operational Lifecycle: Domains, Crons, Deploy Hooks, Log Drains, WAF
  // --------------------------------------------------------------------------

  /**
   * Add custom domain mapping to a project.
   */
  async addDomain(projectId: string, domain: string): Promise<any> {
    return this.request("POST", "/api/v1/projects/domains", { project_id: projectId, domain });
  }

  /**
   * List custom domains mapped to a project.
   */
  async listDomains(projectId: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Delete custom domain mapping from a project.
   */
  async deleteDomain(projectId: string, domain: string): Promise<any> {
    return this.request("DELETE", `/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}&domain=${encodeURIComponent(domain)}`);
  }

  /**
   * Register a scheduled cron trigger for a project.
   */
  async addCron(projectId: string, schedule: string, targetPath: string, options: Record<string, any> = {}): Promise<any> {
    return this.request("POST", "/api/v1/projects/crons", { project_id: projectId, schedule, path: targetPath, ...options });
  }

  /**
   * List scheduled crons registered for a project.
   */
  async listCrons(projectId: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Delete a scheduled cron trigger from a project.
   */
  async deleteCron(projectId: string, cronId: string): Promise<any> {
    return this.request("DELETE", `/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}&cron_id=${encodeURIComponent(cronId)}`);
  }

  /**
   * Create an automated git deployment webhook for a branch.
   */
  async createDeployHook(projectId: string, name: string = "default_hook", branch: string = "main"): Promise<any> {
    return this.request("POST", "/api/v1/projects/deploy-hooks", { project_id: projectId, name, branch });
  }

  /**
   * List git deployment hooks for a project.
   */
  async listDeployHooks(projectId: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Delete a git deployment webhook from a project.
   */
  async deleteDeployHook(projectId: string, hookId: string): Promise<any> {
    return this.request("DELETE", `/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}&hook_id=${encodeURIComponent(hookId)}`);
  }

  /**
   * Attach an external log drain (syslog, Datadog, webhook) to a project.
   */
  async addLogDrain(projectId: string, url: string, provider: string = "webhook", name: string = "default-drain", batchSize: number = 100): Promise<any> {
    return this.request("POST", "/api/v1/projects/log-drains", {
      project_id: projectId,
      name,
      provider,
      url,
      batch_size: batchSize,
    });
  }

  /**
   * List external log drains attached to a project.
   */
  async listLogDrains(projectId: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Delete an external log drain from a project.
   */
  async deleteLogDrain(projectId: string, drainId: string): Promise<any> {
    return this.request("DELETE", `/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}&drain_id=${encodeURIComponent(drainId)}`);
  }

  /**
   * Fetch current organization/developer wallet credit balance and reserve limits.
   */
  async getWallet(): Promise<any> {
    return this.request("GET", "/api/v1/billing/wallet");
  }

  /**
   * List historical billing invoices, receipts, and credit ledger deductions.
   */
  async listInvoices(orgSlug?: string): Promise<any> {
    const q = orgSlug ? `?org_slug=${encodeURIComponent(orgSlug)}` : "";
    const res = await this.request("GET", `/api/v1/billing/invoices${q}`);
    return res ?? [];
  }

  /**
   * Configure Edge Web Application Firewall (WAF) and DDoS dampening for a project.
   */
  async configureWaf(projectId: string, config: { attackMode?: boolean; attack_mode?: boolean; rateLimitRps?: number; rate_limit_rps?: number; blockedIps?: string[]; blocked_ips?: string[]; blocklist?: string[] } = {}): Promise<any> {
    return this.request("POST", "/api/v1/projects/waf", {
      project_id: projectId,
      attack_mode: config.attackMode ?? config.attack_mode ?? false,
      rate_limit_rps: config.rateLimitRps ?? config.rate_limit_rps ?? 1000,
      blocked_ips: config.blockedIps ?? config.blocked_ips ?? config.blocklist ?? [],
    });
  }

  /**
   * Inspect current Edge WAF configuration for a project.
   */
  async getWaf(projectId: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/waf?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Configure dynamic horizontal & vertical autoscaling parameters for a project.
   */
  async configureScaling(projectId: string, config: { alwaysOn?: boolean; always_on?: boolean; idleTimeoutSeconds?: number; idle_timeout_seconds?: number; memoryMb?: number; memory_mb?: number; vcpuCount?: number; vcpu_count?: number } = {}): Promise<any> {
    return this.request("POST", "/api/v1/projects/scaling", {
      project_id: projectId,
      always_on: config.alwaysOn ?? config.always_on ?? false,
      idle_timeout_seconds: config.idleTimeoutSeconds ?? config.idle_timeout_seconds,
      memory_mb: config.memoryMb ?? config.memory_mb,
      vcpu_count: config.vcpuCount ?? config.vcpu_count,
    });
  }

  /**
   * Inspect current autoscaling parameters for a project.
   */
  async getScaling(projectId: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/scaling?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Register a custom edge routing rule for a project.
   */
  async addRoute(projectId: string, route: { source: string; destination: string; type?: string }): Promise<any> {
    return this.request("POST", "/api/v1/projects/routes", { project_id: projectId, ...route });
  }

  /**
   * List custom edge routing rules for a project.
   */
  async listRoutes(projectId: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}`);
  }

  /**
   * Delete a custom edge routing rule from a project.
   */
  async deleteRoute(projectId: string, routeId: string): Promise<any> {
    return this.request("DELETE", `/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}&route_id=${encodeURIComponent(routeId)}`);
  }

  /**
   * @deprecated Use `client.health()` or `client.readyz()` instead.
   * /api/v1/health/dual-probe is retired and not enabled on the current deployment.
   */
  async dualProbe(_target: string = "all"): Promise<never> {
    throw new ThanatonError(
      "Capability '/api/v1/health/dual-probe' (dualProbe) is retired and not enabled on the current deployment. Use client.health() or client.readyz() instead."
    );
  }

  private async probeRaw(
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

  /**
   * Probe public gateway health (GET /healthz).
   */
  async health(): Promise<import("./types.js").HealthStatus> {
    const probe = await this.probeRaw("/healthz", { withAuth: false });
    if (!probe.ok || !probe.data || typeof probe.data !== "object") {
      throw new ThanatonAPIError(probe.httpStatus || 0, probe.networkError || probe.rawBody || "Invalid /healthz response", {
        requestId: probe.requestId,
      });
    }
    return {
      ...probe.data,
      http_status: probe.httpStatus,
      ...(probe.requestId ? { request_id: probe.requestId } : {}),
    };
  }

  /**
   * Probe gateway readiness (GET /readyz). Never discards 503 JSON payloads.
   */
  async readyz(options: { refresh?: boolean } = {}): Promise<import("./types.js").ReadyzStatus> {
    const path = options.refresh ? "/readyz?refresh=1" : "/readyz";
    const probe = await this.probeRaw(path, { withAuth: false });
    if (probe.httpStatus === 0) {
      throw new ThanatonConnectionError(this.baseUrl, probe.networkError || "connection failed");
    }
    if (probe.data && typeof probe.data === "object") {
      return {
        ...probe.data,
        ready: Boolean(probe.data.ready) && probe.httpStatus === 200,
        http_status: probe.httpStatus,
        ...(probe.requestId ? { request_id: probe.requestId } : {}),
      };
    }
    return {
      ready: false,
      http_status: probe.httpStatus,
      ...(probe.requestId ? { request_id: probe.requestId } : {}),
      raw_body: probe.rawBody,
    };
  }

  /**
   * Probe gateway liveness (GET /livez).
   */
  async livez(): Promise<import("./types.js").LivezStatus> {
    const probe = await this.probeRaw("/livez", { withAuth: false });
    if (!probe.ok || !probe.data || typeof probe.data !== "object") {
      throw new ThanatonAPIError(probe.httpStatus || 0, probe.networkError || probe.rawBody || "Invalid /livez response", {
        requestId: probe.requestId,
      });
    }
    return {
      ...probe.data,
      http_status: probe.httpStatus,
      ...(probe.requestId ? { request_id: probe.requestId } : {}),
    };
  }

  // ==========================================================================
  // Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Node Mesh
  // ==========================================================================

  /**
   * Provision a cohort of compute sandboxes (and optional DB branches) in bounded batches.
   */
  async prewarmCohort(options: import("./types.js").PrewarmCohortOptions): Promise<import("./types.js").CohortRecord> {
    const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
    return this.request<import("./types.js").CohortRecord>(
      "POST",
      "/v1/cohorts/prewarm",
      {
        cohort_id: options.cohortId,
        name: options.name,
        count: options.count,
        template: options.template,
        runtime: options.runtime,
        db_engine: options.dbEngine,
        profile: options.profile,
        external_ids: options.externalIds,
        webhook_url: options.webhookUrl,
        webhook_secret: options.webhookSecret,
      },
      headers
    );
  }

  /**
   * Get cohort provisioning status and slot inventory.
   */
  async getCohort(cohortId: string): Promise<import("./types.js").CohortRecord> {
    return this.request<import("./types.js").CohortRecord>("GET", `/v1/cohorts/${encodeURIComponent(cohortId)}`);
  }

  /**
   * Query live /proc metrics, state, and preview URLs across all slots in a cohort.
   */
  async getCohortFleet(cohortId: string): Promise<import("./types.js").CohortFleetResult> {
    return this.request<import("./types.js").CohortFleetResult>("GET", `/v1/cohorts/${encodeURIComponent(cohortId)}/fleet`);
  }

  /**
   * Execute a lifecycle action (restart, reset, kill) on a specific cohort slot.
   */
  async cohortSlotAction(cohortId: string, slotId: string, action: "restart" | "reset" | "kill"): Promise<any> {
    return this.request<any>(
      "POST",
      `/v1/cohorts/${encodeURIComponent(cohortId)}/slots/${encodeURIComponent(slotId)}/${action}`
    );
  }

  /**
   * Tear down all sandboxes and DB branches in a cohort.
   */
  async teardownCohort(cohortId: string): Promise<import("./types.js").CohortTeardownResult> {
    return this.request<import("./types.js").CohortTeardownResult>(
      "POST",
      `/v1/cohorts/${encodeURIComponent(cohortId)}/teardown`
    );
  }

  /**
   * Submit a grading job to the bounded in-memory worker pool (returns 202 QUEUED).
   */
  async submitJob(options: import("./types.js").SubmitJobOptions): Promise<import("./types.js").SubmitJobResult> {
    const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
    return this.request<import("./types.js").SubmitJobResult>(
      "POST",
      "/v1/jobs/submit",
      {
        cohort_id: options.cohortId,
        external_id: options.externalId,
        kind: options.kind || "code",
        target_url: options.targetUrl,
        payload: options.payload,
        webhook_url: options.webhookUrl,
        webhook_secret: options.webhookSecret,
      },
      headers
    );
  }

  /**
   * Poll a grading job's live status (QUEUED | RUNNING | PASSED | FAILED) and raw output.
   */
  async getJob(jobId: string): Promise<import("./types.js").GradingJob> {
    return this.request<import("./types.js").GradingJob>("GET", `/v1/jobs/${encodeURIComponent(jobId)}`);
  }

  /**
   * Retrieve real sorted grading scores and timings for completed jobs.
   */
  async getJobsLeaderboard(options: { cohortId?: string; limit?: number } = {}): Promise<import("./types.js").JobsLeaderboardResult> {
    const params = new URLSearchParams();
    if (options.cohortId) params.set("cohort_id", options.cohortId);
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    const qs = params.toString();
    return this.request<import("./types.js").JobsLeaderboardResult>("GET", `/v1/jobs/leaderboard${qs ? `?${qs}` : ""}`);
  }

  /**
   * Get the active global runtime profile (admin).
   */
  async getRuntimeProfile(adminSecret?: string): Promise<import("./types.js").RuntimeProfile> {
    const headers = adminSecret ? { "X-Admin-Secret": adminSecret } : undefined;
    return this.request<import("./types.js").RuntimeProfile>("GET", "/v1/admin/profile", undefined, headers);
  }

  /**
   * Switch runtime profile ("warm_pool" | "elastic") globally or for a specific cohort (admin).
   */
  async setRuntimeProfile(
    profile: import("./types.js").RuntimeProfileMode,
    options: { cohortId?: string; adminSecret?: string } = {}
  ): Promise<import("./types.js").SetRuntimeProfileResult> {
    const headers = options.adminSecret ? { "X-Admin-Secret": options.adminSecret } : undefined;
    return this.request<import("./types.js").SetRuntimeProfileResult>(
      "POST",
      "/v1/admin/profile",
      { profile, cohort_id: options.cohortId },
      headers
    );
  }

  /**
   * List registered worker nodes in the multi-node mesh (admin).
   */
  async listMeshNodes(options: { kind?: "thanaton" | "mnemon" | "eschaton"; adminSecret?: string } = {}): Promise<{ nodes: import("./types.js").MeshNode[] }> {
    const headers = options.adminSecret ? { "X-Admin-Secret": options.adminSecret } : undefined;
    const qs = options.kind ? `?kind=${encodeURIComponent(options.kind)}` : "";
    return this.request<{ nodes: import("./types.js").MeshNode[] }>("GET", `/v1/internal/nodes${qs}`, undefined, headers);
  }

  /**
   * Read live /proc PSS, CPU, and state metrics for a project slot on Thanaton.
   */
  async getSlotLiveMetrics(slug: string): Promise<import("./types.js").SlotLiveMetricsResult> {
    return this.request<import("./types.js").SlotLiveMetricsResult>("GET", `/api/v1/projects/${encodeURIComponent(slug)}/metrics`);
  }

  /**
   * Reset a project's workspace on Thanaton.
   */
  async resetProjectWorkspace(slug: string): Promise<{ status: string; project_id: string; project_slug: string }> {
    return this.request<{ status: string; project_id: string; project_slug: string }>(
      "POST",
      `/api/v1/projects/${encodeURIComponent(slug)}/reset-workspace`
    );
  }

  /**
   * Run AST preflight check via Eschaton.
   */
  async preflightCheck(sourceCode: string, languageId: number = 204, suite?: string): Promise<any> {
    return this.eschaton.preflightCheck(sourceCode, languageId, suite);
  }

  /**
   * Route execution across Eschaton, Thanaton sandbox, or Mnemon based on preflight verdict.
   */
  async executeRouted(
    params: import("./eschaton.js").RoutedExecutionOptions
  ): Promise<import("./eschaton.js").RoutedExecutionResult> {
    return this.eschaton.executeRouted({
      ...params,
      thanatonClient: params.thanatonClient ?? this,
      mnemonClient: params.mnemonClient ?? this.mnemon,
    });
  }

  /** Fetch project logs by slug. */
  async getLogs(projectSlug: string): Promise<any> {
    return this.request("GET", `/api/v1/projects/${encodeURIComponent(projectSlug)}/logs`);
  }

  /** List/set/delete project environment variables. */
  async manageEnv(projectId: string, action: "list" | "set" | "delete" = "list", options: { key?: string; value?: string; environment?: string } = {}): Promise<any> {
    if (action === "list") {
      return this.request("GET", `/api/v1/projects/env?project_id=${encodeURIComponent(projectId)}`);
    }
    if (action === "set") {
      return this.request("POST", "/api/v1/projects/env", { project_id: projectId, key: options.key, value: options.value, environment: options.environment || "all" });
    }
    return this.request("DELETE", `/api/v1/projects/env?project_id=${encodeURIComponent(projectId)}&key=${encodeURIComponent(options.key || "")}`);
  }

  /** Build a fully authenticated SSE stream URL (single-use 30s ticket appended). */
  async streamUrl(scope: "logs:stream" | "telemetry:stream" = "logs:stream"): Promise<string> {
    const { ticket } = await this.createStreamTicket(scope);
    const path = scope === "telemetry:stream" ? "/api/v1/telemetry/stream" : "/api/v1/logs/stream";
    return `${this.baseUrl}${path}?ticket=${encodeURIComponent(ticket)}`;
  }

  /**
   * Inspect active account identity and quotas.
   */
  async whoami(): Promise<any> {
    return this.request("GET", "/api/v1/auth/whoami");
  }

  /**
   * Fetch user-level usage and quota metrics.
   */
  async userMetrics(): Promise<any> {
    return this.request("GET", "/v1/user/metrics");
  }

  /**
   * Fetch control-plane reliability and SLA metrics.
   */
  async reliability(limit: number = 25): Promise<import("./types.js").ReliabilityReport> {
    const clamped = Math.max(1, Math.min(100, Math.floor(Number.isFinite(limit) ? limit : 25)));
    return this.request<import("./types.js").ReliabilityReport>("GET", `/v1/user/reliability?limit=${clamped}`);
  }

  /**
   * Fetch authenticated tenant account status (GET /v1/account).
   */
  async getAccount(): Promise<import("./types.js").AccountInfo> {
    return this.request<import("./types.js").AccountInfo>("GET", "/v1/account");
  }

  /**
   * Fetch authenticated tenant credit balance and daily quota usage (GET /v1/account/usage).
   */
  async getAccountUsage(): Promise<import("./types.js").AccountUsage> {
    return this.request<import("./types.js").AccountUsage>("GET", "/v1/account/usage");
  }

  /**
   * Fetch tenant resource quotas (GET /api/v1/user/quotas).
   */
  async getUserQuotas(): Promise<any> {
    return this.request("GET", "/api/v1/user/quotas");
  }

  /**
   * Fetch recent tenant-scoped logs (GET /api/v1/logs/recent).
   */
  async getRecentLogs(project?: string, limit?: number): Promise<any> {
    const params = new URLSearchParams();
    if (project) params.set("project", project);
    if (limit !== undefined) params.set("limit", String(limit));
    const qs = params.toString();
    return this.request("GET", `/api/v1/logs/recent${qs ? `?${qs}` : ""}`);
  }

  /**
   * Discover public gateway endpoint catalog (GET /v1/endpoints).
   */
  async getEndpoints(): Promise<any> {
    return this.request("GET", "/v1/endpoints");
  }

  /**
   * Fetch billing rate card (GET /v1/billing/rate-card).
   */
  async getRateCard(): Promise<any> {
    return this.request("GET", "/v1/billing/rate-card");
  }

  /**
   * Submit a client-side diagnostic or error log event (POST /v1/telemetry/client-logs).
   */
  async reportClientLog(payload: import("./types.js").ClientLogPayload): Promise<any> {
    return this.request("POST", "/v1/telemetry/client-logs", payload);
  }

  /**
   * Run the 7-step non-admin, zero-credit diagnostic matrix.
   */
  async doctor(options: { refresh?: boolean; includeEndpoints?: boolean } = {}): Promise<import("./types.js").DoctorReport> {
    const checks: import("./types.js").DoctorCheck[] = [];
    const hasKey = Boolean(this.apiKey && this.apiKey.trim());
    const nowIso = () => new Date().toISOString();

    let urlValid = false;
    try {
      const u = new URL(this.baseUrl);
      urlValid = u.protocol === "http:" || u.protocol === "https:";
    } catch {
      urlValid = false;
    }
    if (!urlValid) {
      checks.push({
        name: "config",
        status: "FAIL",
        http_status: null,
        latency_ms: 0,
        request_id: null,
        observed_at: nowIso(),
        detail: { base_url: this.baseUrl, has_api_key: hasKey },
        raw_error: `Invalid gateway base URL: ${this.baseUrl}`,
        remediation: "Set NEPHIS_BASE_URL to a valid http(s) URL.",
      });
    } else if (!hasKey) {
      checks.push({
        name: "config",
        status: "WARN",
        http_status: null,
        latency_ms: 0,
        request_id: null,
        observed_at: nowIso(),
        detail: { base_url: this.baseUrl, has_api_key: false },
        raw_error: "No API key resolved from options, environment, or ~/.nephis/credentials.json",
        remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
      });
    } else {
      checks.push({
        name: "config",
        status: "PASS",
        http_status: null,
        latency_ms: 0,
        request_id: null,
        observed_at: nowIso(),
        detail: { base_url: this.baseUrl, has_api_key: true },
        raw_error: null,
        remediation: null,
      });
    }

    const healthProbe = await this.probeRaw("/healthz", { withAuth: false });
    const hStatus = String(healthProbe.data?.status || "").toLowerCase();
    const hOk = healthProbe.ok && healthProbe.data && (hStatus === "ok" || hStatus === "healthy");
    const hDegraded = healthProbe.ok && healthProbe.data && hStatus === "degraded";
    checks.push({
      name: "gateway_healthz",
      status: hOk ? "PASS" : hDegraded ? "WARN" : "FAIL",
      http_status: healthProbe.httpStatus || null,
      latency_ms: healthProbe.latencyMs,
      request_id: healthProbe.requestId || null,
      observed_at: nowIso(),
      detail: healthProbe.data || null,
      raw_error: hOk ? null : (healthProbe.networkError || healthProbe.rawBody || `Unexpected health status: ${hStatus || "invalid JSON"}`),
      remediation: hOk ? null : "Inspect degraded upstream(s) and request_id.",
    });

    const readyzProbe = await this.probeRaw(options.refresh ? "/readyz?refresh=1" : "/readyz", { withAuth: false });
    const rOk = readyzProbe.httpStatus === 200 && readyzProbe.data?.ready === true;
    checks.push({
      name: "gateway_readyz",
      status: rOk ? "PASS" : "FAIL",
      http_status: readyzProbe.httpStatus || null,
      latency_ms: readyzProbe.latencyMs,
      request_id: readyzProbe.requestId || null,
      observed_at: nowIso(),
      detail: readyzProbe.data || null,
      raw_error: rOk ? null : (readyzProbe.networkError || readyzProbe.rawBody || `Readiness failed with HTTP ${readyzProbe.httpStatus}`),
      remediation: rOk ? null : "Mutations may return 503 until failing upstream/event-journal recovers.",
    });

    if (!hasKey) {
      checks.push({
        name: "auth_and_account",
        status: "SKIP",
        http_status: null,
        latency_ms: 0,
        request_id: null,
        observed_at: nowIso(),
        detail: { reason: "SKIP_NO_KEY" },
        raw_error: null,
        remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
      });
      checks.push({
        name: "credits_and_usage",
        status: "SKIP",
        http_status: null,
        latency_ms: 0,
        request_id: null,
        observed_at: nowIso(),
        detail: { reason: "SKIP_NO_KEY" },
        raw_error: null,
        remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
      });
      checks.push({
        name: "reliability",
        status: "SKIP",
        http_status: null,
        latency_ms: 0,
        request_id: null,
        observed_at: nowIso(),
        detail: { reason: "SKIP_NO_KEY" },
        raw_error: null,
        remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
      });
    } else {
      const acctProbe = await this.probeRaw("/v1/account", { withAuth: true });
      const acctOk = acctProbe.httpStatus === 200 && acctProbe.data?.active === true && acctProbe.data?.is_credits_expired !== true;
      checks.push({
        name: "auth_and_account",
        status: acctOk ? "PASS" : "FAIL",
        http_status: acctProbe.httpStatus || null,
        latency_ms: acctProbe.latencyMs,
        request_id: acctProbe.requestId || null,
        observed_at: nowIso(),
        detail: acctProbe.data || null,
        raw_error: acctOk ? null : (acctProbe.networkError || acctProbe.rawBody || `Account check failed (HTTP ${acctProbe.httpStatus})`),
        remediation: acctOk ? null : "Verify/rotate API key or renew expired credits.",
      });

      const usageProbe = await this.probeRaw("/v1/account/usage", { withAuth: true });
      if (usageProbe.httpStatus !== 200 || !usageProbe.data) {
        checks.push({
          name: "credits_and_usage",
          status: "FAIL",
          http_status: usageProbe.httpStatus || null,
          latency_ms: usageProbe.latencyMs,
          request_id: usageProbe.requestId || null,
          observed_at: nowIso(),
          detail: usageProbe.data || null,
          raw_error: usageProbe.networkError || usageProbe.rawBody || `HTTP ${usageProbe.httpStatus}`,
          remediation: "Verify API key and inspect /v1/account/usage.",
        });
      } else {
        const bal = Number(usageProbe.data.balance_credits ?? 0);
        const dailyLimit = Number(usageProbe.data.daily_limit_cr ?? 0);
        const dailyUsage = Number(usageProbe.data.daily_usage_cr ?? 0);
        const exhausted = bal <= 0 || (dailyLimit > 0 && dailyUsage >= dailyLimit);
        const lowOrNear = !exhausted && (bal < 50 || (dailyLimit > 0 && dailyUsage / dailyLimit > 0.9));
        checks.push({
          name: "credits_and_usage",
          status: exhausted ? "FAIL" : lowOrNear ? "WARN" : "PASS",
          http_status: usageProbe.httpStatus,
          latency_ms: usageProbe.latencyMs,
          request_id: usageProbe.requestId || null,
          observed_at: nowIso(),
          detail: usageProbe.data,
          raw_error: exhausted ? `Credits exhausted or daily quota reached (balance_credits=${bal})` : null,
          remediation: exhausted || lowOrNear ? "Top up credits or wait for 00:00 UTC daily quota reset." : null,
        });
      }

      const relProbe = await this.probeRaw("/v1/user/reliability?limit=10", { withAuth: true });
      if (relProbe.httpStatus !== 200 || !relProbe.data) {
        checks.push({
          name: "reliability",
          status: "FAIL",
          http_status: relProbe.httpStatus || null,
          latency_ms: relProbe.latencyMs,
          request_id: relProbe.requestId || null,
          observed_at: nowIso(),
          detail: relProbe.data || null,
          raw_error: relProbe.networkError || relProbe.rawBody || `HTTP ${relProbe.httpStatus}`,
          remediation: "Check /v1/user/reliability and trace request_id.",
        });
      } else {
        const verdict = String(relProbe.data.overall_system_verdict || "").toUpperCase();
        const alerts = Array.isArray(relProbe.data.active_system_alerts) ? relProbe.data.active_system_alerts : [];
        const relStatus = verdict === "UP" && alerts.length === 0
          ? "PASS"
          : (verdict === "DOWN" || verdict === "UNCONFIGURED")
            ? "FAIL"
            : "WARN";
        checks.push({
          name: "reliability",
          status: relStatus,
          http_status: relProbe.httpStatus,
          latency_ms: relProbe.latencyMs,
          request_id: relProbe.requestId || null,
          observed_at: nowIso(),
          detail: {
            overall_system_verdict: verdict,
            active_system_alerts: alerts,
            tenant_request_summary: relProbe.data.tenant_request_summary || null,
          },
          raw_error: relStatus === "PASS" ? null : `System verdict=${verdict}, active_alerts=${alerts.length}`,
          remediation: relStatus === "PASS" ? null : "Check active_system_alerts and trace failing request_ids.",
        });
      }
    }

    const preflightProbe = await this.probeRaw("/v1/execute/preflight", {
      method: "POST",
      body: { source_code: "print(1)", language_id: 204 },
      withAuth: hasKey,
    });
    const preflightOk =
      preflightProbe.httpStatus === 200 &&
      preflightProbe.data?.allowed === true &&
      preflightProbe.data?.verdict === "allowed" &&
      preflightProbe.data?.recommended_backend === "eschaton";
    checks.push({
      name: "preflight_engine",
      status: preflightOk ? "PASS" : "FAIL",
      http_status: preflightProbe.httpStatus || null,
      latency_ms: preflightProbe.latencyMs,
      request_id: preflightProbe.requestId || null,
      observed_at: nowIso(),
      detail: preflightProbe.data || null,
      raw_error: preflightOk ? null : (preflightProbe.networkError || preflightProbe.rawBody || `Unexpected preflight response (HTTP ${preflightProbe.httpStatus})`),
      remediation: preflightOk ? null : "Verify Eschaton preflight / gateway routing.",
    });

    const hasFail = checks.some((c) => c.status === "FAIL");
    const hasWarnOrSkip = checks.some((c) => c.status === "WARN" || c.status === "SKIP");
    const overall_verdict: "HEALTHY" | "DEGRADED" | "FAIL" = hasFail ? "FAIL" : hasWarnOrSkip ? "DEGRADED" : "HEALTHY";

    const report: import("./types.js").DoctorReport = {
      overall_verdict,
      base_url: this.baseUrl,
      observed_at: nowIso(),
      checks,
    };
    if (options.includeEndpoints) {
      const epProbe = await this.probeRaw("/v1/endpoints", { withAuth: false });
      report.endpoints = epProbe.ok ? epProbe.data : { error: epProbe.rawBody || epProbe.networkError, http_status: epProbe.httpStatus };
    }
    return report;
  }

  /**
   * List self-service API keys for the authenticated tenant.
   */
  async listApiKeys(): Promise<any> {
    return this.request("GET", "/v1/auth/keys");
  }

  /**
   * Create a new self-service API key for the authenticated tenant.
   */
  async createApiKey(
    name: string,
    options: { environment?: string; rate_limit_rps?: number } = {}
  ): Promise<any> {
    return this.request("POST", "/v1/auth/keys", { name, ...options });
  }

  /**
   * Revoke a self-service API key owned by the authenticated tenant.
   */
  async revokeApiKey(keyId: string): Promise<any> {
    return this.request("DELETE", `/v1/auth/keys/${encodeURIComponent(keyId)}`);
  }

  /**
   * Refresh the current browser/API session.
   */
  async refreshSession(): Promise<any> {
    return this.request("POST", "/v1/auth/session/refresh");
  }

  /**
   * Issue a short-lived single-use SSE stream ticket.
   */
  async createStreamTicket(scope: "*" | "logs:stream" | "telemetry:stream" = "*"): Promise<{ ticket: string; expires_in?: number }> {
    return this.request("POST", "/v1/auth/stream-ticket", { scope });
  }

  /**
   * List GitHub repositories accessible via the tenant's connected GitHub OAuth account.
   */
  async listGitHubRepos(): Promise<any> {
    return this.request("GET", "/v1/github/repos");
  }

  /**
   * List branches for a GitHub repository via the tenant's connected GitHub OAuth account.
   */
  async listGitHubBranches(owner: string, repo: string): Promise<any> {
    return this.request(
      "GET",
      `/v1/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`
    );
  }
}

export interface AgentEnvUpOptions {
  name?: string;
  base_env_id?: string;
  project_id?: string;
  parent_branch?: string;
  branch_name?: string;
  runtime?: string;
  template?: string;
  /** Selective engines (subset of the six); env vars are injected only for these. */
  databases?: Array<"postgres" | "mysql" | "sqlite" | "mongodb" | "redis" | "qdrant">;
  db_projects?: Record<string, string>;
  isolationMode?: import("./types.js").IsolationMode;
  isolation_mode?: import("./types.js").IsolationMode;
  executionMode?: import("./types.js").ExecutionMode;
  execution_mode?: import("./types.js").ExecutionMode;
  grants?: import("./types.js").LabGrant[];
}

export interface AgentEnvUpResult {
  env_id: string;
  name?: string;
  project_id?: string;
  branch_id?: string;
  branch_name?: string;
  preview_url: string;
  db_urls: Record<string, string>;
  pty_ticket: string;
  pty_ticket_error?: string;
  created_at?: string;
}

export interface AgentEnvCheckpointResult {
  checkpoint_id: string;
  env_id: string;
  app_branch: string;
  app_branch_id?: string;
  db_checkpoints: Record<string, any>;
  created_at: string;
}

export interface AgentEnvRollbackResult {
  env_id: string;
  checkpoint_id: string;
  status: string;
  partial_failure: boolean;
  app_restored: boolean;
  app_error?: string;
  db_results: Record<string, { restored: boolean; error?: string; db_url?: string }>;
}

export interface AgentEnvSpeculateCandidate {
  id?: string;
  name?: string;
  patch?: string;
  files?: Record<string, string>;
  command?: string;
  language?: string;
  language_id?: number;
  source_code?: string;
  suite?: string;
  test_cases?: any[];
}

export interface AgentEnvSpeculateOptions {
  base_env_id: string;
  verify_command?: string;
  eschaton_suite?: string;
  test_cases?: any[];
  keep_winner?: boolean;
  timeout_sec?: number;
  candidates: AgentEnvSpeculateCandidate[];
}

export interface AgentEnvSpeculateResult {
  base_env_id: string;
  winner_branch_id: string;
  winner_candidate_id: string;
  winner_env_id?: string;
  winner_preview_url?: string;
  winner_db_urls?: Record<string, string>;
  results: Array<{
    candidate_id: string;
    branch_id?: string;
    branch_name?: string;
    env_id?: string;
    preview_url?: string;
    db_urls?: Record<string, string>;
    passed: boolean;
    exit_code: number;
    stdout?: string;
    stderr?: string;
    eschaton_grade?: any;
    duration_ms: number;
    error?: string;
    torn_down: boolean;
    teardown_error?: string;
  }>;
}

const AGENT_ENV_DB_ENGINES = ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"];

function assertAgentEnvDatabases(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((d) => !AGENT_ENV_DB_ENGINES.includes(String(d).toLowerCase()))) {
    throw new ThanatonError(`databases must be a subset of ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"]; got ${JSON.stringify(value)}.`);
  }
}

export class AgentEnvManager {
  constructor(private readonly client: ThanatonClient) {}

  async up(options: AgentEnvUpOptions = {}): Promise<AgentEnvUpResult> {
    const isoMode = options.isolationMode ?? options.isolation_mode;
    const execMode = options.executionMode ?? options.execution_mode;
    assertIsolationMode(isoMode);
    assertExecutionMode(execMode);
    assertLabGrants(options.grants);
    assertAgentEnvDatabases(options.databases);
    const payload: Record<string, any> = { ...options };
    delete payload.isolationMode;
    delete payload.executionMode;
    if (isoMode !== undefined) payload.isolation_mode = isoMode;
    if (execMode !== undefined) payload.execution_mode = execMode;
    return this.client.request<AgentEnvUpResult>("POST", "/v1/agent-env/up", payload);
  }

  async get(envId: string): Promise<AgentEnvUpResult> {
    const id = String(envId || "").trim();
    if (!id) {
      throw new ThanatonError("envId is required");
    }
    return this.client.request<AgentEnvUpResult>(
      "GET",
      `/v1/agent-env/${encodeURIComponent(id)}`
    );
  }

  async checkpoint(envId: string): Promise<AgentEnvCheckpointResult> {
    const id = String(envId || "").trim();
    if (!id) {
      throw new ThanatonError("envId is required");
    }
    return this.client.request<AgentEnvCheckpointResult>(
      "POST",
      `/v1/agent-env/${encodeURIComponent(id)}/checkpoint`,
      {}
    );
  }

  async rollback(envId: string, checkpointId: string): Promise<AgentEnvRollbackResult> {
    const id = String(envId || "").trim();
    const ckpt = String(checkpointId || "").trim();
    if (!id || !ckpt) {
      throw new ThanatonError("envId and checkpointId are required");
    }
    return this.client.request<AgentEnvRollbackResult>(
      "POST",
      `/v1/agent-env/${encodeURIComponent(id)}/rollback`,
      { checkpoint_id: ckpt }
    );
  }

  async speculate(options: AgentEnvSpeculateOptions): Promise<AgentEnvSpeculateResult> {
    if (!options || !String(options.base_env_id || "").trim()) {
      throw new ThanatonError("base_env_id is required");
    }
    if (!Array.isArray(options.candidates) || options.candidates.length === 0) {
      throw new ThanatonError("at least one candidate is required");
    }
    if (options.candidates.length > 16) {
      throw new ThanatonError("maximum 16 candidates per speculation run");
    }
    return this.client.request<AgentEnvSpeculateResult>("POST", "/v1/agent-env/speculate", options);
  }
}
