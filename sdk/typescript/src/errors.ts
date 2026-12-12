export function remediationForStatus(statusCode: number): string {
  if (statusCode === 401 || statusCode === 403) {
    return "Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify tenant permissions via client.getAccount() or nephisctl whoami.";
  }
  if (statusCode === 402) {
    return "Credits exhausted or billing limit reached. Inspect balance via client.getAccountUsage() or nephisctl balance and top up.";
  }
  if (statusCode === 429) {
    return "Rate limit exceeded. Respect Retry-After before retrying.";
  }
  if (statusCode === 503) {
    return "Service unavailable or upstream degraded. Inspect client.readyz() or client.reliability().";
  }
  if (statusCode === 404) {
    return "Resource or endpoint not found. Verify IDs and endpoint path.";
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
}

export class ThanatonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ThanatonError";
  }
}

export class ThanatonAPIError extends ThanatonError {
  public requestId: string;
  public errorCode?: string;
  public retryAfter?: number;
  public remediation: string;
  public rawBody: string;

  constructor(
    public statusCode: number,
    public responseBody: string,
    meta: ApiErrorMeta = {}
  ) {
    const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
    super(`Thanaton API error [HTTP ${statusCode}${tracePart}]: ${responseBody}`);
    this.name = "ThanatonAPIError";
    this.requestId = meta.requestId || "";
    this.errorCode = meta.errorCode;
    this.retryAfter = meta.retryAfter;
    this.rawBody = responseBody;
    this.remediation = meta.remediation || remediationForStatus(statusCode);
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
  constructor(public timeoutMs: number, path: string) {
    super(`Thanaton request timeout after ${timeoutMs}ms: ${path}`);
    this.name = "ThanatonTimeoutError";
  }
}

export class ThanatonRateLimitError extends ThanatonError {
  public statusCode = 429;
  public requestId: string;
  public rawBody: string;
  public remediation: string;

  constructor(
    public retryAfterSeconds: number,
    message: string,
    meta: ApiErrorMeta = {}
  ) {
    const tracePart = meta.requestId ? `, request_id=${meta.requestId}` : "";
    super(`Thanaton rate limit exceeded [HTTP 429${tracePart}]: ${message} (retry after ${retryAfterSeconds}s)`);
    this.name = "ThanatonRateLimitError";
    this.requestId = meta.requestId || "";
    this.rawBody = message;
    this.remediation = meta.remediation || remediationForStatus(429);
  }
}

export class ThanatonCapacityError extends ThanatonError {
  constructor(message: string) {
    super(`Thanaton capacity saturated: ${message}. Recommendation: Retry with exponential backoff.`);
    this.name = "ThanatonCapacityError";
  }
}

export class EschatonFuelExhaustedError extends ThanatonError {
  constructor(message: string) {
    super(`Eschaton gas/fuel budget exhausted: ${message}. Recommendation: Optimize computational complexity.`);
    this.name = "EschatonFuelExhaustedError";
  }
}

export class ThanatonConnectionError extends ThanatonError {
  constructor(public url: string, public reason: string) {
    super(
      `Cannot connect to Thanaton Daemon at ${url} (${reason}).\n` +
      "  -> Check the base URL (managed cloud: baseUrl='https://nephis.theeducode.com')\n" +
      "  -> Set a valid API key, e.g. apiKey from NEPHIS_API_KEY ('mrd_live_...' tenant key or 'esk_live_...' Eschaton key)\n" +
      "  -> Quickstart guide: https://nephis.theeducode.com/docs"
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
    public serializedState: Record<string, any> = {}
  ) {
    super(
      `EscalationRequired [${capability}]: Attempted \`${attempted}\` (${reason}). ` +
      `Upgrade to Thanaton MicroVM using: \`${upgradeCode}\``
    );
    this.name = "EscalationRequiredError";
  }
}

