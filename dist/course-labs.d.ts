/**
 * Course Labs, Practical Exam Grading, Diff-Backed Autofreeze, and Mnemon Warm Schema Pool
 * validators and request builders for nephis-mcp-server.
 *
 * Pure TypeScript module (zero external dependencies) so both index.ts and offline
 * Node unit tests can import and verify validation, serialization, and error propagation.
 */
export declare const MAX_FILES_DIFF_ENTRIES = 500;
export declare const MAX_FILES_DIFF_PATH_LEN = 512;
export declare const MAX_FILES_DIFF_TOTAL_BYTES: number;
export declare const ALLOWED_LAB_PROFILES: readonly ["browser_zero", "request_pooled", "checkpoint_lean", "dedicated"];
export type LabProfile = (typeof ALLOWED_LAB_PROFILES)[number];
export declare const ALLOWED_FRONTEND_MODES: readonly ["browser_react", "server"];
export declare const ALLOWED_GRADER_MODES: readonly ["external_diff", "pytest", "playwright", "sql"];
export type GraderMode = (typeof ALLOWED_GRADER_MODES)[number];
export type FrontendMode = (typeof ALLOWED_FRONTEND_MODES)[number];
export declare const ALLOWED_LAB_DB_ENGINES: readonly ["postgres", "postgresql", "mysql", "sqlite", "mongodb", "redis", "qdrant"];
export declare const ALLOWED_GRANT_SCOPES: readonly ["fork_read", "fork_grade", "grade", "admin", "*"];
export interface CourseLabHttpRequest {
    service: "thanaton" | "gateway" | "mnemon";
    method: "GET" | "POST";
    endpoint: string;
    headers: Record<string, string>;
    body?: Record<string, unknown>;
}
export declare function validateLabProfile(raw: unknown): {
    value?: LabProfile;
    error?: string;
};
export declare function validateFrontendMode(raw: unknown): {
    value?: FrontendMode;
    error?: string;
};
export declare function validateGraderMode(raw: unknown): {
    value?: GraderMode;
    error?: string;
};
export declare function validateFilesDiffPath(rawPath: string, fieldName?: string): {
    value?: string;
    error?: string;
};
export declare function validateFilesDiff(raw: unknown, fieldName?: string): {
    value?: Record<string, string | null>;
    error?: string;
};
export declare function validateStarterFiles(raw: unknown, fieldName?: string): {
    value?: Record<string, string>;
    error?: string;
};
export declare function validateClientBundleRef(raw: unknown): {
    value?: string;
    error?: string;
};
export declare function validateLabDatabases(raw: unknown): {
    value?: unknown[];
    error?: string;
};
export declare function validateLabGrants(raw: unknown): {
    value?: unknown[];
    error?: string;
};
export declare function validateStudentWritablePaths(raw: unknown): {
    value?: string[];
    error?: string;
};
export declare function validateHttpAssertions(raw: unknown): {
    value?: Record<string, unknown>[];
    error?: string;
};
export declare function validateSqlAssertions(raw: unknown): {
    value?: Record<string, unknown>[];
    error?: string;
};
export declare function validateOptionalSqlText(raw: unknown, fieldName: string): {
    value?: string;
    error?: string;
};
export declare function buildCreateLabBranchRequest(args: Record<string, unknown>): {
    request?: CourseLabHttpRequest;
    error?: string;
};
export declare function buildResetLabBranchRequest(args: Record<string, unknown>): {
    request?: CourseLabHttpRequest;
    error?: string;
};
export declare function buildGradeLabBranchRequest(args: Record<string, unknown>): {
    request?: CourseLabHttpRequest;
    error?: string;
};
export declare function buildFreezeLabBranchRequest(args: Record<string, unknown>): {
    request?: CourseLabHttpRequest;
    error?: string;
};
export declare function buildAutofreezeRequest(args: Record<string, unknown>): {
    request?: CourseLabHttpRequest;
    error?: string;
};
export declare function buildWarmSchemaPoolRequest(args: Record<string, unknown>): {
    request?: CourseLabHttpRequest;
    error?: string;
};
export declare function buildSchemaPoolStatusRequest(args: Record<string, unknown>): {
    request?: CourseLabHttpRequest;
    error?: string;
};
