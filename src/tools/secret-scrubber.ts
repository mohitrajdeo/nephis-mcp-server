/**
 * Secret hygiene, payload bounding, and MCP dual-output formatting
 * (human/LLM summary in `content` + typed JSON in `structuredContent`).
 *
 * Pure TypeScript module (zero external dependencies) so both index.ts and
 * offline Node unit tests can import and verify scrubbing and bounding.
 */

const SENSITIVE_KEY_RE =
  /(?:^|_|-)(?:password|passwd|pwd|api_?key|secret|admin_?secret|admin_?key|peer_?stream_?secret|peer_?secret|rpc_?secret|rpc_?token|claim_?token|webhook_?secret|signing_?secret|internal_?secret|service_?role_?key|supabase_?key|thanaton_?token|master_?key|encryption_?key|access_?token|refresh_?token|auth_?token|bearer_?token|private_?key|jwt|session_?token|client_?secret)$/i;

const CONNECTION_KEY_RE =
  /(?:^|_|-)(?:dsn|connection_?string|peer_?connection_?string|database_?url|db_?url|redis_?url|mongo_?url|postgres_?url|mysql_?url|endpoint|uri)$/i;

// Redact credentials embedded in DB / HTTP URLs: scheme://user:password@host and scheme://:password@host (e.g. Redis)
const URL_CREDENTIAL_RE =
  /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|https?|amqp|nats):\/\/[^\/\s:@?#]*:)([^@\s\/?#]+)(@)/gi;

// Redact libpq / key-value DSN password parameters: password=secret
const KV_DSN_PASSWORD_RE =
  /\b(password\s*=\s*)([^\s;,'"\}\]]+)/gi;

// Redact sensitive query-string parameters in URLs: ?api_key=...&token=...&secret=...
const URL_QUERY_SECRET_RE =
  /([?&](?:api_?key|token|access_token|secret|password|passwd|auth|key)=)([^&\s'"}\]]+)/gi;

// Redact Bearer / Basic authorization headers
const AUTH_HEADER_RE =
  /\b(Authorization\s*[:=]\s*(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{6,})/gi;
const BEARER_TOKEN_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{12,})/g;

// Redact known API key prefixes (NEPHIS / Eschaton / Thanaton / Mnemon / GitHub / Supabase / generic sk-)
const API_KEY_PREFIX_RE =
  /\b((?:mrd|nephis|nph|eschaton|thanaton|mnemon)_(?:live|test|sk|pk|admin|adm)_[A-Za-z0-9_-]{6,}|(?:whsec|emb)_[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sbp_[A-Za-z0-9]{20,})\b/g;

// Redact X-API-Key / X-Admin-Secret / X-Peer-Stream-Secret / X-RPC-Token inline header values
const INLINE_SECRET_HEADER_RE =
  /\b((?:X-API-Key|X-Admin-Secret|X-Admin-Key|X-Internal-Gateway-Secret|X-Internal-Secret|X-Peer-Stream-Secret|X-RPC-Token|X-Thanaton-Token|X-Claim-Token|X-Nephis-Admin-Claim-V2|X-Nephis-Admin-Claim)\s*[:=]\s*)([^\s,;'"}\]]{6,})/gi;

// Redact inline environment variable secret assignments
const ENV_SECRET_ASSIGN_RE =
  /\b((?:MNEMON_PEER_STREAM_SECRET|PEER_STREAM_SECRET|NEPHIS_ADMIN_SECRET|THANATON_ADMIN_SECRET|ESCHATON_RPC_SECRET|NEPHIS_API_KEY|ESCHATON_API_KEY|SUPABASE_SERVICE_ROLE_KEY|POSTGRES_PASSWORD|DB_PASSWORD|REDIS_PASSWORD)\s*=\s*)([^\s,;'"}\]]{4,})/g;

// Redact JWTs (three base64url segments starting with eyJ)
const JWT_RE =
  /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;

// Redact JSON-encoded secret fields inside raw strings/logs
const JSON_SECRET_FIELD_RE =
  /("(?:password|passwd|api_key|apikey|secret|admin_secret|admin_key|peer_stream_secret|rpc_token|rpc_secret|webhook_secret|claim_token|service_role_key|internal_secret|access_token|refresh_token|jwt|private_key)"\s*:\s*")([^"\\]{4,})(")/gi;

export const DEFAULT_MAX_STRING_CHARS = 8192;
export const DEFAULT_MAX_ARRAY_ITEMS = 100;
export const DEFAULT_MAX_OBJECT_KEYS = 200;
export const DEFAULT_MAX_STRUCTURED_BYTES = 64 * 1024; // 64 KiB

export interface BoundOptions {
  maxStringChars?: number;
  maxArrayItems?: number;
  maxObjectKeys?: number;
  maxDepth?: number;
}

export interface BoundResult<T> {
  bounded: T;
  truncated: boolean;
}

export interface DualToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export function scrubSecretsInString(input: string): string {
  if (!input || typeof input !== "string") return input;
  return input
    .replace(URL_CREDENTIAL_RE, "$1****$3")
    .replace(KV_DSN_PASSWORD_RE, "$1****")
    .replace(URL_QUERY_SECRET_RE, "$1[REDACTED]")
    .replace(AUTH_HEADER_RE, "$1[REDACTED]")
    .replace(BEARER_TOKEN_RE, "$1[REDACTED]")
    .replace(INLINE_SECRET_HEADER_RE, "$1[REDACTED]")
    .replace(ENV_SECRET_ASSIGN_RE, "$1[REDACTED]")
    .replace(JWT_RE, "[REDACTED_JWT]")
    .replace(API_KEY_PREFIX_RE, "[REDACTED_API_KEY]")
    .replace(JSON_SECRET_FIELD_RE, "$1[REDACTED]$3");
}

export function scrubSecretsDeep<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return scrubSecretsInString(value) as unknown as T;
  }
  if (typeof value !== "object") {
    return value;
  }
  if (seen.has(value as object)) {
    return "[Circular]" as unknown as T;
  }
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.map((item) => scrubSecretsDeep(item, seen)) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      if (typeof val === "string" && val.length > 0) {
        out[key] = "[REDACTED]";
      } else if (val === null || val === undefined || val === "") {
        out[key] = val;
      } else {
        out[key] = "[REDACTED]";
      }
      continue;
    }
    if (CONNECTION_KEY_RE.test(key) && typeof val === "string") {
      out[key] = scrubSecretsInString(val);
      continue;
    }
    out[key] = scrubSecretsDeep(val, seen);
  }
  return out as T;
}

export function boundPayloadForMcp<T>(
  value: T,
  options: BoundOptions = {}
): BoundResult<T> {
  const maxStringChars = options.maxStringChars ?? DEFAULT_MAX_STRING_CHARS;
  const maxArrayItems = options.maxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS;
  const maxObjectKeys = options.maxObjectKeys ?? DEFAULT_MAX_OBJECT_KEYS;
  const maxDepth = options.maxDepth ?? 12;

  let truncated = false;
  const seen = new WeakSet<object>();

  function walk(node: unknown, depth: number): unknown {
    if (node === null || node === undefined) return node;
    if (typeof node === "string") {
      if (node.length > maxStringChars) {
        truncated = true;
        const omitted = node.length - maxStringChars;
        return `${node.slice(0, maxStringChars)}... [truncated ${omitted} chars]`;
      }
      return node;
    }
    if (typeof node !== "object") return node;
    if (seen.has(node as object)) return "[Circular]";
    if (depth >= maxDepth) {
      truncated = true;
      return "[Truncated: max depth reached]";
    }
    seen.add(node as object);

    if (Array.isArray(node)) {
      if (node.length > maxArrayItems) {
        truncated = true;
        const sliced = node.slice(0, maxArrayItems).map((item) => walk(item, depth + 1));
        sliced.push(`[truncated ${node.length - maxArrayItems} additional items]`);
        return sliced;
      }
      return node.map((item) => walk(item, depth + 1));
    }

    const entries = Object.entries(node as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    const limit = Math.min(entries.length, maxObjectKeys);
    for (let i = 0; i < limit; i++) {
      const [k, v] = entries[i];
      out[k] = walk(v, depth + 1);
    }
    if (entries.length > maxObjectKeys) {
      truncated = true;
      out._truncated_keys = entries.length - maxObjectKeys;
    }
    return out;
  }

  const bounded = walk(value, 0) as T;
  return { bounded, truncated };
}

export function buildDualToolOutput(
  summaryText: string,
  structured: Record<string, unknown>,
  opts: { isError?: boolean; boundOptions?: BoundOptions } = {}
): DualToolResult {
  const scrubbedSummary = scrubSecretsInString(summaryText);
  const scrubbedStructured = scrubSecretsDeep(structured);
  const { bounded, truncated } = boundPayloadForMcp(
    scrubbedStructured,
    opts.boundOptions
  );
  const finalStructured: Record<string, unknown> = truncated
    ? { ...bounded, _output_truncated: true }
    : bounded;

  const result: DualToolResult = {
    content: [{ type: "text", text: scrubbedSummary }],
    structuredContent: finalStructured,
  };
  if (opts.isError) {
    result.isError = true;
  }
  return result;
}
