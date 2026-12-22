/**
 * Pure input-validation, header-sanitization, SSRF protection, idempotency,
 * and bounded response-reading guards for nephis-mcp-server.
 */
export declare const MAX_API_RESPONSE_BYTES: number;
export declare const MAX_PROBE_RESPONSE_BYTES: number;
export declare const MAX_ERROR_BODY_BYTES: number;
/**
 * Returns true if a hostname or IP literal resolves to loopback, link-local /
 * cloud metadata (IMDS), RFC1918 private networks, CGNAT, or internal DNS
 * suffixes that must never be targeted by outbound webhook/callback/drain URLs.
 */
export declare function isBlockedSsrfHost(rawHostname: string): boolean;
export declare function validateBaseUrl(rawUrl: string | undefined, fallback: string, rejectSubstring?: string): string;
export declare function validateHttpUrl(raw: unknown, fieldName: string, allowPrivate?: boolean): {
    value?: string;
    error?: string;
};
export declare function validateOptionalCommand(raw: unknown, fieldName?: string, maxLen?: number): {
    value?: string;
    error?: string;
};
export declare function validateIdempotencyKey(raw: unknown): {
    value?: string;
    error?: string;
};
export declare function sanitizeOutboundHeaders(rawHeaders?: Record<string, string>): Record<string, string>;
export declare function getHeaderCaseInsensitive(headers: Record<string, string>, targetName: string): string | undefined;
export declare function hasIdempotencyHeader(headers: Record<string, string>): boolean;
/**
 * Only retry gateway POST routes that enforce server-side ServeOrAcquire
 * idempotency in nephis-gateway. Non-idempotent POST routes (e.g. /v1/auth/keys,
 * /v1/auth/stream-ticket, /v1/telemetry/client-logs, /v1/admin/profile) must
 * not be auto-retried on timeout/network failure.
 */
export declare function isGatewayPostRetrySafe(endpoint: string): boolean;
export interface BoundedReadResult {
    text: string;
    truncated: boolean;
    totalBytes: number;
}
export declare function readResponseTextBounded(res: Response, maxBytes?: number): Promise<BoundedReadResult>;
export interface MongoQueryBuildOptions {
    collection: string;
    action: string;
    document?: unknown;
    documents?: unknown;
    filter?: unknown;
    projection?: unknown;
    pipeline?: unknown;
}
export declare function buildMongoShellQuery(opts: MongoQueryBuildOptions): {
    query?: string;
    error?: string;
};
export declare function validateRlsExpression(rawExpr: string): {
    value?: string;
    error?: string;
};
export declare function buildRlsPolicySql(table: string, policyName: string, action: string, expr: string): string;
export declare function validateQdrantPath(rawPath: unknown): {
    value?: string;
    error?: string;
};
export declare function validateRequestId(raw: unknown, fieldName?: string): {
    value?: string;
    error?: string;
};
export declare function validateProjectIdentifier(raw: unknown, fieldName?: string): {
    value?: string;
    error?: string;
};
export declare function validateBoundedInteger(raw: unknown, fieldName: string, min: number, max: number): {
    value?: number;
    error?: string;
};
export declare function extractResponseWarnings(headers?: unknown, body?: unknown): string[];
export declare function validateRfc3339Timestamp(raw: unknown, fieldName?: string): {
    value?: string;
    error?: string;
};
export declare function validateExecutionModeStrict(raw: unknown): {
    value?: "sandbox";
    error?: string;
};
export declare function validateStorageKey(raw: unknown, fieldName?: string): {
    value?: string;
    error?: string;
};
export declare function validateHttpPath(raw: unknown, fieldName?: string): {
    value?: string;
    error?: string;
};
export declare function parseRetryAfterMs(retryAfterHeader: unknown, maxMs?: number, minMs?: number): number;
