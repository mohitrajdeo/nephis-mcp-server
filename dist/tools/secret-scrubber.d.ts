/**
 * Secret hygiene, payload bounding, and MCP dual-output formatting
 * (human/LLM summary in `content` + typed JSON in `structuredContent`).
 *
 * Pure TypeScript module (zero external dependencies) so both index.ts and
 * offline Node unit tests can import and verify scrubbing and bounding.
 */
export declare const DEFAULT_MAX_STRING_CHARS = 8192;
export declare const DEFAULT_MAX_ARRAY_ITEMS = 100;
export declare const DEFAULT_MAX_OBJECT_KEYS = 200;
export declare const DEFAULT_MAX_STRUCTURED_BYTES: number;
export interface BoundOptions {
    maxStringChars?: number;
    maxArrayItems?: number;
    maxObjectKeys?: number;
    maxDepth?: number;
}
export interface BoundResult<T> {
    bounded: T;
    truncated: boolean;
}
export interface DualToolResult {
    content: Array<{
        type: "text";
        text: string;
    }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}
export declare function scrubSecretsInString(input: string): string;
export declare function scrubSecretsDeep<T>(value: T, seen?: WeakSet<object>): T;
export declare function boundPayloadForMcp<T>(value: T, options?: BoundOptions): BoundResult<T>;
export declare function buildDualToolOutput(summaryText: string, structured: Record<string, unknown>, opts?: {
    isError?: boolean;
    boundOptions?: BoundOptions;
}): DualToolResult;
