import { redactSecrets } from "./obs.js";

export function remediationForStatus(statusCode?: number): string {
  if (statusCode === undefined || statusCode === 0) {
    return "Check network connectivity and NEPHIS_BASE_URL / service URL configuration.";
  }
  if (statusCode === 400) {
    return "Validation error. Verify request fields (execution_mode='sandbox', isolation_mode='logical'|'process', grants=['fork_read'|'fork_grade']) and retry.";
  }
  if (statusCode === 401) {
    return "Invalid or missing API key. Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify via client.getAccount() or nephisctl whoami.";
  }
  if (statusCode === 402) {
    return "Credits exhausted (402 payment_required). Inspect balance via client.getAccountUsage() or nephisctl balance and top up credits.";
  }
  if (statusCode === 403) {
    return "Forbidden (403). Verify tenant permissions, grant scope (grading requires 'fork_grade', not 'fork_read'), or tier limits (ISOLATION_MODE_FORBIDDEN: isolation_mode='process' on free tier returns HTTP 403; use 'logical' or upgrade).";
  }
  if (statusCode === 404) {
    return "Resource or endpoint not found. Verify project, lab, branch, or sandbox IDs and endpoint path.";
  }
  if (statusCode === 409) {
    return "Resource conflict (e.g., branch or project slug already exists). Choose a different name or delete/reuse the existing resource.";
  }
  if (statusCode === 410) {
    return "Gone (410 PITR_DROPPED, 0 CR charged): PITR / point-in-time recovery is dropped from the offering. Use explicit Mnemon CoW branches or snapshots instead.";
  }
  if (statusCode === 429) {
    return "Rate limit or max_concurrent_branches limit exceeded. Respect Retry-After before retrying.";
  }
  if (statusCode === 501) {
    return "Not implemented / FEATURE_DISABLED (501, 0 CR charged): this engine or capability is disabled on this deployment. Do not retry; switch to an enabled engine/mode such as Postgres or 'sandbox'.";
  }
  if (statusCode === 503) {
    return "Service unavailable (503): upstream degraded, transient database recovery, capacity saturated, or telemetry_unavailable. Honor Retry-After or inspect client.readyz() / client.reliability().";
  }
  if (statusCode === 504) {
    return "Gateway timeout (504 GATEWAY_TIMEOUT): upstream query or execution timed out. Optimize query/workload or retry with an explicit Idempotency-Key.";
  }
  if (statusCode === 507) {
    return "Insufficient storage (507 INSUFFICIENT_STORAGE): database storage quota or disk capacity reached. Free space, prune branches, or upgrade storage tier.";
  }
  if (statusCode >= 500) {
    return "Upstream server error. Capture requestId and inspect client.reliability() / client.health().";
  }
  return "Verify request parameters and try again.";
}

export interface ApiErrorMeta {
  requestId?: string;
  errorCode?: string;
  hint?: string;
  retryAfter?: number;
  remediation?: string;
  service?: string;
  warnings?: string[];
}

export class ThanatonError extends Error {
  public statusCode?: number;
  public requestId: string;
  public errorCode?: string;
  public retryAfter?: number;
  public service: string;
  public remediation: string;
  public warnings: string[];

