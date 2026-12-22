/**
 * MCP Tool Annotations registry for all NEPHIS MCP Server tools
 * (Eschaton, Thanaton, Mnemon, Course Labs, and Platform tools).
 *
 * Sets accurate readOnlyHint, destructiveHint, idempotentHint, and openWorldHint
 * on every tool per the Model Context Protocol specification.
 *
 * Pure TypeScript module (zero external dependencies).
 */
export interface McpToolAnnotations {
    title?: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
}
export declare function getToolAnnotations(toolName: string): McpToolAnnotations;
export declare function attachToolAnnotations<T extends {
    name: string;
    annotations?: McpToolAnnotations;
}>(tools: T[]): Array<T & {
    annotations: McpToolAnnotations;
}>;
