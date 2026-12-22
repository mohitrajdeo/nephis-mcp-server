/**
 * NEPHIS Platform & Gateway MCP Tools (`nephis_*` + `command_events`)
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDispatchContext } from "../http.js";
export declare const NEPHIS_TOOLS: Tool[];
export declare function runNephisDoctor(ctx: Pick<ToolDispatchContext, "NEPHIS_GATEWAY_URL" | "getOrResolveApiKey" | "probeGatewayRaw">, opts?: {
    refresh?: boolean;
    includeEndpoints?: boolean;
}): Promise<any>;
export declare function handleNephisTool(name: string, args: Record<string, any> | undefined, ctx: ToolDispatchContext): Promise<any | null>;
