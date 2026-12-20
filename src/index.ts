#!/usr/bin/env node
/**
 * Thanaton Model Context Protocol (MCP) Server
 * Copy-deployment sandboxes and execution fabric for AI coding agents (design-partner preview). No latency is published by this server.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import * as crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";
import { checkTenantScope, validateTenantIdentifier } from "./tenant-scope.js";
import {
  buildMongoShellQuery,
  buildRlsPolicySql,
  extractResponseWarnings,
  getHeaderCaseInsensitive,
  hasIdempotencyHeader,
  isGatewayPostRetrySafe,
  MAX_API_RESPONSE_BYTES,
  MAX_ERROR_BODY_BYTES,
  MAX_PROBE_RESPONSE_BYTES,
  readResponseTextBounded,
  sanitizeOutboundHeaders,
  validateBaseUrl,
  validateBoundedInteger,
  validateHttpUrl,
  validateIdempotencyKey,
  validateOptionalCommand,
  validateProjectIdentifier,
  validateQdrantPath,
  validateRequestId,
  validateRlsExpression,
} from "./security-guards.js";
import {
  ALLOWED_FRONTEND_MODES,
  ALLOWED_LAB_PROFILES,
  buildAutofreezeRequest,
  buildCreateLabBranchRequest,
  buildFreezeLabBranchRequest,
  buildGradeLabBranchRequest,
  buildResetLabBranchRequest,
  buildSchemaPoolStatusRequest,
  buildWarmSchemaPoolRequest,
  CourseLabHttpRequest,
  validateFilesDiffPath,
  validateStarterFiles,
} from "./tools/course-labs.js";
import { attachToolAnnotations } from "./tools/annotations.js";
import {
  boundPayloadForMcp,
  scrubSecretsDeep,
  scrubSecretsInString,
} from "./tools/secret-scrubber.js";
import {
  isToolInActiveFilter,
  parseToolSuiteFilter,
} from "./tools/tool-filter.js";
import {
  executeQuickstartLab,
  verifyWebhookReceiptOffline,
} from "./tools/workflows.js";
import {
  buildEschatonAdminWorkersRequest,
  buildEschatonDiagnosticsRequest,
  ESCHATON_WAVE9_TOOLS,
  formatEschatonDiagnosticOutput,
  formatEschatonMeshNodesOutput,
  formatEschatonWorkersOutput,
} from "./tools/eschaton.js";
import {
  buildLabCheckpointsRequest,
  buildLabCompareProbeRequest,
  buildLabXrayRequest,
  buildSandboxIsolationRequest,
  formatLabCheckpointsOutput,
  formatLabCompareProbeOutput,
  formatLabXrayOutput,
  formatSandboxIsolationOutput,
  THANATON_TOOL_ALIASES,
  THANATON_WAVE9_TOOLS,
} from "./tools/thanaton.js";
import {
  buildAutofreezePolicyRequest,
  buildDbRowDiffRequest,
  buildDbWalFlushRequest,
  buildDbWarmPoolRequest,
  formatAutofreezePolicyOutput,
  formatDbRowDiffOutput,
  formatDbWalFlushOutput,
  formatDbWarmPoolOutput,
  MNEMON_TOOL_ALIASES,
  MNEMON_WAVE9_TOOLS,
} from "./tools/mnemon.js";

const CANONICAL_BASE_URL = "https://nephis.theeducode.com";
const MCP_SERVER_VERSION = "1.1.3";
const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 nephis-mcp-server/${MCP_SERVER_VERSION}`;

function resolveGatewayUrl(): string {
  const envUrl =
    process.env.NEPHIS_GATEWAY_URL ||
    process.env.NEPHIS_BASE_URL ||
    process.env.NEPHIS_API_URL ||
    process.env.CIEL_BASE_URL;
  return validateBaseUrl(envUrl, CANONICAL_BASE_URL, "127.0.0.1:8080");
}

const NEPHIS_GATEWAY_URL = resolveGatewayUrl();
const NEPHIS_BASE_URL = NEPHIS_GATEWAY_URL;
const THANATON_API_URL = validateBaseUrl(process.env.THANATON_API_URL, NEPHIS_GATEWAY_URL, "127.0.0.1:8080");
const ESCHATON_API_URL = validateBaseUrl(process.env.ESCHATON_API_URL, NEPHIS_GATEWAY_URL, "127.0.0.1:8080");

const ACTIVE_TOOL_FILTER = parseToolSuiteFilter();

// Guard: Scrub secrets from stderr logs and route console.log to stderr so MCP JSON-RPC stdout is never corrupted
const rawConsoleError = console.error.bind(console);
console.error = (...args: any[]) => {
  const scrubbed = args.map((arg) => {
    if (typeof arg === "string") return scrubSecretsInString(arg);
    if (arg instanceof Error) return scrubSecretsInString(arg.stack || arg.message);
    return scrubSecretsDeep(arg);
  });
  rawConsoleError(...scrubbed);
};
console.log = (...args: any[]) => {
  console.error(...args);
};

function getCredentialsPath(): string {
  return path.join(os.homedir(), ".nephis", "credentials.json");
}

function loadStoredCredentials(): any {
  const credPath = getCredentialsPath();
  if (fs.existsSync(credPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(credPath, "utf-8"));
      if (data && data.api_key) return data;
    } catch {}
  }
  return null;
}

function saveCredentials(data: any): void {
  const credDir = path.join(os.homedir(), ".nephis");
  if (!fs.existsSync(credDir)) {
    fs.mkdirSync(credDir, { recursive: true, mode: 0o700 });
  }
  const credPath = path.join(credDir, "credentials.json");
  const tempPath = path.join(credDir, `credentials.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tempPath, credPath);
  } catch (err) {
    try { fs.unlinkSync(tempPath); } catch {}
    throw err;
  }
  try {
    fs.chmodSync(credPath, 0o600);
    fs.chmodSync(credDir, 0o700);
  } catch {}
}

async function getEschatonApiKey(): Promise<string> {
  const configured = (process.env.ESCHATON_API_KEY || process.env.NEPHIS_API_KEY || "").trim();
  if (configured) return requireEschatonKeyScope(configured);
  const stored = loadStoredCredentials();
  const storedKey = String(stored?.api_key || "").trim();
  if (storedKey) return requireEschatonKeyScope(storedKey);
  throw new Error("Set ESCHATON_API_KEY or a scoped NEPHIS_API_KEY to use Eschaton tools.");
}

function requireEschatonKeyScope(apiKey: string): string {
  // The gateway is the authority on key validity/scope (it returns 401 for
  // unknown keys). A local prefix allowlist here rejected gateway-valid keys
  // (e.g. the seeded master tenant key) before any request was made, making
  // every eschaton_* tool unusable for those callers. Only require non-empty.
  if (!apiKey) {
    throw new Error("Set ESCHATON_API_KEY or NEPHIS_API_KEY to use Eschaton tools.");
  }
  return apiKey;
}

async function getOrResolveApiKey(): Promise<string> {
  // 1. Check environment variables: NEPHIS_API_KEY -> CIEL_API_KEY -> THANATON_API_KEY
  const envKey = process.env.NEPHIS_API_KEY || process.env.CIEL_API_KEY || process.env.THANATON_API_KEY;
  if (envKey && envKey.trim()) {
    return envKey.trim();
  }

  // 2. Check ~/.nephis/credentials.json
  const stored = loadStoredCredentials();
  if (stored && stored.api_key) {
    return String(stored.api_key);
  }

  return "";
}

// In-memory registry for sandboxes tracked by this MCP session
interface SessionSandbox {
  id: string;
  runtime: string;
  state: "running" | "sleeping" | "frozen" | "destroyed";
  memoryMb: number;
  hasDb: boolean;
  dbUrl?: string;
  createdAt: string;
}

const MAX_LOCAL_SANDBOXES = 500;
const localSandboxes = new Map<string, SessionSandbox>();

function trackLocalSandbox(sandbox: SessionSandbox): void {
  if (!sandbox.id) return;
  if (localSandboxes.size >= MAX_LOCAL_SANDBOXES && !localSandboxes.has(sandbox.id)) {
    const oldestKey = localSandboxes.keys().next().value;
    if (oldestKey !== undefined) {
      localSandboxes.delete(oldestKey);
    }
  }
  localSandboxes.set(sandbox.id, sandbox);
}

function isHttpApiError(err: any): boolean {
  // Let McpApiError bubble to the top-level structured JSON error envelope
  // (status_code, request_id, service, error_code, raw_body, remediation).
  return Boolean(err) && !(err instanceof McpApiError);
}

function normalizeIsolationMode(raw: unknown): { value?: "logical" | "process"; error?: string } {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { value: "logical" };
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "logical" || normalized === "database") {
    return { value: "logical" };
  }
  if (normalized === "process") {
    return { value: "process" };
  }
  return {
    error: `Error: invalid 'isolation_mode' '${String(raw)}'. Allowed values: 'logical' (default, all tiers) or 'process' (paid tiers only).`,
  };
}

function validateExecutionMode(raw: unknown): { value?: "sandbox"; error?: string } {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { value: "sandbox" };
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "sandbox") {
    return { value: "sandbox" };
  }
  if (normalized === "vm" || normalized === "microvm") {
    return {
      error: `Error: execution_mode '${String(raw)}' is deprecated and dropped (400). Use execution_mode: 'sandbox'.`,
    };
  }
  return {
    error: `Error: invalid 'execution_mode' '${String(raw)}'. Only 'sandbox' is supported.`,
  };
}

function remediationForStatus(status: number, rawBody?: string, retryAfter?: string): string {
  const bodyLower = (rawBody || "").toLowerCase();
  if (status === 400) {
    if (bodyLower.includes("vm") || bodyLower.includes("microvm") || bodyLower.includes("execution_mode")) {
      return "Legacy 'vm'/'microvm' execution_mode is dropped. Retry with execution_mode: 'sandbox'.";
    }
    if (bodyLower.includes("isolation_mode")) {
      return "Invalid isolation_mode. Use 'logical' (default, all tiers) or 'process' (paid tiers only).";
    }
    if (bodyLower.includes("lab_profile")) {
      return "Invalid lab_profile. Allowed values: 'browser_zero', 'request_pooled', 'checkpoint_lean', 'dedicated'.";
    }
    if (bodyLower.includes("frontend_mode")) {
      return "Invalid frontend_mode. Allowed values: 'browser_react', 'server'.";
    }
    if (bodyLower.includes("files_diff")) {
      return "Invalid files_diff. Use clean relative paths only (no '..', leading '/', backslashes, or control characters).";
    }
    return "Validation error (400). Verify required arguments, enum values (lab_profile, frontend_mode, isolation_mode: 'logical'|'process', execution_mode: 'sandbox'), and payload syntax.";
  }
  if (status === 401) {
    return "Unauthorized (401). Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify identity via nephis_account or nephisctl whoami.";
  }
  if (status === 402) {
    if (bodyLower.includes("process") || bodyLower.includes("isolation") || bodyLower.includes("tier")) {
      return "Tier upgrade required (402): isolation_mode 'process' requires a paid tier. Retry with isolation_mode: 'logical' or upgrade your plan.";
    }
    if (bodyLower.includes("insufficient credits") || bodyLower.includes("payment_required") || bodyLower.includes("credit")) {
      return "Zero-credit lockout (402 payment_required): tenant credit balance is exhausted. Inspect balance via nephis_get_wallet / nephis_account and top up credits before retrying.";
    }
    return "Credits exhausted or paid tier required (402). Inspect balance via nephis_account / nephis_account_usage and top up or switch to isolation_mode: 'logical'.";
  }
  if (status === 403) {
    if (bodyLower.includes("process") || bodyLower.includes("isolation") || bodyLower.includes("free")) {
      return "Forbidden (403): isolation_mode 'process' is restricted to paid tiers. Retry with isolation_mode: 'logical' or upgrade your tier.";
    }
    if (bodyLower.includes("fork_read") || bodyLower.includes("grade")) {
      return "Forbidden (403): database_grants scope 'fork_read' allows branching/running only; grading requires 'fork_grade' scope and targeting your own branch (not main).";
    }
    return "Forbidden (403). Verify tenant ownership, tier entitlements, grant scope (fork_read vs fork_grade), or NEPHIS_ADMIN_SECRET for fleet tools.";
  }
  if (status === 404) {
    return "Resource or endpoint not found (404). Verify tenant_id, project_id, branch_id, and endpoint path.";
  }
  if (status === 409) {
    return "Conflict (409). The branch, slug, or resource already exists or is in a conflicting state; choose a unique name or inspect existing resources first.";
  }
  if (status === 429) {
    return retryAfter
      ? `Rate limit exceeded (429). Respect Retry-After (${retryAfter}s) before retrying.`
      : "Rate limit exceeded (429). Respect Retry-After header before retrying.";
  }
  if (status === 501) {
    return "Not implemented (501): this capability or runtime mode is not enabled on the current deployment. Do not retry unchanged; switch to a supported mode such as 'sandbox'.";
  }
  if (status === 502) {
    return "Bad gateway (502) from upstream proxy. Capture request_id, inspect nephis_health / nephis_readyz, and retry idempotent calls.";
  }
  if (status === 503) {
    const retryHint = retryAfter ? ` Retry after ${retryAfter}s (Retry-After header).` : " Retry with backoff.";
    if (bodyLower.includes("telemetry_unavailable")) {
      return `Telemetry unavailable (503 telemetry_unavailable): live pacing telemetry backend is temporarily unreachable. No synthetic metrics are emitted.${retryHint}`;
    }
    if (bodyLower.includes("node_draining") || bodyLower.includes("draining")) {
      return `Upstream node draining (503 NODE_DRAINING): worker or gateway node is draining for evacuation.${retryHint}`;
    }
    if (bodyLower.includes("overloaded")) {
      return `Execution queue overloaded (503 OVERLOADED): upstream execution fabric is saturated.${retryHint}`;
    }
    if (bodyLower.includes("billing_unavailable")) {
      return `Credit ledger unavailable (503 billing_unavailable): execution was not started.${retryHint}`;
    }
    if (bodyLower.includes("maintenance")) {
      return "Maintenance shield active (503): gateway is in maintenance mode. Retry after maintenance completes or check admin maintenance status.";
    }
    return `Service unavailable or upstream degraded (503). Inspect nephis_readyz or nephis_reliability.${retryHint}`;
  }
  if (status >= 500) {
    return "Upstream server error (5xx). Capture request_id and check nephis_reliability / nephis_health.";
  }
  return "Verify request parameters and try again.";
}

class McpApiError extends Error {
  statusCode: number;
  requestId: string;
  service: string;
  retryAfter?: string;
  rawBody: string;
  rawBodyTruncated?: boolean;
  rawBodyBytes?: number;
  remediation: string;
  errorCode?: string;
  durationMs?: number;
  warnings?: string[];

  constructor(opts: {
    message: string;
    statusCode: number;
    requestId?: string;
    service: string;
    retryAfter?: string;
    rawBody: string;
    rawBodyTruncated?: boolean;
    rawBodyBytes?: number;
    remediation?: string;
    errorCode?: string;
    durationMs?: number;
    warnings?: string[];
  }) {
    super(opts.message);
    this.name = "McpApiError";
    this.statusCode = opts.statusCode;
    this.requestId = opts.requestId || "";
    this.service = opts.service;
    this.retryAfter = opts.retryAfter || undefined;
    this.rawBody = opts.rawBody;
    this.rawBodyTruncated = opts.rawBodyTruncated;
    this.rawBodyBytes = opts.rawBodyBytes;
    this.remediation = opts.remediation || remediationForStatus(opts.statusCode, opts.rawBody, opts.retryAfter);
    this.errorCode = opts.errorCode;
    this.durationMs = opts.durationMs;
    this.warnings = opts.warnings && opts.warnings.length > 0 ? opts.warnings : undefined;
  }
}

interface ToolCallTraceContext {
  toolRequestId: string;
  startedAt: number;
  lastRequestId: string;
  warnings: string[];
}

const toolTraceStorage = new AsyncLocalStorage<ToolCallTraceContext>();

function generateRequestId(prefix: string = "mcp"): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function ensureOutboundRequestId(headers: Record<string, string>): string {
  const existing = getHeaderCaseInsensitive(headers, "X-Request-ID");
  if (existing) {
    return existing;
  }
  const reqId = generateRequestId("mcp");
  headers["X-Request-ID"] = reqId;
  return reqId;
}

function recordToolTrace(requestId: string, warnings: string[]): void {
  const store = toolTraceStorage.getStore();
  if (!store) return;
  if (requestId) {
    store.lastRequestId = requestId;
  }
  for (const w of warnings) {
    if (w && !store.warnings.includes(w)) {
      store.warnings.push(w);
    }
  }
}

async function parseApiResponse(
  res: Response,
  serviceName: string,
  reqCtx?: { requestId?: string; durationMs?: number }
): Promise<any> {
  const reqId =
    res.headers.get("x-request-id") ||
    res.headers.get("X-Request-ID") ||
    reqCtx?.requestId ||
    "";
  const durationMs = reqCtx?.durationMs;
  const nephisEnv = res.headers.get("x-nephis-env") || res.headers.get("X-Nephis-Env") || "";
  const latencyUs = res.headers.get("x-gateway-latency-us") || res.headers.get("X-Gateway-Latency-Us") || "";
  let retryAfter = res.headers.get("retry-after") || res.headers.get("Retry-After") || "";
  const thanatonNodeId = res.headers.get("x-thanaton-node-id") || res.headers.get("X-Thanaton-Node-ID") || "";
  const thanatonOverspillTarget = res.headers.get("x-thanaton-overspill-target") || res.headers.get("X-Thanaton-Overspill-Target") || "";
  const thanatonOverspillReason = res.headers.get("x-thanaton-overspill-reason") || res.headers.get("X-Thanaton-Overspill-Reason") || "";
  const mnemonOverspillPeer = res.headers.get("x-mnemon-overspill-peer") || res.headers.get("X-Mnemon-Overspill-Peer") || "";

  if (!res.ok) {
    let rawText = "";
    let rawBodyTruncated = false;
    let rawBodyBytes = 0;
    try {
      const readRes = await readResponseTextBounded(res, MAX_ERROR_BODY_BYTES);
      rawText = readRes.text;
      rawBodyTruncated = readRes.truncated;
      rawBodyBytes = readRes.totalBytes;
    } catch (readErr: any) {
      rawText = `[error body stream failed: ${readErr?.message || String(readErr)}]`;
    }
    let errorCode: string | undefined;
    let parsedErr: any = undefined;
    if (!rawBodyTruncated) {
      try {
        parsedErr = JSON.parse(rawText);
        if (parsedErr && typeof parsedErr === "object") {
          errorCode = parsedErr.error_code || parsedErr.code || (typeof parsedErr.error === "string" && parsedErr.error.length <= 64 ? parsedErr.error : undefined);
          if (!retryAfter && (parsedErr.retry_after !== undefined || parsedErr.retry_after_seconds !== undefined)) {
            retryAfter = String(parsedErr.retry_after ?? parsedErr.retry_after_seconds);
          }
        }
      } catch {}
    }
    const errWarnings = extractResponseWarnings(res.headers, parsedErr);
    recordToolTrace(reqId, errWarnings);
    const tracePart = reqId ? `, request_id=${reqId}` : "";
    throw new McpApiError({
      message: `${serviceName} API error (${res.status}${tracePart}): ${rawText || res.statusText}`,
      statusCode: res.status,
      requestId: reqId,
      service: serviceName,
      retryAfter: retryAfter || undefined,
      rawBody: rawText || res.statusText || "",
      rawBodyTruncated: rawBodyTruncated || undefined,
      rawBodyBytes: rawBodyTruncated ? rawBodyBytes : undefined,
      errorCode,
      durationMs,
      warnings: errWarnings,
    });
  }

  let rawText: string;
  try {
    const readRes = await readResponseTextBounded(res, MAX_API_RESPONSE_BYTES);
    if (readRes.truncated) {
      throw new Error(
        `${serviceName} response exceeded ${MAX_API_RESPONSE_BYTES} byte limit (HTTP ${res.status}${reqId ? `, request_id=${reqId}` : ""}).`
      );
    }
    rawText = readRes.text;
  } catch (readErr: any) {
    if (readErr instanceof Error && readErr.message.includes("byte limit")) {
      throw readErr;
    }
    throw new Error(
      `${serviceName} response stream error (HTTP ${res.status}${reqId ? `, request_id=${reqId}` : ""}): ${readErr?.message || String(readErr)}`
    );
  }

  let data: any = undefined;
  let isJson = false;
  if (rawText.trim()) {
    try {
      data = JSON.parse(rawText);
      isJson = true;
    } catch {
      isJson = false;
    }
  }

  const warnings = extractResponseWarnings(res.headers, isJson ? data : undefined);
  recordToolTrace(reqId, warnings);

  const traceObj: Record<string, any> = {
    http_status: res.status,
    ...(reqId ? { request_id: reqId } : {}),
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    ...(nephisEnv ? { env: nephisEnv } : {}),
    ...(latencyUs ? { gateway_latency_us: Number(latencyUs) || latencyUs } : {}),
    ...(thanatonNodeId ? { node_id: thanatonNodeId } : {}),
    ...(thanatonOverspillTarget ? { overspill_target: thanatonOverspillTarget } : {}),
    ...(thanatonOverspillReason ? { overspill_reason: thanatonOverspillReason } : {}),
    ...(mnemonOverspillPeer ? { overspill_peer: mnemonOverspillPeer } : {}),
    ...(warnings.length > 0 ? { warnings, _warnings: warnings } : {}),
  };

  if (!rawText.trim()) {
    return {
      ok: true,
      ...(warnings.length > 0 ? { warnings } : {}),
      _trace: traceObj,
    };
  }

  if (!isJson) {
    return {
      raw_text: rawText,
      ...(warnings.length > 0 ? { warnings } : {}),
      _trace: traceObj,
    };
  }

  if (data && typeof data === "object" && !Array.isArray(data)) {
    return {
      ...data,
      ...(thanatonNodeId && !data.node_id ? { node_id: thanatonNodeId } : {}),
      ...(thanatonOverspillTarget && !data.overspill_target ? { overspill_target: thanatonOverspillTarget } : {}),
      ...(thanatonOverspillReason && !data.overspill_reason ? { overspill_reason: thanatonOverspillReason } : {}),
      ...(mnemonOverspillPeer && !data.overspill_peer ? { overspill_peer: mnemonOverspillPeer } : {}),
      ...(warnings.length > 0 && !Array.isArray(data.warnings) ? { warnings } : {}),
      _trace: traceObj,
    };
  }
  if (Array.isArray(data)) {
    Object.defineProperty(data, "_trace", {
      value: traceObj,
      enumerable: false,
      configurable: true,
    });
  }
  return data;
}

async function callGatewayApi(endpoint: string, options: RequestInit = {}): Promise<any> {
  const url = `${NEPHIS_GATEWAY_URL}${endpoint}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
    ...sanitizeOutboundHeaders(options.headers as Record<string, string> | undefined),
  };

  const apiKey = await getOrResolveApiKey();
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
    headers["X-API-Key"] = apiKey;
  }

  const methodUpper = (options.method || "GET").toUpperCase();
  const postRetrySafe = methodUpper === "POST" && isGatewayPostRetrySafe(endpoint);
  if (postRetrySafe && !hasIdempotencyHeader(headers)) {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const canRetry =
    ["GET", "HEAD", "DELETE"].includes(methodUpper) ||
    (postRetrySafe && hasIdempotencyHeader(headers));

  const requestId = ensureOutboundRequestId(headers);
  recordToolTrace(requestId, []);

  for (let attempt = 0; attempt < 2; attempt++) {
    const reqStarted = Date.now();
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(65000),
        ...options,
        headers,
      });
      return await parseApiResponse(res, "Nephis Gateway", {
        requestId,
        durationMs: Date.now() - reqStarted,
      });
    } catch (err: any) {
      if (err instanceof McpApiError) {
        throw err;
      }
      if (canRetry && attempt === 0 && (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed") || err.name === "TimeoutError")) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      if (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed")) {
        throw new Error(
          `Cannot reach Nephis gateway at ${NEPHIS_GATEWAY_URL}. Ensure network connectivity or check service status.`
        );
      }
      if (err.name === "TimeoutError") {
        throw new Error(`Nephis Gateway API timeout after 65000ms calling ${endpoint} (method ${methodUpper}).`);
      }
      throw err;
    }
  }
}

async function callThanatonApi(endpoint: string, options: RequestInit = {}): Promise<any> {
  const url = `${THANATON_API_URL}${endpoint}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
    ...sanitizeOutboundHeaders(options.headers as Record<string, string> | undefined),
  };

  const apiKey = await getOrResolveApiKey();
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
    headers["X-API-Key"] = apiKey;
  }
  // One Idempotency-Key per logical POST (generated once, before the retry
  // loop) makes a retried create safe: the gateway replays instead of
  // provisioning a duplicate sandbox/project/branch.
  const methodUpper = (options.method || "GET").toUpperCase();
  if (methodUpper === "POST" && !hasIdempotencyHeader(headers)) {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const canRetry = ["GET", "HEAD", "DELETE"].includes(methodUpper) || hasIdempotencyHeader(headers);

  const requestId = ensureOutboundRequestId(headers);
  recordToolTrace(requestId, []);

  for (let attempt = 0; attempt < 2; attempt++) {
    const reqStarted = Date.now();
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(65000),
        ...options,
        headers,
      });

      return await parseApiResponse(res, "Thanaton", {
        requestId,
        durationMs: Date.now() - reqStarted,
      });
    } catch (err: any) {
      if (err instanceof McpApiError) {
        throw err;
      }
      if (canRetry && attempt === 0 && (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed") || err.name === "TimeoutError")) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      if (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed")) {
        throw new Error(
          `Cannot reach Nephis gateway at ${THANATON_API_URL}. Ensure network connectivity or check service status.`
        );
      }
      if (err.name === "TimeoutError") {
        throw new Error(`Thanaton API timeout after 65000ms calling ${endpoint} (method ${methodUpper}). The request may still be processing server-side; retry with the same arguments to check result before creating duplicates.`);
      }
      throw err;
    }
  }
}

const CANONICAL_MNEMON_URL = "https://db.theeducode.com";
const _customGatewayOverride =
  NEPHIS_GATEWAY_URL !== CANONICAL_BASE_URL ? NEPHIS_GATEWAY_URL : "";
const MNEMON_API_URL = validateBaseUrl(
  process.env.MNEMON_API_URL,
  _customGatewayOverride || CANONICAL_MNEMON_URL,
  "127.0.0.1:9090"
);

const MNEMON_DIRECT_URL = validateBaseUrl(
  process.env.MNEMON_DIRECT_URL || process.env.MNEMON_URL,
  _customGatewayOverride || CANONICAL_MNEMON_URL
);

async function callMnemonApi(endpoint: string, options: RequestInit = {}): Promise<any> {
  const envMnemon = process.env.MNEMON_DIRECT_URL || process.env.MNEMON_URL;
  const isMultiEngine = endpoint.startsWith("/v1/redis/") ||
                        endpoint.startsWith("/v1/mongodb/") ||
                        endpoint.startsWith("/v1/sqlite/") ||
                        endpoint.startsWith("/v1/qdrant/") ||
                        endpoint.startsWith("/v1/tenants/") ||
                        endpoint.startsWith("/v1/admin/") ||
                        endpoint.startsWith("/v1/metrics/");
  const base = envMnemon
    ? validateBaseUrl(envMnemon, MNEMON_DIRECT_URL)
    : (isMultiEngine ? MNEMON_DIRECT_URL : MNEMON_API_URL);
  let routedEndpoint = endpoint;
  try {
    const parsedHost = new URL(base).hostname.toLowerCase();
    const isMnemonHost = parsedHost.startsWith("db.") || parsedHost.startsWith("mnemon.");
    if (!isMnemonHost && (endpoint === "/v1/projects" || endpoint.startsWith("/v1/projects/"))) {
      routedEndpoint = `/db/api${endpoint}`;
    }
  } catch {}
  const url = `${base}${routedEndpoint}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
    ...sanitizeOutboundHeaders(options.headers as Record<string, string> | undefined),
  };

  const apiKey = await getOrResolveApiKey();
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
    headers["X-API-Key"] = apiKey;
  }
  const methodUpper = (options.method || "GET").toUpperCase();
  if (methodUpper === "POST" && !hasIdempotencyHeader(headers)) {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const canRetry = ["GET", "HEAD", "DELETE"].includes(methodUpper) || hasIdempotencyHeader(headers);

  const requestId = ensureOutboundRequestId(headers);
  recordToolTrace(requestId, []);

  for (let attempt = 0; attempt < 2; attempt++) {
    const reqStarted = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(65000), ...options, headers });
      return await parseApiResponse(res, "Mnemon", {
        requestId,
        durationMs: Date.now() - reqStarted,
      });
    } catch (err: any) {
      if (err instanceof McpApiError) {
        throw err;
      }
      if (canRetry && attempt === 0 && (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed") || err.name === "TimeoutError")) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      if (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed")) {
        throw new Error(`Cannot reach Nephis database gateway at ${base}. Ensure network connectivity or check service status.`);
      }
      if (err.name === "TimeoutError") {
        throw new Error(`Mnemon API timeout after 65000ms calling ${endpoint} (method ${methodUpper}). The request may still be processing server-side; check state before retrying creates.`);
      }
      throw err;
    }
  }
}

async function callEschatonApi(endpoint: string, options: RequestInit = {}): Promise<any> {
  const url = `${ESCHATON_API_URL}${endpoint}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
    ...sanitizeOutboundHeaders(options.headers as Record<string, string> | undefined),
  };

  const apiKey = await getEschatonApiKey();
  headers["Authorization"] = `Bearer ${apiKey}`;
  headers["X-API-Key"] = apiKey;
  const methodUpper = (options.method || "GET").toUpperCase();
  const eschatonPath = endpoint.split("?")[0];
  if (
    methodUpper === "POST" &&
    (eschatonPath === "/v1/execute" || eschatonPath === "/v1/submissions" || eschatonPath === "/v1/batch") &&
    !hasIdempotencyHeader(headers)
  ) {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }

  const requestId = ensureOutboundRequestId(headers);
  recordToolTrace(requestId, []);
  const reqStarted = Date.now();

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(65000), ...options, headers });
    return await parseApiResponse(res, "Eschaton", {
      requestId,
      durationMs: Date.now() - reqStarted,
    });
  } catch (err: any) {
    if (err instanceof McpApiError) {
      throw err;
    }
    if (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed")) {
      throw new Error(`Cannot reach Nephis gateway at ${ESCHATON_API_URL}. Ensure network connectivity or check service status.`);
    }
    if (err.name === "TimeoutError") {
      throw new Error(`Eschaton API timeout after 65000ms calling ${endpoint} (method ${methodUpper}).`);
    }
    throw err;
  }
}

// Capability gate. A tool that is still defined but whose provider route is a
// stub, 501/503, retired, or returns fabricated success must not be offered to
// buyers. The launch surface is an explicit ALLOWLIST: a tool must have both a
// passing live wiring test and prior physical proof before it is discoverable.
// Everything else is gated fail-closed — it is absent from discovery AND from
// dispatch, with an honest error instead of a dead-end or invented result.
// See docs/platform/LAUNCH_TOOL_LIST.md for evidence and the re-enable checklist.
const ENABLED_TOOLS = new Set<string>([
  // Identity, billing & observability
  "command_events",
  "nephis_whoami",
  "nephis_get_wallet",
  "nephis_list_invoices",
  "nephis_user_metrics",
  "nephis_reliability",
  "nephis_health",
  "nephis_readyz",
  "nephis_account",
  "nephis_account_usage",
  "nephis_account_activity",
  "nephis_api_key_usage",
  "nephis_user_quotas",
  "nephis_recent_logs",
  "nephis_trace_request",
  "nephis_endpoints",
  "nephis_rate_card",
  "nephis_report_client_log",
  "nephis_doctor",
  // Eschaton execution suites
  "eschaton_execute_suite",
  "eschaton_preflight_check",
  "eschaton_complexity_profile",
  "eschaton_sanitize_check",
  "eschaton_dbms_eval",
  "eschaton_fileio_eval",
  "eschaton_special_judge",
  // Sandbox / project records and telemetry
  "thanaton_exec_command",
  "thanaton_spawn_sandbox",
  "thanaton_list_projects",
  "thanaton_list_deployments",
  "thanaton_get_logs",
  "thanaton_deployment_status",
  "thanaton_inspect_environments",
  "thanaton_project_metrics",
  "thanaton_sandbox_telemetry",
  "thanaton_fleet_metrics",
  "thanaton_fleet_projects",
  "thanaton_fleet_deployments",
  "thanaton_fleet_snapshots",
  "thanaton_deploy_code",
  "thanaton_slot_metrics",
  "thanaton_reset_workspace",
  // Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Node Mesh
  "nephis_prewarm_cohort",
  "nephis_get_cohort",
  "nephis_cohort_fleet",
  "nephis_cohort_slot_action",
  "nephis_teardown_cohort",
  "nephis_submit_job",
  "nephis_get_job",
  "nephis_jobs_leaderboard",
  "nephis_runtime_profile",
  "nephis_list_mesh_nodes",
  // Speculative Parallel Agent Sandbox (Code + 6-DB + Grader)
  "nephis_agent_env_up",
  "nephis_agent_checkpoint",
  "nephis_agent_rollback",
  "nephis_agent_speculate",
  // Mnemon engines — all six publicly verified on 2026-11-29
  "mnemon_create_branch",
  "mnemon_mongo_query",
  "mnemon_execute_sql",
  "mnemon_mysql_query",
  "mnemon_redis_command",
  "mnemon_sqlite_query",
  "mnemon_vector_search",
  "mnemon_vector_upsert",
  "mnemon_create_tenant",
  "mnemon_delete_tenant",
  "mnemon_manage_extensions",
  "mnemon_reconcile_schema",
  "mnemon_create_snapshot",
  "mnemon_list_snapshots",
  "mnemon_restore_snapshot",
  "mnemon_admin_kill_query",
  // Phase 3: Sandbox lifecycle & project management
  "thanaton_list_sandboxes",
  "thanaton_wake_sandbox",
  "thanaton_sleep_sandbox",
  "thanaton_destroy_sandbox",
  "thanaton_create_project",
  "thanaton_stop_project",
  "thanaton_start_project",
  "thanaton_stop_project_branch",
  "thanaton_start_project_branch",
  "thanaton_manage_env",
  "thanaton_rollback",
  "thanaton_promote",
  // Eschaton routed execution & pacing telemetry
  "eschaton_execute_routed",
  "eschaton_pacing_metrics",
  // Gateway-wired admin levers (require X-Admin-Secret)
  "nephis_admin_waf_pow",
  "nephis_admin_rate_card",
  "nephis_admin_maintenance_shield",
  // Self-Service Auth, API Keys, Stream Tickets & GitHub OAuth
  "nephis_list_api_keys",
  "nephis_create_api_key",
  "nephis_revoke_api_key",
  "nephis_issue_stream_ticket",
  "nephis_github_list_repos",
  "nephis_github_list_branches",
  // Mnemon 6-DB Project Studio Endpoints
  "mnemon_mysql_tables",
  "mnemon_sqlite_tables",
  "mnemon_mongodb_collections",
  "mnemon_qdrant_collections",
  "mnemon_qdrant_query",
  "mnemon_project_mysql_query",
  "mnemon_project_sqlite_query",
  "mnemon_project_mongodb_query",
  "mnemon_project_redis_command",
  // Course Labs, Practical Exam Grading, Diff-Backed Autofreeze & Mnemon Warm Schema Pool
  "thanaton_create_lab_branch",
  "thanaton_reset_lab_branch",
  "thanaton_grade_lab_branch",
  "thanaton_freeze_lab_branch",
  "nephis_autofreeze",
  "nephis_quickstart_lab",
  "nephis_verify_webhook_receipt",
  "mnemon_warm_schema_pool",
  "mnemon_schema_pool_status",
  // Wave 9 & 10 + Wave 3 Parity: 3-Product High-Signal Diagnostics, Worker Metadata, Lab X-Ray/Compare/Checkpoints, Kernel Isolation, Warm Pool, Row Diff, Autofreeze & WAL Flush
  "eschaton_diagnostics_run",
  "eschaton_admin_workers",
  "thanaton_lab_xray",
  "thanaton_lab_compare_probe",
  "thanaton_sandbox_isolation",
  "thanaton_lab_checkpoints",
  "mnemon_db_warm_pool",
  "mnemon_db_row_diff",
  "mnemon_autofreeze_policy",
  "mnemon_wal_flush",
]);

// Legacy names and short Wave 9 aliases still dispatch, while canonical names appear in tools/list.
// Credits and invoices belong to the whole Nephis project, not to Thanaton.
const TOOL_ALIASES: Record<string, string> = {
  thanaton_get_wallet: "nephis_get_wallet",
  thanaton_list_invoices: "nephis_list_invoices",
  eschaton_diagnostics: "eschaton_diagnostics_run",
  ...THANATON_TOOL_ALIASES,
  ...MNEMON_TOOL_ALIASES,
};

const disabledToolResponse = (name: string) => ({
  content: [{
    type: "text" as const,
    text: `Capability '${name}' is not enabled on the current deployment. It is not available for use and must not be relied on in a purchase decision.`,
  }],
  isError: true,
});

// Define the available tools
const TOOLS: Tool[] = [
  {
    name: "command_events",
    description: "Read server-measured command provenance for the authenticated tenant. Unmeasured values are returned as null, never estimated.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Optional project, sandbox or tenant ID to filter events.",
        },
        limit: {
          type: "number",
          description: "Maximum events to return (1-200, default 50).",
        },
      },
    },
  },
  {
    name: "thanaton_exec_command",
    description:
      "Execute an arbitrary shell command (bash, sh) inside an isolated sandbox (copy deployment; design-partner preview). Returns stdout, stderr, exit code, and any execution latency reported by the provider. Billed per the live rate card.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "The shell command to execute inside the sandbox (e.g., 'python3 -c \"print(2+2)\"', 'npm test', 'git status')",
        },
        sandbox_id: {
          type: "string",
          description: "Optional existing sandbox ID. If omitted, an ephemeral sandbox is requested from the provider.",
        },
        timeout_ms: {
          type: "number",
          description: "Maximum execution timeout in milliseconds (default: 15000)",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "thanaton_run_code",
    description:
      "Directly run a standalone, single-file code snippet in an ephemeral, stateless sandbox (copy deployment; design-partner preview; automatically destroyed after execution; billed per the live rate card). For stateful multi-step terminal interactions, filesystem persistence, or long-running processes, use 'thanaton_spawn_sandbox' followed by 'thanaton_exec_command' passing the 'sandbox_id'.",
    inputSchema: {
      type: "object",
      properties: {
        language: {
          type: "string",
          enum: ["python", "javascript", "typescript", "go", "rust", "c", "cpp", "bash"],
          description: "Programming language runtime",
        },
        code: {
          type: "string",
          description: "The complete source code snippet to compile and execute",
        },
        timeout_ms: {
          type: "number",
          description: "Timeout in milliseconds (default: 10000)",
        },
      },
      required: ["language", "code"],
    },
  },
  {
    name: "thanaton_spawn_sandbox",
    description:
      "Provision a new isolated sandbox (copy deployment; design-partner preview). Supports scale-to-zero stasis (0 CR per the live rate card), memory snapshots, and an optional embedded PostgreSQL database. Billed per the live rate card — confirm charges before provisioning.",
    inputSchema: {
      type: "object",
      properties: {
        runtime: {
          type: "string",
          enum: ["sandbox", "node", "python", "silicon"],
          default: "sandbox",
          description: "Runtime environment type (default: 'sandbox'; runs on x86_64 linux/amd64 in sandbox mode)",
        },
        execution_mode: {
          type: "string",
          enum: ["sandbox"],
          default: "sandbox",
          description: "Execution isolation mode: only 'sandbox' is supported (legacy 'vm' mode is dropped and rejected with 400; x86_64 linux/amd64)",
        },
        memory_mb: {
          type: "number",
          description: "Allocated RAM in MiB (default: 256)",
        },
        with_db: {
          type: "boolean",
          description: "Whether to bundle an isolated PostgreSQL database inside the sandbox",
        },
        starter_files: {
          type: "object",
          description: "Optional map of clean relative file paths to initial file content strings seeded into the sandbox workspace",
          additionalProperties: { type: "string" },
        },
        auto_start: {
          type: "boolean",
          description: "Whether to automatically start the sandbox service command on creation",
        },
        init_command: {
          type: "string",
          description: "Optional initialization command to run when starting the sandbox",
        },
        idle_freeze_seconds: {
          type: "integer",
          minimum: 0,
          maximum: 86400,
          description: "Optional inactivity timeout before auto-freeze (0 or omitted lets backend resolve 30s/60s/180s by org tier)",
        },
      },
    },
  },
  {
    name: "thanaton_list_sandboxes",
    description: "List all active, sleeping, and managed sandboxes across the current tenant.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "thanaton_wake_sandbox",
    description: "Request wake of a sleeping/hibernated sandbox from its memory snapshot. Any latency reported comes from the provider; no fixed wake time is published.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: {
          type: "string",
          description: "The ID of the sleeping sandbox to wake",
        },
      },
      required: ["sandbox_id"],
    },
  },
  {
    name: "thanaton_sleep_sandbox",
    description: "Scale a sandbox to zero (hibernates RAM to snapshot; stasis is 0 CR per the live rate card).",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: {
          type: "string",
          description: "The ID of the running sandbox to put to sleep",
        },
      },
      required: ["sandbox_id"],
    },
  },
  {
    name: "thanaton_destroy_sandbox",
    description: "Terminate processes, tear down TAP network interface, cgroups, and reclaim all sandbox resources. Destructive: the sandbox is removed.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: {
          type: "string",
          description: "The ID of the sandbox to destroy",
        },
      },
      required: ["sandbox_id"],
    },
  },
  {
    name: "thanaton_list_projects",
    description: "List all Thanaton serverless application projects and their live domains.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "thanaton_create_project",
    description: "Create a new project/application deployment target in Thanaton.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Project name" },
        slug: { type: "string", description: "Optional custom project slug" },
        runtime: { type: "string", enum: ["nodejs", "python", "go", "rust", "docker"], description: "Application runtime (default: nodejs)" },
        execution_mode: { type: "string", enum: ["sandbox"], default: "sandbox", description: "Execution isolation mode: 'sandbox' only (legacy 'vm' mode is dropped and rejected with 400; x86_64 linux/amd64)" },
        app_port: { type: "number", description: "Internal HTTP listening port (default: 3000)" },
        starter_files: {
          type: "object",
          description: "Optional map of clean relative file paths to initial file contents",
          additionalProperties: { type: "string" },
        },
        auto_start: { type: "boolean", description: "Whether to automatically start the project service after creation" },
        init_command: { type: "string", description: "Optional initialization command for the project service" },
        idle_freeze_seconds: {
          type: "integer",
          minimum: 0,
          maximum: 86400,
          description: "Optional idle auto-freeze timeout in seconds (0 or omitted lets backend resolve 30s/60s/180s by org tier)",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "thanaton_stop_project",
    description: "Stop (sleep) a running Thanaton project workload and mark its state SLEEPING in Postgres.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_start_project",
    description: "Start (wake) a stopped/sleeping Thanaton project workload and mark its state READY.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_stop_project_branch",
    description: "Stop (sleep) a running deployment branch workload and mark its state SLEEPING.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        branch_id: { type: "string", description: "Target deployment branch ID or name (not 'main')" },
      },
      required: ["project_id", "branch_id"],
    },
  },
  {
    name: "thanaton_start_project_branch",
    description: "Start (wake) a stopped/sleeping deployment branch workload and mark its state READY.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        branch_id: { type: "string", description: "Target deployment branch ID or name (not 'main')" },
      },
      required: ["project_id", "branch_id"],
    },
  },
  {
    name: "thanaton_deploy_code",
    description: "Deploy code directly to a Thanaton project or application slot. Starts the workload (copy deployment; design-partner preview) and routes public domain traffic to it. Billed per the live rate card (full project deploy: 25 CR); confirm before deploying.",
    inputSchema: {
      type: "object",
      properties: {
        project_slug: { type: "string", description: "Target project slug or ID" },
        project_id: { type: "string", description: "Target project ID" },
        environment: {
          type: "string",
          enum: ["production", "staging"],
          description: "Target deployment slot: production (live domain) or staging (preview)",
          default: "production",
        },
        branch: {
          type: "string",
          description: "Linked Mnemon DB or git branch for zero-copy staging isolation",
        },
        bundle_tar_b64: { type: "string", description: "Base64 encoded tarball of code" },
        image: { type: "string", description: "Base OCI/sandbox image to use" },
        code: { type: "string", description: "Source code of the application entrypoint (e.g. FastAPI, Flask, Express, or Next.js code)" },
        filename: { type: "string", description: "Entrypoint filename (default: app.py for python, server.js for nodejs)" },
        runtime: { type: "string", enum: ["python", "nodejs"], description: "Runtime environment" },
        execution_mode: { type: "string", enum: ["sandbox"], default: "sandbox", description: "Execution mode: 'sandbox' only (legacy 'vm' mode is dropped and rejected with 400; x86_64 linux/amd64)" },
      },
      required: ["project_slug"],
    },
  },
  {
    name: "thanaton_get_logs",
    description: "Retrieve real-time runtime stdout/stderr logs from a deployed Thanaton project workload.",
    inputSchema: {
      type: "object",
      properties: {
        project_slug: { type: "string", description: "Target project slug or ID" },
      },
      required: ["project_slug"],
    },
  },
  {
    name: "thanaton_manage_env",
    description: "List, set, or delete project environment variables.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["list", "set", "delete"], description: "Action to perform" },
        key: { type: "string", description: "Environment variable key" },
        value: { type: "string", description: "Variable value (for set action)" },
        environment: { type: "string", enum: ["production", "preview", "development", "all"], description: "Target environment" },
      },
      required: ["project_id", "action"],
    },
  },
  {
    name: "thanaton_rollback",
    description: "Request rollback of production traffic to a previous deployment snapshot. Destructive: production traffic moves to the previous deployment.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        deployment_id: { type: "string", description: "Target snapshot deployment ID to restore (optional, defaults to prior healthy)" },
        atomic: { type: "boolean", description: "Execute via atomic rollback coordinator (default: true)" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_promote",
    description: "Promote staging preview deployment snapshot to production traffic. Destructive: production traffic moves to the staging preview deployment.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        atomic: { type: "boolean", description: "Execute via atomic coordinator with 5-stage health gate (default: true)" },
        skip_health_gate: { type: "boolean", description: "Bypass 5-stage pre-flight health gate" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_inspect_environments",
    description: "Inspect side-by-side Staging Preview Slot vs Production Live Slot, port allocations, live health, and Mnemon DB branch state.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_diff_deployments",
    description: "Inspect Git commit differences, line changes, file stats, and Mnemon zero-copy schema diff between Staging and Production.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        from: { type: "string", description: "From commit or deployment tag (optional)" },
        to: { type: "string", description: "To commit or deployment tag (optional)" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_list_deployments",
    description: "List deployment history for a Thanaton project with staging/production slots, commit hashes, build durations, and health statuses.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_deployment_status",
    description: "Inspect specific deployment build status, duration, bundle size, worker node allocation, and live health.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Deployment ID" },
      },
      required: ["id"],
    },
  },
  {
    name: "thanaton_set_preview",
    description: "Pin a deployment snapshot to the Staging Preview slot with synchronized zero-copy Mnemon database branch.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        deployment_id: { type: "string", description: "Deployment ID to pin to staging preview" },
      },
      required: ["project_id", "deployment_id"],
    },
  },
  {
    name: "thanaton_project_metrics",
    description: "Fetch live operational analytics for a Thanaton project: requests/min, p50/p95/p99 latency, HTTP status distribution, and active connections.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "thanaton_sandbox_telemetry",
    description: "Fetch real-time telemetry for a Thanaton sandbox (CPU utilization %, RSS memory MB, provider-reported timings, network rx/tx, disk I/O).",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Sandbox ID (defaults to active sandbox)" },
      },
    },
  },
  {
    name: "thanaton_cluster_live_metrics",
    description: "Fetch physical cluster host telemetry (CPU %, memory used/total GB, swap, PPS, active workloads, engine score).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "mnemon_metrics_catalog",
    description: "Mnemon inventory metrics: project, branch and snapshot counts with value, unit, observed_at, source and stale state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mnemon_metrics_branches",
    description: "Per-branch timeline metrics: branch IDs, parents, states, LSNs, age in seconds and creation timestamps.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mnemon_metrics_snapshots",
    description: "Snapshot inventory with measured size_mb, LSN and created_at timestamps.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mnemon_project_metrics",
    description: "Measured values for one Mnemon project including branch and snapshot counts with provenance.",
    inputSchema: { type: "object", properties: { project_id: { type: "string", description: "Target project ID" } }, required: ["project_id"] },
  },
  {
    name: "thanaton_fleet_metrics",
    description: "Thanaton fleet aggregate metrics: organizations, projects, deployments and explicitly missing guest VM / idle cost values. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "thanaton_fleet_projects",
    description: "Per-project fleet records with state, runtime, resource allocation, deployment counts and timestamps. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "thanaton_fleet_deployments",
    description: "Deployment metrics: build duration, snapshot size, status, node ID and creation timestamps. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "thanaton_fleet_snapshots",
    description: "Volume snapshot inventory with measured size_mb, state, rootfs hash and creation timestamps. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "thanaton_configure_waf",
    description: "Inspect or configure edge Web Application Firewall (WAF) Attack Mode, rate limits, and blocklist.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["get", "set"], description: "Action to perform" },
        attack_mode: { type: "boolean", description: "Enable Under Attack Mode (cryptographic PoW challenge)" },
        rate_limit_rps: { type: "number", description: "Per-IP rate limit RPS threshold" },
        blocklist: { type: "array", items: { type: "string" }, description: "CIDR blocklist IP blocks" },
      },
      required: ["project_id", "action"],
    },
  },
  {
    name: "thanaton_configure_scaling",
    description: "Inspect or configure Thanaton compute scaling: toggle between Serverless (scale-to-zero) and Always-On stateful execution, RAM allocation, and idle timeout.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["get", "set"], description: "Action to perform ('get' or 'set')" },
        always_on: { type: "boolean", description: "Enable 24/7 Always-On stateful background execution (Indie/Pro)" },
        idle_timeout_seconds: { type: "number", description: "Inactivity seconds before scaling to zero (min 15s)" },
        memory_mb: { type: "number", description: "RAM allocation in MB (e.g. 256, 1024, 4096)" },
        vcpu_count: { type: "number", description: "vCPU count (e.g. 1, 2, 4)" },
      },
      required: ["project_id", "action"],
    },
  },

  // --- Mnemon-DB Serverless Multi-Engine Database Tools for AI Coding Agents ---
  {
    name: "mnemon_create_tenant",
    description: "Provision a new serverless database tenant across PostgreSQL 16, MySQL/MariaDB 10.11, MongoDB 8.0, Redis 7.2, SQLite 3.45, or Qdrant Vector.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        engine: { type: "string", enum: ["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"], description: "Storage engine (default: postgres)" },
        memory_mb: { type: "number", description: "Memory limit in MB (default: 512)" },
        vcpus: { type: "number", description: "vCPU quota (default: 2)" },
        port: { type: "number", description: "Custom port (0 = auto)" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_delete_tenant",
    description: "Delete a provisioned serverless database tenant and release its resources.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier to delete" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_redis_command",
    description: "Execute an atomic Redis command (GET, SET, INCR, HSET, EXPIRE) via Unix domain socket (/run/mnemon/redis/<tenant>.sock) or TCP bridge with latency.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        command: { type: "string", description: "Redis command to execute (e.g. GET, SET, INCR, HSET, EXPIRE)" },
        args: { type: "array", items: { type: "string" }, description: "Command arguments" },
      },
      required: ["tenant_id", "command"],
    },
  },
  {
    name: "mnemon_mongo_query",
    description: "Query or mutate a MongoDB collection with zero-copy WiredTiger B-Tree storage isolation.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        collection: { type: "string", description: "MongoDB collection name" },
        action: { type: "string", enum: ["find", "findOne", "insertOne", "insertMany", "aggregate", "count"], description: "Action to execute (default: find)" },
        filter: { type: "object", description: "BSON/JSON query filter" },
        projection: { type: "object", description: "Field projection specification" },
        pipeline: { type: "array", description: "Aggregation pipeline stages" },
        document: { type: "object", description: "Document to insert" },
        documents: { type: "array", description: "Documents to insert" },
      },
      required: ["tenant_id", "collection"],
    },
  },
  {
    name: "mnemon_vector_search",
    description: "Execute SIMD-accelerated HNSW vector similarity search on Qdrant with optional scalar/binary quantization.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        collection: { type: "string", description: "Vector collection name" },
        vector: { type: "array", items: { type: "number" }, description: "Float embedding vector" },
        limit: { type: "number", description: "Max nearest neighbors to return (default: 10)" },
        filter: { type: "object", description: "Optional metadata payload filter" },
        with_payload: { type: "boolean", description: "Return point payload metadata (default: true)" },
      },
      required: ["tenant_id", "collection", "vector"],
    },
  },
  {
    name: "mnemon_vector_upsert",
    description: "Upsert vector embeddings and associated payload metadata into a Qdrant vector collection.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        collection: { type: "string", description: "Vector collection name" },
        points: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { description: "Point identifier (string or number)" },
              vector: { type: "array", items: { type: "number" } },
              payload: { type: "object" },
            },
            required: ["id", "vector"],
          },
          description: "List of vector points to upsert",
        },
      },
      required: ["tenant_id", "collection", "points"],
    },
  },
  {
    name: "mnemon_sqlite_query",
    description: "Execute embedded SQL on an isolated single-file zero-daemon SQLite branch (FICLONE copy-on-write; idle pricing per live rate card).",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        query: { type: "string", description: "SQL query to execute" },
      },
      required: ["tenant_id", "query"],
    },
  },
  {
    name: "mnemon_list_tenants",
    description: "List active database tenants across all 6 engines (Postgres, MySQL, Mongo, Redis, SQLite, Qdrant), clusters, and copy-on-write branches with replication and fork telemetry.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Optional tenant filter" },
      },
    },
  },
  {
    name: "mnemon_create_branch",
    description: "Fork a copy-on-write database branch across PostgreSQL, MySQL, MariaDB, MongoDB, Redis, SQLite, or Qdrant. Supports tiered isolation_mode ('logical' for all tiers; 'process' for paid tiers only, rejected with 402/403 on free tier).",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant/cluster identifier (sent as parent_tenant for sqlite/redis/mongodb/qdrant)" },
        new_branch: { type: "string", description: "Name for the new branch (e.g. 'feature-migration')" },
        parent_branch: { type: "string", default: "main", description: "Parent branch name (default: 'main')" },
        engine: { type: "string", enum: ["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"], default: "postgres", description: "Storage engine (default: postgres)" },
        target_lsn: { type: "number", description: "Optional WAL LSN for snapshot/branch fork (postgres)" },
        isolation_mode: { type: "string", enum: ["logical", "process"], default: "logical", description: "Isolation mode: 'logical' (default, schema/namespace isolation, all tiers; 'database' aliases to 'logical') or 'process' (physical CoW + dedicated process, paid tiers only; free tier returns 402/403)" },
      },
      required: ["tenant_id", "new_branch"],
    },
  },
  {
    name: "mnemon_promote_branch",
    description: "Promote a preview/ephemeral database branch to primary production root with atomic pointer swap.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        branch_id: { type: "string", description: "Branch ID to promote to primary root" },
      },
      required: ["tenant_id", "branch_id"],
    },
  },
  {
    name: "mnemon_reset_branch",
    description: "Reset an ephemeral database branch back to its parent snapshot, wiping all test mutations.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        branch_id: { type: "string", description: "Branch ID to reset" },
      },
      required: ["tenant_id", "branch_id"],
    },
  },
  {
    name: "mnemon_diff_branch",
    description: "Inspect SQL DDL schema diff and migration script between a branch and its parent.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        branch_id: { type: "string", description: "Branch ID to diff" },
        parent_branch: { type: "string", description: "Parent branch (default: 'main')" },
      },
      required: ["tenant_id", "branch_id"],
    },
  },
  {
    name: "mnemon_execute_sql",
    description: "Execute raw SQL on a PostgreSQL tenant database or branch. Tenant ownership is enforced server-side.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        query: { type: "string", description: "SQL query statement to execute" },
      },
      required: ["tenant_id", "query"],
    },
  },
  {
    name: "mnemon_mysql_query",
    description: "Execute SQL on a MySQL/MariaDB tenant provisioned with engine 'mysql' or 'mariadb'. Tenant ownership is enforced server-side.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "MySQL tenant identifier" },
        project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); when given, the MySQL project query route is used" },
        query: { type: "string", description: "SQL query statement to execute" },
      },
      required: ["tenant_id", "query"],
    },
  },
  {
    name: "mnemon_get_schema",
    description: "Introspect database schema tables, column types, and primary key constraints.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_configure_scaling",
    description: "Configure Aurora Serverless v2 / Neon ACU scaling limits (min ACU, max ACU, scale-to-zero timeout).",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        min_acu: { type: "number", description: "Minimum ACU capacity (e.g. 0.0 for scale-to-zero)" },
        max_acu: { type: "number", description: "Maximum ACU capacity (e.g. 16.0 or 128.0)" },
        idle_timeout_sec: { type: "number", description: "Inactivity seconds before scaling to zero (default: 300)" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_configure_pooler",
    description: "Inspect or configure PgBouncer connection pooling mode and max connection limits.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        pool_mode: { type: "string", enum: ["transaction", "session"], description: "Pooling mode" },
        max_pool_size: { type: "number", description: "Maximum pooled backend connections" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_manage_extensions",
    description: "Manage PostgreSQL extensions (vector, pg_search, postgis, uuid-ossp).",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        action: { type: "string", enum: ["list", "enable", "disable"], description: "Action to perform" },
        name: { type: "string", description: "Extension name (for enable/disable)" },
      },
      required: ["tenant_id", "action"],
    },
  },
  {
    name: "mnemon_get_slow_queries",
    description: "Inspect slow query execution diagnostics, call frequencies, and buffer cache hit rates.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_time_travel",
    description: "[DEPRECATED] Historical continuous WAL time-travel is not available. Use mnemon_create_snapshot, mnemon_restore_snapshot, or mnemon_create_branch instead.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        target_time: { type: "string", description: "ISO 8601 target timestamp (e.g., 2026-11-15T01:00:00Z)" },
        target_lsn: { type: "number", description: "Numeric WAL Log Sequence Number" },
        target_branch: { type: "string", description: "Target branch name to instantiate (default: time-travel)" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_branch_lineage",
    description: "Inspect the visual DAG ancestry and branch lineage tree of CoW database branches.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_reconcile_schema",
    description: "Perform 3-way schema reconciliation and migration dry-run before merging an ephemeral branch into target.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); used for the control-plane reconcile route" },
        branch: { type: "string", description: "Source branch identifier to reconcile" },
        target_branch: { type: "string", description: "Target branch to reconcile against (default: main)" },
      },
      required: ["tenant_id", "branch"],
    },
  },
  {
    name: "mnemon_query_advisor",
    description: "Inspect slow query execution plans, automated FinOps index recommendations, and circuit breaker health.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_create_snapshot",
    description: "Create a persistent storage snapshot of a database cluster branch.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); used for the control-plane snapshots fallback" },
        name: { type: "string", description: "Optional snapshot identifier label" },
        branch_id: { type: "string", description: "Branch to snapshot (default: main)" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_list_snapshots",
    description: "List all persistent snapshots taken on a database cluster.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); used for the control-plane snapshots fallback" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_restore_snapshot",
    description: "Restore a Mnemon project snapshot via POST /v1/projects/{id}/snapshots/{snapshot_id}/restore across supported engines (postgres, mysql, sqlite, redis, mongodb, qdrant).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target Mnemon project or tenant identifier" },
        tenant_id: { type: "string", description: "Alias for project_id" },
        snapshot_id: { type: "string", description: "Snapshot identifier to restore" },
        target_branch: { type: "string", description: "Optional destination branch name for restored snapshot" },
        engine: {
          type: "string",
          enum: ["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"],
          description: "Optional database engine override",
        },
      },
      required: ["snapshot_id"],
    },
  },
  {
    name: "nephis_quickstart_lab",
    description: "Composite workflow: creates a course lab from a starter pack (POST /v1/labs), provisions a student branch (POST /v1/labs/{id}/branches), and verifies lab readiness (GET /v1/labs/{id}) in one tool call.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Course lab name/identifier" },
        pack: { type: "string", description: "Starter pack template name (e.g. express-postgres-crud, fastapi-postgres-redis)" },
        branch_name: { type: "string", description: "Student branch name to provision (default: student-1)" },
        lab_profile: {
          type: "string",
          enum: ["browser_zero", "request_pooled", "checkpoint_lean", "dedicated"],
          description: "Unified lab execution profile (default: checkpoint_lean)",
        },
        databases: {
          type: "array",
          items: { type: "string" },
          description: "Optional database engines to attach (e.g. ['postgres'])",
        },
        ttl_seconds: { type: "number", description: "Optional student branch TTL in seconds (60-2592000)" },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key prefix for safe retries" },
      },
      required: ["name", "pack"],
    },
  },
  {
    name: "nephis_verify_webhook_receipt",
    description: "Offline constant-time HMAC-SHA256 verification for NEPHIS X-Nephis-Signature webhook receipts (sha256=<hex>). Never makes network calls or echoes secrets.",
    inputSchema: {
      type: "object",
      properties: {
        payload: {
          description: "Raw webhook JSON string (preferred) or parsed JSON payload object",
        },
        signature: { type: "string", description: "X-Nephis-Signature header value (sha256=<hex> or raw 64-char hex)" },
        secret: { type: "string", description: "Webhook signing secret" },
      },
      required: ["payload", "signature", "secret"],
    },
  },
  {
    name: "mnemon_cdc_stats",
    description: "Inspect PostgreSQL real-time Change Data Capture (CDC) streaming stats, buffer saturation, and subscriber lag.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_import_database",
    description: "Initiate a database migration/import from Neon, Supabase, or AWS RDS.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Destination database tenant identifier" },
        source_url: { type: "string", description: "Source PostgreSQL connection URI" },
      },
      required: ["tenant_id", "source_url"],
    },
  },
  {
    name: "mnemon_import_status",
    description: "Query current progress, replication lag, and dual-write replication status of active database import.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_import_cutover",
    description: "Execute cutover, routing all connection pool traffic to Mnemon-DB.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_vector_quantize",
    description: "Configure pgvector + HNSW-PQ vector quantization with disk-spill indexing for billion-vector search.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
        table: { type: "string", description: "Target vector table" },
        column: { type: "string", description: "Target vector embedding column" },
        dimensions: { type: "number", description: "Vector dimensions (default: 1536)" },
        quantization_type: { type: "string", enum: ["PQ", "SQ", "BINARY"], description: "Quantization algorithm (default: PQ)" },
        disk_spill: { type: "boolean", description: "Enable disk-spill indexing for RAM conservation" },
      },
      required: ["tenant_id", "table", "column"],
    },
  },
  {
    name: "mnemon_vector_stats",
    description: "Inspect vector index memory savings, quantization ratios, and disk usage across pgvector tables.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Database tenant identifier" },
      },
      required: ["tenant_id"],
    },
  },
  {
    name: "mnemon_admin_kill_query",
    description: "Emergency termination of an active query/operation via POST /v1/admin/queries/kill: accepts pid (Postgres/MySQL), op_id (MongoDB), or client_id (Redis), plus optional branch, engine, project_id, query_id, or duration_sec.",
    inputSchema: {
      type: "object",
      properties: {
        pid: { type: "number", description: "PostgreSQL or MySQL backend process/connection ID" },
        op_id: { type: "string", description: "MongoDB operation ID (op_id)" },
        client_id: { type: "string", description: "Redis client ID (client_id)" },
        branch: { type: "string", description: "Optional database branch name" },
        project_id: { type: "string", description: "Optional project or tenant identifier" },
        tenant_id: { type: "string", description: "Optional alias for project_id" },
        engine: {
          type: "string",
          enum: ["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"],
          description: "Optional database engine",
        },
        query_id: { type: "string", description: "Optional query identifier" },
        duration_sec: { type: "number", description: "Kill queries running longer than this duration (seconds)" },
        admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
      },
    },
  },
  {
    name: "mnemon_admin_reap_branches",
    description: "Prune and reclaim storage extents from orphaned ephemeral sandbox or pull-request branches.",
    inputSchema: {
      type: "object",
      properties: {
        max_age_hours: { type: "number", description: "Reap branches older than this threshold in hours (default: 24)" },
        dry_run: { type: "boolean", description: "Dry run preview mode without actual extent deletion" },
      },
    },
  },
  {
    name: "thanaton_get_volumes",
    description: "List persistent ext4 sparse volumes attached to a sandbox for SQLite, PocketBase, or local file storage, with scale-to-zero persistence (stasis is 0 CR per the live rate card).",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Sandbox ID (default: sbx-default)" },
      },
    },
  },
  {
    name: "thanaton_attach_volume",
    description: "Attach a persistent sparse ext4 volume mounted at /data with scale-to-zero snapshot persistence.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Sandbox ID" },
        mount_path: { type: "string", description: "Target mount path inside the sandbox (default: /data)" },
        size_gb: { type: "number", description: "Virtual volume size in gigabytes (default: 10)" },
      },
      required: ["sandbox_id"],
    },
  },
  {
    name: "thanaton_inject_secrets",
    description: "Environment variable and secret injection for a sandbox without rebuilding the rootfs. Injection timing is reported only if measured by the provider; no fixed timing is published.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Sandbox ID" },
        secrets: {
          type: "object",
          description: "Key-value map of secrets and environment variables to inject",
          additionalProperties: { type: "string" },
        },
      },
      required: ["sandbox_id", "secrets"],
    },
  },
  {
    name: "mnemon_clone_vector",
    description: "pgvector HNSW index clone: Duplicates vector index graphs across branches using XFS/Btrfs zero-copy reflink extents.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project / tenant ID" },
        branch: { type: "string", description: "New branch name for the cloned vector collection/index" },
        index_name: { type: "string", description: "pgvector HNSW index name" },
        isolation_mode: { type: "string", enum: ["logical", "process"], default: "logical", description: "Isolation mode: 'logical' (default, all tiers) or 'process' (paid tiers only)" },
      },
      required: ["project_id", "branch", "index_name"],
    },
  },
  {
    name: "mnemon_autofreeze_policy",
    description: "Inspect or configure Mnemon project autofreeze policy (GET/POST /v1/projects/{id}/autofreeze) or fleet stats (GET /v1/admin/autofreeze/stats when project_id is omitted). Supports tier defaults (free=30s, paid=60s, enterprise=180s).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID (omit to read fleet autofreeze stats)" },
        auto_freeze_enabled: { type: "boolean", description: "Enable or disable automatic idle freezing for the project" },
        idle_timeout_seconds: { type: "number", description: "Inactivity seconds before auto-freezing (tier defaults: 30s free, 60s paid, 180s enterprise)" },
        tier: { type: "string", enum: ["free", "paid", "enterprise"], description: "Optional tier shorthand (free=30s, paid=60s, enterprise=180s)" },
      },
    },
  },
  {
    name: "eschaton_preflight_check",
    description: "In-memory AST syntax and hazard detection: detects infinite loops, fork bombs, and banned syscalls before sandbox dispatch. Detection latency: Not measured / not published.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Source code to analyze" },
        language: { type: "string", description: "Programming language (python, javascript, c, cpp, bash, go)" },
      },
      required: ["code", "language"],
    },
  },
  {
    name: "nephis_fast_batch",
    description: "50-Testcase Parallel Fast-Batch: Dispatches up to 50 testcases in a single HTTP request. Timing is reported only if measured by the provider.",
    inputSchema: {
      type: "object",
      properties: {
        language_id: { type: "number", description: "Language ID (e.g. 54 for C++, 63 for JavaScript, 71/204 for Python 3)", default: 54 },
        source_code: { type: "string", description: "Source code to evaluate against tests" },
        tests: {
          type: "array",
          description: "List of up to 50 testcases with stdin and expected_output",
          items: {
            type: "object",
            properties: {
              stdin: { type: "string" },
              expected_output: { type: "string" },
            },
            required: ["stdin"],
          },
        },
        submissions: {
          type: "array",
          description: "Alternative batch submissions format for backward compatibility",
          items: {
            type: "object",
            properties: {
              source_code: { type: "string" },
              language_id: { type: "number" },
              stdin: { type: "string" },
              expected_output: { type: "string" },
            },
          },
        },
      },
      required: ["source_code"],
    },
  },
  {
    name: "eschaton_fast_batch",
    description: "Parallel early-exit batch matrix execution: runs test matrices across submissions concurrently and stops remaining submissions on failure. Timing is reported only if measured by the provider.",
    inputSchema: {
      type: "object",
      properties: {
        language_id: { type: "number", default: 54 },
        source_code: { type: "string" },
        tests: {
          type: "array",
          items: {
            type: "object",
            properties: {
              stdin: { type: "string" },
              expected_output: { type: "string" },
            },
            required: ["stdin"],
          },
        },
        submissions: {
          type: "array",
          description: "List of code submissions to evaluate",
          items: {
            type: "object",
            properties: {
              source_code: { type: "string" },
              language_id: { type: "number" },
              stdin: { type: "string" },
              expected_output: { type: "string" },
            },
            required: ["source_code", "language_id"],
          },
        },
      },
    },
  },
  {
    name: "thanaton_pty_info",
    description: "Get real-time bidirectional WebSocket PTY terminal gateway connection details for an attached interactive sandbox shell.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Target sandbox ID" },
      },
      required: ["sandbox_id"],
    },
  },
  {
    name: "thanaton_expose_port",
    description: "Allocate and expose a Layer 4 TCP wire forwarding port (antinat) from ephemeral host pool (12000-20000) for PostgreSQL, gRPC, or custom daemons.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Target sandbox ID" },
        guest_port: { type: "number", description: "Internal port inside the sandbox (e.g. 5432, 8080)" },
        protocol: { type: "string", enum: ["tcp"], default: "tcp", description: "Layer 4 transport protocol" },
        service_name: { type: "string", default: "custom", description: "Descriptive service name (e.g. postgres, grpc)" },
      },
      required: ["sandbox_id", "guest_port"],
    },
  },
  {
    name: "thanaton_list_ports",
    description: "List all active Layer 4 TCP port forwardings for a specific sandbox.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Target sandbox ID" },
      },
      required: ["sandbox_id"],
    },
  },
  {
    name: "thanaton_close_port",
    description: "Close an active Layer 4 TCP port forwarding and return the host port to the pool.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Target sandbox ID" },
        host_port: { type: "number", description: "Allocated host port number to release" },
      },
      required: ["sandbox_id", "host_port"],
    },
  },
  {
    name: "thanaton_speculate_race",
    description: "Execute multi-candidate speculative branch racing: runs N candidate code patches in parallel ephemeral sandboxes, commits the fastest passing candidate, and reaps losers.",
    inputSchema: {
      type: "object",
      properties: {
        problem_id: { type: "string", default: "default_problem", description: "Unique identifier for the task or problem" },
        candidates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Unique candidate patch ID" },
              code: { type: "string", description: "Candidate source code or patch" },
              command: { type: "string", description: "Command to execute (e.g. pytest tests/)" },
              language: { type: "string", description: "Language runtime (e.g. python, node)" },
            },
            required: ["id"],
          },
          description: "List of candidate hypotheses/patches to race in parallel",
        },
        timeout_ms: { type: "number", default: 30000, description: "Maximum race timeout in milliseconds" },
      },
      required: ["candidates"],
    },
  },
  {
    name: "nephis_agent_env_up",
    description: "Provision or clone a paired app branch and selective Mnemon 6-DB branch(es) for an AI coding agent, returning env_id, preview_url, db_urls, and pty_ticket.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Optional environment name" },
        base_env_id: { type: "string", description: "Optional existing env_id to clone from" },
        project_id: { type: "string", description: "Optional existing Thanaton project_id to branch from" },
        parent_branch: { type: "string", description: "Parent branch name (default: main)" },
        branch_name: { type: "string", description: "Target branch name" },
        runtime: { type: "string", description: "Runtime (e.g., node, python, go)" },
        template: { type: "string", description: "Optional project template" },
        databases: {
          type: "array",
          items: { type: "string", enum: ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"] },
          description: "Selective Mnemon 6-DB engines to provision or clone",
        },
        db_projects: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional map of engine -> existing Mnemon project_id to branch from",
        },
      },
    },
  },
  {
    name: "nephis_agent_checkpoint",
    description: "Snapshot the paired app state and Mnemon DB branch(es) of an agent environment, returning a checkpoint_id.",
    inputSchema: {
      type: "object",
      properties: {
        env_id: { type: "string", description: "Target agent environment ID" },
      },
      required: ["env_id"],
    },
  },
  {
    name: "nephis_agent_rollback",
    description: "Restore the paired app state and Mnemon DB branch(es) of an agent environment to a checkpoint_id in lockstep.",
    inputSchema: {
      type: "object",
      properties: {
        env_id: { type: "string", description: "Target agent environment ID" },
        checkpoint_id: { type: "string", description: "Checkpoint ID to roll back to" },
      },
      required: ["env_id", "checkpoint_id"],
    },
  },
  {
    name: "nephis_agent_speculate",
    description: "Clone N isolated app+DB branches in parallel from base_env_id, apply candidate patches/commands, verify/grade each with Eschaton, tear down losers, and return ranked results + winner_branch_id.",
    inputSchema: {
      type: "object",
      properties: {
        base_env_id: { type: "string", description: "Base agent environment ID to clone from" },
        verify_command: { type: "string", description: "Verification command to run on each branch (e.g., pytest -q)" },
        eschaton_suite: { type: "string", description: "Optional Eschaton suite (Void, Apex, DBMS, FileIO)" },
        keep_winner: { type: "boolean", default: true, description: "Whether to keep the winning branch alive" },
        timeout_sec: { type: "number", default: 30, description: "Per-candidate timeout in seconds" },
        candidates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Candidate ID" },
              patch: { type: "string", description: "Optional unified diff patch" },
              files: { type: "object", additionalProperties: { type: "string" }, description: "Optional files map" },
              command: { type: "string", description: "Command to execute in the branch" },
              language: { type: "string", description: "Optional language for Eschaton" },
              source_code: { type: "string", description: "Optional source code for Eschaton" },
              suite: { type: "string", description: "Optional Eschaton suite override" },
            },
          },
          description: "Candidate patches/commands to test concurrently",
        },
      },
      required: ["base_env_id", "candidates"],
    },
  },
  {
    name: "mnemon_wal_rewind",
    description: "[DEPRECATED] WAL rewind is not available. Use mnemon_create_snapshot, mnemon_restore_snapshot, or mnemon_create_branch instead.",
    inputSchema: {
      type: "object",
      properties: {
        sandbox_id: { type: "string", description: "Optional sandbox ID to rewind" },
        project_id: { type: "string", description: "Optional project ID" },
        target_time: { type: "string", description: "Target ISO-8601 UTC timestamp to rewind to" },
        target_lsn: { type: "string", description: "Target PostgreSQL WAL LSN position" },
      },
    },
  },
  {
    name: "thanaton_manage_domains",
    description: "List, add, or delete custom domains and verify SSL/TLS provisioning for a project.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["list", "add", "delete"], description: "Action to perform" },
        domain: { type: "string", description: "Domain name (e.g., api.example.com), required for add and delete" },
      },
      required: ["project_id", "action"],
    },
  },
  {
    name: "thanaton_manage_crons",
    description: "List, register, or delete scheduled cron jobs for serverless background invocations.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["list", "add", "delete"], description: "Action to perform" },
        path: { type: "string", description: "HTTP route path to invoke (for add, e.g., /api/cron/cleanup)" },
        schedule: { type: "string", description: "Cron expression (for add, e.g., '0 * * * *')" },
        cron_id: { type: "string", description: "Cron job ID (required for delete)" },
      },
      required: ["project_id", "action"],
    },
  },
  {
    name: "thanaton_manage_deploy_hooks",
    description: "List, create, or delete Git / CI/CD deployment webhook triggers for autonomous build execution.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["list", "create", "delete"], description: "Action to perform" },
        name: { type: "string", description: "Hook label (for create, e.g. GitHub Main Push)" },
        branch: { type: "string", description: "Target branch (for create, default: main)" },
        hook_id: { type: "string", description: "Hook ID (required for delete)" },
      },
      required: ["project_id", "action"],
    },
  },
  {
    name: "thanaton_manage_routes",
    description: "List, set, or delete edge routing rules, rewrites, custom redirects, and HTTP security headers.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["list", "set", "delete"], description: "Action to perform" },
        source: { type: "string", description: "Incoming path regex or pattern (for set, e.g. /api/(.*))" },
        destination: { type: "string", description: "Target URL or rewrite path (for set, e.g. /$1)" },
        type: { type: "string", enum: ["rewrite", "redirect", "header"], description: "Route rule type (default: rewrite)" },
        status: { type: "number", description: "HTTP redirect status code (e.g. 301, 302, 307, 308)" },
        route_id: { type: "string", description: "Route ID (required for delete)" },
      },
      required: ["project_id", "action"],
    },
  },
  {
    name: "thanaton_manage_log_drains",
    description: "List, configure, or remove external SIEM log drains (Datadog, Papertrail, Axiom, HTTPS Webhooks).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Target project ID" },
        action: { type: "string", enum: ["list", "add", "delete"], description: "Action to perform" },
        name: { type: "string", description: "Drain name / label" },
        provider: { type: "string", enum: ["webhook", "datadog", "papertrail", "axiom"], description: "SIEM provider" },
        url: { type: "string", description: "HTTPS or syslog destination URL (required for add)" },
        batch_size: { type: "number", description: "Flush batch size (default: 100)" },
        drain_id: { type: "string", description: "Drain ID (required for delete)" },
      },
      required: ["project_id", "action"],
    },
  },
  {
    name: "nephis_get_wallet",
    description: "Inspect the authenticated Nephis project credit wallet: balance (USD & credits), tier allocation and compute limits.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "nephis_list_invoices",
    description: "Retrieve the authenticated Nephis project's billing history, invoices, transaction receipts and payment ledger entries.",
    inputSchema: {
      type: "object",
      properties: {
        org_slug: { type: "string", description: "Optional organization slug filter" },
      },
    },
  },
  {
    name: "nephis_whoami",
    description: "Inspect current authenticated identity, tenant ID, active tier, resource ceilings (RAM, vCPU, projects), and security quarantine status.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "nephis_user_metrics",
    description: "Read tenant-scoped usage metrics and execution analytics from /v1/user/metrics with real upstream source and freshness metadata.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "nephis_reliability",
    description: "Inspect real-time platform reliability for your tenant: live upstream Tier 1/2 engine readiness (Thanaton, Mnemon, Eschaton), your recent request traces with request_id/status/latency/errors, and active system alerts.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max recent tenant requests to return (default 25, max 100)" },
      },
    },
  },
  {
    name: "nephis_health",
    description: "Probe public Nephis gateway health (/healthz) and optionally readiness (/readyz) without consuming credits.",
    inputSchema: {
      type: "object",
      properties: {
        include_readyz: { type: "boolean", description: "Also probe GET /readyz (default: true)" },
      },
    },
  },
  {
    name: "nephis_readyz",
    description: "Probe Nephis gateway readiness (/readyz), surfacing Tier 1 upstream and event-journal status even on HTTP 503.",
    inputSchema: {
      type: "object",
      properties: {
        refresh: { type: "boolean", description: "Bypass readiness cache via ?refresh=1" },
      },
    },
  },
  {
    name: "nephis_account",
    description: "Fetch authenticated tenant account status, active flag, credit expiration, and tier from GET /v1/account.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "nephis_account_usage",
    description: "Fetch authenticated tenant credit balance and daily quota usage from GET /v1/account/usage.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "nephis_account_activity",
    description: "Query per-user & per-API-key audit activity from GET /v1/account/activity with optional filters.",
    inputSchema: {
      type: "object",
      properties: {
        api_key_id: { type: "string", description: "Filter by API key ID." },
        key_prefix: { type: "string", description: "Filter by API key prefix." },
        service: { type: "string", description: "Filter by service (gateway, thanaton, mnemon, eschaton)." },
        status: { type: "string", description: "Filter by status (2xx, 4xx, 5xx, status code, or outcome)." },
        since: { type: "string", description: "Start timestamp (RFC3339) or relative duration (e.g. 24h, 7d)." },
        limit: { type: "number", description: "Maximum entries to return (1-200, default 50)." },
        cursor: { type: "string", description: "Opaque pagination cursor from a previous response." },
      },
    },
  },
  {
    name: "nephis_api_key_usage",
    description: "Fetch per-API-key measured usage rollups (request counts, 2xx/4xx/5xx, last_used_at, top actions, p95 latency, credits consumed) from GET /v1/account/api-keys/usage.",
    inputSchema: {
      type: "object",
      properties: {
        api_key_id: { type: "string", description: "Optional API key ID filter." },
        key_prefix: { type: "string", description: "Optional API key prefix filter." },
        since: { type: "string", description: "Window start (RFC3339 or relative duration like 7d, default 30d)." },
      },
    },
  },
  {
    name: "nephis_user_quotas",
    description: "Fetch tenant resource quotas and current usage from GET /api/v1/user/quotas.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "nephis_recent_logs",
    description: "Fetch recent tenant-scoped gateway logs from GET /api/v1/logs/recent. Requires a project ('project_id', or alias 'project_slug'/'project') because recent logs are project-scoped.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Project ID/slug passed as ?project= (required at runtime; pass a project from thanaton_list_projects)" },
        project_slug: { type: "string", description: "Alias for project_id" },
        project: { type: "string", description: "Alias for project_id" },
        limit: { type: "number", description: "Optional maximum number of log entries to return (1-500)" },
      },
    },
  },
  {
    name: "nephis_trace_request",
    description: "Trace a request across gateway and downstream services using GET /v1/admin/observability/trace?request_id=... for debugging. Sends X-Admin-Secret when configured via env or provided.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string", description: "Correlation X-Request-ID to trace (allowed characters: A-Z, a-z, 0-9, ., _, :, -; max 128 chars)" },
        admin_secret: { type: "string", description: "Optional X-Admin-Secret override (falls back to NEPHIS_ADMIN_SECRET / THANATON_ADMIN_SECRET / X_ADMIN_SECRET)" },
      },
      required: ["request_id"],
    },
  },
  {
    name: "nephis_endpoints",
    description: "Discover public gateway endpoint catalog and routes from GET /v1/endpoints.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "nephis_rate_card",
    description: "Fetch billing rate card and per-operation credit pricing from GET /v1/billing/rate-card.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "eschaton_pacing_metrics",
    description: "Fetch live Eschaton pacing telemetry from GET /v1/metrics/pacing. Propagates HTTP 503 telemetry_unavailable honestly without fabricating numbers.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "nephis_admin_waf_pow",
    description: "Admin-scoped: inspect or update gateway WAF Proof-of-Work difficulty via GET/POST /v1/internal/admin/waf/pow-difficulty (requires X-Admin-Secret).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "set"], default: "get", description: "Read ('get') or update ('set') WAF PoW difficulty" },
        difficulty: { type: "number", description: "Leading zero hex nibbles (0-8) required for Hashcash PoW when action='set'" },
        enabled: { type: "boolean", description: "Optional flag to enable/disable WAF PoW challenge" },
        admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
      },
    },
  },
  {
    name: "nephis_admin_rate_card",
    description: "Admin-scoped: inspect or update the gateway dynamic rate-card via GET/POST /v1/internal/admin/finops/rate-card (requires X-Admin-Secret).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "set"], default: "get", description: "Read ('get') or update ('set') dynamic rate-card" },
        rates: { type: "object", description: "Rate-card map of operation names to credit prices when action='set'" },
        operation: { type: "string", description: "Single operation key to update (alternative to rates map)" },
        credits: { type: "number", description: "Credit cost for single operation update" },
        admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
      },
    },
  },
  {
    name: "nephis_admin_maintenance_shield",
    description: "Admin-scoped: inspect or toggle the gateway maintenance shield via GET/POST /v1/internal/admin/maintenance/shield (requires X-Admin-Secret).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "set"], default: "get", description: "Read ('get') or update ('set') maintenance shield" },
        enabled: { type: "boolean", description: "Enable (true) or disable (false) maintenance shield when action='set'" },
        message: { type: "string", description: "Optional maintenance notice returned in 503 responses" },
        allowlist_ips: { type: "array", items: { type: "string" }, description: "Optional CIDR/IP allowlist bypassing maintenance shield" },
        admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
      },
    },
  },
  {
    name: "nephis_report_client_log",
    description: "Submit a client-side diagnostic or error log event to POST /v1/telemetry/client-logs.",
    inputSchema: {
      type: "object",
      properties: {
        level: { type: "string", description: "Log level (e.g., INFO, WARN, ERROR)" },
        message: { type: "string", description: "Human-readable diagnostic message" },
        portal: { type: "string", description: "Optional source surface/portal name" },
        request_id: { type: "string", description: "Optional correlated X-Request-ID" },
        method: { type: "string", description: "Optional HTTP method" },
        url: { type: "string", description: "Optional request URL" },
        status: { type: "number", description: "Optional HTTP status code" },
        latency_ms: { type: "number", description: "Optional observed latency in ms" },
        error: { type: "string", description: "Optional raw error string" },
        meta: { type: "object", additionalProperties: { type: "string" }, description: "Optional string metadata map" },
      },
      required: ["level", "message"],
    },
  },
  {
    name: "nephis_doctor",
    description: "Run the 7-step non-admin, zero-credit diagnostic matrix (config, /healthz, /readyz, /v1/account, /v1/account/usage, /v1/user/reliability, and preflight) and return an honest DoctorReport.",
    inputSchema: {
      type: "object",
      properties: {
        refresh: { type: "boolean", description: "Pass ?refresh=1 to /readyz" },
        include_endpoints: { type: "boolean", description: "Also fetch /v1/endpoints catalog" },
      },
    },
  },
  {
    name: "eschaton_execute_suite",
    description: "Execute code across Eschaton engine suites (Apex [default], Void, Complexity, Sanitizer, MemoryProfile, FileIO, DBMS, SpecialJudge). Void suite expects a callable entrypoint matching runtime behavior (`def solve(*args)`, `def main(...)`, or `class Solution`). Note: Apex suite is deprecated/degraded.",
    inputSchema: {
      type: "object",
      properties: {
        database: {
          type: "string",
          enum: ["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "oracle", "qdrant"],
          default: "postgres",
          description: "Database engine backend for DBMS suite",
        },
        language_id: { type: "number", description: "Language ID (e.g. 54 for C++, 71 for Python 3, 202 for C++20, 204 for Python 3.11)" },
        source_code: { type: "string", description: "Source code to execute" },
        suite: { type: "string", enum: ["Apex", "Void", "Complexity", "Sanitizer", "MemoryProfile", "FileIO", "DBMS", "SpecialJudge"], default: "Apex", description: "Execution suite (default: Apex; Apex is deprecated)" },
        test_cases: {
          type: "array",
          description: "List of testcases with stdin, expected_output, and optional schema_sql or files",
          items: {
            type: "object",
            properties: {
              id: { type: "number" },
              stdin: { type: "string" },
              expected_output: { type: "string" },
              schema_sql: { type: "string" },
              files: { type: "object" },
              output_file: { type: "string" },
            },
          },
        },
        checker_code: { type: "string", description: "Custom validator checker source code for SpecialJudge suite" },
        checker_language_id: { type: "number", description: "Checker language ID (default 202)" },
        verbose: { type: "number", enum: [0, 1], description: "Verbose mode (0=early-exit short-circuit, 1=full diagnostics for Void suite)" },
      },
      required: ["language_id", "source_code"],
    },
  },
  {
    name: "eschaton_execute_routed",
    description: "Execute with the Eschaton/Thanaton/Mnemon routing contract. Safe source runs in Eschaton (Void suite expects `def solve(*args)`, `def main(...)`, or `class Solution`); OS-level source rejected by preflight runs in a Thanaton x86_64 (linux/amd64) sandbox (execution_mode: 'sandbox'); DBMS work with db_backend=mnemon runs against a real Mnemon database. For lab grading, database_grants scope 'fork_read' allows clone+run while 'fork_grade' is required for /grade.",
    inputSchema: {
      type: "object",
      properties: {
        language_id: { type: "number", description: "Language ID (e.g. 204 for Python 3.11, 202 for C++20)" },
        source_code: { type: "string", description: "Source code or SQL to execute" },
        suite: { type: "string", enum: ["Apex", "Void", "Complexity", "Sanitizer", "MemoryProfile", "FileIO", "DBMS", "SpecialJudge"], default: "Apex" },
        test_cases: { type: "array", items: { type: "object" }, description: "Optional Eschaton test cases" },
        db_backend: { type: "string", enum: ["mnemon"], description: "Use a real Mnemon database for DBMS suite" },
        tenant_id: { type: "string", description: "Mnemon tenant ID when db_backend=mnemon" },
        sql: { type: "string", description: "SQL override when db_backend=mnemon" },
      },
      required: ["language_id", "source_code"],
    },
  },
  {
    name: "eschaton_complexity_profile",
    description: "Deterministic cycle and instruction counter via Valgrind Lackey: measures exact guest instruction counts to mathematically prove O(N) vs O(N^2) complexity immune to CPU jitter.",
    inputSchema: {
      type: "object",
      properties: {
        language_id: { type: "number", default: 202, description: "C or C++ language ID (e.g. 50, 54, 201, 202)" },
        source_code: { type: "string", description: "C/C++ algorithm source code to profile" },
        stdin: { type: "string", default: "100", description: "Standard input for algorithm" },
      },
      required: ["source_code"],
    },
  },
  {
    name: "eschaton_sanitize_check",
    description: "AddressSanitizer (ASan) + UndefinedBehaviorSanitizer (UBSan) safety check: detects buffer overflows, memory leaks, and use-after-free bugs.",
    inputSchema: {
      type: "object",
      properties: {
        language_id: { type: "number", default: 202, description: "C or C++ language ID (e.g. 50, 54, 201, 202)" },
        source_code: { type: "string", description: "C/C++ source code to sanitize" },
        stdin: { type: "string", default: "", description: "Standard input" },
      },
      required: ["source_code"],
    },
  },
  {
    name: "eschaton_dbms_eval",
    description: "Automated SQL database grading across SQLite, PostgreSQL, MySQL, and Oracle: seeds an ephemeral database per testcase with schema_sql DDL/DML and evaluates queries.",
    inputSchema: {
      type: "object",
      properties: {
        source_code: { type: "string", description: "Python database query/app code" },
        schema_sql: { type: "string", description: "DDL/DML SQL statements to seed the test database" },
        database: { type: "string", enum: ["sqlite", "postgres", "mysql", "oracle"], default: "sqlite", description: "Database engine backend (sqlite, postgres, mysql, oracle)" },
        expected_output: { type: "string", description: "Expected query stdout" },
        stdin: { type: "string", default: "", description: "Optional standard input" },
      },
      required: ["source_code", "schema_sql"],
    },
  },
  {
    name: "eschaton_fileio_eval",
    description: "Isolated filesystem sandbox grading: seeds input files into sandbox disk, runs learner code that reads/writes files, and grades generated output file.",
    inputSchema: {
      type: "object",
      properties: {
        language_id: { type: "number", default: 204, description: "Language ID" },
        source_code: { type: "string", description: "Source code performing file I/O" },
        input_filename: { type: "string", default: "input.txt", description: "Input file name to seed" },
        input_content: { type: "string", default: "DATA", description: "Content of input file" },
        output_filename: { type: "string", default: "output.txt", description: "Expected output file to read and grade" },
        expected_output: { type: "string", description: "Expected content of the output file" },
      },
      required: ["source_code"],
    },
  },
  {
    name: "eschaton_special_judge",
    description: "Custom competitive programming checker binary validator: evaluates solutions with custom tolerances (e.g. 1e-6 float precision), multiple valid outputs, or graph permutations.",
    inputSchema: {
      type: "object",
      properties: {
        language_id: { type: "number", default: 202, description: "Solution language ID" },
        source_code: { type: "string", description: "Solution source code" },
        checker_code: { type: "string", description: "Custom validator checker source code" },
        checker_language_id: { type: "number", default: 202, description: "Checker language ID" },
        stdin: { type: "string", default: "5.0", description: "Testcase stdin" },
        expected_output: { type: "string", default: "2.5", description: "Testcase reference answer" },
      },
      required: ["source_code", "checker_code"],
    },
  },
  {
    name: "mnemon_rls_policy",
    description: "Configure PostgreSQL Row-Level Security (RLS) tenant isolation policies on a table to guarantee zero cross-tenant data leakage.",
    inputSchema: {
      type: "object",
      properties: {
        tenant_id: { type: "string", description: "Target tenant or database ID" },
        table: { type: "string", description: "Database table to secure with RLS" },
        policy_name: { type: "string", description: "Custom policy name (default: tenant_isolation_<table_name>)" },
        expression: { type: "string", description: "RLS SQL check expression (default: tenant_id = current_setting('app.current_tenant', true))" },
        action: { type: "string", enum: ["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"], default: "ALL", description: "SQL action covered by the policy" },
      },
      required: ["tenant_id", "table"],
    },
  },
  {
    name: "thanaton_slot_metrics",
    description: "Read live /proc PSS memory, CPU, and state metrics for a Thanaton project slot.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Project slug or ID" },
      },
      required: ["slug"],
    },
  },
  {
    name: "thanaton_reset_workspace",
    description: "Reset a Thanaton project's workspace to a clean state. Destructive: existing workspace contents are cleared.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Project slug or ID" },
      },
      required: ["slug"],
    },
  },
  {
    name: "nephis_prewarm_cohort",
    description: "Provision a cohort of compute sandboxes (and optional DB branches) in bounded concurrent batches.",
    inputSchema: {
      type: "object",
      properties: {
        count: { type: "number", description: "Number of slots to provision (1-200)" },
        cohort_id: { type: "string", description: "Optional explicit cohort ID" },
        name: { type: "string", description: "Optional cohort name" },
        template: { type: "string", description: "Template name (default: python)" },
        runtime: { type: "string", description: "Runtime (default: python)" },
        db_engine: { type: "string", description: "Optional DB engine (e.g. postgres, sqlite, mongodb, redis, qdrant)" },
        profile: { type: "string", enum: ["warm_pool", "elastic"], description: "Runtime profile" },
        external_ids: { type: "array", items: { type: "string" }, description: "Optional external slot IDs" },
        webhook_url: { type: "string", description: "Optional webhook URL for cohort.ready" },
        webhook_secret: { type: "string", description: "Optional HMAC secret for cohort.ready webhook" },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header" },
      },
      required: ["count"],
    },
  },
  {
    name: "nephis_get_cohort",
    description: "Get cohort provisioning status and slot inventory.",
    inputSchema: {
      type: "object",
      properties: {
        cohort_id: { type: "string", description: "Cohort ID" },
      },
      required: ["cohort_id"],
    },
  },
  {
    name: "nephis_cohort_fleet",
    description: "Query live /proc metrics, state, and preview URLs across all slots in a cohort.",
    inputSchema: {
      type: "object",
      properties: {
        cohort_id: { type: "string", description: "Cohort ID" },
      },
      required: ["cohort_id"],
    },
  },
  {
    name: "nephis_cohort_slot_action",
    description: "Execute a lifecycle action (restart, reset, kill) on a specific cohort slot.",
    inputSchema: {
      type: "object",
      properties: {
        cohort_id: { type: "string", description: "Cohort ID" },
        slot_id: { type: "string", description: "Slot ID" },
        action: { type: "string", enum: ["restart", "reset", "kill"], description: "Lifecycle action" },
      },
      required: ["cohort_id", "slot_id", "action"],
    },
  },
  {
    name: "nephis_teardown_cohort",
    description: "Tear down all sandboxes and DB branches in a cohort.",
    inputSchema: {
      type: "object",
      properties: {
        cohort_id: { type: "string", description: "Cohort ID" },
      },
      required: ["cohort_id"],
    },
  },
  {
    name: "nephis_submit_job",
    description: "Submit a grading job to the bounded in-memory worker pool (returns 202 QUEUED).",
    inputSchema: {
      type: "object",
      properties: {
        cohort_id: { type: "string", description: "Optional cohort ID" },
        external_id: { type: "string", description: "Optional external identifier" },
        kind: { type: "string", enum: ["code", "dbms", "api"], description: "Grading job kind (default: code)" },
        target_url: { type: "string", description: "Target URL for api jobs" },
        payload: { type: "object", description: "Job payload (e.g. source_code, language_id)" },
        webhook_url: { type: "string", description: "Optional webhook URL for job.completed" },
        webhook_secret: { type: "string", description: "Optional HMAC secret for job.completed webhook" },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header" },
      },
    },
  },
  {
    name: "nephis_get_job",
    description: "Poll a grading job's live status (QUEUED | RUNNING | PASSED | FAILED) and raw output.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", description: "Job ID" },
      },
      required: ["job_id"],
    },
  },
  {
    name: "nephis_jobs_leaderboard",
    description: "Retrieve real sorted grading scores and timings for completed jobs.",
    inputSchema: {
      type: "object",
      properties: {
        cohort_id: { type: "string", description: "Optional cohort ID filter" },
        limit: { type: "number", description: "Max entries (1-500, default 50)" },
      },
    },
  },
  {
    name: "nephis_runtime_profile",
    description: "Get or switch the runtime profile (warm_pool | elastic) globally or per cohort (admin).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "set"], description: "get or set (default: get)" },
        profile: { type: "string", enum: ["warm_pool", "elastic"], description: "Profile to set when action=set" },
        cohort_id: { type: "string", description: "Optional cohort ID override" },
        admin_secret: { type: "string", description: "Admin secret (or NEPHIS_ADMIN_SECRET env)" },
      },
    },
  },
  {
    name: "nephis_list_mesh_nodes",
    description: "List registered worker nodes in the multi-node mesh (admin).",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["thanaton", "mnemon", "eschaton"], description: "Optional node kind filter" },
        admin_secret: { type: "string", description: "Admin secret (or NEPHIS_ADMIN_SECRET env)" },
      },
    },
  },
  {
    name: "nephis_list_api_keys",
    description: "List self-service API keys for the authenticated tenant (masked prefixes, status, created_at).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "nephis_create_api_key",
    description: "Create a new self-service API key for the authenticated tenant.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Human-readable name for the API key" },
        environment: { type: "string", description: "Optional environment (e.g. live, test)" },
        rate_limit_rps: { type: "number", description: "Optional rate limit RPS" },
      },
      required: ["name"],
    },
  },
  {
    name: "nephis_revoke_api_key",
    description: "Revoke a self-service API key owned by the authenticated tenant.",
    inputSchema: {
      type: "object",
      properties: {
        key_id: { type: "string", description: "API key ID to revoke" },
      },
      required: ["key_id"],
    },
  },
  {
    name: "nephis_issue_stream_ticket",
    description: "Issue a short-lived single-use SSE stream ticket for logs or telemetry streams.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["*", "logs:stream", "telemetry:stream", "cdc:stream"], description: "Optional stream scope (default: *)" },
      },
    },
  },
  {
    name: "nephis_github_list_repos",
    description: "List GitHub repositories accessible to the tenant's connected GitHub OAuth account.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "nephis_github_list_branches",
    description: "List branches for a GitHub repository via the tenant's connected GitHub OAuth account.",
    inputSchema: {
      type: "object",
      properties: {
        owner: { type: "string", description: "GitHub repository owner/org" },
        repo: { type: "string", description: "GitHub repository name" },
      },
      required: ["owner", "repo"],
    },
  },
  {
    name: "mnemon_mysql_tables",
    description: "List tables and columns in a Mnemon MySQL project.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "mnemon_sqlite_tables",
    description: "List tables and columns in a Mnemon SQLite project.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "mnemon_mongodb_collections",
    description: "List collections in a Mnemon MongoDB project.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "mnemon_qdrant_collections",
    description: "List collections in a Mnemon Qdrant vector project.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "mnemon_qdrant_query",
    description: "Execute a Qdrant REST/query operation on a Mnemon Qdrant project.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        query: { type: "string", description: "Optional query string (e.g. GET /collections)" },
        method: { type: "string", description: "HTTP method (GET, POST, PUT, DELETE)" },
        path: { type: "string", description: "Qdrant API path (e.g. /collections)" },
        body: { type: "object", description: "Optional JSON body" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "mnemon_project_mysql_query",
    description: "Execute a SQL query on a Mnemon MySQL project via /v1/projects/{id}/mysql/query.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        query: { type: "string", description: "SQL query to execute" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id", "query"],
    },
  },
  {
    name: "mnemon_project_sqlite_query",
    description: "Execute a SQL query on a Mnemon SQLite project via /v1/projects/{id}/sqlite/query.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        query: { type: "string", description: "SQL query to execute" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id", "query"],
    },
  },
  {
    name: "mnemon_project_mongodb_query",
    description: "Execute a query on a Mnemon MongoDB project via /v1/projects/{id}/mongodb/query.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        query: { type: "string", description: "MongoDB query/command JSON or expression" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id", "query"],
    },
  },
  {
    name: "mnemon_project_redis_command",
    description: "Execute a Redis command on a Mnemon Redis project via /v1/projects/{id}/redis/command.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        command: { description: "Redis command string or array of args (e.g. ['PING'])" },
        branch: { type: "string", description: "Optional branch name" },
      },
      required: ["project_id", "command"],
    },
  },
  {
    name: "thanaton_create_lab_branch",
    description:
      "Create an isolated Course-Lab or Practical Exam branch via POST /api/v1/labs/{id}/branches. Supports lab_profile (browser_zero, request_pooled, checkpoint_lean, dedicated), selective Mnemon databases, grants, relative-path files_diff, and idle_freeze_seconds.",
    inputSchema: {
      type: "object",
      properties: {
        lab_id: { type: "string", description: "Target course lab ID" },
        branch_name: { type: "string", description: "Optional student or agent branch name (e.g. 'student-42')" },
        lab_profile: {
          type: "string",
          enum: [...ALLOWED_LAB_PROFILES],
          description: "Course-lab compute/isolation profile: 'browser_zero', 'request_pooled', 'checkpoint_lean', or 'dedicated'",
        },
        isolation_mode: {
          type: "string",
          enum: ["logical", "process"],
          description: "Mnemon database branch isolation mode ('logical' default for student labs; 'process' paid tiers only)",
        },
        databases: {
          type: "array",
          description: "Selective Mnemon databases to bind/branch (engine names such as 'postgres', 'mysql', 'sqlite', 'mongodb', 'redis', 'qdrant' or config objects)",
        },
        grants: {
          type: "array",
          description: "Access grants or scopes (e.g. 'fork_read', 'fork_grade') to attach or validate on the branch",
        },
        files_diff: {
          type: "object",
          description: "Map of clean relative file paths to file content strings (or null to delete) applied over the lab's main branch",
          additionalProperties: { type: ["string", "null"] },
        },
        starter_files: {
          type: "object",
          description: "Optional map of clean relative file paths to initial starter file content strings",
          additionalProperties: { type: "string" },
        },
        auto_start: {
          type: "boolean",
          description: "Whether to automatically start the lab branch service on creation",
        },
        init_command: {
          type: "string",
          description: "Optional initialization command for the lab branch service",
        },
        idle_freeze_seconds: {
          type: "integer",
          minimum: 0,
          maximum: 86400,
          description: "Seconds of inactivity before diff-backed autofreeze suspends the branch (0 or omitted lets backend resolve 30s/60s/180s by org tier)",
        },
        ttl_seconds: {
          type: "integer",
          minimum: 60,
          maximum: 2592000,
          description: "Optional branch TTL in seconds (60-2592000)",
        },
        env: {
          type: "object",
          description: "Optional extra environment variables injected into the lab branch",
          additionalProperties: { type: "string" },
        },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
      },
      required: ["lab_id"],
    },
  },
  {
    name: "thanaton_reset_lab_branch",
    description:
      "Reset a Course-Lab branch workspace and/or bound Mnemon databases back to clean parent state via POST /api/v1/labs/{id}/branches/{branch}/reset.",
    inputSchema: {
      type: "object",
      properties: {
        lab_id: { type: "string", description: "Target course lab ID" },
        branch: { type: "string", description: "Target lab branch name or ID to reset" },
        reset_databases: {
          type: "boolean",
          description: "Whether to also reset bound Mnemon database branches to parent state",
        },
        files_diff: {
          type: "object",
          description: "Optional relative-path file overrides to apply immediately after reset",
          additionalProperties: { type: ["string", "null"] },
        },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
      },
      required: ["lab_id", "branch"],
    },
  },
  {
    name: "thanaton_grade_lab_branch",
    description:
      "Grade a Course-Lab or Practical Exam branch via POST /api/v1/labs/{id}/branches/{branch}/grade. Supports { files_diff } external Playwright grading, frontend_mode, client_bundle_ref, and webhook_url, returning the real grader_mode, tests_passed/tests_total, and signed HMAC receipt.",
    inputSchema: {
      type: "object",
      properties: {
        lab_id: { type: "string", description: "Target course lab ID" },
        branch: { type: "string", description: "Target lab branch name or ID to grade (requires fork_grade grant scope)" },
        files_diff: {
          type: "object",
          description: "Relative file path -> content map (or null to delete) submitted for diff-backed / external Playwright grading",
          additionalProperties: { type: ["string", "null"] },
        },
        frontend_mode: {
          type: "string",
          enum: [...ALLOWED_FRONTEND_MODES],
          description: "Frontend grading mode: 'browser_react' or 'server'",
        },
        client_bundle_ref: {
          type: "string",
          description: "Reference/identifier for a pre-built client bundle used in frontend/browser_zero grading",
        },
        webhook_url: {
          type: "string",
          description: "Optional http:// or https:// callback URL for signed grading results",
        },
        timeout_seconds: {
          type: "integer",
          minimum: 1,
          maximum: 600,
          description: "Optional grading timeout in seconds (1-600)",
        },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
      },
      required: ["lab_id", "branch"],
    },
  },
  {
    name: "thanaton_freeze_lab_branch",
    description:
      "Freeze a Course-Lab branch (with optional diff-backed workspace snapshot) via POST /api/v1/labs/{id}/branches/{branch}/freeze.",
    inputSchema: {
      type: "object",
      properties: {
        lab_id: { type: "string", description: "Target course lab ID" },
        branch: { type: "string", description: "Target lab branch name or ID to freeze" },
        files_diff: {
          type: "object",
          description: "Optional relative file diff to persist into the freeze checkpoint",
          additionalProperties: { type: ["string", "null"] },
        },
        preserve_db: {
          type: "boolean",
          description: "Whether to preserve/snapshot bound Mnemon database state while freezing compute",
        },
        reason: { type: "string", description: "Optional audit reason for freezing (<=256 chars)" },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
      },
      required: ["lab_id", "branch"],
    },
  },
  {
    name: "nephis_autofreeze",
    description:
      "Trigger or configure diff-backed autofreeze for a Course-Lab branch (POST /api/v1/labs/{id}/branches/{branch}/autofreeze), sandbox (POST /api/v1/sandboxes/{id}/autofreeze), or tenant sweep (POST /v1/autofreeze).",
    inputSchema: {
      type: "object",
      properties: {
        lab_id: { type: "string", description: "Optional target course lab ID (requires 'branch')" },
        branch: { type: "string", description: "Target lab branch name or ID (required when lab_id is provided)" },
        sandbox_id: { type: "string", description: "Optional target sandbox ID (used when lab_id is omitted)" },
        lab_profile: {
          type: "string",
          enum: [...ALLOWED_LAB_PROFILES],
          description: "Optional lab_profile filter or target profile",
        },
        files_diff: {
          type: "object",
          description: "Optional relative file diff to persist into the diff-backed freeze snapshot",
          additionalProperties: { type: ["string", "null"] },
        },
        idle_freeze_seconds: {
          type: "integer",
          minimum: 0,
          maximum: 86400,
          description: "Idle threshold in seconds before autofreeze triggers (0-86400)",
        },
        dry_run: { type: "boolean", description: "If true, inspect eligible targets without freezing" },
        reason: { type: "string", description: "Optional audit reason (<=256 chars)" },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
      },
    },
  },
  {
    name: "mnemon_warm_schema_pool",
    description:
      "Pre-warm Mnemon WarmSchemaPool logical schemas for a project via POST /v1/projects/{id}/schema-pool/warm so student lab branches claim ready schemas without cold DDL latency.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
        target_size: {
          type: "integer",
          minimum: 1,
          maximum: 500,
          description: "Target number of pre-warmed logical schemas in the pool (1-500)",
        },
        parent_branch: { type: "string", description: "Optional parent branch to clone schema structure from (default: 'main')" },
        ttl_seconds: {
          type: "integer",
          minimum: 60,
          maximum: 86400,
          description: "Optional TTL in seconds for pooled warm schemas (60-86400)",
        },
        engine: {
          type: "string",
          description: "Optional database engine (e.g. 'postgres', 'mysql', 'sqlite', 'mongodb', 'redis', 'qdrant')",
        },
        idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "mnemon_schema_pool_status",
    description:
      "Inspect live Mnemon WarmSchemaPool status (ready, claimed, warming counts and capacity) via GET /v1/projects/{id}/schema-pool.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Mnemon project ID" },
      },
      required: ["project_id"],
    },
  },
  ...(ESCHATON_WAVE9_TOOLS as unknown as Tool[]),
  ...(THANATON_WAVE9_TOOLS as unknown as Tool[]),
  ...(MNEMON_WAVE9_TOOLS as unknown as Tool[]),
];

// Tenant bound to the authenticated API key, resolved once at startup.
// Every caller-supplied tenant_id is checked against this identity.
let authenticatedTenantId: string | undefined;
// Underlying whoami fetch (not a race): attached once in main() so a slow
// upstream (>5s) still resolves identity whenever it finishes, instead of
// orphaning the fetch and fail-closing tenant-scoped tools all session.
let tenantIdentityPromise: Promise<void> | null = null;
let tenantIdentityFailedAt = 0;
const TENANT_IDENTITY_RETRY_COOLDOWN_MS = 30_000;

function startTenantIdentityResolution(): Promise<void> {
  const p = callGatewayApi("/api/v1/auth/whoami")
    .then((identity: any) => {
      if (identity?.tenant_id) {
        authenticatedTenantId = String(identity.tenant_id);
        tenantIdentityFailedAt = 0;
      } else {
        tenantIdentityFailedAt = Date.now();
        tenantIdentityPromise = null;
      }
    })
    .catch((err: any) => {
      tenantIdentityFailedAt = Date.now();
      tenantIdentityPromise = null;
      console.error(`[Thanaton MCP] Tenant identity resolution failed: ${err.message}`);
    });
  tenantIdentityPromise = p;
  return p;
}

async function ensureTenantIdentity(): Promise<void> {
  if (authenticatedTenantId) return;
  if (!tenantIdentityPromise) {
    if (tenantIdentityFailedAt && Date.now() - tenantIdentityFailedAt < TENANT_IDENTITY_RETRY_COOLDOWN_MS) {
      return;
    }
    startTenantIdentityResolution();
  }
  if (!tenantIdentityPromise) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      tenantIdentityPromise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3000);
        if (typeof (timer as any).unref === "function") {
          (timer as any).unref();
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Initialize MCP Server
const server = new Server(
  {
    name: "nephis-mcp-server",
    version: MCP_SERVER_VERSION,
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

const ADMIN_FLEET_TOOLS = new Set<string>([
  "thanaton_fleet_metrics",
  "thanaton_fleet_projects",
  "thanaton_fleet_deployments",
  "thanaton_fleet_snapshots",
  "eschaton_admin_workers",
  "mnemon_wal_flush",
]);

function getAdminSecret(): string {
  return (
    process.env.NEPHIS_ADMIN_SECRET ||
    process.env.THANATON_ADMIN_SECRET ||
    process.env.X_ADMIN_SECRET ||
    ""
  ).trim();
}

async function probeGatewayRaw(
  endpoint: string,
  options: { method?: string; body?: string; withAuth?: boolean } = {}
): Promise<{
  ok: boolean;
  http_status: number;
  latency_ms: number;
  request_id: string;
  raw_body: string;
  data: any;
  network_error?: string;
}> {
  const url = `${NEPHIS_GATEWAY_URL}${endpoint}`;
  const method = (options.method || "GET").toUpperCase();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
  };
  const outboundReqId = ensureOutboundRequestId(headers);
  recordToolTrace(outboundReqId, []);
  if (options.withAuth !== false) {
    const apiKey = await getOrResolveApiKey();
    if (apiKey) {
      headers["Authorization"] = `Bearer ${apiKey}`;
      headers["X-API-Key"] = apiKey;
    }
  }
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: options.body,
      signal: AbortSignal.timeout(15000),
    });
    const latency_ms = Date.now() - started;
    const request_id = res.headers.get("x-request-id") || res.headers.get("X-Request-ID") || outboundReqId;
    const probeWarnings = extractResponseWarnings(res.headers);
    recordToolTrace(request_id, probeWarnings);
    const readRes = await readResponseTextBounded(res, MAX_PROBE_RESPONSE_BYTES);
    const raw_body = readRes.text;
    let data: any = null;
    if (!readRes.truncated) {
      try {
        data = raw_body ? JSON.parse(raw_body) : null;
      } catch {
        data = null;
      }
    }
    return {
      ok: res.ok && !readRes.truncated,
      http_status: res.status,
      latency_ms,
      request_id,
      raw_body,
      data,
      ...(readRes.truncated ? { network_error: `Probe response exceeded ${MAX_PROBE_RESPONSE_BYTES} byte limit` } : {}),
    };
  } catch (err: any) {
    return {
      ok: false,
      http_status: 0,
      latency_ms: Date.now() - started,
      request_id: "",
      raw_body: "",
      data: null,
      network_error: err?.message || String(err),
    };
  }
}

async function runNephisDoctor(opts: { refresh?: boolean; includeEndpoints?: boolean } = {}): Promise<any> {
  const checks: any[] = [];
  const apiKey = await getOrResolveApiKey();
  const hasKey = Boolean(apiKey);
  const nowIso = () => new Date().toISOString();

  // 1. config
  let urlValid = false;
  try {
    const parsed = new URL(NEPHIS_GATEWAY_URL);
    urlValid = parsed.protocol === "http:" || parsed.protocol === "https:";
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
      detail: { base_url: NEPHIS_GATEWAY_URL, has_api_key: hasKey },
      raw_error: `Invalid gateway base URL: ${NEPHIS_GATEWAY_URL}`,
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
      detail: { base_url: NEPHIS_GATEWAY_URL, has_api_key: false },
      raw_error: "No API key resolved from environment or ~/.nephis/credentials.json",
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
      detail: { base_url: NEPHIS_GATEWAY_URL, has_api_key: true },
      raw_error: null,
      remediation: null,
    });
  }

  // 2. gateway_healthz
  const healthProbe = await probeGatewayRaw("/healthz", { withAuth: false });
  const healthStatus = String(healthProbe.data?.status || "").toLowerCase();
  const healthOk = healthProbe.ok && healthProbe.data && (healthStatus === "ok" || healthStatus === "healthy");
  const healthDegraded = healthProbe.ok && healthProbe.data && healthStatus === "degraded";
  checks.push({
    name: "gateway_healthz",
    status: healthOk ? "PASS" : healthDegraded ? "WARN" : "FAIL",
    http_status: healthProbe.http_status || null,
    latency_ms: healthProbe.latency_ms,
    request_id: healthProbe.request_id || null,
    observed_at: nowIso(),
    detail: healthProbe.data || null,
    raw_error: healthOk ? null : (healthProbe.network_error || healthProbe.raw_body || `Unexpected health status: ${healthStatus || "invalid JSON"}`),
    remediation: healthOk ? null : "Inspect degraded upstream(s) and request_id.",
  });

  // 3. gateway_readyz
  const readyzPath = opts.refresh ? "/readyz?refresh=1" : "/readyz";
  const readyzProbe = await probeGatewayRaw(readyzPath, { withAuth: false });
  const readyOk = readyzProbe.http_status === 200 && readyzProbe.data?.ready === true;
  checks.push({
    name: "gateway_readyz",
    status: readyOk ? "PASS" : "FAIL",
    http_status: readyzProbe.http_status || null,
    latency_ms: readyzProbe.latency_ms,
    request_id: readyzProbe.request_id || null,
    observed_at: nowIso(),
    detail: readyzProbe.data || null,
    raw_error: readyOk ? null : (readyzProbe.network_error || readyzProbe.raw_body || `Readiness failed with HTTP ${readyzProbe.http_status}`),
    remediation: readyOk ? null : "Mutations may return 503 until failing upstream/event-journal recovers.",
  });

  // 4. auth_and_account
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
  } else {
    const acctProbe = await probeGatewayRaw("/v1/account", { withAuth: true });
    const acctOk = acctProbe.http_status === 200 && acctProbe.data?.active === true && acctProbe.data?.is_credits_expired !== true;
    checks.push({
      name: "auth_and_account",
      status: acctOk ? "PASS" : "FAIL",
      http_status: acctProbe.http_status || null,
      latency_ms: acctProbe.latency_ms,
      request_id: acctProbe.request_id || null,
      observed_at: nowIso(),
      detail: acctProbe.data || null,
      raw_error: acctOk ? null : (acctProbe.network_error || acctProbe.raw_body || `Account check failed (active=${acctProbe.data?.active}, expired=${acctProbe.data?.is_credits_expired})`),
      remediation: acctOk ? null : "Verify/rotate API key or renew expired credits.",
    });
  }

  // 5. credits_and_usage
  if (!hasKey) {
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
  } else {
    const usageProbe = await probeGatewayRaw("/v1/account/usage", { withAuth: true });
    if (usageProbe.http_status !== 200 || !usageProbe.data) {
      checks.push({
        name: "credits_and_usage",
        status: "FAIL",
        http_status: usageProbe.http_status || null,
        latency_ms: usageProbe.latency_ms,
        request_id: usageProbe.request_id || null,
        observed_at: nowIso(),
        detail: usageProbe.data || null,
        raw_error: usageProbe.network_error || usageProbe.raw_body || `HTTP ${usageProbe.http_status}`,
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
        http_status: usageProbe.http_status,
        latency_ms: usageProbe.latency_ms,
        request_id: usageProbe.request_id || null,
        observed_at: nowIso(),
        detail: usageProbe.data,
        raw_error: exhausted ? `Credits exhausted or daily quota reached (balance_credits=${bal})` : null,
        remediation: exhausted || lowOrNear ? "Top up credits or wait for 00:00 UTC daily quota reset." : null,
      });
    }
  }

  // 6. reliability
  if (!hasKey) {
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
    const relProbe = await probeGatewayRaw("/v1/user/reliability?limit=10", { withAuth: true });
    if (relProbe.http_status !== 200 || !relProbe.data) {
      checks.push({
        name: "reliability",
        status: "FAIL",
        http_status: relProbe.http_status || null,
        latency_ms: relProbe.latency_ms,
        request_id: relProbe.request_id || null,
        observed_at: nowIso(),
        detail: relProbe.data || null,
        raw_error: relProbe.network_error || relProbe.raw_body || `HTTP ${relProbe.http_status}`,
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
        http_status: relProbe.http_status,
        latency_ms: relProbe.latency_ms,
        request_id: relProbe.request_id || null,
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

  // 7. preflight_engine
  const preflightProbe = await probeGatewayRaw("/v1/execute/preflight", {
    method: "POST",
    body: JSON.stringify({ source_code: "print(1)", language_id: 204 }),
    withAuth: hasKey,
  });
  const preflightOk =
    preflightProbe.http_status === 200 &&
    preflightProbe.data?.allowed === true &&
    preflightProbe.data?.verdict === "allowed" &&
    preflightProbe.data?.recommended_backend === "eschaton";
  checks.push({
    name: "preflight_engine",
    status: preflightOk ? "PASS" : "FAIL",
    http_status: preflightProbe.http_status || null,
    latency_ms: preflightProbe.latency_ms,
    request_id: preflightProbe.request_id || null,
    observed_at: nowIso(),
    detail: preflightProbe.data || null,
    raw_error: preflightOk ? null : (preflightProbe.network_error || preflightProbe.raw_body || `Unexpected preflight response (HTTP ${preflightProbe.http_status})`),
    remediation: preflightOk ? null : "Verify Eschaton preflight / gateway routing.",
  });

  const hasFail = checks.some((c) => c.status === "FAIL");
  const hasWarnOrSkip = checks.some((c) => c.status === "WARN" || c.status === "SKIP");
  const overall_verdict = hasFail ? "FAIL" : hasWarnOrSkip ? "DEGRADED" : "HEALTHY";

  const report: Record<string, any> = {
    overall_verdict,
    base_url: NEPHIS_GATEWAY_URL,
    observed_at: nowIso(),
    checks,
  };

  if (opts.includeEndpoints) {
    const epProbe = await probeGatewayRaw("/v1/endpoints", { withAuth: false });
    report.endpoints = epProbe.ok ? epProbe.data : { error: epProbe.raw_body || epProbe.network_error, http_status: epProbe.http_status };
  }
  return report;
}

// Register list tools handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
  const hasAdmin = Boolean(getAdminSecret());
  const visible = TOOLS.filter((tool) => {
    if (!ENABLED_TOOLS.has(tool.name)) return false;
    if (ADMIN_FLEET_TOOLS.has(tool.name) && !hasAdmin) return false;
    if (!isToolInActiveFilter(tool.name, ACTIVE_TOOL_FILTER)) return false;
    return true;
  });
  return {
    tools: attachToolAnnotations(visible as any),
  };
});

function enrichToolResultWithTrace(result: any, ctx: ToolCallTraceContext): any {
  if (!result || !Array.isArray(result.content) || result.content.length === 0) {
    return result;
  }
  const durationMs = Date.now() - ctx.startedAt;
  const requestId = ctx.lastRequestId || ctx.toolRequestId;
  const scrubbedContent = result.content.map((item: any) =>
    item && item.type === "text" && typeof item.text === "string"
      ? { ...item, text: scrubSecretsInString(item.text) }
      : item
  );

  // If the tool already returned MCP dual output (summary in content + typed JSON in structuredContent),
  // enrich structuredContent with trace metadata and scrub any secrets.
  if (result.structuredContent && typeof result.structuredContent === "object" && !Array.isArray(result.structuredContent)) {
    const structured = scrubSecretsDeep({ ...result.structuredContent }) as Record<string, any>;
    if (structured.request_id === undefined) {
      structured.request_id = requestId;
    }
    if (structured.duration_ms === undefined) {
      structured.duration_ms = durationMs;
    }
    if (ctx.warnings.length > 0 && !Array.isArray(structured.warnings)) {
      structured.warnings = [...ctx.warnings];
    }
    return {
      ...result,
      content: scrubbedContent,
      structuredContent: structured,
    };
  }

  const first = scrubbedContent[0];
  if (first && first.type === "text" && typeof first.text === "string") {
    const trimmed = first.text.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsedArr = scrubSecretsDeep(JSON.parse(trimmed));
        if (Array.isArray(parsedArr)) {
          return {
            ...result,
            content: [{ ...first, text: JSON.stringify(parsedArr, null, 2) }, ...scrubbedContent.slice(1)],
          };
        }
      } catch {}
    }
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = scrubSecretsDeep(JSON.parse(trimmed));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          if (parsed.request_id === undefined) {
            parsed.request_id = requestId;
          }
          if (parsed.duration_ms === undefined) {
            parsed.duration_ms = durationMs;
          }
          if (ctx.warnings.length > 0 && !Array.isArray(parsed.warnings)) {
            parsed.warnings = [...ctx.warnings];
          }
          const { bounded, truncated } = boundPayloadForMcp(parsed);
          const structuredContent = truncated ? { ...bounded, _output_truncated: true } : bounded;
          return {
            ...result,
            content: [{ ...first, text: JSON.stringify(parsed, null, 2) }, ...scrubbedContent.slice(1)],
            structuredContent,
          };
        }
      } catch {}
    }
  }
  return {
    ...result,
    content: scrubbedContent,
  };
}

async function dispatchCourseLabRequest(req: CourseLabHttpRequest): Promise<any> {
  const fetchOpts: RequestInit = {
    method: req.method,
    headers: req.headers,
    ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
  };
  if (req.service === "mnemon") {
    return callMnemonApi(req.endpoint, fetchOpts);
  }
  if (req.service === "gateway") {
    return callGatewayApi(req.endpoint, fetchOpts);
  }
  return callThanatonApi(req.endpoint, fetchOpts);
}

// Register call tool handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const toolCtx: ToolCallTraceContext = {
    toolRequestId: generateRequestId("mcp"),
    startedAt: Date.now(),
    lastRequestId: "",
    warnings: [],
  };
  return toolTraceStorage.run(toolCtx, async () => {
  const { name: requestedName, arguments: args } = request.params;
  const name = TOOL_ALIASES[requestedName] ?? requestedName;

  if (!TOOLS.some((t) => t.name === name) && !(requestedName in TOOL_ALIASES)) {
    return {
      content: [{ type: "text", text: `Unknown tool: ${requestedName}` }],
      isError: true,
    };
  }

  if (!ENABLED_TOOLS.has(name)) {
    return disabledToolResponse(requestedName);
  }

  if (!isToolInActiveFilter(name, ACTIVE_TOOL_FILTER)) {
    const activeLabel = ACTIVE_TOOL_FILTER.profile
      ? `profile=${ACTIVE_TOOL_FILTER.profile}`
      : `suites=${ACTIVE_TOOL_FILTER.suites.join(",")}`;
    return {
      content: [{
        type: "text",
        text: `Tool '${requestedName}' is not loaded in the active filter (${activeLabel}). Restart with --profile=full, --tools=all, NEPHIS_MCP_PROFILE=full, or NEPHIS_MCP_TOOLS=all to enable it.`,
      }],
      isError: true,
    };
  }

  const rawArgs = (args || {}) as Record<string, unknown>;
  const allowCrossTenant = process.env.NEPHIS_ALLOW_CROSS_TENANT === "1";
  // mnemon_create_tenant provisions a brand-new tenant_id, so there is no
  // pre-existing scope to match; still validate the identifier syntax so
  // path-traversal, non-string, and control-character inputs are rejected.
  if (name === "mnemon_create_tenant") {
    const idCheck = validateTenantIdentifier(rawArgs.tenant_id, "tenant_id");
    if (idCheck.error) {
      return {
        content: [{ type: "text", text: idCheck.error }],
        isError: true,
      };
    }
  } else {
    await ensureTenantIdentity();
    const scopedArgs: Record<string, unknown> = {
      ...rawArgs,
      tenant_id: rawArgs.tenant_id ?? ((name.startsWith("mnemon_") || name === "nephis_agent_env_up") ? rawArgs.project_id : undefined),
    };
    const scope = checkTenantScope(scopedArgs, authenticatedTenantId, allowCrossTenant);
    if (!scope.allowed) {
      return {
        content: [{ type: "text", text: scope.reason ?? "Tenant scope check failed." }],
        isError: true,
      };
    }
    // If a mnemon_* tool receives BOTH tenant_id and project_id, validate project_id too
    // so an in-scope tenant_id cannot mask an out-of-scope or traversal project_id.
    if (
      name.startsWith("mnemon_") &&
      rawArgs.tenant_id !== undefined &&
      rawArgs.project_id !== undefined &&
      rawArgs.project_id !== rawArgs.tenant_id
    ) {
      const projectScope = checkTenantScope(
        { tenant_id: rawArgs.project_id },
        authenticatedTenantId,
        allowCrossTenant
      );
      if (!projectScope.allowed) {
        return {
          content: [{ type: "text", text: projectScope.reason ?? "Project scope check failed." }],
          isError: true,
        };
      }
    }
  }

  const executeTool = async () => {
    switch (name) {
      case "command_events": {
        const params = new URLSearchParams();
        if (args?.target) params.set("target", String(args.target));
        if (args?.limit !== undefined) {
          const limitNum = Number(args.limit);
          if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 200) {
            return {
              content: [{ type: "text", text: "Error: 'limit' must be an integer between 1 and 200." }],
              isError: true,
            };
          }
          params.set("limit", String(limitNum));
        }
        const qs = params.toString();
        const result = await callGatewayApi(qs ? `/v1/events?${qs}` : "/v1/events");
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }

      case "thanaton_spawn_sandbox": {
        const execCheck = validateExecutionMode(args?.execution_mode);
        if (execCheck.error) {
          return { content: [{ type: "text", text: execCheck.error }], isError: true };
        }
        const starterCheck = validateStarterFiles(args?.starter_files, "starter_files");
        if (starterCheck.error) {
          return { content: [{ type: "text", text: starterCheck.error }], isError: true };
        }
        const initCmdCheck = validateOptionalCommand(args?.init_command, "init_command");
        if (initCmdCheck.error) {
          return { content: [{ type: "text", text: initCmdCheck.error }], isError: true };
        }
        if (args?.auto_start !== undefined && typeof args.auto_start !== "boolean") {
          return { content: [{ type: "text", text: "Error: 'auto_start' must be a boolean." }], isError: true };
        }
        const idleCheck = validateBoundedInteger(args?.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
        if (idleCheck.error) {
          return { content: [{ type: "text", text: idleCheck.error }], isError: true };
        }
        const runtime = (args?.runtime as string) || "sandbox";
        const memoryMb = (args?.memory_mb as number) || 256;
        const withDb = Boolean(args?.with_db);

        const spawnBody: Record<string, unknown> = {
          runtime,
          execution_mode: execCheck.value,
          memory_mb: memoryMb,
          with_db: withDb,
        };
        if (starterCheck.value !== undefined) spawnBody.starter_files = starterCheck.value;
        if (args?.auto_start !== undefined) spawnBody.auto_start = args.auto_start;
        if (initCmdCheck.value !== undefined) spawnBody.init_command = initCmdCheck.value;
        // Omit idle_freeze_seconds when omitted or 0 so backend resolves 30s/60s/180s by org tier
        if (idleCheck.value !== undefined && idleCheck.value > 0) {
          spawnBody.idle_freeze_seconds = idleCheck.value;
        }

        try {
          const res = await callThanatonApi("/v1/sandboxes", {
            method: "POST",
            body: JSON.stringify(spawnBody),
          });

          if (typeof res?.id === "string" && res.id.trim()) {
            trackLocalSandbox({
              id: res.id,
              runtime,
              state: "running",
              memoryMb,
              hasDb: withDb,
              dbUrl: res.db_url,
              createdAt: new Date().toISOString(),
            });
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: res.status ?? null,
                    sandbox_id: res.id ?? null,
                    node_id: res.node_id ?? res._trace?.node_id ?? null,
                    overspill_target: res.overspill_target ?? res._trace?.overspill_target ?? null,
                    overspill_reason: res.overspill_reason ?? res._trace?.overspill_reason ?? null,
                    idle_freeze_seconds: res.idle_freeze_seconds ?? null,
                    runtime: res.runtime ?? null,
                    state: res.state ?? null,
                    boot_duration_ms: res.boot_duration_ms ?? null,
                    db_url: res.db_url ?? null,
                    raw_response: res,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_exec_command": {
        const command = String(args?.command || "").trim();
        if (!command) {
          return {
            content: [{ type: "text", text: "Error: 'command' argument is required and cannot be empty." }],
            isError: true,
          };
        }
        const timeoutMs = Number(args?.timeout_ms) || 15000;
        let sandboxId = args?.sandbox_id as string | undefined;
        if (sandboxId !== undefined && sandboxId !== null && String(sandboxId).trim() !== "") {
          const sbxCheck = validateProjectIdentifier(sandboxId, "sandbox_id");
          if (sbxCheck.error) {
            return { content: [{ type: "text", text: sbxCheck.error }], isError: true };
          }
          sandboxId = sbxCheck.value;
        } else {
          sandboxId = undefined;
        }

        if (!sandboxId) {
          const running = Array.from(localSandboxes.values()).find((s) => s.state === "running");
          sandboxId = running?.id;
        }

        try {
          const res = sandboxId
            ? await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/exec`, {
                method: "POST",
                body: JSON.stringify({
                  command,
                  timeout_ms: timeoutMs,
                }),
              })
            : await callThanatonApi("/v1/sandboxes/run", {
                method: "POST",
                body: JSON.stringify({
                  command,
                  timeout_ms: timeoutMs,
                }),
              });

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    sandbox_id: res.sandbox_id ?? sandboxId ?? null,
                    command,
                    stdout: res.stdout ?? res.output ?? null,
                    stderr: res.stderr ?? null,
                    exit_code: res.exit_code ?? null,
                    duration_ms: res.duration_ms ?? null,
                    raw_response: res,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_run_code": {
        const language = String(args?.language || "python");
        const code = String(args?.code || "").trim();
        const timeoutMs = Number(args?.timeout_ms) || 10000;

        if (!code) {
          return {
            content: [{ type: "text", text: "Error: 'code' argument is required and cannot be empty." }],
            isError: true,
          };
        }

        const b64 = Buffer.from(code, "utf-8").toString("base64");
        let runnerCmd = "";
        switch (language.toLowerCase()) {
          case "python":
            runnerCmd = `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`;
            break;
          case "javascript":
          case "node":
            runnerCmd = `node -e "eval(Buffer.from('${b64}', 'base64').toString('utf-8'))"`;
            break;
          case "typescript":
            runnerCmd = `npx -y tsx -e "eval(Buffer.from('${b64}', 'base64').toString('utf-8'))"`;
            break;
          case "bash":
          case "sh":
            runnerCmd = `echo '${b64}' | base64 -d | bash`;
            break;

          default:
            runnerCmd = `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`;
        }

        try {
          const res = await callThanatonApi(`/v1/execute`, {
            method: "POST",
            body: JSON.stringify({
              language,
              code,
              timeout_ms: timeoutMs,
            }),
          });

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    language,
                    stdout: res.stdout ?? null,
                    stderr: res.stderr ?? null,
                    exit_code: res.exit_code ?? null,
                    execution_time_ms: res.execution_time_ms ?? null,
                    timing_status: res.execution_time_ms == null ? "not_measured" : "reported_by_provider",
                    raw_response: res,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_list_sandboxes": {
        try {
          const remoteSandboxes = await callThanatonApi("/v1/sandboxes");
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(remoteSandboxes, null, 2),
              },
            ],
          };
        } catch (err: any) {
          if (err instanceof McpApiError && err.statusCode !== 404 && err.statusCode !== 405) {
            throw err;
          }
          try {
            const resp = await callThanatonApi("/api/v1/sandboxes");
            const list = Array.isArray(resp) ? resp : (resp?.sandboxes || resp?.projects || []);
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ total: list.length, sandboxes: list }, null, 2),
                },
              ],
            };
          } catch (fallbackErr: any) {
            if (fallbackErr instanceof McpApiError) throw fallbackErr;
            if (err instanceof McpApiError) throw err;
            return {
              content: [
                {
                  type: "text",
                  text: `Thanaton API Error: failed to list sandboxes (${fallbackErr?.message || err?.message || "unreachable"})`,
                },
              ],
              isError: true,
            };
          }
        }
      }

      case "thanaton_wake_sandbox": {
        const sbxCheck = validateProjectIdentifier(args?.sandbox_id, "sandbox_id");
        if (sbxCheck.error) {
          return {
            content: [{ type: "text", text: sbxCheck.error }],
            isError: true,
          };
        }
        const sandboxId = sbxCheck.value!;
        try {
          const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/wake`, { method: "POST" });
          let sbx = localSandboxes.get(sandboxId);
          if (sbx) {
            sbx.state = "running";
          } else {
            localSandboxes.set(sandboxId, {
              id: sandboxId,
              runtime: "sandbox",
              state: "running",
              memoryMb: 256,
              hasDb: false,
              createdAt: new Date().toISOString(),
            });
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ status: "woken", sandbox_id: sandboxId, latency_ms: res.result?.latency_ms ?? res.wake_duration_ms ?? null }, null, 2),
              },
            ],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_sleep_sandbox": {
        const sbxCheck = validateProjectIdentifier(args?.sandbox_id, "sandbox_id");
        if (sbxCheck.error) {
          return {
            content: [{ type: "text", text: sbxCheck.error }],
            isError: true,
          };
        }
        const sandboxId = sbxCheck.value!;
        try {
          const sleepRes = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/sleep`, { method: "POST" });
          let sbx = localSandboxes.get(sandboxId);
          if (sbx) {
            sbx.state = "sleeping";
          } else {
            localSandboxes.set(sandboxId, {
              id: sandboxId,
              runtime: "sandbox",
              state: "sleeping",
              memoryMb: 256,
              hasDb: false,
              createdAt: new Date().toISOString(),
            });
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  typeof sleepRes === "object" && sleepRes !== null
                    ? { sandbox_id: sandboxId, ...sleepRes }
                    : { status: "hibernated", sandbox_id: sandboxId },
                  null,
                  2
                ),
              },
            ],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_destroy_sandbox": {
        const sbxCheck = validateProjectIdentifier(args?.sandbox_id, "sandbox_id");
        if (sbxCheck.error) {
          return {
            content: [{ type: "text", text: sbxCheck.error }],
            isError: true,
          };
        }
        const sandboxId = sbxCheck.value!;
        try {
          await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}`, { method: "DELETE" });
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
        localSandboxes.delete(sandboxId);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ status: "destroyed", sandbox_id: sandboxId }, null, 2),
            },
          ],
        };
      }

      case "thanaton_list_projects": {
        try {
          const res = await callThanatonApi("/api/v1/projects");
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (err: any) {
          if (err instanceof McpApiError) throw err;
          return {
            content: [{ type: "text", text: `Thanaton API error: ${err?.message || err}` }],
            isError: true,
          };
        }
      }

      case "thanaton_create_project": {
        const a = (args || {}) as any;
        const execCheck = validateExecutionMode(a.execution_mode);
        if (execCheck.error) {
          return { content: [{ type: "text", text: execCheck.error }], isError: true };
        }
        const starterCheck = validateStarterFiles(a.starter_files, "starter_files");
        if (starterCheck.error) {
          return { content: [{ type: "text", text: starterCheck.error }], isError: true };
        }
        const initCmdCheck = validateOptionalCommand(a.init_command, "init_command");
        if (initCmdCheck.error) {
          return { content: [{ type: "text", text: initCmdCheck.error }], isError: true };
        }
        if (a.auto_start !== undefined && typeof a.auto_start !== "boolean") {
          return { content: [{ type: "text", text: "Error: 'auto_start' must be a boolean." }], isError: true };
        }
        const idleCheck = validateBoundedInteger(a.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
        if (idleCheck.error) {
          return { content: [{ type: "text", text: idleCheck.error }], isError: true };
        }
        const projBody: Record<string, unknown> = {
          name: a.name,
          slug: a.slug || "",
          runtime: a.runtime || "nodejs",
          execution_mode: execCheck.value,
          app_port: a.app_port || 3000,
        };
        if (starterCheck.value !== undefined) projBody.starter_files = starterCheck.value;
        if (a.auto_start !== undefined) projBody.auto_start = a.auto_start;
        if (initCmdCheck.value !== undefined) projBody.init_command = initCmdCheck.value;
        if (idleCheck.value !== undefined && idleCheck.value > 0) {
          projBody.idle_freeze_seconds = idleCheck.value;
        }
        const res = await callThanatonApi("/api/v1/projects", {
          method: "POST",
          body: JSON.stringify(projBody),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_stop_project": {
        const a = (args || {}) as any;
        const pid = String(a.project_id || "").trim();
        if (!pid) return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/stop`, { method: "POST" });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_start_project": {
        const a = (args || {}) as any;
        const pid = String(a.project_id || "").trim();
        if (!pid) return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/start`, { method: "POST" });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_stop_project_branch": {
        const a = (args || {}) as any;
        const pid = String(a.project_id || "").trim();
        const bid = String(a.branch_id || "").trim();
        if (!pid || !bid) return { content: [{ type: "text", text: "Error: 'project_id' and 'branch_id' are required." }], isError: true };
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/branches/${encodeURIComponent(bid)}/stop`, { method: "POST" });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_start_project_branch": {
        const a = (args || {}) as any;
        const pid = String(a.project_id || "").trim();
        const bid = String(a.branch_id || "").trim();
        if (!pid || !bid) return { content: [{ type: "text", text: "Error: 'project_id' and 'branch_id' are required." }], isError: true };
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/branches/${encodeURIComponent(bid)}/start`, { method: "POST" });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_deploy_code": {
        const a = (args || {}) as any;
        const slug = String(a.project_slug || a.project_id || "").trim();
        if (!slug) {
          return {
            content: [{ type: "text", text: "Error: 'project_slug' (or 'project_id') is required." }],
            isError: true,
          };
        }
        const execCheck = validateExecutionMode(a.execution_mode);
        if (execCheck.error) {
          return { content: [{ type: "text", text: execCheck.error }], isError: true };
        }
        const runtime = String(a.runtime || "python");
        const defaultFilename = runtime === "nodejs" ? "server.js" : "app.py";
        const body: Record<string, any> = {
          code: a.code || "",
          filename: a.filename || defaultFilename,
          runtime,
          execution_mode: execCheck.value,
        };
        if (a.environment) body.environment = String(a.environment);
        if (a.branch) body.branch = String(a.branch);
        if (a.bundle_tar_b64) body.bundle_tar_b64 = String(a.bundle_tar_b64);
        if (a.image) body.image = String(a.image);
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/deploy`, {
          method: "POST",
          body: JSON.stringify(body),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_get_logs": {
        const a = (args || {}) as any;
        const slug = String(a.project_slug || a.project_id || "");
        if (!slug) {
          return { content: [{ type: "text", text: "Error: 'project_slug' (or 'project_id') is required." }], isError: true };
        }
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/logs`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_manage_env": {
        const a = (args || {}) as any;
        const project_id = String(a.project_id || "");
        if (!project_id) {
          return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        }
        const action = String(a.action || "list");
        if (action === "list") {
          const res = await callThanatonApi(`/api/v1/projects/env?project_id=${encodeURIComponent(project_id)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "set") {
          const res = await callThanatonApi("/api/v1/projects/env", {
            method: "POST",
            body: JSON.stringify({
              project_id,
              key: a.key,
              value: a.value,
              environment: a.environment || "all",
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "delete") {
          const res = await callThanatonApi(`/api/v1/projects/env?project_id=${encodeURIComponent(project_id)}&key=${encodeURIComponent(a.key)}`, {
            method: "DELETE",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        throw new Error(`Unsupported action: ${action}`);
      }

      case "thanaton_rollback": {
        const a = (args || {}) as any;
        const endpoint = a.atomic !== false ? "/api/v1/projects/rollback-atomic" : "/api/v1/projects/rollback";
        const res = await callThanatonApi(endpoint, {
          method: "POST",
          body: JSON.stringify({
            project_id: a.project_id,
            target_deployment_id: a.deployment_id || "",
            deployment_id: a.deployment_id || "",
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_promote": {
        const a = (args || {}) as any;
        const endpoint = a.atomic !== false ? "/api/v1/projects/promote-atomic" : "/api/v1/projects/promote";
        const res = await callThanatonApi(endpoint, {
          method: "POST",
          body: JSON.stringify({
            project_id: a.project_id,
            skip_health_gate: Boolean(a.skip_health_gate),
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_inspect_environments": {
        const a = (args || {}) as any;
        const res = await callThanatonApi(`/api/v1/projects/environments?project_id=${encodeURIComponent(a.project_id)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_diff_deployments": {
        const a = (args || {}) as any;
        let url = `/api/v1/projects/diff?project_id=${encodeURIComponent(a.project_id)}`;
        if (a.from) url += `&from=${encodeURIComponent(a.from)}`;
        if (a.to) url += `&to=${encodeURIComponent(a.to)}`;
        const res = await callThanatonApi(url);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_list_deployments": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const res = await callThanatonApi(`/api/v1/projects/deployments?project_id=${encodeURIComponent(projectId)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_deployment_status": {
        const a = (args || {}) as any;
        const depId = String(a.id || "");
        const res = await callThanatonApi(`/api/v1/deployments/status?id=${encodeURIComponent(depId)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_set_preview": {
        const a = (args || {}) as any;
        const res = await callThanatonApi("/api/v1/projects/set-preview", {
          method: "POST",
          body: JSON.stringify({
            project_id: String(a.project_id || ""),
            deployment_id: String(a.deployment_id || ""),
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_project_metrics": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const res = await callThanatonApi(`/api/v1/analytics/overview?project_id=${encodeURIComponent(projectId)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_sandbox_telemetry": {
        const a = (args || {}) as any;
        const sbxId = a.sandbox_id ? `?sandbox_id=${encodeURIComponent(a.sandbox_id)}` : "";
        const res = await callThanatonApi(`/api/v1/user/sandboxes/telemetry${sbxId}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_cluster_live_metrics": {
        const adminSecret = process.env.THANATON_ADMIN_SECRET || process.env.X_ADMIN_SECRET || "";
        const headers: Record<string, string> = {};
        if (adminSecret) {
          headers["X-Admin-Secret"] = adminSecret;
        }
        const res = await callThanatonApi("/api/v1/admin/metrics/live", { headers });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }
      case "mnemon_metrics_catalog": {
        const res = await callMnemonApi("/v1/metrics/catalog");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_metrics_branches": {
        const res = await callMnemonApi("/v1/metrics/branches");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_metrics_snapshots": {
        const res = await callMnemonApi("/v1/metrics/snapshots");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_project_metrics": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/metrics/overview`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_fleet_metrics": {
        const adminSecret = getAdminSecret();
        const headers: Record<string, string> = {};
        if (adminSecret) {
          headers["X-Admin-Secret"] = adminSecret;
          headers["X-Admin-Key"] = adminSecret;
        }
        const res = await callThanatonApi("/api/v1/metrics/fleet/overview", { headers });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_fleet_projects": {
        const adminSecret = getAdminSecret();
        const headers: Record<string, string> = {};
        if (adminSecret) {
          headers["X-Admin-Secret"] = adminSecret;
          headers["X-Admin-Key"] = adminSecret;
        }
        const res = await callThanatonApi("/api/v1/metrics/fleet/projects", { headers });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_fleet_deployments": {
        const adminSecret = getAdminSecret();
        const headers: Record<string, string> = {};
        if (adminSecret) {
          headers["X-Admin-Secret"] = adminSecret;
          headers["X-Admin-Key"] = adminSecret;
        }
        const res = await callThanatonApi("/api/v1/metrics/fleet/deployments", { headers });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_fleet_snapshots": {
        const adminSecret = getAdminSecret();
        const headers: Record<string, string> = {};
        if (adminSecret) {
          headers["X-Admin-Secret"] = adminSecret;
          headers["X-Admin-Key"] = adminSecret;
        }
        const res = await callThanatonApi("/api/v1/metrics/fleet/snapshots", { headers });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }



      case "thanaton_configure_waf": {
        const a = (args || {}) as any;
        const project_id = String(a.project_id || "");
        const action = String(a.action || "get");
        if (action === "get") {
          const res = await callThanatonApi(`/api/v1/projects/waf?project_id=${encodeURIComponent(project_id)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else {
          const res = await callThanatonApi("/api/v1/projects/waf", {
            method: "POST",
            body: JSON.stringify({
              project_id,
              attack_mode: Boolean(a.attack_mode),
              rate_limit_rps: a.rate_limit_rps || 1000,
              blocked_ips: a.blocked_ips || a.blocklist || [],
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
      }

      case "thanaton_configure_scaling": {
        const a = (args || {}) as any;
        const project_id = String(a.project_id || "");
        const action = String(a.action || "get");
        if (action === "get") {
          const res = await callThanatonApi(`/api/v1/projects/scaling?project_id=${encodeURIComponent(project_id)}`, {
            method: "GET",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else {
          const payload: any = { project_id };
          if (a.always_on !== undefined) payload.always_on = Boolean(a.always_on);
          if (a.idle_timeout_seconds !== undefined) payload.idle_timeout_seconds = Number(a.idle_timeout_seconds);
          if (a.memory_mb !== undefined) payload.memory_mb = Number(a.memory_mb);
          if (a.vcpu_count !== undefined) payload.vcpu_count = Number(a.vcpu_count);
          const res = await callThanatonApi("/api/v1/projects/scaling", {
            method: "POST",
            body: JSON.stringify(payload),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
      }

      // --- Mnemon-DB Serverless PostgreSQL Tools ---
      case "mnemon_list_tenants": {
        try {
          const tenants = await callMnemonApi("/v1/tenants");
          return { content: [{ type: "text", text: JSON.stringify(tenants, null, 2) }] };
        } catch (err: any) {
          if (err instanceof McpApiError) throw err;
          return {
            content: [{ type: "text", text: `Mnemon API error: ${err?.message || err}` }],
            isError: true,
          };
        }
      }

      case "mnemon_create_tenant": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "").trim();
        const engine = String(a.engine || "postgres").toLowerCase();
        const memory_mb = Number(a.memory_mb || 512);
        const vcpus = Number(a.vcpus || 2);
        const port = Number(a.port || 0);

        if (!tenant_id) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }],
            isError: true,
          };
        }

        try {
          let res: any;
          if (engine === "sqlite") {
            res = await callMnemonApi("/v1/sqlite/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id }),
            });
          } else if (engine === "redis") {
            res = await callMnemonApi("/v1/redis/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id, max_memory_mb: memory_mb }),
            });
          } else if (engine === "mongodb") {
            res = await callMnemonApi("/v1/mongodb/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id, memory_max_mb: memory_mb }),
            });
          } else if (engine === "qdrant") {
            res = await callMnemonApi("/v1/qdrant/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id }),
            });
          } else {
            const idleCheck = validateBoundedInteger(a.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
            if (idleCheck.error) {
              return { content: [{ type: "text", text: idleCheck.error }], isError: true };
            }
            const provBody: Record<string, unknown> = { tenant_id, engine, memory_mb, vcpus, port };
            if (idleCheck.value !== undefined && idleCheck.value > 0) {
              provBody.idle_freeze_seconds = idleCheck.value;
            }
            res = await callMnemonApi("/v1/tenants/provision", {
              method: "POST",
              body: JSON.stringify(provBody),
            });
          }
          const overspillPeer = res?.overspill_peer ?? res?._trace?.overspill_peer ?? null;
          const peerConnStr = res?.peer_connection_string ?? res?.connection_string ?? res?.dsn ?? null;
          const enriched =
            res && typeof res === "object" && !Array.isArray(res) && overspillPeer
              ? {
                  ...res,
                  overspill_peer: overspillPeer,
                  ...(peerConnStr ? { peer_connection_string: peerConnStr } : {}),
                }
              : res;
          return { content: [{ type: "text", text: JSON.stringify(enriched, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_delete_tenant": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "").trim();
        if (!tenant_id) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }],
            isError: true,
          };
        }
        try {
          const res = await callMnemonApi(`/v1/tenants/${encodeURIComponent(tenant_id)}`, {
            method: "DELETE",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_create_branch": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        const new_branch = String(a.new_branch || "").trim();
        const parent_branch = String(a.parent_branch || "main").trim() || "main";
        const target_lsn = Number(a.target_lsn || 0);
        const engine = String(a.engine || "postgres").toLowerCase();
        const isoCheck = normalizeIsolationMode(a.isolation_mode);

        if (!tenant_id) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }],
            isError: true,
          };
        }
        if (!new_branch) {
          return {
            content: [{ type: "text", text: "Error: 'new_branch' argument is required and cannot be empty." }],
            isError: true,
          };
        }
        if (isoCheck.error) {
          return {
            content: [{ type: "text", text: isoCheck.error }],
            isError: true,
          };
        }
        const isolation_mode = isoCheck.value!;

        try {
          let res: any;
          if (engine === "sqlite" || engine === "redis" || engine === "mongodb" || engine === "qdrant") {
            const parent_tenant = parent_branch && parent_branch !== "main" ? parent_branch : tenant_id;
            const multiEngineBody = {
              parent_tenant,
              tenant_id,
              new_branch,
              parent_branch,
              engine,
              isolation_mode,
            };
            res = await callMnemonApi(`/v1/${engine}/tenants/branch`, {
              method: "POST",
              body: JSON.stringify(multiEngineBody),
            });
          } else {
            const branchBody: any = {
              tenant_id,
              new_branch,
              parent_branch,
              target_lsn,
              engine,
              isolation_mode,
            };
            res = await callMnemonApi("/v1/tenants/branch", {
              method: "POST",
              body: JSON.stringify(branchBody),
            });
          }
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (apiErr instanceof McpApiError) {
            throw apiErr;
          }
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_redis_command": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "").trim();
        const command = String(a.command || "").toUpperCase().trim();
        const cmdArgs = Array.isArray(a.args) ? a.args.map(String) : [];

        if (!tenant_id || !command) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id' and 'command' are required." }],
            isError: true,
          };
        }

        try {
          try {
            await callMnemonApi("/v1/redis/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id }),
            });
          } catch (provErr: any) {
            if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
              throw provErr;
            }
          }

          const res = await callMnemonApi(`/v1/redis/tenants/query`, {
            method: "POST",
            body: JSON.stringify({ tenant_id, command: [command, ...cmdArgs] }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_mongo_query": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "").trim();
        const collection = String(a.collection || "documents").trim();
        const action = String(a.action || "find");
        let query = String(a.query || "").trim();

        if (!tenant_id) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id' is required." }],
            isError: true,
          };
        }

        if (!query) {
          const built = buildMongoShellQuery({
            collection,
            action,
            document: a.document,
            documents: a.documents,
            filter: a.filter,
            projection: a.projection,
            pipeline: a.pipeline,
          });
          if (built.error) {
            return {
              content: [{ type: "text", text: built.error }],
              isError: true,
            };
          }
          query = built.query!;
        }

        try {
          try {
            await callMnemonApi("/v1/mongodb/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id }),
            });
          } catch (provErr: any) {
            if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
              throw provErr;
            }
          }

          const res = await callMnemonApi(`/v1/mongodb/tenants/query`, {
            method: "POST",
            body: JSON.stringify({
              tenant_id,
              query,
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_vector_search": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        const collection = String(a.collection || "kb_docs").trim();
        const vector = a.vector;

        if (!tenant_id || !collection || !Array.isArray(vector)) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id', 'collection', and 'vector' array are required." }],
            isError: true,
          };
        }

        try {
          try {
            await callMnemonApi("/v1/qdrant/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id, max_memory_mb: 64 }),
            });
          } catch (provErr: any) {
            if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
              throw provErr;
            }
          }

          const res = await callMnemonApi("/v1/qdrant/tenants/proxy", {
            method: "POST",
            body: JSON.stringify({
              tenant_id,
              method: "POST",
              path: `/collections/${encodeURIComponent(collection)}/points/search`,
              body: {
                vector,
                limit: Number(a.limit || 10),
                with_payload: a.with_payload !== false,
                filter: a.filter,
              },
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_vector_upsert": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        const collection = String(a.collection || "kb_docs").trim();
        const points = a.points;

        if (!tenant_id || !collection || !Array.isArray(points)) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id', 'collection', and 'points' array are required." }],
            isError: true,
          };
        }

        try {
          try {
            await callMnemonApi("/v1/qdrant/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id, max_memory_mb: 64 }),
            });
          } catch (provErr: any) {
            if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
              throw provErr;
            }
          }

          const dim = points[0]?.vector?.length || 4;
          try {
            await callMnemonApi("/v1/qdrant/tenants/proxy", {
              method: "POST",
              body: JSON.stringify({
                tenant_id,
                method: "PUT",
                path: `/collections/${encodeURIComponent(collection)}`,
                body: { vectors: { size: dim, distance: "Cosine" } },
              }),
            });
          } catch (collErr: any) {
            if (!(collErr instanceof McpApiError && collErr.statusCode === 409)) {
              throw collErr;
            }
          }

          const res = await callMnemonApi("/v1/qdrant/tenants/proxy", {
            method: "POST",
            body: JSON.stringify({
              tenant_id,
              method: "PUT",
              path: `/collections/${encodeURIComponent(collection)}/points?wait=true`,
              body: { points },
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_sqlite_query": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "").trim();
        const query = String(a.query || "").trim();

        if (!tenant_id || !query) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id' and 'query' are required." }],
            isError: true,
          };
        }

        try {
          try {
            await callMnemonApi("/v1/sqlite/tenants", {
              method: "POST",
              body: JSON.stringify({ tenant_id }),
            });
          } catch (provErr: any) {
            if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
              throw provErr;
            }
          }

          const res = await callMnemonApi(`/v1/sqlite/tenants/query`, {
            method: "POST",
            body: JSON.stringify({ tenant_id, query }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_promote_branch": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "").trim();
        const branch_id = String(a.branch_id || "").trim();
        if (!branch_id) {
          return {
            content: [{ type: "text", text: "Error: 'branch_id' argument is required and cannot be empty." }],
            isError: true,
          };
        }
        try {
          const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id || "default")}/branches/${encodeURIComponent(branch_id)}/promote`, {
            method: "POST",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_reset_branch": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "").trim();
        const branch_id = String(a.branch_id || "").trim();
        if (!branch_id) {
          return {
            content: [{ type: "text", text: "Error: 'branch_id' argument is required and cannot be empty." }],
            isError: true,
          };
        }
        try {
          const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id || "default")}/branches/${encodeURIComponent(branch_id)}/reset`, {
            method: "POST",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_diff_branch": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        if (!tenant_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
        }
        const branch_id = String(a.branch_id || a.branch || "main").trim();
        const parent_branch = String(a.parent_branch || "main");
        try {
          const res = await callMnemonApi("/v1/tenants/branch/diff", {
            method: "POST",
            body: JSON.stringify({
              tenant_id,
              branch_id,
              parent_branch,
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_execute_sql":
      case "mnemon_mysql_query": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        const query = String(a.query || "").trim();
        if (!tenant_id || !query) {
          return {
            content: [{ type: "text", text: "Error: 'tenant_id' and 'query' are required." }],
            isError: true,
          };
        }
        try {
          // MySQL must not fall through to the Postgres /v1/tenants/sql route:
          // when a control-plane project ID is available use the MySQL query route.
          const projectId = String(a.project_id || (tenant_id.startsWith("mn_prj_") ? tenant_id : "")).trim();
          if (name === "mnemon_mysql_query" && !projectId) {
            return {
              content: [{ type: "text", text: "Error: mnemon_mysql_query requires a control-plane project_id (or an mn_prj_ tenant_id); there is no tenant-scoped MySQL query route, refusing to fall through to the Postgres route." }],
              isError: true,
            };
          }
          const res = name === "mnemon_mysql_query" && projectId
            ? await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mysql/query`, {
                method: "POST",
                body: JSON.stringify({ query, branch: a.branch }),
              })
            : await callMnemonApi("/v1/tenants/sql", {
                method: "POST",
                body: JSON.stringify({ tenant_id, query }),
              });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_get_schema": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/tables`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_configure_scaling": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "");
        const min_acu = a.min_acu !== undefined ? Number(a.min_acu) : 0.0;
        const max_acu = a.max_acu !== undefined ? Number(a.max_acu) : 16.0;
        const idle_suspend_seconds = a.idle_suspend_seconds !== undefined ? Number(a.idle_suspend_seconds) : (a.idle_timeout_sec !== undefined ? Number(a.idle_timeout_sec) : 300);
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/scaling`, {
          method: "POST",
          body: JSON.stringify({
            min_acu,
            max_acu,
            idle_suspend_seconds,
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_configure_pooler": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        if (!tenant_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
        }
        if (a.pool_mode !== undefined || a.max_pool_size !== undefined) {
          const body: Record<string, unknown> = {};
          if (a.pool_mode !== undefined) body.pool_mode = a.pool_mode;
          if (a.max_pool_size !== undefined) body.max_pool_size = Number(a.max_pool_size);
          const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/pooler`, {
            method: "POST",
            body: JSON.stringify(body),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        const res = await callMnemonApi(`/v1/tenants/pooler?tenant_id=${encodeURIComponent(tenant_id)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_manage_extensions": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        if (!tenant_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
        }
        const action = String(a.action || "list");
        const extName = String(a.name || "");
        if (action === "list") {
          const res = await callMnemonApi(`/v1/tenants/extensions?tenant=${encodeURIComponent(tenant_id)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        const res = await callMnemonApi(`/v1/tenants/extensions`, {
          method: "POST",
          body: JSON.stringify({
            tenant: tenant_id,
            action,
            name: extName,
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_get_slow_queries": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        if (!tenant_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
        }
        const res = await callMnemonApi(`/v1/tenants/queries/slow?tenant_id=${encodeURIComponent(tenant_id)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_time_travel": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/branches/time-travel`, {
          method: "POST",
          body: JSON.stringify({
            target_time: a.target_time,
            target_lsn: a.target_lsn,
            target_branch: a.target_branch || "time-travel",
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_branch_lineage": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/branches/lineage`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_reconcile_schema": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        if (!tenant_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
        }
        const branch = String(a.branch || a.branch_id || "main").trim();
        const target_branch = String(a.target_branch || "main").trim();
        const projectId = String(a.project_id || tenant_id).trim();
        const res = a.sql && !a.target_branch
          ? await callMnemonApi("/v1/tenants/branch/analyze-migration", {
              method: "POST",
              body: JSON.stringify({ tenant_id, branch, sql: String(a.sql) }),
            })
          : await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branch)}/reconcile`, {
              method: "POST",
              body: JSON.stringify({ target_branch }),
            });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_query_advisor": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/queries/advisor`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_create_snapshot": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        if (!tenant_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
        }
        const name = a.name || `snap_${Date.now()}`;
        try {
          const res = await callMnemonApi("/v1/tenants/backups", {
            method: "POST",
            body: JSON.stringify({ tenant_id, name }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (apiErr instanceof McpApiError && apiErr.statusCode !== 404 && apiErr.statusCode !== 405) {
            throw apiErr;
          }
          try {
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(String(a.project_id || tenant_id))}/snapshots`, {
              method: "POST",
              body: JSON.stringify({ name, branch_id: a.branch_id || "main" }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
          } catch (fallbackErr: any) {
            if (fallbackErr instanceof McpApiError) throw fallbackErr;
            if (apiErr instanceof McpApiError) throw apiErr;
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
        }
      }

      case "mnemon_list_snapshots": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
        if (!tenant_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
        }
        try {
          const res = await callMnemonApi(`/v1/tenants/backups?tenant=${encodeURIComponent(tenant_id)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (apiErr instanceof McpApiError && apiErr.statusCode !== 404 && apiErr.statusCode !== 405) {
            throw apiErr;
          }
          try {
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(String(a.project_id || tenant_id))}/snapshots`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
          } catch (fallbackErr: any) {
            if (fallbackErr instanceof McpApiError) throw fallbackErr;
            if (apiErr instanceof McpApiError) throw apiErr;
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
        }
      }

      case "mnemon_restore_snapshot": {
        const a = (args || {}) as any;
        const rawProject = a.project_id ?? a.tenant_id ?? authenticatedTenantId;
        const projCheck = validateProjectIdentifier(rawProject, "project_id");
        if (projCheck.error || !projCheck.value) {
          return { content: [{ type: "text", text: projCheck.error || "Error: 'project_id' (or 'tenant_id') is required." }], isError: true };
        }
        const snapCheck = validateProjectIdentifier(a.snapshot_id, "snapshot_id");
        if (snapCheck.error || !snapCheck.value) {
          return { content: [{ type: "text", text: snapCheck.error || "Error: 'snapshot_id' is required." }], isError: true };
        }
        const payload: Record<string, any> = {};
        if (a.target_branch) payload.target_branch = String(a.target_branch).trim();
        if (a.engine) {
          const eng = String(a.engine).trim().toLowerCase();
          if (!["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"].includes(eng)) {
            return { content: [{ type: "text", text: `Error: unsupported engine '${eng}'. Expected one of: postgres, mysql, sqlite, redis, mongodb, qdrant.` }], isError: true };
          }
          payload.engine = eng;
        }
        const res = await callMnemonApi(
          `/v1/projects/${encodeURIComponent(projCheck.value)}/snapshots/${encodeURIComponent(snapCheck.value)}/restore`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        );
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_quickstart_lab": {
        const outcome = await executeQuickstartLab((args || {}) as Record<string, unknown>, (endpoint, opts) =>
          callGatewayApi(endpoint, opts as RequestInit)
        );
        if (outcome.error || !outcome.result) {
          return { content: [{ type: "text", text: outcome.error || "Error: quickstart lab failed." }], isError: true };
        }
        return { content: [{ type: "text", text: JSON.stringify(outcome.result, null, 2) }] };
      }

      case "nephis_verify_webhook_receipt": {
        const outcome = verifyWebhookReceiptOffline((args || {}) as Record<string, unknown>);
        if (outcome.error || !outcome.result) {
          return { content: [{ type: "text", text: outcome.error || "Error: webhook verification failed." }], isError: true };
        }
        return { content: [{ type: "text", text: JSON.stringify(outcome.result, null, 2) }] };
      }

      case "mnemon_cdc_stats": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/cdc/stats`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_import_database": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/import`, {
          method: "POST",
          body: JSON.stringify({ source_url: a.source_url }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_import_status": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/import/status`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_import_cutover": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/import/cutover`, {
          method: "POST",
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_vector_quantize": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/vector/quantize`, {
          method: "POST",
          body: JSON.stringify({
            table: a.table,
            column: a.column,
            dimensions: a.dimensions || 1536,
            quantization_type: a.quantization_type || "PQ",
            disk_spill: a.disk_spill !== false,
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_vector_stats": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/vector/stats`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_admin_kill_query": {
        const a = (args || {}) as any;
        const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
        if (!adminSecret) {
          return {
            content: [{ type: "text", text: "Error: admin secret is required for mnemon_admin_kill_query (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
            isError: true,
          };
        }
        const payload: Record<string, any> = {};
        if (a.pid !== undefined && a.pid !== null) payload.pid = Number(a.pid);
        if (a.op_id !== undefined && a.op_id !== null && String(a.op_id).trim() !== "") payload.op_id = String(a.op_id).trim();
        if (a.client_id !== undefined && a.client_id !== null && String(a.client_id).trim() !== "") payload.client_id = String(a.client_id).trim();
        if (a.branch !== undefined && a.branch !== null && String(a.branch).trim() !== "") payload.branch = String(a.branch).trim();
        const proj = a.project_id ?? a.tenant_id;
        if (proj !== undefined && proj !== null && String(proj).trim() !== "") payload.project_id = String(proj).trim();
        if (a.engine !== undefined && a.engine !== null && String(a.engine).trim() !== "") {
          const eng = String(a.engine).trim().toLowerCase();
          if (!["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"].includes(eng)) {
            return { content: [{ type: "text", text: `Error: unsupported engine '${eng}'.` }], isError: true };
          }
          payload.engine = eng;
        }
        if (a.query_id !== undefined && a.query_id !== null && String(a.query_id).trim() !== "") payload.query_id = String(a.query_id).trim();
        if (a.duration_sec !== undefined && a.duration_sec !== null) payload.duration_sec = Number(a.duration_sec);
        if (
          payload.pid === undefined &&
          payload.op_id === undefined &&
          payload.client_id === undefined &&
          payload.query_id === undefined &&
          payload.duration_sec === undefined
        ) {
          return {
            content: [{ type: "text", text: "Error: specify at least one target: pid (Postgres/MySQL), op_id (MongoDB), client_id (Redis), query_id, or duration_sec." }],
            isError: true,
          };
        }
        const headers: Record<string, string> = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
        const res = await callMnemonApi(`/v1/admin/queries/kill`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_admin_reap_branches": {
        const a = (args || {}) as any;
        const adminSecret = getAdminSecret();
        const headers: Record<string, string> = adminSecret
          ? { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret }
          : {};
        const res = await callMnemonApi(`/v1/admin/branches/reap`, {
          method: "POST",
          headers,
          body: JSON.stringify({ max_age_hours: a.max_age_hours || 24, dry_run: !!a.dry_run }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_get_volumes": {
        const a = (args || {}) as any;
        const sandbox_id = String(a.sandbox_id || "sbx-default");
        try {
          const res = await callThanatonApi(`/api/v1/sandboxes/volumes?sandbox_id=${encodeURIComponent(sandbox_id)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_attach_volume": {
        const a = (args || {}) as any;
        const sandbox_id = String(a.sandbox_id || "sbx-default");
        const mount_path = String(a.mount_path || "/data");
        const size_gb = Number(a.size_gb || 10);
        try {
          const res = await callThanatonApi("/api/v1/sandboxes/volumes", {
            method: "POST",
            body: JSON.stringify({ sandbox_id, mount_path, size_gb }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_inject_secrets": {
        const a = (args || {}) as any;
        const sandbox_id = String(a.sandbox_id || "sbx-default");
        const secrets = (a.secrets || {}) as Record<string, string>;
        try {
          const res = await callThanatonApi("/api/v1/sandboxes/secrets/inject", {
            method: "POST",
            body: JSON.stringify({ sandbox_id, secrets }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_clone_vector": {
        const a = (args || {}) as any;
        const project_id = String(a.project_id || a.tenant_id || authenticatedTenantId || "").trim();
        if (!project_id) {
          return { content: [{ type: "text", text: "Error: 'tenant_id' or 'project_id' is required." }], isError: true };
        }
        const isoCheck = normalizeIsolationMode(a.isolation_mode);
        if (isoCheck.error) {
          return { content: [{ type: "text", text: isoCheck.error }], isError: true };
        }
        const branch = String(a.branch || a.new_branch || `vec_clone_${Date.now()}`);
        try {
          const res = await callMnemonApi("/v1/qdrant/tenants/branch", {
            method: "POST",
            body: JSON.stringify({
              parent_tenant: project_id,
              new_branch: branch,
              isolation_mode: isoCheck.value,
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (apiErr instanceof McpApiError) {
            throw apiErr;
          }
          return {
            content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
            isError: true,
          };
        }
      }

      case "mnemon_autofreeze_policy": {
        const built = buildAutofreezePolicyRequest((args || {}) as Record<string, unknown>, getAdminSecret());
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callMnemonApi(built.request.endpoint, {
          method: built.request.method,
          ...(built.request.headers ? { headers: built.request.headers } : {}),
          ...(built.request.body !== undefined ? { body: JSON.stringify(built.request.body) } : {}),
        });
        return formatAutofreezePolicyOutput((res || {}) as Record<string, unknown>);
      }

      case "eschaton_preflight_check": {
        const a = (args || {}) as any;
        const code = String(a.code || "");
        const language = String(a.language || "python").toLowerCase();
        const langMap: Record<string, number> = {
          c: 201, cpp: 202, "c++": 202, python: 204, py: 204, python3: 204,
          java: 205, javascript: 63, js: 63, node: 63, typescript: 74, ts: 74,
          go: 209, golang: 209, rust: 210, csharp: 208, php: 211, ruby: 216,
          bash: 212, kotlin: 214, swift: 223, dart: 217, sql: 213,
        };
        const languageId = a.language_id ? Number(a.language_id) : (langMap[language] ?? 204);
        try {
          const res = await callEschatonApi("/v1/execute/preflight", {
            method: "POST",
            body: JSON.stringify({ source_code: code, code, language, language_id: languageId }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } catch (apiErr: any) {
          if (apiErr instanceof McpApiError) throw apiErr;
          return {
            content: [{ type: "text", text: `Eschaton preflight failed; no safety verdict was produced: ${apiErr.message}` }],
            isError: true,
          };
        }
      }

      case "nephis_fast_batch":
      case "eschaton_fast_batch": {
        const a = (args || {}) as any;
        let langId = Number(a.language_id || 54);
        let code = String(a.source_code || "");
        let tests = (a.tests || []) as any[];

        if (tests.length === 0 && Array.isArray(a.submissions) && a.submissions.length > 0) {
          tests = a.submissions.map((s: any) => ({
            stdin: s.stdin || "",
            ...(s.expected_output !== undefined ? { expected_output: s.expected_output } : {}),
          }));
          if (!code && a.submissions[0].source_code) {
            code = a.submissions[0].source_code;
            langId = a.submissions[0].language_id || langId;
          }
        }

        if (tests.length < 1 || tests.length > 50) {
          return { content: [{ type: "text", text: "tests must contain between 1 and 50 test cases" }], isError: true };
        }
        const testsSlice = tests;

        const payload = {
          language_id: langId,
          source_code: code,
          suite: "Apex",
          test_cases: testsSlice.map((test: any, index: number) => ({ id: index + 1, ...test })),
        };

        try {
          const res = await callEschatonApi("/v1/execute", {
            method: "POST",
            body: JSON.stringify(payload),
          });

          return {
            content: [{
              type: "text",
              text: JSON.stringify(res, null, 2),
            }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Eschaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_pty_info": {
        const sandboxId = (args?.sandbox_id as string) || "";
        try {
          const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/pty`);
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_expose_port": {
        const sandboxId = (args?.sandbox_id as string) || "";
        const guestPort = Number(args?.guest_port || 5432);
        const protocol = (args?.protocol as string) || "tcp";
        const serviceName = (args?.service_name as string) || "custom";
        try {
          const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/ports`, {
            method: "POST",
            body: JSON.stringify({ guest_port: guestPort, protocol, service_name: serviceName }),
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_list_ports": {
        const sandboxId = (args?.sandbox_id as string) || "";
        try {
          const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/ports`);
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_close_port": {
        const sandboxId = (args?.sandbox_id as string) || "";
        const hostPort = Number(args?.host_port || 0);
        try {
          const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/ports/${hostPort}`, {
            method: "DELETE",
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "thanaton_speculate_race": {
        const problemId = (args?.problem_id as string) || "default_problem";
        const rawCandidates = (args?.candidates as any[]) || [];
        const timeoutMs = Number(args?.timeout_ms || 30000);
        // The control plane executes candidates as sandboxed shell commands;
        // MCP callers supply a `code` string. Translate it into a command
        // instead of sending an unknown field that executes nothing.
        const candidates = rawCandidates.map((c) => ({
          ...c,
          command: c.command || (c.code ? `python3 -c ${JSON.stringify(c.code)}` : ""),
        }));
        try {
          const res = await callThanatonApi("/api/v1/speculate/race", {
            method: "POST",
            body: JSON.stringify({ problem_id: problemId, candidates, timeout_ms: timeoutMs }),
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "nephis_agent_env_up": {
        if (rawArgs.base_env_id !== undefined && rawArgs.base_env_id !== null && String(rawArgs.base_env_id).trim() !== "") {
          const baseCheck = validateProjectIdentifier(rawArgs.base_env_id, "base_env_id");
          if (baseCheck.error) {
            return { content: [{ type: "text", text: baseCheck.error }], isError: true };
          }
        }
        if (rawArgs.project_id !== undefined && rawArgs.project_id !== null && String(rawArgs.project_id).trim() !== "") {
          const projCheck = validateProjectIdentifier(rawArgs.project_id, "project_id");
          if (projCheck.error) {
            return { content: [{ type: "text", text: projCheck.error }], isError: true };
          }
        }
        if (rawArgs.db_projects !== undefined && rawArgs.db_projects !== null) {
          if (typeof rawArgs.db_projects !== "object" || Array.isArray(rawArgs.db_projects)) {
            return { content: [{ type: "text", text: "Error: 'db_projects' must be an object mapping engine -> project_id." }], isError: true };
          }
          const validEngines = new Set(["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"]);
          for (const [eng, projId] of Object.entries(rawArgs.db_projects as Record<string, unknown>)) {
            if (!validEngines.has(eng.toLowerCase().trim())) {
              return { content: [{ type: "text", text: `Error: unsupported database engine '${eng}' in db_projects.` }], isError: true };
            }
            const dbProjCheck = validateProjectIdentifier(projId, `db_projects.${eng}`);
            if (dbProjCheck.error) {
              return { content: [{ type: "text", text: dbProjCheck.error }], isError: true };
            }
            const dbScope = checkTenantScope({ tenant_id: dbProjCheck.value }, authenticatedTenantId, allowCrossTenant);
            if (!dbScope.allowed) {
              return { content: [{ type: "text", text: dbScope.reason ?? "Cross-tenant db_projects access denied." }], isError: true };
            }
          }
        }
        try {
          const res = await callGatewayApi("/v1/agent-env/up", {
            method: "POST",
            body: JSON.stringify(args || {}),
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "nephis_agent_checkpoint": {
        const envCheck = validateProjectIdentifier(args?.env_id, "env_id");
        if (envCheck.error) {
          return {
            content: [{ type: "text", text: envCheck.error }],
            isError: true,
          };
        }
        const envId = envCheck.value!;
        try {
          const res = await callGatewayApi(`/v1/agent-env/${encodeURIComponent(envId)}/checkpoint`, {
            method: "POST",
            body: JSON.stringify({}),
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "nephis_agent_rollback": {
        const envCheck = validateProjectIdentifier(args?.env_id, "env_id");
        if (envCheck.error) {
          return {
            content: [{ type: "text", text: envCheck.error }],
            isError: true,
          };
        }
        const ckptCheck = validateProjectIdentifier(args?.checkpoint_id, "checkpoint_id");
        if (ckptCheck.error) {
          return {
            content: [{ type: "text", text: ckptCheck.error }],
            isError: true,
          };
        }
        const envId = envCheck.value!;
        const checkpointId = ckptCheck.value!;
        try {
          const res = await callGatewayApi(`/v1/agent-env/${encodeURIComponent(envId)}/rollback`, {
            method: "POST",
            body: JSON.stringify({ checkpoint_id: checkpointId }),
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "nephis_agent_speculate": {
        const baseCheck = validateProjectIdentifier(args?.base_env_id, "base_env_id");
        if (baseCheck.error) {
          return {
            content: [{ type: "text", text: baseCheck.error }],
            isError: true,
          };
        }
        const candidates = Array.isArray(args?.candidates) ? (args.candidates as any[]) : [];
        if (candidates.length === 0) {
          return {
            content: [{ type: "text", text: "Error: base_env_id and at least one candidate are required" }],
            isError: true,
          };
        }
        if (candidates.length > 16) {
          return {
            content: [{ type: "text", text: "Error: maximum 16 candidates per speculation run" }],
            isError: true,
          };
        }
        if (args?.timeout_sec !== undefined) {
          const timeoutCheck = validateBoundedInteger(args.timeout_sec, "timeout_sec", 1, 600);
          if (timeoutCheck.error) {
            return { content: [{ type: "text", text: timeoutCheck.error }], isError: true };
          }
        }
        try {
          const res = await callGatewayApi("/v1/agent-env/speculate", {
            method: "POST",
            body: JSON.stringify(args),
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }

      case "mnemon_wal_rewind": {
        const sandboxId = args?.sandbox_id as string | undefined;
        const projectId = args?.project_id as string | undefined;
        const targetTime = args?.target_time as string | undefined;
        const targetLsn = args?.target_lsn as string | undefined;
        const tenantId = (args?.tenant_id as string | undefined) || projectId || sandboxId;
        try {
          const res = await callThanatonApi("/v1/sandboxes/wal/rewind", {
            method: "POST",
            body: JSON.stringify({
              tenant_id: tenantId,
              sandbox_id: sandboxId,
              project_id: projectId,
              target_time: targetTime,
              target_lsn: targetLsn,
            }),
          });
          return {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return {
              content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
              isError: true,
            };
          }
          throw apiErr;
        }
      }



      case "thanaton_manage_domains": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const action = String(a.action || "list");
        if (action === "list") {
          const res = await callThanatonApi(`/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "add") {
          const res = await callThanatonApi("/api/v1/projects/domains", {
            method: "POST",
            body: JSON.stringify({
              project_id: projectId,
              domain: a.domain,
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "delete") {
          const res = await callThanatonApi(`/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}&domain=${encodeURIComponent(a.domain)}`, {
            method: "DELETE",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        throw new Error(`Unsupported action: ${action}. Expected list, add, or delete.`);
      }

      case "thanaton_manage_crons": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const action = String(a.action || "list");
        if (action === "list") {
          const res = await callThanatonApi(`/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "add") {
          const res = await callThanatonApi("/api/v1/projects/crons", {
            method: "POST",
            body: JSON.stringify({
              project_id: projectId,
              path: a.path,
              schedule: a.schedule,
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "delete") {
          const res = await callThanatonApi(`/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}&cron_id=${encodeURIComponent(a.cron_id)}`, {
            method: "DELETE",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        throw new Error(`Unsupported action: ${action}. Expected list, add, or delete.`);
      }

      case "thanaton_manage_deploy_hooks": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const action = String(a.action || "list");
        if (action === "list") {
          const res = await callThanatonApi(`/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "create") {
          const res = await callThanatonApi("/api/v1/projects/deploy-hooks", {
            method: "POST",
            body: JSON.stringify({
              project_id: projectId,
              name: a.name,
              branch: a.branch || "main",
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "delete") {
          const res = await callThanatonApi(`/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}&hook_id=${encodeURIComponent(a.hook_id)}`, {
            method: "DELETE",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        throw new Error(`Unsupported action: ${action}. Expected list, create, or delete.`);
      }

      case "thanaton_manage_routes": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const action = String(a.action || "list");
        if (action === "list") {
          const res = await callThanatonApi(`/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "set") {
          const res = await callThanatonApi("/api/v1/projects/routes", {
            method: "POST",
            body: JSON.stringify({
              project_id: projectId,
              source: a.source,
              destination: a.destination,
              type: a.type || "rewrite",
              status: a.status ? Number(a.status) : undefined,
              headers: a.headers,
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "delete") {
          const res = await callThanatonApi(`/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}&route_id=${encodeURIComponent(a.route_id)}`, {
            method: "DELETE",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        throw new Error(`Unsupported action: ${action}. Expected list, set, or delete.`);
      }

      case "thanaton_manage_log_drains": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "");
        const action = String(a.action || "list");
        if (action === "list") {
          const res = await callThanatonApi(`/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}`);
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "add") {
          const urlCheck = validateHttpUrl(a.url, "url");
          if (urlCheck.error || !urlCheck.value) {
            return {
              content: [{ type: "text", text: urlCheck.error || "Error: 'url' is required to add a log drain." }],
              isError: true,
            };
          }
          const res = await callThanatonApi("/api/v1/projects/log-drains", {
            method: "POST",
            body: JSON.stringify({
              project_id: projectId,
              name: a.name || "External SIEM Drain",
              provider: a.provider || "webhook",
              url: urlCheck.value,
              batch_size: a.batch_size ? Number(a.batch_size) : 100,
            }),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        } else if (action === "delete") {
          const res = await callThanatonApi(`/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}&drain_id=${encodeURIComponent(a.drain_id)}`, {
            method: "DELETE",
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        throw new Error(`Unsupported action: ${action}. Expected list, add, or delete.`);
      }

      case "nephis_get_wallet": {
        const res = await callGatewayApi("/api/v1/billing/wallet");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_list_invoices": {
        const a = (args || {}) as any;
        const query = a.org_slug ? `?org_slug=${encodeURIComponent(a.org_slug)}` : "";
        const res = await callGatewayApi(`/api/v1/billing/invoices${query}`);
        // The API marshals a nil invoice slice to JSON null. MCP clients
        // expect a collection; normalize null into an empty array here so the
        // tool contract stays stable without changing the control plane.
        const invoices = Array.isArray(res)
          ? res
          : res && Array.isArray(res.invoices)
            ? res.invoices
            : [];
        return { content: [{ type: "text", text: JSON.stringify(invoices, null, 2) }] };
      }

      case "nephis_whoami": {
        const res = await callGatewayApi("/api/v1/auth/whoami");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_user_metrics": {
        const res = await callGatewayApi("/v1/user/metrics");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_reliability": {
        const a = (args || {}) as any;
        let query = "";
        if (a.limit !== undefined && a.limit !== null && a.limit !== "") {
          const num = Number(a.limit);
          if (!Number.isFinite(num)) {
            throw new Error("Invalid 'limit' parameter: must be a finite integer between 1 and 100.");
          }
          const clamped = Math.max(1, Math.min(100, Math.floor(num)));
          query = `?limit=${clamped}`;
        }
        const res = await callGatewayApi(`/v1/user/reliability${query}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_health": {
        const a = (args || {}) as any;
        const includeReadyz = a.include_readyz !== false;
        const healthProbe = await probeGatewayRaw("/healthz", { withAuth: false });
        const payload: Record<string, any> = {
          healthz: healthProbe.data ?? { raw_body: healthProbe.raw_body, network_error: healthProbe.network_error },
          http_status: healthProbe.http_status,
          latency_ms: healthProbe.latency_ms,
          ...(healthProbe.request_id ? { request_id: healthProbe.request_id } : {}),
        };
        if (includeReadyz) {
          const readyzProbe = await probeGatewayRaw("/readyz", { withAuth: false });
          payload.readyz = {
            ...(readyzProbe.data ?? { raw_body: readyzProbe.raw_body, network_error: readyzProbe.network_error }),
            http_status: readyzProbe.http_status,
            latency_ms: readyzProbe.latency_ms,
            ...(readyzProbe.request_id ? { request_id: readyzProbe.request_id } : {}),
          };
        }
        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }

      case "nephis_readyz": {
        const a = (args || {}) as any;
        const qs = a.refresh ? "?refresh=1" : "";
        const probe = await probeGatewayRaw(`/readyz${qs}`, { withAuth: false });
        const payload = {
          ...(probe.data && typeof probe.data === "object" ? probe.data : { raw_body: probe.raw_body }),
          http_status: probe.http_status,
          latency_ms: probe.latency_ms,
          ...(probe.request_id ? { request_id: probe.request_id } : {}),
          ...(probe.network_error ? { network_error: probe.network_error } : {}),
        };
        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
      }

      case "nephis_account": {
        const res = await callGatewayApi("/v1/account");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_account_usage": {
        const res = await callGatewayApi("/v1/account/usage");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_account_activity": {
        const params = new URLSearchParams();
        if (args?.api_key_id) params.set("api_key_id", String(args.api_key_id));
        if (args?.key_prefix) params.set("key_prefix", String(args.key_prefix));
        if (args?.service) params.set("service", String(args.service));
        if (args?.status) params.set("status", String(args.status));
        if (args?.since) params.set("since", String(args.since));
        if (args?.limit !== undefined) params.set("limit", String(Math.max(1, Math.min(200, Number(args.limit) || 50))));
        if (args?.cursor) params.set("cursor", String(args.cursor));
        const qs = params.toString();
        const res = await callGatewayApi(`/v1/account/activity${qs ? `?${qs}` : ""}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_api_key_usage": {
        const params = new URLSearchParams();
        if (args?.api_key_id) params.set("api_key_id", String(args.api_key_id));
        if (args?.key_prefix) params.set("key_prefix", String(args.key_prefix));
        if (args?.since) params.set("since", String(args.since));
        const qs = params.toString();
        const res = await callGatewayApi(`/v1/account/api-keys/usage${qs ? `?${qs}` : ""}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_user_quotas": {
        const res = await callGatewayApi("/api/v1/user/quotas");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_recent_logs": {
        const a = (args || {}) as any;
        const rawProject = a.project_id ?? a.project_slug ?? a.project;
        if (rawProject === undefined || rawProject === null || String(rawProject).trim() === "") {
          return { content: [{ type: "text", text: "Error: 'project_id' is required (recent logs are project-scoped; pass a project from thanaton_list_projects)." }], isError: true };
        }
        const projectCheck = validateProjectIdentifier(rawProject, "project_id");
        if (projectCheck.error || !projectCheck.value) {
          return { content: [{ type: "text", text: projectCheck.error || "Error: invalid 'project_id'." }], isError: true };
        }
        const limitCheck = validateBoundedInteger(a.limit, "limit", 1, 500);
        if (limitCheck.error) {
          return { content: [{ type: "text", text: limitCheck.error }], isError: true };
        }
        const qs = new URLSearchParams({ project: projectCheck.value });
        if (limitCheck.value !== undefined) qs.set("limit", String(limitCheck.value));
        const res = await callGatewayApi(`/api/v1/logs/recent?${qs.toString()}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_trace_request": {
        const a = (args || {}) as any;
        const reqIdCheck = validateRequestId(a.request_id, "request_id");
        if (reqIdCheck.error || !reqIdCheck.value) {
          return { content: [{ type: "text", text: reqIdCheck.error || "Error: 'request_id' is required." }], isError: true };
        }
        const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
        const extraHeaders: Record<string, string> = {};
        if (adminSecret) {
          extraHeaders["X-Admin-Secret"] = adminSecret;
        }
        const qs = new URLSearchParams({ request_id: reqIdCheck.value });
        const res = await callGatewayApi(`/v1/admin/observability/trace?${qs.toString()}`, {
          headers: extraHeaders,
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_endpoints": {
        const res = await callGatewayApi("/v1/endpoints");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_rate_card": {
        const res = await callGatewayApi("/v1/billing/rate-card");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "eschaton_pacing_metrics": {
        const res = await callEschatonApi("/v1/metrics/pacing");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_admin_waf_pow": {
        const a = (args || {}) as any;
        const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
        if (!adminSecret) {
          return {
            content: [{ type: "text", text: "Error: admin secret is required for nephis_admin_waf_pow (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
            isError: true,
          };
        }
        const headers: Record<string, string> = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
        const action = String(a.action || "get").trim().toLowerCase();
        if (action === "get") {
          const res = await callGatewayApi("/v1/internal/admin/waf/pow-difficulty", { headers });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        if (action !== "set") {
          return { content: [{ type: "text", text: "Error: action must be 'get' or 'set'." }], isError: true };
        }
        const diffCheck = validateBoundedInteger(a.difficulty, "difficulty", 0, 8);
        if (diffCheck.error) {
          return { content: [{ type: "text", text: diffCheck.error }], isError: true };
        }
        const payload: Record<string, any> = {};
        if (diffCheck.value !== undefined) {
          payload.difficulty = diffCheck.value;
          payload.pow_difficulty = diffCheck.value;
        }
        if (a.enabled !== undefined) payload.enabled = Boolean(a.enabled);
        if (Object.keys(payload).length === 0) {
          return { content: [{ type: "text", text: "Error: provide 'difficulty' (0-8) and/or 'enabled' when action='set'." }], isError: true };
        }
        const res = await callGatewayApi("/v1/internal/admin/waf/pow-difficulty", {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_admin_rate_card": {
        const a = (args || {}) as any;
        const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
        if (!adminSecret) {
          return {
            content: [{ type: "text", text: "Error: admin secret is required for nephis_admin_rate_card (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
            isError: true,
          };
        }
        const headers: Record<string, string> = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
        const action = String(a.action || "get").trim().toLowerCase();
        if (action === "get") {
          const res = await callGatewayApi("/v1/internal/admin/finops/rate-card", { headers });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        if (action !== "set") {
          return { content: [{ type: "text", text: "Error: action must be 'get' or 'set'." }], isError: true };
        }
        let rates: Record<string, any> = {};
        if (a.rates && typeof a.rates === "object" && !Array.isArray(a.rates)) {
          rates = { ...a.rates };
        }
        if (a.operation && a.credits !== undefined) {
          rates[String(a.operation).trim()] = Number(a.credits);
        }
        if (Object.keys(rates).length === 0) {
          return { content: [{ type: "text", text: "Error: provide 'rates' map or 'operation' + 'credits' when action='set'." }], isError: true };
        }
        const res = await callGatewayApi("/v1/internal/admin/finops/rate-card", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...rates, rates }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_admin_maintenance_shield": {
        const a = (args || {}) as any;
        const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
        if (!adminSecret) {
          return {
            content: [{ type: "text", text: "Error: admin secret is required for nephis_admin_maintenance_shield (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
            isError: true,
          };
        }
        const headers: Record<string, string> = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
        const action = String(a.action || "get").trim().toLowerCase();
        if (action === "get") {
          const res = await callGatewayApi("/v1/internal/admin/maintenance/shield", { headers });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        if (action !== "set") {
          return { content: [{ type: "text", text: "Error: action must be 'get' or 'set'." }], isError: true };
        }
        if (typeof a.enabled !== "boolean") {
          return { content: [{ type: "text", text: "Error: boolean 'enabled' is required when action='set'." }], isError: true };
        }
        const payload: Record<string, any> = {
          active: a.enabled,
          read_only_shield_active: a.enabled,
          enabled: a.enabled,
        };
        if (a.message !== undefined) {
          payload.reason = String(a.message);
          payload.message = String(a.message);
        }
        if (Array.isArray(a.allowlist_ips)) payload.allowlist_ips = a.allowlist_ips.map((ip: any) => String(ip).trim()).filter(Boolean);
        const res = await callGatewayApi("/v1/internal/admin/maintenance/shield", {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_report_client_log": {
        const a = (args || {}) as any;
        const message = String(a.message || "").trim();
        if (!message) {
          return { content: [{ type: "text", text: "Error: 'message' is required." }], isError: true };
        }
        const payload: Record<string, any> = {
          level: String(a.level || "INFO"),
          message,
        };
        if (a.portal !== undefined) payload.portal = String(a.portal);
        if (a.request_id !== undefined) payload.request_id = String(a.request_id);
        if (a.method !== undefined) payload.method = String(a.method);
        if (a.url !== undefined) payload.url = String(a.url);
        if (a.status !== undefined) payload.status = Number(a.status);
        if (a.latency_ms !== undefined) payload.latency_ms = Number(a.latency_ms);
        if (a.error !== undefined) payload.error = String(a.error);
        if (a.meta && typeof a.meta === "object") payload.meta = a.meta;
        const res = await callGatewayApi("/v1/telemetry/client-logs", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_doctor": {
        const a = (args || {}) as any;
        const report = await runNephisDoctor({
          refresh: Boolean(a.refresh),
          includeEndpoints: Boolean(a.include_endpoints),
        });
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      }

      case "eschaton_execute_suite": {
        const a = (args || {}) as any;
        const sourceCode = String(a.source_code ?? "");
        if (!sourceCode.trim()) {
          return { content: [{ type: "text", text: "Error: 'source_code' is required." }], isError: true };
        }
        const payload = {
          language_id: Number(a.language_id || 202),
          source_code: sourceCode,
          suite: a.suite || "Apex",
          test_cases: a.test_cases || [{ id: 1, stdin: "" }],
          database: a.database,
          checker_code: a.checker_code,
          checker_language_id: a.checker_language_id ? Number(a.checker_language_id) : undefined,
          verbose: a.verbose !== undefined ? Number(a.verbose) : undefined,
        };
        const res = await callEschatonApi("/v1/execute", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        if (res && typeof res === "object" && "diagnostics" in res && res.diagnostics) {
          return formatEschatonDiagnosticOutput(res, payload.suite);
        }
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "eschaton_execute_routed": {
        const a = (args || {}) as any;
        const languageId = Number(a.language_id || 204);
        const sourceCode = String(a.source_code || "");
        const suite = String(a.suite || "Apex");
        if (!sourceCode) {
          return { content: [{ type: "text", text: "Error: 'source_code' is required." }], isError: true };
        }
        try {
          const preflight: any = await callEschatonApi("/v1/execute/preflight", {
            method: "POST",
            body: JSON.stringify({ source_code: sourceCode, language_id: languageId, suite }),
          });

          if (!preflight || preflight.allowed === false || preflight.verdict === "blocked") {
            const language = ({
              50: "c", 201: "c", 221: "c", 54: "cpp", 202: "cpp", 222: "cpp",
              71: "python", 204: "python", 62: "java", 205: "java", 215: "java",
              63: "javascript", 206: "javascript", 207: "javascript", 74: "typescript",
              60: "go", 209: "go", 73: "rust", 210: "rust", 51: "csharp", 208: "csharp",
              211: "php", 212: "bash", 214: "kotlin", 216: "ruby", 218: "scala",
            } as Record<number, string>)[languageId];
            if (!language) {
              return {
                content: [{ type: "text", text: `Unsupported language_id ${languageId} for thanaton_sandbox fallback.` }],
                isError: true,
              };
            }
            const b64 = Buffer.from(sourceCode, "utf-8").toString("base64");
            const cmdByLang: Record<string, string> = {
              python: `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`,
              javascript: `node -e "eval(Buffer.from('${b64}', 'base64').toString('utf-8'))"`,
              typescript: `printf '%s' '${b64}' | base64 -d > /tmp/main.ts && node --experimental-strip-types /tmp/main.ts`,
              bash: `printf '%s' '${b64}' | base64 -d | bash`,
              c: `printf '%s' '${b64}' | base64 -d > /tmp/main.c && gcc -O2 /tmp/main.c -o /tmp/a.out && /tmp/a.out`,
              cpp: `printf '%s' '${b64}' | base64 -d > /tmp/main.cpp && g++ -O2 -std=c++20 /tmp/main.cpp -o /tmp/a.out && /tmp/a.out`,
              go: `printf '%s' '${b64}' | base64 -d > /tmp/main.go && go run /tmp/main.go`,
              rust: `printf '%s' '${b64}' | base64 -d > /tmp/main.rs && rustc -O /tmp/main.rs -o /tmp/a.out && /tmp/a.out`,
              java: `printf '%s' '${b64}' | base64 -d > /tmp/Main.java && javac /tmp/Main.java && java -cp /tmp Main`,
              kotlin: `printf '%s' '${b64}' | base64 -d > /tmp/Main.kt && kotlinc /tmp/Main.kt -include-runtime -d /tmp/Main.jar && java -jar /tmp/Main.jar`,
              scala: `printf '%s' '${b64}' | base64 -d > /tmp/Main.scala && scalac -d /tmp /tmp/Main.scala && scala -cp /tmp Main`,
              php: `printf '%s' '${b64}' | base64 -d | php`,
              ruby: `printf '%s' '${b64}' | base64 -d | ruby`,
            };
            const cmd = cmdByLang[language];
            if (!cmd) {
              return {
                content: [{ type: "text", text: `No thanaton_sandbox runner configured for language '${language}'.` }],
                isError: true,
              };
            }
            const sbx: any = await callThanatonApi("/v1/sandboxes", {
              method: "POST",
              body: JSON.stringify({ runtime: "sandbox", execution_mode: "sandbox", memory_mb: 256, with_db: false }),
            });
            if (!sbx?.id) {
              throw new Error(`Thanaton sandbox creation returned no id: ${JSON.stringify(sbx)}`);
            }
            let res: any;
            try {
              res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sbx.id)}/exec`, {
                method: "POST",
                body: JSON.stringify({ command: cmd, timeout_ms: 10000 }),
              });
            } finally {
              await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sbx.id)}`, { method: "DELETE" }).catch(() => {});
            }
            return {
              content: [{
                type: "text",
                text: JSON.stringify({ routed_to: preflight?.recommended_backend || preflight?.route || "thanaton_sandbox", preflight, result: res }, null, 2),
              }],
            };
          }

          if (suite.toLowerCase() === "dbms" && String(a.db_backend || "").toLowerCase() === "mnemon") {
            const tenantId = String(a.tenant_id || "");
            if (!tenantId) {
              return { content: [{ type: "text", text: "Error: 'tenant_id' is required when db_backend=mnemon." }], isError: true };
            }
            const res = await callMnemonApi("/v1/tenants/sql", {
              method: "POST",
              body: JSON.stringify({ tenant_id: tenantId, query: String(a.sql || sourceCode) }),
            });
            return {
              content: [{
                type: "text",
                text: JSON.stringify({ routed_to: "mnemon", preflight, result: res }, null, 2),
              }],
            };
          }

          const payload: Record<string, any> = {
            language_id: languageId,
            source_code: sourceCode,
            suite,
            test_cases: a.test_cases || [{ id: 1, stdin: "" }],
          };
          const res = await callEschatonApi("/v1/execute", { method: "POST", body: JSON.stringify(payload) });
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ routed_to: "eschaton", preflight, result: res }, null, 2),
            }],
          };
        } catch (apiErr: any) {
          if (isHttpApiError(apiErr)) {
            return { content: [{ type: "text", text: `API Error: ${apiErr.message}` }], isError: true };
          }
          throw apiErr;
        }
      }

      case "eschaton_complexity_profile": {
        const a = (args || {}) as any;
        const payload = {
          language_id: Number(a.language_id || 202),
          source_code: String(a.source_code || ""),
          suite: "Complexity",
          test_cases: [{ id: 1, stdin: a.stdin !== undefined ? String(a.stdin) : "100" }],
        };
        const res = await callEschatonApi("/v1/execute", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "eschaton_sanitize_check": {
        const a = (args || {}) as any;
        const payload = {
          language_id: Number(a.language_id || 202),
          source_code: String(a.source_code || ""),
          suite: "Sanitizer",
          test_cases: [{ id: 1, stdin: String(a.stdin || "") }],
        };
        const res = await callEschatonApi("/v1/execute", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "eschaton_dbms_eval": {
        const a = (args || {}) as any;
        const database = String(a.database || "sqlite");
        let sourceCode = String(a.source_code || "");
        if (database === "sqlite" && !sourceCode.includes("import sqlite3") && !sourceCode.includes("def ") && !sourceCode.includes("print(")) {
          sourceCode = `import sqlite3\nconn = sqlite3.connect('app.db')\nquery = ${JSON.stringify(sourceCode)}\nfor row in conn.execute(query):\n    print('|'.join(str(c) for c in row))\n`;
        }
        const payload = {
          language_id: 204, // Python 3.11 for DBMS
          source_code: sourceCode,
          suite: "DBMS",
          database,
          test_cases: [
            {
              id: 1,
              schema_sql: String(a.schema_sql || ""),
              stdin: String(a.stdin ?? ""),
              expected_output: a.expected_output !== undefined ? String(a.expected_output) : undefined,
            },
          ],
        };
        const res = await callEschatonApi("/v1/execute", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "eschaton_fileio_eval": {
        const a = (args || {}) as any;
        if (!String(a.source_code || "").trim()) {
          return { content: [{ type: "text", text: "Error: 'source_code' is required." }], isError: true };
        }
        const inCheck = validateFilesDiffPath(String(a.input_filename || "input.txt").trim(), "input_filename");
        if (inCheck.error || !inCheck.value) {
          return { content: [{ type: "text", text: inCheck.error || "Error: invalid 'input_filename'." }], isError: true };
        }
        const outCheck = validateFilesDiffPath(String(a.output_filename || "output.txt").trim(), "output_filename");
        if (outCheck.error || !outCheck.value) {
          return { content: [{ type: "text", text: outCheck.error || "Error: invalid 'output_filename'." }], isError: true };
        }
        const inName = inCheck.value;
        const inContent = a.input_content !== undefined ? String(a.input_content) : "DATA";
        const outName = outCheck.value;
        const payload = {
          language_id: Number(a.language_id || 204),
          source_code: String(a.source_code || ""),
          suite: "FileIO",
          test_cases: [
            {
              id: 1,
              files: { [inName]: inContent },
              output_file: outName,
              expected_output: a.expected_output !== undefined ? String(a.expected_output) : undefined,
            },
          ],
        };
        const res = await callEschatonApi("/v1/execute", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "eschaton_special_judge": {
        const a = (args || {}) as any;
        const payload = {
          language_id: Number(a.language_id || 202),
          source_code: String(a.source_code || ""),
          suite: "SpecialJudge",
          checker_code: String(a.checker_code || ""),
          checker_language_id: Number(a.checker_language_id || 202),
          test_cases: [
            {
              id: 1,
              stdin: a.stdin !== undefined ? String(a.stdin) : "5.0",
              expected_output: a.expected_output !== undefined ? String(a.expected_output) : "2.5",
            },
          ],
        };
        const res = await callEschatonApi("/v1/execute", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_rls_policy": {
        const a = (args || {}) as any;
        const tenant_id = String(a.tenant_id || "default");
        const table = String(a.table || "").trim();
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) {
          return {
            content: [{ type: "text", text: "Error: 'table' must be a valid SQL identifier matching ^[a-zA-Z_][a-zA-Z0-9_]*$." }],
            isError: true,
          };
        }
        const policy_name = String(a.policy_name || `tenant_isolation_${table}`).trim();
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(policy_name)) {
          return {
            content: [{ type: "text", text: "Error: 'policy_name' must be a valid SQL identifier matching ^[a-zA-Z_][a-zA-Z0-9_]*$." }],
            isError: true,
          };
        }
        const action = String(a.action || "ALL").trim().toUpperCase();
        if (!["ALL", "SELECT", "INSERT", "UPDATE", "DELETE"].includes(action)) {
          return {
            content: [{ type: "text", text: `Error: invalid RLS action '${action}'. Allowed: ALL, SELECT, INSERT, UPDATE, DELETE.` }],
            isError: true,
          };
        }
        const rawExpr = String(a.expression || "tenant_id = current_setting('app.current_tenant', true)");
        const exprCheck = validateRlsExpression(rawExpr);
        if (exprCheck.error) {
          return {
            content: [{ type: "text", text: exprCheck.error }],
            isError: true,
          };
        }
        const sql = buildRlsPolicySql(table, policy_name, action, exprCheck.value!);
        const res = await callMnemonApi("/v1/tenants/sql", {
          method: "POST",
          body: JSON.stringify({ tenant_id, query: sql }),
        });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              status: "RLS_POLICY_APPLIED",
              tenant_id,
              table,
              policy_name,
              sql,
              result: res,
            }, null, 2),
          }],
        };
      }

      case "thanaton_slot_metrics": {
        const slug = String((args as any)?.slug || "");
        if (!slug) {
          return { content: [{ type: "text", text: "Error: 'slug' is required." }], isError: true };
        }
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/metrics`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_reset_workspace": {
        const slug = String((args as any)?.slug || "");
        if (!slug) {
          return { content: [{ type: "text", text: "Error: 'slug' is required." }], isError: true };
        }
        const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/reset-workspace`, {
          method: "POST",
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_prewarm_cohort": {
        const a = (args || {}) as any;
        const count = Number(a.count);
        if (!Number.isInteger(count) || count < 1 || count > 200) {
          return { content: [{ type: "text", text: "Error: 'count' must be an integer between 1 and 200." }], isError: true };
        }
        const idemCheck = validateIdempotencyKey(a.idempotency_key);
        if (idemCheck.error) {
          return { content: [{ type: "text", text: idemCheck.error }], isError: true };
        }
        const webhookCheck = validateHttpUrl(a.webhook_url, "webhook_url");
        if (webhookCheck.error) {
          return { content: [{ type: "text", text: webhookCheck.error }], isError: true };
        }
        const headers: Record<string, string> = {};
        if (idemCheck.value) headers["Idempotency-Key"] = idemCheck.value;
        const res = await callGatewayApi("/v1/cohorts/prewarm", {
          method: "POST",
          headers,
          body: JSON.stringify({
            cohort_id: a.cohort_id,
            name: a.name,
            count,
            template: a.template,
            runtime: a.runtime,
            db_engine: a.db_engine,
            profile: a.profile,
            external_ids: a.external_ids,
            webhook_url: webhookCheck.value,
            webhook_secret: a.webhook_secret,
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_get_cohort": {
        const cohortId = String((args as any)?.cohort_id || "").trim();
        if (!cohortId) {
          return { content: [{ type: "text", text: "Error: 'cohort_id' is required." }], isError: true };
        }
        const res = await callGatewayApi(`/v1/cohorts/${encodeURIComponent(cohortId)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_cohort_fleet": {
        const cohortId = String((args as any)?.cohort_id || "").trim();
        if (!cohortId) {
          return { content: [{ type: "text", text: "Error: 'cohort_id' is required." }], isError: true };
        }
        const res = await callGatewayApi(`/v1/cohorts/${encodeURIComponent(cohortId)}/fleet`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_cohort_slot_action": {
        const a = (args || {}) as any;
        const cohortId = String(a.cohort_id || "").trim();
        const slotId = String(a.slot_id || "").trim();
        const action = String(a.action || "").trim().toLowerCase();
        if (!cohortId || !slotId || !["reset", "reclaim"].includes(action)) {
          return {
            content: [{ type: "text", text: "Error: 'cohort_id', 'slot_id', and valid 'action' ('reset' or 'reclaim') are required." }],
            isError: true,
          };
        }
        const res = await callGatewayApi(
          `/v1/cohorts/${encodeURIComponent(cohortId)}/slots/${encodeURIComponent(slotId)}/${encodeURIComponent(action)}`,
          { method: "POST" }
        );
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_teardown_cohort": {
        const cohortId = String((args as any)?.cohort_id || "").trim();
        if (!cohortId) {
          return { content: [{ type: "text", text: "Error: 'cohort_id' is required." }], isError: true };
        }
        const res = await callGatewayApi(`/v1/cohorts/${encodeURIComponent(cohortId)}/teardown`, {
          method: "POST",
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_submit_job": {
        const a = (args || {}) as any;
        const idemCheck = validateIdempotencyKey(a.idempotency_key);
        if (idemCheck.error) {
          return { content: [{ type: "text", text: idemCheck.error }], isError: true };
        }
        const targetCheck = validateHttpUrl(a.target_url, "target_url");
        if (targetCheck.error) {
          return { content: [{ type: "text", text: targetCheck.error }], isError: true };
        }
        const webhookCheck = validateHttpUrl(a.webhook_url, "webhook_url");
        if (webhookCheck.error) {
          return { content: [{ type: "text", text: webhookCheck.error }], isError: true };
        }
        const headers: Record<string, string> = {};
        if (idemCheck.value) headers["Idempotency-Key"] = idemCheck.value;
        const res = await callGatewayApi("/v1/jobs/submit", {
          method: "POST",
          headers,
          body: JSON.stringify({
            cohort_id: a.cohort_id,
            external_id: a.external_id,
            kind: a.kind || "code",
            target_url: targetCheck.value,
            payload: a.payload,
            webhook_url: webhookCheck.value,
            webhook_secret: a.webhook_secret,
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_get_job": {
        const jobId = String((args as any)?.job_id || "").trim();
        if (!jobId) {
          return { content: [{ type: "text", text: "Error: 'job_id' is required." }], isError: true };
        }
        const res = await callGatewayApi(`/v1/jobs/${encodeURIComponent(jobId)}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_jobs_leaderboard": {
        const a = (args || {}) as any;
        const params = new URLSearchParams();
        if (a.cohort_id) params.set("cohort_id", String(a.cohort_id));
        if (a.limit !== undefined) {
          const limitNum = Number(a.limit);
          if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 500) {
            return { content: [{ type: "text", text: "Error: 'limit' must be an integer between 1 and 500." }], isError: true };
          }
          params.set("limit", String(limitNum));
        }
        const qs = params.toString();
        const res = await callGatewayApi(`/v1/jobs/leaderboard${qs ? `?${qs}` : ""}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_runtime_profile": {
        const a = (args || {}) as any;
        const secret = String(a.admin_secret || getAdminSecret() || "").trim();
        const headers: Record<string, string> = secret
          ? { "X-Admin-Secret": secret, "X-Admin-Key": secret }
          : {};
        if (a.action === "set" && !String(a.profile || "").trim()) {
          return { content: [{ type: "text", text: "Error: 'profile' is required when action='set'." }], isError: true };
        }
        const res = a.action === "set"
          ? await callGatewayApi("/v1/admin/profile", {
              method: "POST",
              headers,
              body: JSON.stringify({ profile: a.profile, cohort_id: a.cohort_id }),
            })
          : await callGatewayApi("/v1/admin/profile", { headers });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_list_mesh_nodes": {
        const a = (args || {}) as any;
        const secret = String(a.admin_secret || getAdminSecret() || "").trim();
        const headers: Record<string, string> = secret
          ? { "X-Admin-Secret": secret, "X-Admin-Key": secret }
          : {};
        const qs = a.kind ? `?kind=${encodeURIComponent(String(a.kind))}` : "";
        const res = await callGatewayApi(`/v1/internal/nodes${qs}`, { headers });
        return formatEschatonMeshNodesOutput(res);
      }

      case "nephis_list_api_keys": {
        const res = await callGatewayApi("/v1/auth/keys");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_create_api_key": {
        const a = (args || {}) as any;
        const keyName = String(a.name || "").trim();
        if (!keyName) {
          return { content: [{ type: "text", text: "Error: 'name' is required." }], isError: true };
        }
        const res = await callGatewayApi("/v1/auth/keys", {
          method: "POST",
          body: JSON.stringify({
            name: keyName,
            ...(a.environment ? { environment: String(a.environment) } : {}),
            ...(a.rate_limit_rps !== undefined ? { rate_limit_rps: Number(a.rate_limit_rps) } : {}),
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_revoke_api_key": {
        const a = (args || {}) as any;
        const keyId = String(a.key_id || "").trim();
        if (!keyId) {
          return { content: [{ type: "text", text: "Error: 'key_id' is required." }], isError: true };
        }
        const res = await callGatewayApi(`/v1/auth/keys/${encodeURIComponent(keyId)}`, {
          method: "DELETE",
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_issue_stream_ticket": {
        const a = (args || {}) as any;
        const scope = String(a.scope || "*").trim();
        if (!["*", "logs:stream", "telemetry:stream", "cdc:stream"].includes(scope)) {
          return {
            content: [{ type: "text", text: `Error: invalid stream ticket scope '${scope}'. Allowed: *, logs:stream, telemetry:stream, cdc:stream.` }],
            isError: true,
          };
        }
        const adminSecret = getAdminSecret();
        const headers: Record<string, string> = adminSecret
          ? { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret }
          : {};
        const res = await callGatewayApi("/v1/auth/stream-ticket", {
          method: "POST",
          headers,
          body: JSON.stringify({ scope }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_github_list_repos": {
        const res = await callGatewayApi("/v1/github/repos");
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_github_list_branches": {
        const a = (args || {}) as any;
        const ownerRaw = String(a.owner || "").trim();
        const repoRaw = String(a.repo || "").trim();
        if (!ownerRaw || !repoRaw) {
          return { content: [{ type: "text", text: "Error: 'owner' and 'repo' are required." }], isError: true };
        }
        const owner = encodeURIComponent(ownerRaw);
        const repo = encodeURIComponent(repoRaw);
        const res = await callGatewayApi(`/v1/github/repos/${owner}/${repo}/branches`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_mysql_tables": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        if (!projectId) {
          return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        }
        const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mysql/tables${qs}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_sqlite_tables": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        if (!projectId) {
          return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        }
        const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/sqlite/tables${qs}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_mongodb_collections": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        if (!projectId) {
          return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        }
        const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mongodb/collections${qs}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_qdrant_collections": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        if (!projectId) {
          return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        }
        const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/qdrant/collections${qs}`);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_qdrant_query": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        if (!projectId) {
          return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
        }
        const pathCheck = validateQdrantPath(a.path);
        if (pathCheck.error) {
          return { content: [{ type: "text", text: pathCheck.error }], isError: true };
        }
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/qdrant/query`, {
          method: "POST",
          body: JSON.stringify({
            query: a.query,
            method: a.method,
            path: pathCheck.value,
            body: a.body,
            branch: a.branch,
          }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_project_mysql_query": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        const query = String(a.query || "").trim();
        if (!projectId || !query) {
          return { content: [{ type: "text", text: "Error: 'project_id' and 'query' are required." }], isError: true };
        }
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mysql/query`, {
          method: "POST",
          body: JSON.stringify({ query, branch: a.branch }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_project_sqlite_query": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        const query = String(a.query || "").trim();
        if (!projectId || !query) {
          return { content: [{ type: "text", text: "Error: 'project_id' and 'query' are required." }], isError: true };
        }
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/sqlite/query`, {
          method: "POST",
          body: JSON.stringify({ query, branch: a.branch }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_project_mongodb_query": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        const query = String(a.query || "").trim();
        if (!projectId || !query) {
          return { content: [{ type: "text", text: "Error: 'project_id' and 'query' are required." }], isError: true };
        }
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mongodb/query`, {
          method: "POST",
          body: JSON.stringify({ query, branch: a.branch }),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_project_redis_command": {
        const a = (args || {}) as any;
        const projectId = String(a.project_id || "").trim();
        const hasCommand = typeof a.command === "string"
          ? a.command.trim().length > 0
          : Array.isArray(a.command) && a.command.length > 0;
        if (!projectId || !hasCommand) {
          return { content: [{ type: "text", text: "Error: 'project_id' and 'command' are required." }], isError: true };
        }
        const body = typeof a.command === "string"
          ? { query: a.command, branch: a.branch }
          : { command: a.command, branch: a.branch };
        const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/redis/command`, {
          method: "POST",
          body: JSON.stringify(body),
        });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_create_lab_branch": {
        const built = buildCreateLabBranchRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await dispatchCourseLabRequest(built.request);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_reset_lab_branch": {
        const built = buildResetLabBranchRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await dispatchCourseLabRequest(built.request);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_grade_lab_branch": {
        const built = buildGradeLabBranchRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await dispatchCourseLabRequest(built.request);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "thanaton_freeze_lab_branch": {
        const built = buildFreezeLabBranchRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await dispatchCourseLabRequest(built.request);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "nephis_autofreeze": {
        const built = buildAutofreezeRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await dispatchCourseLabRequest(built.request);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_warm_schema_pool": {
        const built = buildWarmSchemaPoolRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await dispatchCourseLabRequest(built.request);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "mnemon_schema_pool_status": {
        const built = buildSchemaPoolStatusRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await dispatchCourseLabRequest(built.request);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "eschaton_diagnostics_run": {
        const built = buildEschatonDiagnosticsRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callEschatonApi(built.request.endpoint, {
          method: built.request.method,
          body: JSON.stringify(built.request.body),
        });
        return formatEschatonDiagnosticOutput(res, built.request.suite, built.request.maxCases);
      }

      case "thanaton_lab_xray": {
        const built = buildLabXrayRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callThanatonApi(built.request.endpoint, { method: built.request.method });
        return formatLabXrayOutput((res || {}) as Record<string, unknown>);
      }

      case "thanaton_lab_compare_probe": {
        const built = buildLabCompareProbeRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callThanatonApi(built.request.endpoint, {
          method: built.request.method,
          body: JSON.stringify(built.request.body),
        });
        return formatLabCompareProbeOutput((res || {}) as Record<string, unknown>);
      }

      case "thanaton_sandbox_isolation": {
        const built = buildSandboxIsolationRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callThanatonApi(built.request.endpoint, { method: built.request.method });
        return formatSandboxIsolationOutput((res || {}) as Record<string, unknown>);
      }

      case "thanaton_lab_checkpoints": {
        const built = buildLabCheckpointsRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callThanatonApi(built.request.endpoint, { method: built.request.method });
        return formatLabCheckpointsOutput((res || {}) as Record<string, unknown>);
      }

      case "mnemon_db_warm_pool": {
        const built = buildDbWarmPoolRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callMnemonApi(built.request.endpoint, { method: built.request.method });
        return formatDbWarmPoolOutput((res || {}) as Record<string, unknown>);
      }

      case "mnemon_db_row_diff": {
        const built = buildDbRowDiffRequest((args || {}) as Record<string, unknown>);
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callMnemonApi(built.request.endpoint, {
          method: built.request.method,
          body: JSON.stringify(built.request.body),
        });
        return formatDbRowDiffOutput((res || {}) as Record<string, unknown>);
      }

      case "eschaton_admin_workers": {
        const built = buildEschatonAdminWorkersRequest(
          (args || {}) as Record<string, unknown>,
          getAdminSecret(),
          (process.env.ESCHATON_RPC_SECRET || "").trim()
        );
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callEschatonApi(built.request.endpoint, {
          method: built.request.method,
          headers: built.request.headers,
        });
        return formatEschatonWorkersOutput(res, {
          regionFilter: built.request.regionFilter,
          tierFilter: built.request.tierFilter,
          includeDraining: built.request.includeDraining,
        });
      }

      case "mnemon_wal_flush": {
        const built = buildDbWalFlushRequest(
          (args || {}) as Record<string, unknown>,
          getAdminSecret()
        );
        if (built.error || !built.request) {
          return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
        }
        const res = await callMnemonApi(built.request.endpoint, {
          method: built.request.method,
          ...(built.request.headers ? { headers: built.request.headers } : {}),
          ...(built.request.body !== undefined ? { body: JSON.stringify(built.request.body) } : {}),
        });
        return formatDbWalFlushOutput((res || {}) as Record<string, unknown>);
      }

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  };

  try {
    const rawResult = await executeTool();
    return enrichToolResultWithTrace(rawResult, toolCtx);
  } catch (err: any) {
    const durationMs = Date.now() - toolCtx.startedAt;
    if (err instanceof McpApiError) {
      const mergedWarnings = Array.from(new Set([...(err.warnings || []), ...toolCtx.warnings]));
      const errPayload: Record<string, any> = {
        error: err.message,
        status_code: err.statusCode,
        request_id: err.requestId || toolCtx.lastRequestId || toolCtx.toolRequestId,
        duration_ms: err.durationMs ?? durationMs,
        service: err.service,
        ...(err.retryAfter ? { retry_after: err.retryAfter } : {}),
        ...(err.errorCode ? { error_code: err.errorCode } : {}),
        ...(mergedWarnings.length > 0 ? { warnings: mergedWarnings } : {}),
        raw_body: err.rawBody,
        ...(err.rawBodyTruncated ? { raw_body_truncated: true, raw_body_bytes: err.rawBodyBytes } : {}),
        remediation: err.remediation,
      };
      const scrubbedErr = scrubSecretsDeep(errPayload);
      return {
        content: [{ type: "text", text: JSON.stringify(scrubbedErr, null, 2) }],
        structuredContent: scrubbedErr,
        isError: true,
      };
    }
    const errPayload: Record<string, any> = {
      error: `Error executing ${name}: ${err?.message || String(err)}`,
      tool: name,
      request_id: toolCtx.lastRequestId || toolCtx.toolRequestId,
      duration_ms: durationMs,
      ...(toolCtx.warnings.length > 0 ? { warnings: [...toolCtx.warnings] } : {}),
      remediation: "Check network connectivity, gateway URL, and request parameters, then inspect logs or trace with the request_id.",
    };
    const scrubbedErr = scrubSecretsDeep(errPayload);
    return {
      content: [{ type: "text", text: JSON.stringify(scrubbedErr, null, 2) }],
      structuredContent: scrubbedErr,
      isError: true,
    };
  }
  });
});

// Run the MCP Server over standard I/O transport
async function main() {
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    process.stdout.write(`nephis-mcp-server ${MCP_SERVER_VERSION}\n`);
    return;
  }
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write(
      `nephis-mcp-server ${MCP_SERVER_VERSION} (stdio MCP server)\n` +
      `\nUsage:\n` +
      `  nephis-mcp-server [options]\n` +
      `\nOptions:\n` +
      `  --profile=<name>  Curated MCP profile: labs (default, <=25 tools) | coding-agent | deploy | full\n` +
      `  --tools=<suites>  Filter loaded product suites: all | eschaton | thanaton | mnemon | labs (comma-separated)\n` +
      `  -v, --version     Print server version and exit\n` +
      `  -h, --help        Print this help text and exit\n` +
      `\nEnvironment Variables:\n` +
      `  NEPHIS_API_KEY        Required API key (or ~/.nephis/credentials.json)\n` +
      `  NEPHIS_GATEWAY_URL    Gateway base URL (default: https://nephis.theeducode.com)\n` +
      `  NEPHIS_MCP_PROFILE    Curated MCP profile (default: labs; options: labs, coding-agent, deploy, full)\n` +
      `  NEPHIS_MCP_TOOLS      Product suite filter (overridden by --profile / --tools)\n` +
      `  THANATON_API_URL      Thanaton compute API URL\n` +
      `  MNEMON_API_URL        Mnemon database API URL (default: https://db.theeducode.com)\n` +
      `  ESCHATON_API_URL      Eschaton execution API URL\n` +
      `  NEPHIS_ADMIN_SECRET   Optional operator secret to enable 4 admin fleet tools (119 vs 115 tools)\n` +
      `\nPlatform Mode Contracts:\n` +
      `  isolation_mode        'logical' (default, all tiers) | 'process' (paid tiers only; free tier -> 402/403)\n` +
      `  execution_mode        'sandbox' only on x86_64 linux/amd64 (legacy 'vm'/'microvm' is dropped -> 400)\n` +
      `  database_grants.scope 'fork_read' (clone + run) | 'fork_grade' (clone + run + /grade)\n` +
      `  lab_profile           'browser_zero' | 'request_pooled' | 'checkpoint_lean' | 'dedicated'\n` +
      `\nCommon Tool Workflows:\n` +
      `  Auth / Health:  nephis_account, nephis_health, nephis_readyz\n` +
      `  Compute:        thanaton_list_projects, thanaton_create_project, thanaton_deploy_code, thanaton_get_logs\n` +
      `  Sandboxes:      thanaton_spawn_sandbox, thanaton_list_sandboxes, thanaton_destroy_sandbox\n` +
      `  Databases:      mnemon_list_tenants, mnemon_create_branch, mnemon_execute_sql, mnemon_diff_branch\n` +
      `  Execution:      eschaton_preflight_check, eschaton_execute_routed, eschaton_dbms_eval\n` +
      `  Course Labs:    thanaton_create_lab_branch, thanaton_reset_lab_branch, thanaton_grade_lab_branch, thanaton_freeze_lab_branch, nephis_autofreeze, mnemon_warm_schema_pool, mnemon_schema_pool_status\n` +
      `\nError Contract:\n` +
      `  API errors return structured JSON with status_code, request_id, error_code, raw_body, and remediation\n` +
      `  (400 validation, 401 auth, 402 credits/tier, 403 forbidden/tier/scope, 404 not found, 409 conflict, 429 rate limit, 5xx upstream).\n` +
      `\nRun without flags to serve MCP JSON-RPC over stdio.\n`
    );
    return;
  }
  if (ACTIVE_TOOL_FILTER.error) {
    console.error(`[NEPHIS MCP] ${ACTIVE_TOOL_FILTER.error}`);
    process.exit(1);
  }
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[NEPHIS MCP] Server started on stdio transport (profile=${ACTIVE_TOOL_FILTER.profile ?? "custom"}, suites=${ACTIVE_TOOL_FILTER.suites.join(",")}).`);

  // Resolve tenant identity in the background so stdio initialize/tools/list never block on upstream latency.
  // Store the underlying promise (no race wrapper): tools/call awaits it via
  // ensureTenantIdentity(), and a slow whoami still lands whenever it finishes.
  startTenantIdentityResolution();

  const shutdown = async () => {
    try {
      await server.close();
    } catch {}
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Thanaton MCP] Fatal error:", err);
  process.exit(1);
});
