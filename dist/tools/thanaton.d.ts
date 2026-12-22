/**
 * Thanaton product tool module for nephis-mcp-server.
 *
 * Adds Wave 9 high-signal endpoints:
 *   - thanaton_lab_xray (alias: lab_xray)                 -> GET  /api/v1/labs/{id}/branches/{branch}/xray
 *   - thanaton_lab_compare_probe (alias: lab_compare_probe) -> POST /api/v1/labs/{id}/compare-probe
 *   - thanaton_sandbox_isolation (alias: sandbox_isolation) -> GET  /api/v1/sandboxes/{id}/isolation
 *   - thanaton_lab_checkpoints (alias: lab_checkpoints)   -> GET  /api/v1/labs/{id}/branches/{branch}/checkpoints
 *
 * Pure TypeScript module (zero external dependencies).
 */
import { McpToolAnnotations } from "./annotations.js";
import { DualToolResult } from "./secret-scrubber.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDispatchContext } from "../http.js";
export declare const THANATON_WAVE9_TOOL_NAMES: readonly ["thanaton_lab_xray", "thanaton_lab_compare_probe", "thanaton_sandbox_isolation", "thanaton_lab_checkpoints"];
export declare const THANATON_TOOL_ALIASES: Record<string, string>;
export interface ThanatonToolDefinition {
    name: string;
    description: string;
    annotations: McpToolAnnotations;
    inputSchema: Record<string, unknown>;
}
export interface ThanatonHttpRequest {
    service: "thanaton";
    method: "GET" | "POST";
    endpoint: string;
    body?: Record<string, unknown>;
}
export declare const THANATON_WAVE9_TOOLS: ThanatonToolDefinition[];
export declare function buildLabXrayRequest(rawArgs: Record<string, unknown>): {
    request?: ThanatonHttpRequest;
    error?: string;
};
export declare function buildLabCheckpointsRequest(rawArgs: Record<string, unknown>): {
    request?: ThanatonHttpRequest;
    error?: string;
};
export declare function buildLabCompareProbeRequest(rawArgs: Record<string, unknown>): {
    request?: ThanatonHttpRequest;
    error?: string;
};
export declare function buildSandboxIsolationRequest(rawArgs: Record<string, unknown>): {
    request?: ThanatonHttpRequest;
    error?: string;
};
export declare function formatLabXrayOutput(res: Record<string, unknown>): DualToolResult;
export declare function formatLabCompareProbeOutput(res: Record<string, unknown>): DualToolResult;
export declare function formatSandboxIsolationOutput(res: Record<string, unknown>): DualToolResult;
export declare function formatLabCheckpointsOutput(res: Record<string, unknown>): DualToolResult;
export declare const THANATON_TOOLS: Tool[];
export declare function handleThanatonTool(name: string, args: Record<string, any> | undefined, ctx: ToolDispatchContext): Promise<any | null>;
