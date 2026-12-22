/**
 * Eschaton product tool module for nephis-mcp-server.
 *
 * Exposes structured diagnostic runs and bounded telemetry formatting aligned
 * with `eschaton/brain/diagnostics.go`:
 *   - Complexity (Valgrind/Lackey asymptotic class, log-log slope, R^2, probes)
 *   - Sanitizer / MemoryProfile (ASan, UBSan, LSan fault/leak summary, frames, shadow bytes)
 *   - DBMS (3-stage seed -> query -> diff row payloads)
 *   - FileIO (virtual disk byte offsets, CRLF/whitespace mismatch)
 *   - SpecialJudge (dual-track student vs custom checker streams)
 *   - Apex (parallel testcase verdict, wall time, memory peak)
 *   - ToolAbsenceDiagnostic (fail-closed missing toolchain binary errors)
 *
 * Pure TypeScript module (zero external dependencies).
 */
import { McpToolAnnotations } from "./annotations.js";
import { DualToolResult } from "./secret-scrubber.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDispatchContext } from "../http.js";
export declare const ESCHATON_TOOL_NAMES: readonly ["eschaton_execute_suite", "eschaton_preflight_check", "eschaton_complexity_profile", "eschaton_sanitize_check", "eschaton_dbms_eval", "eschaton_fileio_eval", "eschaton_special_judge", "eschaton_execute_routed", "eschaton_pacing_metrics", "eschaton_diagnostics_run", "eschaton_admin_workers"];
export declare const ALLOWED_DIAGNOSTIC_SUITES: readonly ["Void", "Apex", "FastBatch", "Complexity", "Sanitizer", "MemoryProfile", "DBMS", "FileIO", "SpecialJudge"];
export type DiagnosticSuite = (typeof ALLOWED_DIAGNOSTIC_SUITES)[number];
export interface EschatonToolDefinition {
    name: string;
    description: string;
    annotations: McpToolAnnotations;
    inputSchema: Record<string, unknown>;
}
export declare const ESCHATON_WAVE9_TOOLS: EschatonToolDefinition[];
export interface EschatonBuiltRequest {
    endpoint: string;
    method: "POST";
    body: Record<string, unknown>;
    suite: DiagnosticSuite;
    maxCases: number;
}
export declare function buildEschatonDiagnosticsRequest(rawArgs: Record<string, unknown>): {
    request?: EschatonBuiltRequest;
    error?: string;
};
/**
 * Formats an Eschaton execution response (with Wave 9 `diagnostics` payload from
 * `eschaton/brain/diagnostics.go`) into bounded dual output (`content` summary +
 * `structuredContent` typed JSON). Fails closed when `diagnostics.tool_error` is present.
 */
export declare function formatEschatonDiagnosticOutput(rawResponse: unknown, suiteHint?: string, maxCases?: number): DualToolResult;
export interface EschatonAdminWorkersRequest {
    endpoint: string;
    method: "GET";
    headers: Record<string, string>;
    regionFilter?: string;
    tierFilter?: string;
    includeDraining: boolean;
}
export declare function buildEschatonAdminWorkersRequest(rawArgs: Record<string, unknown>, defaultAdminSecret?: string, defaultRpcToken?: string): {
    request?: EschatonAdminWorkersRequest;
    error?: string;
};
export interface ParsedEschatonWorker {
    rpc_addr: string;
    type: string;
    region: string | null;
    tier: string | null;
    effective_tier: string | null;
    dial_rtt_ms: number | null;
    ema_rtt_ms: number | null;
    effective_rtt_ms: number | null;
    rtt_probe_samples: number | null;
    last_rtt_probe: string | null;
    draining: boolean;
    admin_drained: boolean;
    is_alive: boolean | null;
    in_flight: number | null;
    capacity: number | null;
    consecutive_timeouts: number | null;
    last_seen: string | null;
}
/**
 * Parses real Eschaton worker metadata from GET /v1/admin/workers (or /v1/admin/judge/workers).
 * Never synthesizes region, tier, latency, or health values when absent.
 */
export declare function formatEschatonWorkersOutput(rawResponse: unknown, opts?: {
    regionFilter?: string;
    tierFilter?: string;
    includeDraining?: boolean;
}): DualToolResult;
/**
 * Formats Gateway NodeMesh status (GET /v1/internal/nodes) surfacing real
 * draining state and optional worker metadata without fabricating defaults.
 */
export declare function formatEschatonMeshNodesOutput(rawResponse: unknown): DualToolResult;
export declare const ESCHATON_TOOLS: Tool[];
export declare function handleEschatonTool(name: string, args: Record<string, any> | undefined, ctx: ToolDispatchContext): Promise<any | null>;
