/**
 * Composite workflow & offline verification tools for nephis-mcp-server:
 *   - nephis_quickstart_lab: creates a lab from a starter pack, provisions a student
 *     branch, and performs a real readiness/detail check in one MCP tool call.
 *   - nephis_verify_webhook_receipt: offline constant-time HMAC-SHA256 verification
 *     of NEPHIS webhook receipts (X-Nephis-Signature: sha256=<hex>).
 *
 * Pure TypeScript module using only Node.js stdlib (node:crypto).
 */
export declare const WORKFLOW_TOOL_NAMES: readonly ["nephis_quickstart_lab", "nephis_verify_webhook_receipt"];
export interface QuickstartLabServiceSpec {
    role: "backend" | "frontend" | "worker";
    runtime: string;
    port: number;
    init_command?: string;
    start_command: string;
    auto_start: boolean;
}
export interface QuickstartLabPlan {
    name: string;
    template: string;
    branchName: string;
    labProfile: string;
    executionMode: "sandbox";
    isolationMode?: "logical" | "process";
    databases?: unknown[];
    starterFiles?: Record<string, string>;
    starterArchiveStorageKey?: string;
    autoStart?: boolean;
    initCommand?: string;
    startCommand?: string;
    gradeCommand?: string;
    httpPath?: string;
    httpAssertions?: Record<string, unknown>[];
    sqlAssertions?: Record<string, unknown>[];
    studentWritablePaths?: string[];
    seedSql?: string;
    seedMysqlSql?: string;
    idleFreezeSeconds?: number;
    ttlSeconds?: number;
    expiresAt?: string;
    idempotencyKey?: string;
}
export declare function validateQuickstartLabArgs(args: Record<string, unknown>): {
    plan?: QuickstartLabPlan;
    error?: string;
};
export type GatewayCaller = (endpoint: string, options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
}) => Promise<any>;
export declare function executeQuickstartLab(args: Record<string, unknown>, callGateway: GatewayCaller): Promise<{
    result?: Record<string, unknown>;
    error?: string;
}>;
export interface WebhookVerificationResult {
    valid: boolean;
    algorithm: "hmac-sha256";
    reason?: string;
}
export declare function verifyWebhookReceiptOffline(args: Record<string, unknown>): {
    result?: WebhookVerificationResult;
    error?: string;
};
