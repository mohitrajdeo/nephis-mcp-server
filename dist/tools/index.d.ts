/**
 * NEPHIS MCP Tool Registry, Profile Filtering & Domain Dispatch
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDispatchContext } from "../http.js";
import { type ToolSuiteFilterResult } from "./tool-filter.js";
export { ESCHATON_TOOLS, handleEschatonTool } from "./eschaton.js";
export { MNEMON_TOOLS, MNEMON_TOOL_ALIASES, handleMnemonTool } from "./mnemon.js";
export { NEPHIS_TOOLS, handleNephisTool, runNephisDoctor } from "./nephis.js";
export { THANATON_TOOLS, THANATON_TOOL_ALIASES, handleThanatonTool } from "./thanaton.js";
export { attachToolAnnotations } from "./annotations.js";
export { isToolInActiveFilter, parseToolSuiteFilter } from "./tool-filter.js";
export declare const ACTIVE_TOOL_FILTER: ToolSuiteFilterResult;
export declare const ENABLED_TOOLS: Set<string>;
export declare const TOOL_ALIASES: Record<string, string>;
export declare const disabledToolResponse: (name: string) => {
    content: {
        type: "text";
        text: string;
    }[];
    isError: boolean;
};
export declare const ADMIN_FLEET_TOOLS: Set<string>;
export declare const TOOLS: Tool[];
export declare function getVisibleTools(hasAdmin: boolean, activeFilter?: ToolSuiteFilterResult): Tool[];
export declare function dispatchToolCall(name: string, args: Record<string, any> | undefined, ctx: ToolDispatchContext): Promise<any>;
