/**
 * Tenant scoping for MCP tool arguments.
 *
 * The control plane authenticates the API key, but callers can still supply
 * an arbitrary tenant_id (or parent_tenant / source_tenant_id / target_tenant_id)
 * in tool arguments. This guard binds every tenant identifier to the identity
 * returned by nephis_whoami so a session cannot address another tenant's database.
 */
export interface TenantScopeDecision {
    allowed: boolean;
    reason?: string;
}
export interface IdentifierValidationResult {
    value?: string;
    error?: string;
}
export declare function validateTenantIdentifier(raw: unknown, fieldName?: string): IdentifierValidationResult;
export declare function checkTenantScope(args: Record<string, unknown> | undefined, authenticatedTenantId: string | undefined, allowCrossTenant: boolean): TenantScopeDecision;
