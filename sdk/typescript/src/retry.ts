/**
 * Shared HTTP retry policy for TypeScript SDK clients:
 * exponential backoff + jitter + Retry-After honoring for 429/502/503/504,
 * retrying POST/PATCH only when an Idempotency-Key header is present.
 */

export interface RetryOptions {
  /** Maximum retry attempts after the initial request (default: 2). */
  maxRetries?: number;
  /** Base backoff delay in ms for attempt 0 (default: 250). */
  baseDelayMs?: number;
  /** Maximum backoff delay in ms (default: 5000). */
  maxDelayMs?: number;
  /** Maximum Retry-After header wait in ms before failing fast (default: 5000). */
  maxRetryAfterMs?: number;
  /** Bounded jitter ratio in [0, 1] applied to exponential backoff (default: 0.2). */
  jitter?: number;
  /** Whether to honor HTTP Retry-After headers (default: true). */
  honorRetryAfter?: boolean;
  /** Optional custom sleep function (useful for deterministic unit tests). */
  sleepFn?: (ms: number) => Promise<void>;
}

export interface ResolvedRetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  maxRetryAfterMs: number;
  jitter: number;
  honorRetryAfter: boolean;
  sleepFn: (ms: number) => Promise<void>;
}

export const RETRYABLE_STATUS_CODES = new Set<number>([429, 502, 503, 504]);
const SAFE_RETRY_METHODS = new Set<string>(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]);
const IDEMPOTENT_IF_KEYED_METHODS = new Set<string>(["POST", "PATCH"]);

export function resolveRetryConfig(options?: RetryOptions): ResolvedRetryConfig {
  return {
    maxRetries: options?.maxRetries !== undefined ? Math.max(0, options.maxRetries) : 2,
    baseDelayMs: options?.baseDelayMs !== undefined ? Math.max(0, options.baseDelayMs) : 250,
    maxDelayMs: options?.maxDelayMs !== undefined ? Math.max(0, options.maxDelayMs) : 5000,
    maxRetryAfterMs: options?.maxRetryAfterMs !== undefined ? Math.max(0, options.maxRetryAfterMs) : 5000,
    jitter: options?.jitter !== undefined ? Math.max(0, options.jitter) : 0.2,
    honorRetryAfter: options?.honorRetryAfter !== undefined ? options.honorRetryAfter : true,
    sleepFn: options?.sleepFn || ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
}

export function hasIdempotencyKey(headers?: Record<string, string>): boolean {
  if (!headers) {
    return false;
  }
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === "idempotency-key" || lower === "x-idempotency-key") {
      return String(value || "").trim().length > 0;
    }
  }
  return false;
}

export function isMethodRetryable(method: string, headers?: Record<string, string>): boolean {
  const upper = String(method || "").toUpperCase();
  if (SAFE_RETRY_METHODS.has(upper)) {
    return true;
  }
  if (IDEMPOTENT_IF_KEYED_METHODS.has(upper)) {
    return hasIdempotencyKey(headers);
  }
  return false;
}

/**
 * Parse Retry-After header (delta-seconds or HTTP-date) into milliseconds >= 0.
 */
export function parseRetryAfterMs(headerValue: string | number | null | undefined): number | null {
  if (headerValue === null || headerValue === undefined) {
    return null;
  }
  if (typeof headerValue === "number") {
    return Number.isFinite(headerValue) ? Math.max(0, headerValue * 1000) : null;
  }
  const text = String(headerValue).trim();
  if (!text) {
    return null;
  }
  const asNum = Number(text);
  if (Number.isFinite(asNum)) {
    return Math.max(0, asNum * 1000);
  }
  const parsedDate = Date.parse(text);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return null;
}

/**
 * Compute retry delay in milliseconds, or null if Retry-After exceeds maxRetryAfterMs.
 */
export function computeRetryDelayMs(
  attempt: number,
  retryAfterValue: string | number | null | undefined,
  config: ResolvedRetryConfig
): number | null {
  const parsedMs = parseRetryAfterMs(retryAfterValue);
  if (parsedMs !== null && config.honorRetryAfter) {
    if (parsedMs > config.maxRetryAfterMs) {
      return null;
    }
    return parsedMs;
  }
  const base = Math.min(config.baseDelayMs * Math.pow(2, Math.max(0, attempt)), config.maxDelayMs);
  if (config.jitter > 0 && base > 0) {
    const jitterOffset = Math.random() * base * config.jitter;
    return Math.min(base + jitterOffset, config.maxDelayMs);
  }
  return base;
}

export function shouldRetryHttpStatus(
  statusCode: number,
  method: string,
  headers: Record<string, string> | undefined,
  attempt: number,
  config: ResolvedRetryConfig,
  retryAfterValue?: string | number | null
): number | null {
  if (attempt >= config.maxRetries) {
    return null;
  }
  if (!RETRYABLE_STATUS_CODES.has(statusCode)) {
    return null;
  }
  if (!isMethodRetryable(method, headers)) {
    return null;
  }
  return computeRetryDelayMs(attempt, retryAfterValue, config);
}
