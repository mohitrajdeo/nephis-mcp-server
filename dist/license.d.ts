/**
 * Ananke Cryptographic License & Authority Engine (TypeScript / Node.js)
 *
 * Provides offline cryptographic signature verification, tier entitlement checks,
 * and quota enforcement across the Ananke CLI, MCP Server, and TypeScript SDK.
 */
export type AnankeTier = "community" | "pro" | "enterprise";
export interface LicenseStatus {
    tier: AnankeTier;
    tenant_id: string;
    is_valid: boolean;
    expires_at?: number | null;
}
export declare const DEFAULT_LICENSE_SECRET = "ananke_enterprise_signing_secret_prod_2026";
export interface TierEntitlements {
    max_sandboxes: number;
    max_cdc_events_per_day: number;
    max_webhooks_per_day: number;
    max_pool_connections: number;
    max_pipe_gb_per_month: number;
    max_dns_qps: number;
    ebpf_sockmap_allowed: boolean;
    tcp_repair_allowed: boolean;
    features: string[];
}
export declare const TIERS: Record<AnankeTier, TierEntitlements>;
export declare class LicenseError extends Error {
    constructor(message: string);
}
export interface LicenseClaims {
    iss: string;
    tid: string;
    tier: AnankeTier;
    iat: number;
    exp: number;
    ent: TierEntitlements;
}
export interface GenerateLicenseOptions {
    tenantId: string;
    tier?: AnankeTier;
    expiresInDays?: number;
    secret?: string;
}
export declare class LicenseToken {
    /**
     * Generate a cryptographically signed HMAC-SHA256 license token string.
     */
    static generate(options: GenerateLicenseOptions): string;
    /**
     * Cryptographically verify an HMAC-SHA256 license token string.
     */
    static verify(token: string, secret?: string): LicenseClaims;
}
/**
 * Authority controller used across CLI, MCP, and TypeScript SDK clients.
 */
export declare class LicenseAuthority {
    token?: string;
    secret: string;
    tier: AnankeTier;
    tenantId: string;
    entitlements: TierEntitlements;
    claims?: LicenseClaims;
    error?: string;
    constructor(token?: string, secret?: string);
    /**
     * Assert that the current license tier permits the specified feature.
     */
    assertFeature(featureName: string): boolean;
    /**
     * Check if a feature is permitted without throwing an error.
     */
    isFeatureAllowed(featureName: string): boolean;
    /**
     * Return structured license status summary.
     */
    status(): LicenseStatus;
}
