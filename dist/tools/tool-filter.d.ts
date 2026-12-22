/**
 * Profile & product-suite CLI / environment variable filtering for nephis-mcp-server.
 *
 * Supports:
 *   --profile=labs|coding-agent|full   (default: labs — <= 25 curated tools)
 *   --profile <profile>
 *   NEPHIS_MCP_PROFILE=labs|coding-agent|full
 *   --tools=all|eschaton|thanaton|mnemon|labs  (or comma-separated combinations)
 *   --tools <suite>
 *   NEPHIS_MCP_TOOLS=all|eschaton|thanaton|mnemon|labs
 *
 * Pure TypeScript module (zero external dependencies).
 */
export declare const ALLOWED_MCP_PROFILES: readonly ["labs", "coding-agent", "deploy", "full"];
export type McpProfileName = (typeof ALLOWED_MCP_PROFILES)[number];
export declare const DEFAULT_MCP_PROFILE: McpProfileName;
export declare const ALLOWED_TOOL_SUITES: readonly ["all", "eschaton", "thanaton", "mnemon", "labs"];
export type ToolSuiteName = (typeof ALLOWED_TOOL_SUITES)[number];
export declare const CORE_PLATFORM_TOOLS: Set<string>;
export declare const PROFILE_LABS_TOOLS: Set<string>;
export declare const PROFILE_CODING_AGENT_TOOLS: Set<string>;
export declare const PROFILE_DEPLOY_TOOLS: Set<string>;
export declare const LABS_SUITE_TOOLS: Set<string>;
export declare const THANATON_EXTRA_TOOLS: Set<string>;
export declare const ESCHATON_EXTRA_TOOLS: Set<string>;
export interface ToolSuiteFilterResult {
    profile: McpProfileName | null;
    suites: ToolSuiteName[];
    isAll: boolean;
    source: "cli" | "env" | "default";
    error?: string;
}
export declare function parseToolSuiteFilter(argv?: string[], envToolsValue?: string | undefined, envProfileValue?: string | undefined): ToolSuiteFilterResult;
export declare function isToolInProfile(toolName: string, profile: McpProfileName): boolean;
export declare function isToolInActiveSuites(toolName: string, suites: ToolSuiteName[]): boolean;
export declare function isToolInActiveFilter(toolName: string, filter: ToolSuiteFilterResult): boolean;
