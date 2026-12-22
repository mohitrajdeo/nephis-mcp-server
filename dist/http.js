/**
 * NEPHIS MCP Server — HTTP Transport, Auth, Tracing & Guard Helpers
 *
 * Centralizes all outbound plane fetch wrappers (Gateway, Thanaton, Mnemon,
 * Eschaton, and raw health probes), AbortSignal timeouts, bounded response
 * parsing, secret redaction, `/v1/db` routing, and structured McpApiError
 * propagation.
 */
import * as crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";
import { extractResponseWarnings, getHeaderCaseInsensitive, hasIdempotencyHeader, isGatewayPostRetrySafe, MAX_API_RESPONSE_BYTES, MAX_ERROR_BODY_BYTES, MAX_PROBE_RESPONSE_BYTES, parseRetryAfterMs, readResponseTextBounded, sanitizeOutboundHeaders, validateBaseUrl, } from "./security-guards.js";
import { boundPayloadForMcp, scrubSecretsDeep, scrubSecretsInString, } from "./tools/secret-scrubber.js";
export const CANONICAL_BASE_URL = "https://nephis.theeducode.com";
export const MCP_SERVER_VERSION = "1.1.5";
export const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 nephis-mcp-server/${MCP_SERVER_VERSION}`;
export function resolveGatewayUrl() {
    const envUrl = process.env.NEPHIS_GATEWAY_URL ||
        process.env.NEPHIS_BASE_URL ||
        process.env.NEPHIS_API_URL ||
        process.env.CIEL_BASE_URL;
    return validateBaseUrl(envUrl, CANONICAL_BASE_URL, "127.0.0.1:8080");
}
export const NEPHIS_GATEWAY_URL = resolveGatewayUrl();
export const NEPHIS_BASE_URL = NEPHIS_GATEWAY_URL;
export const THANATON_API_URL = validateBaseUrl(process.env.THANATON_API_URL, NEPHIS_GATEWAY_URL, "127.0.0.1:8080");
export const ESCHATON_API_URL = validateBaseUrl(process.env.ESCHATON_API_URL, NEPHIS_GATEWAY_URL, "127.0.0.1:8080");
// Guard: Scrub secrets from stderr logs and route console.log to stderr so MCP JSON-RPC stdout is never corrupted
const rawConsoleError = console.error.bind(console);
console.error = (...args) => {
    const scrubbed = args.map((arg) => {
        if (typeof arg === "string")
            return scrubSecretsInString(arg);
        if (arg instanceof Error)
            return scrubSecretsInString(arg.stack || arg.message);
        return scrubSecretsDeep(arg);
    });
    rawConsoleError(...scrubbed);
};
console.log = (...args) => {
    console.error(...args);
};
export function getCredentialsPath() {
    return path.join(os.homedir(), ".nephis", "credentials.json");
}
export function loadStoredCredentials() {
    const credPath = getCredentialsPath();
    if (fs.existsSync(credPath)) {
        try {
            const data = JSON.parse(fs.readFileSync(credPath, "utf-8"));
            if (data && data.api_key)
                return data;
        }
        catch { }
    }
    return null;
}
export function saveCredentials(data) {
    const credDir = path.join(os.homedir(), ".nephis");
    if (!fs.existsSync(credDir)) {
        fs.mkdirSync(credDir, { recursive: true, mode: 0o700 });
    }
    const credPath = path.join(credDir, "credentials.json");
    const tempPath = path.join(credDir, `credentials.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
    try {
        fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { mode: 0o600 });
        fs.renameSync(tempPath, credPath);
    }
    catch (err) {
        try {
            fs.unlinkSync(tempPath);
        }
        catch { }
        throw err;
    }
    try {
        fs.chmodSync(credPath, 0o600);
        fs.chmodSync(credDir, 0o700);
    }
    catch { }
}
export async function getEschatonApiKey() {
    const configured = (process.env.ESCHATON_API_KEY || process.env.NEPHIS_API_KEY || "").trim();
    if (configured)
        return requireEschatonKeyScope(configured);
    const stored = loadStoredCredentials();
    const storedKey = String(stored?.api_key || "").trim();
    if (storedKey)
        return requireEschatonKeyScope(storedKey);
    throw new Error("Set ESCHATON_API_KEY or a scoped NEPHIS_API_KEY to use Eschaton tools.");
}
export function requireEschatonKeyScope(apiKey) {
    // The gateway is the authority on key validity/scope (it returns 401 for
    // unknown keys). A local prefix allowlist here rejected gateway-valid keys
    // (e.g. the seeded master tenant key) before any request was made, making
    // every eschaton_* tool unusable for those callers. Only require non-empty.
    if (!apiKey) {
        throw new Error("Set ESCHATON_API_KEY or NEPHIS_API_KEY to use Eschaton tools.");
    }
    return apiKey;
}
export async function getOrResolveApiKey() {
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
export const MAX_LOCAL_SANDBOXES = 500;
export const localSandboxes = new Map();
export function trackLocalSandbox(sandbox) {
    if (!sandbox.id)
        return;
    if (localSandboxes.size >= MAX_LOCAL_SANDBOXES && !localSandboxes.has(sandbox.id)) {
        const oldestKey = localSandboxes.keys().next().value;
        if (oldestKey !== undefined) {
            localSandboxes.delete(oldestKey);
        }
    }
    localSandboxes.set(sandbox.id, sandbox);
}
export function isHttpApiError(err) {
    // Let McpApiError bubble to the top-level structured JSON error envelope
    // (status_code, request_id, service, error_code, raw_body, remediation).
    return Boolean(err) && !(err instanceof McpApiError);
}
export function normalizeIsolationMode(raw) {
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
export function validateExecutionMode(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === "") {
        return { value: "sandbox" };
    }
    const normalized = String(raw).trim().toLowerCase();
    if (normalized === "sandbox") {
        return { value: "sandbox" };
    }
    if (normalized === "vm" || normalized === "microvm" || normalized === "firecracker") {
        return {
            error: `Error: execution_mode '${String(raw)}' is deprecated and dropped (400). Use execution_mode: 'sandbox'.`,
        };
    }
    return {
        error: `Error: invalid 'execution_mode' '${String(raw)}'. Only 'sandbox' is supported.`,
    };
}
export function remediationForStatus(status, rawBody, retryAfter, errorCode, hint) {
    const bodyLower = (rawBody || "").toLowerCase();
    const codeUpper = (errorCode || "").toUpperCase();
    const hintSuffix = hint ? ` Hint: ${hint}` : "";
    if (status === 400) {
        if (codeUpper === "VOID_ENTRYPOINT_REQUIRED" || bodyLower.includes("void_entrypoint_required")) {
            return `Validation error (400 VOID_ENTRYPOINT_REQUIRED, 0 CR charged): Python Void submissions must define def solve, def main, or class Solution.${hintSuffix}`;
        }
        if (codeUpper === "VOID_UNSUPPORTED_LANGUAGE" || bodyLower.includes("void_unsupported_language")) {
            return `Validation error (400 VOID_UNSUPPORTED_LANGUAGE, 0 CR charged): Void suite does not support this language_id.${hintSuffix}`;
        }
        if (codeUpper === "CHECKER_CODE_REQUIRED" || bodyLower.includes("checker_code_required")) {
            return `Validation error (400 CHECKER_CODE_REQUIRED, 0 CR charged): SpecialJudge requires non-empty checker_code.${hintSuffix}`;
        }
        if (codeUpper === "UNSUPPORTED_CHECKER_LANGUAGE" || bodyLower.includes("unsupported_checker_language")) {
            return `Validation error (400 UNSUPPORTED_CHECKER_LANGUAGE, 0 CR charged): SpecialJudge checker_language_id must be 202 (C++), 204 (Python 3.11), 201 (C), or 0 for auto-detection.${hintSuffix}`;
        }
        if (codeUpper === "TEST_CASES_REQUIRED" || bodyLower.includes("test_cases_required")) {
            return `Validation error (400 TEST_CASES_REQUIRED, 0 CR charged): Provide a non-empty test_cases array.${hintSuffix}`;
        }
        if (codeUpper === "INVALID_DBMS_BACKEND" || bodyLower.includes("invalid_dbms_backend")) {
            return `Validation error (400 INVALID_DBMS_BACKEND, 0 CR charged): Unsupported DBMS backend; use sqlite, postgres, mysql, or oracle.${hintSuffix}`;
        }
        if (codeUpper === "INVALID_SUITE" || codeUpper === "SUITE_UNSUPPORTED_LANGUAGE" || codeUpper === "LIMIT_EXCEEDED" || codeUpper === "INVALID_JSON" || codeUpper === "MISSING_SOURCE_CODE") {
            return `Validation error (400 ${codeUpper}, 0 CR charged).${hintSuffix || " Verify suite, language_id, source_code, and request limits."}`;
        }
        if (bodyLower.includes("vm") || bodyLower.includes("microvm") || bodyLower.includes("execution_mode")) {
            return "Legacy MicroVM ('vm'/'microvm') execution_mode is dropped. Retry with execution_mode: 'sandbox'.";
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
        return `Validation error (400, 0 CR charged). Verify required arguments, enum values (lab_profile, frontend_mode, isolation_mode: 'logical'|'process', execution_mode: 'sandbox'), and payload syntax.${hintSuffix}`;
    }
    if (status === 401) {
        return "Unauthorized (401). Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify identity via nephis_account or nephisctl whoami.";
    }
    if (status === 402) {
        if (bodyLower.includes("insufficient credits") || bodyLower.includes("payment_required") || bodyLower.includes("credit")) {
            return "Zero-credit lockout (402 payment_required): tenant credit balance is exhausted. Inspect balance via nephis_get_wallet / nephis_account and top up credits before retrying.";
        }
        return "Credits exhausted (402 payment_required). Inspect balance via nephis_account / nephis_account_usage and top up credits.";
    }
    if (status === 403) {
        if (codeUpper === "ISOLATION_MODE_FORBIDDEN" || bodyLower.includes("isolation_mode_forbidden") || bodyLower.includes("process") || bodyLower.includes("isolation") || bodyLower.includes("free")) {
            return "Forbidden (403 ISOLATION_MODE_FORBIDDEN): isolation_mode 'process' is restricted to paid tiers. Retry with isolation_mode: 'logical' or upgrade your tier.";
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
        if (codeUpper === "EXAM_SNAPSHOT_CONFLICT" || bodyLower.includes("exam_snapshot_conflict")) {
            return `Conflict (409 EXAM_SNAPSHOT_CONFLICT, 0 CR charged): omit client-supplied test_cases/checker_code when grading against exam_snapshot_id.${hintSuffix}`;
        }
        return `Conflict (409). The branch, slug, or resource already exists or is in a conflicting state; choose a unique name or inspect existing resources first.${hintSuffix}`;
    }
    if (status === 410) {
        return `Gone (410 PITR_DROPPED, 0 CR charged): PITR / point-in-time recovery is dropped from the offering. Use explicit Mnemon CoW branches or snapshots instead.${hintSuffix}`;
    }
    if (status === 413) {
        return `Payload too large (413 PAYLOAD_TOO_LARGE, 0 CR charged). Reduce source_code/request size or offload starter_files > 100 KB via starter_archive_storage_key.${hintSuffix}`;
    }
    if (status === 422) {
        return `Unprocessable entity (422, 0 CR charged). Verify schema fields and semantic constraints.${hintSuffix}`;
    }
    if (status === 429) {
        return retryAfter
            ? `Rate limit exceeded (429). Respect Retry-After (${retryAfter}s) before retrying.`
            : "Rate limit exceeded (429). Respect Retry-After header before retrying.";
    }
    if (status === 501) {
        if (codeUpper === "FEATURE_DISABLED" || bodyLower.includes("feature_disabled")) {
            return "Feature disabled (501 FEATURE_DISABLED, 0 CR charged): this non-Postgres engine or capability is disabled on the current deployment (NEPHIS_ENABLE_NON_POSTGRES_ENGINES=false). Do not retry.";
        }
        return "Not implemented (501, 0 CR charged): this capability or runtime mode is not enabled on the current deployment. Do not retry unchanged; switch to a supported engine or execution_mode: 'sandbox'.";
    }
    if (status === 502) {
        return "Bad gateway (502) from upstream proxy. Capture request_id, inspect nephis_health / nephis_readyz, and retry idempotent calls.";
    }
    if (status === 503) {
        const retryHint = retryAfter ? ` Retry after ${retryAfter}s (Retry-After header, bounded backoff).` : " Retry with bounded backoff.";
        if (codeUpper === "EXAM_SNAPSHOT_UNAVAILABLE" || bodyLower.includes("exam_snapshot_unavailable")) {
            return `Exam snapshot unavailable (503 EXAM_SNAPSHOT_UNAVAILABLE, 0 CR charged).${hintSuffix}${retryHint}`;
        }
        if (bodyLower.includes("database is recovering") || bodyLower.includes("in recovery mode")) {
            return `Transient PostgreSQL recovery (503, 0 CR charged): database is recovering.${retryHint}`;
        }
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
        return `Service unavailable or upstream degraded (503, 0 CR charged). Inspect nephis_readyz or nephis_reliability.${retryHint}`;
    }
    if (status === 504) {
        return "Gateway timeout (504 gateway_timeout, 0 CR charged): upstream database query or execution timed out. Reduce query/payload complexity or retry idempotent requests.";
    }
    if (status === 507) {
        return "Insufficient storage (507 INSUFFICIENT_STORAGE, 0 CR charged): target storage node is out of disk/memory capacity. Set expires_at/ttl_seconds on ephemeral DBs or delete unused tenants/branches.";
    }
    if (status >= 500) {
        return "Upstream server error (5xx). Capture request_id and check nephis_reliability / nephis_health.";
    }
    return "Verify request parameters and try again.";
}
export class McpApiError extends Error {
    statusCode;
    requestId;
    service;
    retryAfter;
    rawBody;
    rawBodyTruncated;
    rawBodyBytes;
    remediation;
    errorCode;
    hint;
    durationMs;
    warnings;
    constructor(opts) {
        super(opts.message);
        this.name = "McpApiError";
        this.statusCode = opts.statusCode;
        this.requestId = opts.requestId || "";
        this.service = opts.service;
        this.retryAfter = opts.retryAfter || undefined;
        this.rawBody = opts.rawBody;
        this.rawBodyTruncated = opts.rawBodyTruncated;
        this.rawBodyBytes = opts.rawBodyBytes;
        this.errorCode = opts.errorCode;
        this.hint = opts.hint;
        this.remediation = opts.remediation || remediationForStatus(opts.statusCode, opts.rawBody, opts.retryAfter, opts.errorCode, opts.hint);
        this.durationMs = opts.durationMs;
        this.warnings = opts.warnings && opts.warnings.length > 0 ? opts.warnings : undefined;
    }
}
export const toolTraceStorage = new AsyncLocalStorage();
export function generateRequestId(prefix = "mcp") {
    return `${prefix}-${crypto.randomUUID()}`;
}
export function ensureOutboundRequestId(headers) {
    const existing = getHeaderCaseInsensitive(headers, "X-Request-ID");
    if (existing) {
        return existing;
    }
    const reqId = generateRequestId("mcp");
    headers["X-Request-ID"] = reqId;
    return reqId;
}
export function recordToolTrace(requestId, warnings) {
    const store = toolTraceStorage.getStore();
    if (!store)
        return;
    if (requestId) {
        store.lastRequestId = requestId;
    }
    for (const w of warnings) {
        if (w && !store.warnings.includes(w)) {
            store.warnings.push(w);
        }
    }
}
export async function parseApiResponse(res, serviceName, reqCtx) {
    const reqId = res.headers.get("x-request-id") ||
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
        }
        catch (readErr) {
            rawText = `[error body stream failed: ${readErr?.message || String(readErr)}]`;
        }
        let errorCode;
        let hint;
        let parsedErr = undefined;
        if (!rawBodyTruncated) {
            try {
                parsedErr = JSON.parse(rawText);
                if (parsedErr && typeof parsedErr === "object") {
                    errorCode = parsedErr.error_code || parsedErr.code || (typeof parsedErr.error === "string" && parsedErr.error.length <= 64 ? parsedErr.error : undefined);
                    if (typeof parsedErr.hint === "string" && parsedErr.hint.trim()) {
                        hint = parsedErr.hint.trim();
                    }
                    if (!retryAfter && (parsedErr.retry_after !== undefined || parsedErr.retry_after_seconds !== undefined)) {
                        retryAfter = String(parsedErr.retry_after ?? parsedErr.retry_after_seconds);
                    }
                }
            }
            catch { }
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
            hint,
            durationMs,
            warnings: errWarnings,
        });
    }
    let rawText;
    try {
        const readRes = await readResponseTextBounded(res, MAX_API_RESPONSE_BYTES);
        if (readRes.truncated) {
            throw new Error(`${serviceName} response exceeded ${MAX_API_RESPONSE_BYTES} byte limit (HTTP ${res.status}${reqId ? `, request_id=${reqId}` : ""}).`);
        }
        rawText = readRes.text;
    }
    catch (readErr) {
        if (readErr instanceof Error && readErr.message.includes("byte limit")) {
            throw readErr;
        }
        throw new Error(`${serviceName} response stream error (HTTP ${res.status}${reqId ? `, request_id=${reqId}` : ""}): ${readErr?.message || String(readErr)}`);
    }
    let data = undefined;
    let isJson = false;
    if (rawText.trim()) {
        try {
            data = JSON.parse(rawText);
            isJson = true;
        }
        catch {
            isJson = false;
        }
    }
    const warnings = extractResponseWarnings(res.headers, isJson ? data : undefined);
    recordToolTrace(reqId, warnings);
    const traceObj = {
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
export async function callGatewayApi(endpoint, options = {}) {
    const url = `${NEPHIS_GATEWAY_URL}${endpoint}`;
    const headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        ...sanitizeOutboundHeaders(options.headers),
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
    const canRetry = ["GET", "HEAD", "DELETE"].includes(methodUpper) ||
        (postRetrySafe && hasIdempotencyHeader(headers));
    const requestId = ensureOutboundRequestId(headers);
    recordToolTrace(requestId, []);
    for (let attempt = 0; attempt < 2; attempt++) {
        const reqStarted = Date.now();
        try {
            const res = await fetch(url, {
                ...options,
                signal: options.signal ?? AbortSignal.timeout(65000),
                headers,
            });
            if (res.status === 503 && canRetry && attempt === 0) {
                const retryHdr = res.headers.get("retry-after") || res.headers.get("Retry-After");
                if (retryHdr) {
                    await res.body?.cancel().catch(() => { });
                    await new Promise((r) => setTimeout(r, parseRetryAfterMs(retryHdr, 5000)));
                    continue;
                }
            }
            return await parseApiResponse(res, "Nephis Gateway", {
                requestId,
                durationMs: Date.now() - reqStarted,
            });
        }
        catch (err) {
            if (err instanceof McpApiError) {
                throw err;
            }
            if (canRetry && attempt === 0 && (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed") || err.name === "TimeoutError")) {
                await new Promise((r) => setTimeout(r, 600));
                continue;
            }
            if (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed")) {
                throw new Error(`Cannot reach Nephis gateway at ${NEPHIS_GATEWAY_URL}. Ensure network connectivity or check service status.`);
            }
            if (err.name === "TimeoutError") {
                throw new Error(`Nephis Gateway API timeout after 65000ms calling ${endpoint} (method ${methodUpper}).`);
            }
            throw err;
        }
    }
}
export async function callThanatonApi(endpoint, options = {}) {
    const url = `${THANATON_API_URL}${endpoint}`;
    const headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        ...sanitizeOutboundHeaders(options.headers),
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
                ...options,
                signal: options.signal ?? AbortSignal.timeout(65000),
                headers,
            });
            if (res.status === 503 && canRetry && attempt === 0) {
                const retryHdr = res.headers.get("retry-after") || res.headers.get("Retry-After");
                if (retryHdr) {
                    await res.body?.cancel().catch(() => { });
                    await new Promise((r) => setTimeout(r, parseRetryAfterMs(retryHdr, 5000)));
                    continue;
                }
            }
            return await parseApiResponse(res, "Thanaton", {
                requestId,
                durationMs: Date.now() - reqStarted,
            });
        }
        catch (err) {
            if (err instanceof McpApiError) {
                throw err;
            }
            if (canRetry && attempt === 0 && (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed") || err.name === "TimeoutError")) {
                await new Promise((r) => setTimeout(r, 600));
                continue;
            }
            if (err.cause?.code === "ECONNREFUSED" || err.message?.includes("fetch failed")) {
                throw new Error(`Cannot reach Nephis gateway at ${THANATON_API_URL}. Ensure network connectivity or check service status.`);
            }
            if (err.name === "TimeoutError") {
                throw new Error(`Thanaton API timeout after 65000ms calling ${endpoint} (method ${methodUpper}). The request may still be processing server-side; retry with the same arguments to check result before creating duplicates.`);
            }
            throw err;
        }
    }
}
export const CANONICAL_MNEMON_URL = "https://db.theeducode.com";
const _customGatewayOverride = NEPHIS_GATEWAY_URL !== CANONICAL_BASE_URL ? NEPHIS_GATEWAY_URL : "";
export const MNEMON_API_URL = validateBaseUrl(process.env.MNEMON_API_URL, _customGatewayOverride || CANONICAL_MNEMON_URL, "127.0.0.1:9090");
export const MNEMON_DIRECT_URL = validateBaseUrl(process.env.MNEMON_DIRECT_URL || process.env.MNEMON_URL, _customGatewayOverride || CANONICAL_MNEMON_URL);
export async function callMnemonApi(endpoint, options = {}) {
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
            routedEndpoint = `/v1/db${endpoint}`;
        }
    }
    catch { }
    const url = `${base}${routedEndpoint}`;
    const headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        ...sanitizeOutboundHeaders(options.headers),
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
            const res = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(65000), headers });
            if (res.status === 503 && canRetry && attempt === 0) {
                const retryHdr = res.headers.get("retry-after") || res.headers.get("Retry-After");
                if (retryHdr) {
                    await res.body?.cancel().catch(() => { });
                    await new Promise((r) => setTimeout(r, parseRetryAfterMs(retryHdr, 5000)));
                    continue;
                }
            }
            return await parseApiResponse(res, "Mnemon", {
                requestId,
                durationMs: Date.now() - reqStarted,
            });
        }
        catch (err) {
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
export async function callEschatonApi(endpoint, options = {}) {
    const url = `${ESCHATON_API_URL}${endpoint}`;
    const headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        ...sanitizeOutboundHeaders(options.headers),
    };
    const apiKey = await getEschatonApiKey();
    headers["Authorization"] = `Bearer ${apiKey}`;
    headers["X-API-Key"] = apiKey;
    const methodUpper = (options.method || "GET").toUpperCase();
    const eschatonPath = endpoint.split("?")[0];
    if (methodUpper === "POST" &&
        (eschatonPath === "/v1/execute" || eschatonPath === "/v1/execute/fast-batch" || eschatonPath === "/v1/submissions" || eschatonPath === "/v1/batch") &&
        !hasIdempotencyHeader(headers)) {
        headers["Idempotency-Key"] = crypto.randomUUID();
    }
    const requestId = ensureOutboundRequestId(headers);
    recordToolTrace(requestId, []);
    const reqStarted = Date.now();
    try {
        const res = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(65000), headers });
        return await parseApiResponse(res, "Eschaton", {
            requestId,
            durationMs: Date.now() - reqStarted,
        });
    }
    catch (err) {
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
let authenticatedTenantId;
// Underlying whoami fetch (not a race): attached once in main() so a slow
// upstream (>5s) still resolves identity whenever it finishes, instead of
// orphaning the fetch and fail-closing tenant-scoped tools all session.
let tenantIdentityPromise = null;
let tenantIdentityFailedAt = 0;
const TENANT_IDENTITY_RETRY_COOLDOWN_MS = 30_000;
export function startTenantIdentityResolution() {
    const p = callGatewayApi("/api/v1/auth/whoami")
        .then((identity) => {
        if (identity?.tenant_id) {
            authenticatedTenantId = String(identity.tenant_id);
            tenantIdentityFailedAt = 0;
        }
        else {
            tenantIdentityFailedAt = Date.now();
            tenantIdentityPromise = null;
        }
    })
        .catch((err) => {
        tenantIdentityFailedAt = Date.now();
        tenantIdentityPromise = null;
        console.error(`[Thanaton MCP] Tenant identity resolution failed: ${err.message}`);
    });
    tenantIdentityPromise = p;
    return p;
}
export async function ensureTenantIdentity() {
    if (authenticatedTenantId)
        return;
    if (!tenantIdentityPromise) {
        if (tenantIdentityFailedAt && Date.now() - tenantIdentityFailedAt < TENANT_IDENTITY_RETRY_COOLDOWN_MS) {
            return;
        }
        startTenantIdentityResolution();
    }
    if (!tenantIdentityPromise)
        return;
    let timer;
    try {
        await Promise.race([
            tenantIdentityPromise,
            new Promise((resolve) => {
                timer = setTimeout(resolve, 3000);
                if (typeof timer.unref === "function") {
                    timer.unref();
                }
            }),
        ]);
    }
    finally {
        if (timer !== undefined)
            clearTimeout(timer);
    }
}
// Initialize MCP Server
export function getAdminSecret() {
    return (process.env.NEPHIS_ADMIN_SECRET ||
        process.env.THANATON_ADMIN_SECRET ||
        process.env.X_ADMIN_SECRET ||
        "").trim();
}
export async function probeGatewayRaw(endpoint, options = {}) {
    const url = `${NEPHIS_GATEWAY_URL}${endpoint}`;
    const method = (options.method || "GET").toUpperCase();
    const headers = {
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
        let data = null;
        if (!readRes.truncated) {
            try {
                data = raw_body ? JSON.parse(raw_body) : null;
            }
            catch {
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
    }
    catch (err) {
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
export function enrichToolResultWithTrace(result, ctx) {
    if (!result || !Array.isArray(result.content) || result.content.length === 0) {
        return result;
    }
    const durationMs = Date.now() - ctx.startedAt;
    const requestId = ctx.lastRequestId || ctx.toolRequestId;
    const scrubbedContent = result.content.map((item) => item && item.type === "text" && typeof item.text === "string"
        ? { ...item, text: scrubSecretsInString(item.text) }
        : item);
    // If the tool already returned MCP dual output (summary in content + typed JSON in structuredContent),
    // enrich structuredContent with trace metadata and scrub any secrets.
    if (result.structuredContent && typeof result.structuredContent === "object" && !Array.isArray(result.structuredContent)) {
        const structured = scrubSecretsDeep({ ...result.structuredContent });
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
            }
            catch { }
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
            }
            catch { }
        }
    }
    return {
        ...result,
        content: scrubbedContent,
    };
}
export async function dispatchCourseLabRequest(req) {
    const fetchOpts = {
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
export function getAuthenticatedTenantId() {
    return authenticatedTenantId;
}
export function createToolDispatchContext() {
    return {
        NEPHIS_GATEWAY_URL,
        MCP_SERVER_VERSION,
        callGatewayApi,
        callThanatonApi,
        callMnemonApi,
        callEschatonApi,
        probeGatewayRaw,
        dispatchCourseLabRequest,
        getOrResolveApiKey,
        getAdminSecret,
        localSandboxes,
        trackLocalSandbox,
        isHttpApiError,
        normalizeIsolationMode,
        validateExecutionMode,
        McpApiError,
    };
}