  constructor(message: string, meta: ApiErrorMeta & { statusCode?: number } = {}) {
    super(redactSecrets(message));
    this.name = "ThanatonError";
    this.statusCode = meta.statusCode;
    this.requestId = meta.requestId || "";
    this.errorCode = meta.errorCode;
    this.retryAfter = meta.retryAfter;
    this.service = meta.service || "thanaton";
    this.remediation = redactSecrets(meta.remediation || remediationForStatus(meta.statusCode));
    this.warnings = meta.warnings ? meta.warnings.map((w) => redactSecrets(w)) : [];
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

export class ThanatonAPIError extends ThanatonError {
  public retryAfter?: number;
  public rawBody: string;

  constructor(
    public statusCode: number,
    public responseBody: string,
    meta: ApiErrorMeta = {}
  ) {
    const safeBody = redactSecrets(responseBody);
    const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
    super(`Thanaton API error [HTTP ${statusCode}${tracePart}]: ${safeBody}`, {
      ...meta,
      statusCode,
      service: meta.service || "thanaton",
      remediation: meta.remediation || remediationForStatus(statusCode),
    });
    this.name = "ThanatonAPIError";
    this.retryAfter = meta.retryAfter;
    this.responseBody = safeBody;
    this.rawBody = safeBody;
  }
}

export class AuthenticationError extends ThanatonAPIError {
  constructor(statusCode: number, responseBody: string, meta: ApiErrorMeta = {}) {
    super(statusCode, responseBody, {
      ...meta,
      remediation: meta.remediation || remediationForStatus(statusCode),
    });
    this.name = "AuthenticationError";
  }
}

export class InsufficientCreditsError extends ThanatonAPIError {
  constructor(responseBody: string, meta: ApiErrorMeta = {}) {
    super(402, responseBody, {
      ...meta,
      remediation: meta.remediation || remediationForStatus(402),
    });
    this.name = "InsufficientCreditsError";
  }
}

export class NotImplementedError extends ThanatonAPIError {
  constructor(responseBody: string, meta: ApiErrorMeta = {}) {
    super(501, responseBody, {
      ...meta,
      remediation: meta.remediation || remediationForStatus(501),
    });
    this.name = "NotImplementedError";
  }
}

export class ServiceUnavailableError extends ThanatonAPIError {
  constructor(responseBody: string, meta: ApiErrorMeta = {}) {
    super(503, responseBody, {
      ...meta,
      remediation: meta.remediation || remediationForStatus(503),
    });
    this.name = "ServiceUnavailableError";
  }
}

export class ThanatonTimeoutError extends ThanatonError {
  constructor(public timeoutMs: number, path: string, meta: ApiErrorMeta = {}) {
    super(`Thanaton request timeout after ${timeoutMs}ms: ${path}`, {
      ...meta,
      statusCode: 0,
      errorCode: meta.errorCode || "REQUEST_TIMEOUT",
      service: meta.service || "thanaton",
      remediation: meta.remediation || "Increase client timeoutMs or inspect gateway latency via client.doctor().",
    });
    this.name = "ThanatonTimeoutError";
  }
}

export class ThanatonRateLimitError extends ThanatonError {
  public statusCode = 429;
  public rawBody: string;
  public retryAfter: number;

  constructor(
    public retryAfterSeconds: number,
    message: string,
    meta: ApiErrorMeta = {}
  ) {
    const safeMsg = redactSecrets(message);
    const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
    super(`Thanaton rate limit exceeded [HTTP 429${tracePart}]: ${safeMsg} (retry after ${retryAfterSeconds}s)`, {
      ...meta,
      statusCode: 429,
      errorCode: meta.errorCode || "RATE_LIMITED",
      service: meta.service || "thanaton",
      remediation: meta.remediation || `Rate limit exceeded. Respect Retry-After (${retryAfterSeconds}s) before retrying.`,
    });
    this.name = "ThanatonRateLimitError";
    this.retryAfter = retryAfterSeconds;
    this.rawBody = safeMsg;
  }
}

export class ThanatonCapacityError extends ThanatonError {
  constructor(message: string, meta: ApiErrorMeta = {}) {
    super(`Thanaton capacity saturated: ${message}. Recommendation: Retry with exponential backoff.`, {
      ...meta,
      statusCode: 503,
      errorCode: meta.errorCode || "CAPACITY_SATURATED",
      service: meta.service || "thanaton",
      remediation: meta.remediation || remediationForStatus(503),
    });
    this.name = "ThanatonCapacityError";
  }
}

export class EschatonFuelExhaustedError extends ThanatonError {
  constructor(message: string, meta: ApiErrorMeta = {}) {
    super(`Eschaton gas/fuel budget exhausted: ${message}. Recommendation: Optimize computational complexity.`, {
      ...meta,
      statusCode: 400,
      errorCode: meta.errorCode || "FUEL_EXHAUSTED",
      service: meta.service || "eschaton",
      remediation: meta.remediation || "Optimize computational complexity or increase initial execution fuel.",
    });
    this.name = "EschatonFuelExhaustedError";
  }
}

export class ThanatonConnectionError extends ThanatonError {
  constructor(public url: string, public reason: string, meta: ApiErrorMeta = {}) {
    super(
      `Cannot connect to Thanaton Daemon at ${url} (${reason}).\n` +
      "  -> Check the base URL (managed cloud: baseUrl='https://nephis.theeducode.com')\n" +
      "  -> Set a valid API key, e.g. apiKey from NEPHIS_API_KEY ('mrd_live_...' tenant key or 'esk_live_...' Eschaton key)\n" +
      "  -> Quickstart guide: https://nephis.theeducode.com/docs",
      {
        ...meta,
        statusCode: 0,
        errorCode: meta.errorCode || "CONNECTION_ERROR",
        service: meta.service || "thanaton",
        remediation: meta.remediation || "Check network connectivity and baseUrl configuration.",
      }
    );
    this.name = "ThanatonConnectionError";
  }
}

export class EscalationRequiredError extends ThanatonError {
  constructor(
    public capability: string,
    public attempted: string,
    public reason: string,
    public upgradeCode: string = "const sandbox = await client.upgradeToThanaton(session)",
    public serializedState: Record<string, any> = {},
    meta: ApiErrorMeta = {}
  ) {
    super(
      `EscalationRequired [${capability}]: Attempted \`${attempted}\` (${reason}). ` +
      `Upgrade to Thanaton sandbox using: \`${upgradeCode}\``,
      {
        ...meta,
        errorCode: meta.errorCode || "ESCALATION_REQUIRED",
        service: meta.service || "thanaton",
        remediation: `Upgrade to Thanaton sandbox using: \`${upgradeCode}\``,
      }
    );
    this.name = "EscalationRequiredError";
  }
}

export class GatewayTimeoutError extends ThanatonAPIError {
  constructor(responseBody: string, meta: ApiErrorMeta = {}) {
    super(504, responseBody, {
      ...meta,
      errorCode: meta.errorCode || "GATEWAY_TIMEOUT",
      remediation: meta.remediation || remediationForStatus(504),
    });
    this.name = "GatewayTimeoutError";
  }
}

export class InsufficientStorageError extends ThanatonAPIError {
  constructor(responseBody: string, meta: ApiErrorMeta = {}) {
    super(507, responseBody, {
      ...meta,
      errorCode: meta.errorCode || "INSUFFICIENT_STORAGE",
      remediation: meta.remediation || remediationForStatus(507),
    });
    this.name = "InsufficientStorageError";
  }
}
