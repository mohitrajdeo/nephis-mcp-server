/**
 * NEPHIS MCP Server — HTTP Transport, Auth, Tracing & Guard Helpers
 *
 * Centralizes all outbound plane fetch wrappers (Gateway, Thanaton, Mnemon,
 * Eschaton, and raw health probes), AbortSignal timeouts, bounded response
 * parsing, secret redaction, `/v1/db` routing, and structured McpApiError
 * propagation.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { CourseLabHttpRequest } from "./tools/course-labs.js";
export declare const CANONICAL_BASE_URL = "https://nephis.theeducode.com";
export declare const MCP_SERVER_VERSION = "1.1.4";
export declare const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 nephis-mcp-server/1.1.4";
export declare function resolveGatewayUrl(): string;
export declare const NEPHIS_GATEWAY_URL: string;
export declare const NEPHIS_BASE_URL: string;
export declare const THANATON_API_URL: string;
export declare const ESCHATON_API_URL: string;
export declare function getCredentialsPath(): string;
export declare function loadStoredCredentials(): any;
export declare function saveCredentials(data: any): void;
export declare function getEschatonApiKey(): Promise<string>;
export declare function requireEschatonKeyScope(apiKey: string): string;
export declare function getOrResolveApiKey(): Promise<string>;
export interface SessionSandbox {
    id: string;
    runtime: string;
    state: "running" | "sleeping" | "frozen" | "destroyed";
    memoryMb: number;
    hasDb: boolean;
    dbUrl?: string;
    createdAt: string;
}
export declare const MAX_LOCAL_SANDBOXES = 500;
export declare const localSandboxes: Map<string, SessionSandbox>;
export declare function trackLocalSandbox(sandbox: SessionSandbox): void;
export declare function isHttpApiError(err: any): boolean;
export declare function normalizeIsolationMode(raw: unknown): {
    value?: "logical" | "process";
    error?: string;
};
export declare function validateExecutionMode(raw: unknown): {
    value?: "sandbox";
    error?: string;
};
export declare function remediationForStatus(status: number, rawBody?: string, retryAfter?: string, errorCode?: string, hint?: string): string;
export declare class McpApiError extends Error {
    statusCode: number;
    requestId: string;
    service: string;
    retryAfter?: string;
    rawBody: string;
    rawBodyTruncated?: boolean;
    rawBodyBytes?: number;
    remediation: string;
    errorCode?: string;
    hint?: string;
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
        hint?: string;
        durationMs?: number;
        warnings?: string[];
    });
}
export interface ToolCallTraceContext {
    toolRequestId: string;
    startedAt: number;
    lastRequestId: string;
    warnings: string[];
}
export declare const toolTraceStorage: AsyncLocalStorage<ToolCallTraceContext>;
export declare function generateRequestId(prefix?: string): string;
export declare function ensureOutboundRequestId(headers: Record<string, string>): string;
export declare function recordToolTrace(requestId: string, warnings: string[]): void;
export declare function parseApiResponse(res: Response, serviceName: string, reqCtx?: {
    requestId?: string;
    durationMs?: number;
}): Promise<any>;
export declare function callGatewayApi(endpoint: string, options?: RequestInit): Promise<any>;
export declare function callThanatonApi(endpoint: string, options?: RequestInit): Promise<any>;
export declare const CANONICAL_MNEMON_URL = "https://db.theeducode.com";
export declare const MNEMON_API_URL: string;
export declare const MNEMON_DIRECT_URL: string;
export declare function callMnemonApi(endpoint: string, options?: RequestInit): Promise<any>;
export declare function callEschatonApi(endpoint: string, options?: RequestInit): Promise<any>;
export declare function startTenantIdentityResolution(): Promise<void>;
export declare function ensureTenantIdentity(): Promise<void>;
export declare function getAdminSecret(): string;
export declare function probeGatewayRaw(endpoint: string, options?: {
    method?: string;
    body?: string;
    withAuth?: boolean;
}): Promise<{
    ok: boolean;
    http_status: number;
    latency_ms: number;
    request_id: string;
    raw_body: string;
    data: any;
    network_error?: string;
}>;
export declare function enrichToolResultWithTrace(result: any, ctx: ToolCallTraceContext): any;
export declare function dispatchCourseLabRequest(req: CourseLabHttpRequest): Promise<any>;
export declare function getAuthenticatedTenantId(): string | undefined;
export interface ToolDispatchContext {
    NEPHIS_GATEWAY_URL: string;
    MCP_SERVER_VERSION: string;
    callGatewayApi: typeof callGatewayApi;
    callThanatonApi: typeof callThanatonApi;
    callMnemonApi: typeof callMnemonApi;
    callEschatonApi: typeof callEschatonApi;
    probeGatewayRaw: typeof probeGatewayRaw;
    dispatchCourseLabRequest: typeof dispatchCourseLabRequest;
    getOrResolveApiKey: typeof getOrResolveApiKey;
    getAdminSecret: typeof getAdminSecret;
    localSandboxes: typeof localSandboxes;
    trackLocalSandbox: typeof trackLocalSandbox;
    isHttpApiError: typeof isHttpApiError;
    normalizeIsolationMode: typeof normalizeIsolationMode;
    validateExecutionMode: typeof validateExecutionMode;
    McpApiError: typeof McpApiError;
}
export declare function createToolDispatchContext(): ToolDispatchContext;
