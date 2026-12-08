/**
 * Tenant scoping for MCP tool arguments.
 *
 * The control plane authenticates the API key, but callers can still supply
 * an arbitrary tenant_id in tool arguments. This guard binds every tenant_id
 * to the identity returned by nephis_whoami so a session cannot address
 * another tenant's database.
 */

export interface TenantScopeDecision {
  allowed: boolean;
  reason?: string;
}

export function checkTenantScope(
  args: Record<string, unknown> | undefined,
  authenticatedTenantId: string | undefined,
  allowCrossTenant: boolean
): TenantScopeDecision {
  const requested = typeof args?.tenant_id === "string" ? args.tenant_id.trim() : "";

  // No tenant argument: the gateway derives scope from the API key itself.
  if (!requested) return { allowed: true };

  if (allowCrossTenant) return { allowed: true };

  // Identity lookup is best-effort at startup. Fail closed when it did not
  // resolve, because there is no basis on which to trust a supplied ID.
  if (!authenticatedTenantId) {
    return {
      allowed: false,
      reason: "Tenant identity could not be resolved; refusing caller-supplied tenant_id.",
    };
  }

  if (requested !== authenticatedTenantId) {
    return {
      allowed: false,
      reason: `Cross-tenant access denied: tenant_id '${requested}' does not match authenticated tenant '${authenticatedTenantId}'. Set NEPHIS_ALLOW_CROSS_TENANT=1 to override.`,
    };
  }

  return { allowed: true };
}
