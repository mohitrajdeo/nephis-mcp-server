/**
 * Pure input-validation, header-sanitization, SSRF protection, idempotency,
 * and bounded response-reading guards for nephis-mcp-server.
 */
const STRIPPED_INTERNAL_HEADERS = new Set([
    "x-tenant-id",
    "x-user-tier",
    "x-internal-gateway",
    "x-internal-gateway-secret",
    "x-internal-secret",
    "x-nephis-admin-claim",
    "x-nephis-admin-claim-v2",
    "x-metered-by",
    "x-peer-stream-secret",
    "x-thanaton-overspill-hop",
    "x-thanaton-overspill-source",
    "x-thanaton-overspill-target",
    "x-thanaton-overspill-reason",
    "x-mnemon-overspill-hop",
    "x-mnemon-overspill-peer",
]);
const FORBIDDEN_ENCODED_PATH_RE = /%(?:2e|2f|5c|00|0a|0d)/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const COMMAND_FORBIDDEN_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const MONGO_ALLOWED_ACTIONS = new Set([
    "find",
    "findOne",
    "insertOne",
    "insertMany",
    "aggregate",
    "count",
]);
export const MAX_API_RESPONSE_BYTES = 4 * 1024 * 1024; // 4 MiB
export const MAX_PROBE_RESPONSE_BYTES = 1024 * 1024; // 1 MiB
export const MAX_ERROR_BODY_BYTES = 16 * 1024; // 16 KiB
function isBlockedIpv4Octets(a, b, c, d) {
    if (!Number.isInteger(a) || !Number.isInteger(b) ||
        !Number.isInteger(c) || !Number.isInteger(d) ||
        a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
        return true;
    }
    // 0.0.0.0/8 (unspecified / current network)
    if (a === 0)
        return true;
    // 10.0.0.0/8 (RFC1918 private)
    if (a === 10)
        return true;
    // 100.64.0.0/10 (CGNAT / Tailscale / shared address space)
    if (a === 100 && b >= 64 && b <= 127)
        return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127)
        return true;
    // 169.254.0.0/16 (link-local & cloud IMDS 169.254.169.254)
    if (a === 169 && b === 254)
        return true;
    // 172.16.0.0/12 (RFC1918 private)
    if (a === 172 && b >= 16 && b <= 31)
        return true;
    // 192.0.0.0/24 (IETF protocol assignments) & 192.0.2.0/24 (TEST-NET-1)
    if (a === 192 && b === 0 && (c === 0 || c === 2))
        return true;
    // 192.168.0.0/16 (RFC1918 private)
    if (a === 192 && b === 168)
        return true;
    // 198.18.0.0/15 (benchmarking)
    if (a === 198 && (b === 18 || b === 19))
        return true;
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
    if (a >= 224)
        return true;
    return false;
}
/**
 * Returns true if a hostname or IP literal resolves to loopback, link-local /
 * cloud metadata (IMDS), RFC1918 private networks, CGNAT, or internal DNS
 * suffixes that must never be targeted by outbound webhook/callback/drain URLs.
 */
