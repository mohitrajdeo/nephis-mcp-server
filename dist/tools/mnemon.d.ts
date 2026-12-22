/**
 * Mnemon product tool module for nephis-mcp-server.
 *
 * Adds Wave 9 high-signal endpoints alongside the existing 6-engine DB
 * branching, query, and 1-call reset tools:
 *   - mnemon_db_warm_pool (alias: db_warm_pool) -> GET  /v1/projects/{id}/warm-pool
 *   - mnemon_db_row_diff  (alias: db_row_diff)  -> POST /v1/projects/{id}/branches/{branch}/row-diff
 *
 * Pure TypeScript module (zero external dependencies).
 */
import { McpToolAnnotations } from "./annotations.js";
import { DualToolResult } from "./secret-scrubber.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDispatchContext } from "../http.js";
export declare const MNEMON_WAVE9_TOOL_NAMES: readonly ["mnemon_db_warm_pool", "mnemon_db_row_diff", "mnemon_wal_flush"];
export declare const MNEMON_TOOL_ALIASES: Record<string, string>;
export interface MnemonToolDefinition {
    name: string;
    description: string;
    annotations: McpToolAnnotations;
    inputSchema: Record<string, unknown>;
}
export interface MnemonHttpRequest {
    service: "mnemon";
    method: "GET" | "POST";
    endpoint: string;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
}
export declare const MNEMON_WAVE9_TOOLS: MnemonToolDefinition[];
export declare function buildDbWarmPoolRequest(rawArgs: Record<string, unknown>): {
    request?: MnemonHttpRequest;
    error?: string;
};
export declare function buildDbRowDiffRequest(rawArgs: Record<string, unknown>): {
    request?: MnemonHttpRequest;
    error?: string;
};
export declare function formatDbWarmPoolOutput(res: Record<string, unknown>): DualToolResult;
export declare function formatDbRowDiffOutput(res: Record<string, unknown>): DualToolResult;
export declare const MNEMON_AUTOFREEZE_TIER_SECONDS: {
    readonly free: 30;
    readonly paid: 60;
    readonly enterprise: 180;
};
export declare function buildDbWalFlushRequest(rawArgs: Record<string, unknown>, defaultAdminSecret?: string): {
    request?: MnemonHttpRequest;
    error?: string;
};
export declare function formatDbWalFlushOutput(res: Record<string, unknown>): DualToolResult;
export declare function buildAutofreezePolicyRequest(rawArgs: Record<string, unknown>, defaultAdminSecret?: string): {
    request?: MnemonHttpRequest;
    error?: string;
};
export declare function formatAutofreezePolicyOutput(res: Record<string, unknown>): DualToolResult;
export declare const MNEMON_TOOLS: Tool[];
export declare function handleMnemonTool(name: string, args: Record<string, any> | undefined, ctx: ToolDispatchContext): Promise<any | null>;
