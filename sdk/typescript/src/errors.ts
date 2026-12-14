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
    return "Credits exhausted or tier upgrade required (e.g., isolation_mode='process' requires a paid tier; use 'logical' on free tier or upgrade). Inspect balance via client.getAccountUsage() or nephisctl balance.";
  }
  if (statusCode === 403) {
    return "Forbidden. Verify tenant permissions, grant scope (grading requires 'fork_grade', not 'fork_read'), or tier limits (isolation_mode='process' is restricted to paid tiers).";
  }
  if (statusCode === 404) {
    return "Resource or endpoint not found. Verify project, lab, branch, or sandbox IDs and endpoint path.";
  }
  if (statusCode === 409) {
    return "Resource conflict (e.g., branch or project slug already exists). Choose a different name or delete/reuse the existing resource.";
  }
  if (statusCode === 429) {
    return "Rate limit exceeded. Respect Retry-After before retrying.";
  }
  if (statusCode === 503) {
    return "Service unavailable or upstream degraded. Inspect client.readyz() or client.reliability().";
  }
  if (statusCode >= 500) {
    return "Upstream server error. Capture requestId and inspect client.reliability() / client.health().";
  }
  return "Verify request parameters and try again.";
}

export interface ApiErrorMeta {
  requestId?: string;
  errorCode?: string;
  retryAfter?: number;
  remediation?: string;
  service?: string;
  warnings?: string[];
}

export class ThanatonError extends Error {
  public statusCode?: number;
  public requestId: string;
  public errorCode?: string;
  public service: string;
  public remediation: string;
  public warnings: string[];

  constructor(message: string, meta: ApiErrorMeta & { statusCode?: number } = {}) {
    super(message);
    this.name = "ThanatonError";
    this.statusCode = meta.statusCode;
    this.requestId = meta.requestId || "";
    this.errorCode = meta.errorCode;
    this.service = meta.service || "thanaton";
    this.remediation = meta.remediation || remediationForStatus(meta.statusCode);
    this.warnings = meta.warnings ? [...meta.warnings] : [];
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

export class ThanatonAPIError extends ThanatonError {
  public retryAfter?: number;
  public rawBody: string;

  constructor(
    public statusCode: number,
    public responseBody: string,
    meta: ApiErrorMeta = {}
  ) {
    const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
    super(`Thanaton API error [HTTP ${statusCode}${tracePart}]: ${responseBody}`, {
      ...meta,
      statusCode,
      service: meta.service || "thanaton",
      remediation: meta.remediation || remediationForStatus(statusCode),
    });
    this.name = "ThanatonAPIError";
    this.retryAfter = meta.retryAfter;
    this.rawBody = responseBody;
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
    const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
    super(`Thanaton rate limit exceeded [HTTP 429${tracePart}]: ${message} (retry after ${retryAfterSeconds}s)`, {
      ...meta,
      statusCode: 429,
      errorCode: meta.errorCode || "RATE_LIMITED",
      service: meta.service || "thanaton",
      remediation: meta.remediation || remediationForStatus(429),
    });
    this.name = "ThanatonRateLimitError";
    this.retryAfter = retryAfterSeconds;
    this.rawBody = message;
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