export function isBlockedSsrfHost(rawHostname) {
    const host = rawHostname.trim().toLowerCase().replace(/\.+$/, "");
    if (!host)
        return true;
    // Strip IPv6 brackets if present
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    if (!bare)
        return true;
    // Well-known local & cloud metadata hostnames
    if (bare === "localhost" ||
        bare.endsWith(".localhost") ||
        bare.endsWith(".local") ||
        bare.endsWith(".internal") ||
        bare === "metadata.google.internal" ||
        bare === "metadata.goog" ||
        bare === "instance-data") {
        return true;
    }
    // IPv4 literal (Node's URL parser already normalizes decimal/octal/hex IPv4 to dotted-quad)
    const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
    if (ipv4Match) {
        return isBlockedIpv4Octets(Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3]), Number(ipv4Match[4]));
    }
    // Reject bare numeric hostnames (e.g. decimal IP bypasses if called directly outside URL())
    if (/^\d+$/.test(bare) || /^0x[0-9a-f]+$/i.test(bare)) {
        return true;
    }
    // IPv6 literals
    if (bare.includes(":")) {
        // Strip optional zone index (%eth0)
        const v6 = bare.split("%")[0];
        if (v6 === "::" || v6 === "::1" || v6 === "0:0:0:0:0:0:0:1" || v6 === "0:0:0:0:0:0:0:0") {
            return true;
        }
        // IPv4-mapped IPv6 in dotted form: ::ffff:169.254.169.254
        const mappedDot = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(v6);
        if (mappedDot) {
            return isBlockedIpv4Octets(Number(mappedDot[1]), Number(mappedDot[2]), Number(mappedDot[3]), Number(mappedDot[4]));
        }
        // IPv4-mapped IPv6 in normalized hex form (what Node's URL produces): ::ffff:a9fe:a9fe
        const mappedHex = /^::ffff:([0-9a-f]{1,4})\x3a([0-9a-f]{1,4})$/i.exec(v6);
        if (mappedHex) {
            const hi = parseInt(mappedHex[1], 16);
            const lo = parseInt(mappedHex[2], 16);
            return isBlockedIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
        }
        // Unique local (fc00::/7 -> fc.. / fd..), link-local (fe80::/10 -> fe8..feb), multicast (ff00::/8)
        const firstHextet = v6.split(":")[0];
        if (firstHextet) {
            const val = parseInt(firstHextet, 16);
            if (!Number.isNaN(val)) {
                if ((val & 0xfe00) === 0xfc00)
                    return true; // fc00::/7 ULA
                if ((val & 0xffc0) === 0xfe80)
                    return true; // fe80::/10 link-local
                if ((val & 0xff00) === 0xff00)
                    return true; // ff00::/8 multicast
            }
        }
    }
    return false;
}
export function validateBaseUrl(rawUrl, fallback, rejectSubstring) {
    const trimmed = (rawUrl || "").trim();
    if (!trimmed || (rejectSubstring && trimmed.includes(rejectSubstring))) {
        return fallback;
    }
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        throw new Error(`Invalid base URL '${trimmed}': expected an http:// or https:// URL.`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Invalid base URL '${trimmed}': unsupported scheme '${parsed.protocol}'.`);
    }
    if (parsed.username || parsed.password) {
        throw new Error(`Invalid base URL '${trimmed}': embedded credentials are not allowed.`);
    }
    return trimmed.replace(/\/+$/, "");
}
export function validateHttpUrl(raw, fieldName, allowPrivate = false) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be a valid http:// or https:// URL string.` };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { value: undefined };
    }
    if (CONTROL_CHAR_RE.test(trimmed)) {
        return { error: `Error: '${fieldName}' contains invalid control characters.` };
    }
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        return { error: `Error: '${fieldName}' is not a valid URL.` };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { error: `Error: '${fieldName}' must use http:// or https://.` };
    }
    if (parsed.username || parsed.password) {
        return { error: `Error: '${fieldName}' must not contain embedded credentials.` };
    }
    if (!allowPrivate && isBlockedSsrfHost(parsed.hostname)) {
        return {
            error: `Error: '${fieldName}' targets a blocked private, loopback, or metadata host ('${parsed.hostname}').`,
        };
    }
    return { value: trimmed };
}
export function validateOptionalCommand(raw, fieldName = "init_command", maxLen = 4096) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be a string.` };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { value: undefined };
    }
    if (trimmed.length > maxLen) {
        return { error: `Error: '${fieldName}' must be ${maxLen} characters or fewer.` };
    }
    if (COMMAND_FORBIDDEN_CONTROL_RE.test(trimmed)) {
        return { error: `Error: '${fieldName}' contains invalid control characters.` };
    }
    return { value: trimmed };
}
export function validateIdempotencyKey(raw) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: "Error: 'idempotency_key' must be a string." };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { value: undefined };
    }
    if (trimmed.length > 256) {
        return { error: "Error: 'idempotency_key' must be 256 characters or fewer." };
    }
    if (CONTROL_CHAR_RE.test(trimmed)) {
        return { error: "Error: 'idempotency_key' contains invalid control characters." };
    }
    return { value: trimmed };
}
export function sanitizeOutboundHeaders(rawHeaders) {
    const clean = {};
    if (!rawHeaders)
        return clean;
    for (const [k, v] of Object.entries(rawHeaders)) {
        if (STRIPPED_INTERNAL_HEADERS.has(k.toLowerCase())) {
            continue;
        }
        if (typeof v !== "string" || CONTROL_CHAR_RE.test(k) || CONTROL_CHAR_RE.test(v)) {
            continue;
        }
        clean[k] = v;
    }
    return clean;
}
export function getHeaderCaseInsensitive(headers, targetName) {
    const lower = targetName.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower && v) {
            return v;
        }
    }
    return undefined;
}
export function hasIdempotencyHeader(headers) {
    return Boolean(getHeaderCaseInsensitive(headers, "Idempotency-Key") ||
        getHeaderCaseInsensitive(headers, "X-Idempotency-Key"));
}
/**
 * Only retry gateway POST routes that enforce server-side ServeOrAcquire
 * idempotency in nephis-gateway. Non-idempotent POST routes (e.g. /v1/auth/keys,
 * /v1/auth/stream-ticket, /v1/telemetry/client-logs, /v1/admin/profile) must
 * not be auto-retried on timeout/network failure.
 */
export function isGatewayPostRetrySafe(endpoint) {
    const pathOnly = endpoint.split("?")[0];
    return (pathOnly === "/v1/cohorts/prewarm" ||
        pathOnly === "/v1/jobs/submit" ||
        pathOnly.startsWith("/v1/agent-env/"));
}
export async function readResponseTextBounded(res, maxBytes = MAX_API_RESPONSE_BYTES) {
    if (!res.body) {
        const text = await res.text();
        const byteLen = Buffer.byteLength(text, "utf-8");
        if (byteLen > maxBytes) {
            return {
                text: Buffer.from(text, "utf-8").subarray(0, maxBytes).toString("utf-8"),
                truncated: true,
                totalBytes: byteLen,
            };
        }
        return { text, truncated: false, totalBytes: byteLen };
    }
    const reader = res.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            if (!value || value.byteLength === 0)
                continue;
            if (totalBytes + value.byteLength > maxBytes) {
                const remaining = maxBytes - totalBytes;
                if (remaining > 0) {
                    chunks.push(value.subarray(0, remaining));
                    totalBytes += remaining;
                }
                truncated = true;
                await reader.cancel().catch(() => { });
                break;
            }
            chunks.push(value);
            totalBytes += value.byteLength;
        }
    }
    finally {
        reader.releaseLock();
    }
    const combined = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    return {
        text: combined.toString("utf-8"),
        truncated,
        totalBytes,
    };
}
export function buildMongoShellQuery(opts) {
    const collection = String(opts.collection || "").trim();
    if (!collection ||
        collection.length > 128 ||
        collection.startsWith("$") ||
        CONTROL_CHAR_RE.test(collection)) {
        return {
            error: "Error: 'collection' must be a non-empty collection name (<=128 chars, no control characters or '$' prefix).",
        };
    }
    const action = String(opts.action || "find").trim();
    if (!MONGO_ALLOWED_ACTIONS.has(action)) {
        return {
            error: `Error: invalid MongoDB action '${action}'. Allowed: find, findOne, insertOne, insertMany, aggregate, count.`,
        };
    }
    const colRef = `db.getCollection(${JSON.stringify(collection)})`;
    if (action === "insertOne") {
        return { query: `${colRef}.insertOne(${JSON.stringify(opts.document ?? {})})` };
    }
    if (action === "insertMany") {
        if (!Array.isArray(opts.documents)) {
            return { error: "Error: 'documents' must be an array for insertMany." };
        }
        return { query: `${colRef}.insertMany(${JSON.stringify(opts.documents)})` };
    }
    if (action === "find") {
        const args = opts.projection !== undefined
            ? `${JSON.stringify(opts.filter ?? {})}, ${JSON.stringify(opts.projection)}`
            : JSON.stringify(opts.filter ?? {});
        return { query: `${colRef}.find(${args}).toArray()` };
    }
    if (action === "findOne") {
        const args = opts.projection !== undefined
            ? `${JSON.stringify(opts.filter ?? {})}, ${JSON.stringify(opts.projection)}`
            : JSON.stringify(opts.filter ?? {});
        return { query: `${colRef}.findOne(${args})` };
    }
    if (action === "aggregate") {
        if (!Array.isArray(opts.pipeline)) {
            return { error: "Error: 'pipeline' must be an array for aggregate." };
        }
        return { query: `${colRef}.aggregate(${JSON.stringify(opts.pipeline)}).toArray()` };
    }
    return { query: `${colRef}.countDocuments(${JSON.stringify(opts.filter ?? {})})` };
}
export function validateRlsExpression(rawExpr) {
    const expr = rawExpr.trim();
    if (!expr) {
        return { error: "Error: RLS 'expression' cannot be empty." };
    }
    if (expr.length > 1024) {
        return { error: "Error: RLS 'expression' must be 1024 characters or fewer." };
    }
    if (CONTROL_CHAR_RE.test(expr)) {
        return { error: "Error: RLS 'expression' contains invalid control characters." };
    }
    if (expr.includes(";") || expr.includes("--") || expr.includes("/*") || expr.includes("*/") || expr.includes("$$")) {
        return { error: "Error: RLS 'expression' must be a single SQL boolean predicate without ';', comments, or dollar-quoting." };
    }
    let depth = 0;
    let inSingleQuote = false;
    for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if (inSingleQuote) {
            if (ch === "'") {
                if (expr[i + 1] === "'") {
                    i++; // escaped single quote
                }
                else {
                    inSingleQuote = false;
                }
            }
            continue;
        }
        if (ch === "'") {
            inSingleQuote = true;
        }
        else if (ch === "(") {
            depth++;
        }
        else if (ch === ")") {
            depth--;
            if (depth < 0) {
                return { error: "Error: RLS 'expression' has unbalanced parentheses." };
            }
        }
    }
    if (inSingleQuote) {
        return { error: "Error: RLS 'expression' has an unterminated string literal." };
    }
    if (depth !== 0) {
        return { error: "Error: RLS 'expression' has unbalanced parentheses." };
    }
    return { value: expr };
}
export function buildRlsPolicySql(table, policyName, action, expr) {
    const upper = action.toUpperCase();
    let clause;
    if (upper === "SELECT" || upper === "DELETE") {
        clause = `USING (${expr})`;
    }
    else if (upper === "INSERT") {
        clause = `WITH CHECK (${expr})`;
    }
    else {
        clause = `USING (${expr}) WITH CHECK (${expr})`;
    }
    return `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY; DROP POLICY IF EXISTS "${policyName}" ON "${table}"; CREATE POLICY "${policyName}" ON "${table}" FOR ${upper} ${clause};`;
}
export function validateQdrantPath(rawPath) {
    if (rawPath === undefined || rawPath === null || rawPath === "") {
        return { value: undefined };
    }
    if (typeof rawPath !== "string") {
        return { error: "Error: 'path' must be a string starting with '/'." };
    }
    const trimmed = rawPath.trim();
    if (!trimmed) {
        return { value: undefined };
    }
    if (!trimmed.startsWith("/") ||
        trimmed.includes("..") ||
        trimmed.includes("//") ||
        trimmed.includes("\\") ||
        CONTROL_CHAR_RE.test(trimmed) ||
        /\s/.test(trimmed) ||
        FORBIDDEN_ENCODED_PATH_RE.test(trimmed)) {
        return {
            error: `Error: invalid Qdrant path '${trimmed}'. Path must start with '/' and must not contain '..', '//', backslashes, whitespace, or control characters.`,
        };
    }
    return { value: trimmed };
}
const SAFE_IDENTIFIER_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export function validateRequestId(raw, fieldName = "request_id") {
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be a non-empty string.` };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { error: `Error: '${fieldName}' is required and cannot be empty.` };
    }
    if (trimmed.length > 128 ||
        trimmed.includes("..") ||
        CONTROL_CHAR_RE.test(trimmed) ||
        !SAFE_IDENTIFIER_RE.test(trimmed)) {
        return {
            error: `Error: invalid '${fieldName}' '${trimmed}'. Must match /^[A-Za-z0-9._:-]{1,128}$/ with no '..' or control characters.`,
        };
    }
    return { value: trimmed };
}
export function validateProjectIdentifier(raw, fieldName = "project_id") {
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be a non-empty string.` };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { error: `Error: '${fieldName}' is required and cannot be empty.` };
    }
    if (trimmed.length > 128 ||
        trimmed.includes("..") ||
        CONTROL_CHAR_RE.test(trimmed) ||
        !SAFE_IDENTIFIER_RE.test(trimmed)) {
        return {
            error: `Error: invalid '${fieldName}' '${trimmed}'. Must match /^[A-Za-z0-9._:-]{1,128}$/ with no '..' or control characters.`,
        };
    }
    return { value: trimmed };
}
export function validateBoundedInteger(raw, fieldName, min, max) {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    const num = typeof raw === "number" ? raw : Number(String(raw).trim());
    if (!Number.isInteger(num) || num < min || num > max) {
        return {
            error: `Error: '${fieldName}' must be an integer between ${min} and ${max}.`,
        };
    }
    return { value: num };
}
function parseWarningHeaderValue(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return [];
    if (trimmed.startsWith("[")) {
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed.map((item) => String(item ?? "").trim()).filter(Boolean);
            }
        }
        catch { }
    }
    return trimmed
        .split(/[;,]/)
        .map((part) => part.trim())
        .filter(Boolean);
}
export function extractResponseWarnings(headers, body) {
    const warnings = [];
    const seen = new Set();
    function add(w) {
        const clean = w.trim();
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            warnings.push(clean);
        }
    }
    ;
    function getHeader(name) {
        if (!headers || typeof headers !== "object")
            return undefined;
        const h = headers;
        if (typeof h.get === "function") {
            return h.get(name) ?? h.get(name.toLowerCase()) ?? undefined;
        }
        const lower = name.toLowerCase();
        for (const [k, v] of Object.entries(h)) {
            if (k.toLowerCase() === lower && typeof v === "string" && v)
                return v;
        }
        return undefined;
    }
    ;
    const nephisWarnings = getHeader("X-Nephis-Warnings");
    if (nephisWarnings) {
        for (const w of parseWarningHeaderValue(nephisWarnings))
            add(w);
    }
    const xWarnings = getHeader("X-Warnings");
    if (xWarnings) {
        for (const w of parseWarningHeaderValue(xWarnings))
            add(w);
    }
    const httpWarning = getHeader("Warning");
    if (httpWarning) {
        add(httpWarning);
    }
    if (getHeader("X-Journal-Pending") === "1") {
        add("Event journal write pending; command provenance is spooled and not yet persisted.");
    }
    if (body && typeof body === "object" && !Array.isArray(body)) {
        const obj = body;
        for (const key of ["warnings", "_warnings"]) {
            const val = obj[key];
            if (Array.isArray(val)) {
                for (const item of val) {
                    if (typeof item === "string") {
                        add(item);
                    }
                    else if (item && typeof item === "object" && "message" in item) {
                        add(String(item.message ?? ""));
                    }
                    else if (item !== null && item !== undefined) {
                        add(String(item));
                    }
                }
            }
        }
    }
    return warnings;
}
const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i;
export function validateRfc3339Timestamp(raw, fieldName = "expires_at") {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be an RFC3339 UTC timestamp string (e.g. 2026-12-21T12:00:00Z).` };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { value: undefined };
    }
    if (CONTROL_CHAR_RE.test(trimmed) || !RFC3339_RE.test(trimmed)) {
        return { error: `Error: invalid '${fieldName}' '${trimmed}': must be an RFC3339 timestamp (e.g. 2026-12-21T12:00:00Z).` };
    }
    const ms = Date.parse(trimmed);
    if (Number.isNaN(ms)) {
        return { error: `Error: invalid '${fieldName}' '${trimmed}': unparseable RFC3339 timestamp.` };
    }
    return { value: new Date(ms).toISOString().replace(/\.000Z$/, "Z") };
}
export function validateExecutionModeStrict(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === "") {
        return { value: "sandbox" };
    }
    const normalized = String(raw).trim().toLowerCase();
    if (normalized === "sandbox") {
        return { value: "sandbox" };
    }
    if (normalized === "vm" || normalized === "microvm" || normalized === "firecracker") {
        return {
            error: `Error: execution_mode '${String(raw)}' is unsupported and rejected client-side (400). Only execution_mode: 'sandbox' is supported.`,
        };
    }
    return {
        error: `Error: invalid 'execution_mode' '${String(raw)}'. Only 'sandbox' is supported.`,
    };
}
export function validateStorageKey(raw, fieldName = "starter_archive_storage_key") {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be a string.` };
    }
    const trimmed = raw.trim();
    if (!trimmed)
        return { value: undefined };
    if (trimmed.length > 512 ||
        trimmed.startsWith("/") ||
        trimmed.includes("..") ||
        trimmed.includes("\\") ||
        CONTROL_CHAR_RE.test(trimmed)) {
        return {
            error: `Error: '${fieldName}' must be a clean object storage key (<=512 chars, no leading '/', '..', backslashes, or control characters).`,
        };
    }
    return { value: trimmed };
}
export function validateHttpPath(raw, fieldName = "http_path") {
    if (raw === undefined || raw === null || raw === "") {
        return { value: undefined };
    }
    if (typeof raw !== "string") {
        return { error: `Error: '${fieldName}' must be a relative HTTP path string starting with '/'.` };
    }
    const trimmed = raw.trim();
    if (!trimmed)
        return { value: undefined };
    if (trimmed.length > 512 ||
        !trimmed.startsWith("/") ||
        trimmed.startsWith("//") ||
        CONTROL_CHAR_RE.test(trimmed)) {
        return {
            error: `Error: '${fieldName}' must start with a single '/' (<=512 chars, no control characters).`,
        };
    }
    return { value: trimmed };
}
export function parseRetryAfterMs(retryAfterHeader, maxMs = 5000, minMs = 200) {
    if (!retryAfterHeader)
        return Math.min(1000, maxMs);
    const trimmed = String(retryAfterHeader).trim();
    if (!trimmed)
        return Math.min(1000, maxMs);
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
        return Math.min(Math.max(Math.round(secs * 1000), minMs), maxMs);
    }
    const dateMs = Date.parse(trimmed);
    if (!Number.isNaN(dateMs)) {
        const delta = dateMs - Date.now();
        return Math.min(Math.max(delta, minMs), maxMs);
    }
    return Math.min(1000, maxMs);
}
