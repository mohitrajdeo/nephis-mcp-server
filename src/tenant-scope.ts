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

export interface IdentifierValidationResult {
  value?: string;
  error?: string;
}

const FORBIDDEN_ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|00|0a|0d)/i;
const FORBIDDEN_CONTROL_OR_SPACE_RE = /[\x01-\x1f\x7f\s]/;

export function validateTenantIdentifier(
  raw: unknown,
  fieldName = "tenant_id"
): IdentifierValidationResult {
  if (raw === undefined || raw === null) {
    return { value: "" };
  }
  if (typeof raw !== "string") {
    return {
      error: `Invalid ${fieldName}: expected a string.`,
    };
  }
  const requested = raw.trim();
  if (!requested) {
    return { value: "" };
  }
  if (
    requested.includes("..") ||
    /[\/\\?#\x00]/.test(requested) ||
    FORBIDDEN_CONTROL_OR_SPACE_RE.test(requested) ||
    FORBIDDEN_ENCODED_TRAVERSAL_RE.test(requested)
  ) {
    return {
      error: `Invalid ${fieldName} '${requested}': contains forbidden path, whitespace, or URL control characters.`,
    };
  }
  return { value: requested };
}

export function checkTenantScope(
  args: Record<string, unknown> | undefined,
  authenticatedTenantId: string | undefined,
  allowCrossTenant: boolean
): TenantScopeDecision {
  const rawTenantId = args?.tenant_id;
  if (rawTenantId !== undefined && rawTenantId !== null && typeof rawTenantId !== "string") {
    return {
      allowed: false,
      reason: "Invalid tenant_id: expected a string.",
    };
  }

  const requested = typeof rawTenantId === "string" ? rawTenantId.trim() : "";

  // No tenant argument: the gateway derives scope from the API key itself.
  if (!requested) return { allowed: true };

  // Reject path-traversal, whitespace, control, or percent-encoded separator characters before any prefix check.
  if (
    requested.includes("..") ||
    /[\/\\?#\x00]/.test(requested) ||
    FORBIDDEN_CONTROL_OR_SPACE_RE.test(requested) ||
    FORBIDDEN_ENCODED_TRAVERSAL_RE.test(requested)
  ) {
    return {
      allowed: false,
      reason: `Invalid tenant_id '${requested}': contains forbidden path or URL control characters.`,
    };
  }

  if (allowCrossTenant) return { allowed: true };

  // Identity lookup is best-effort at startup. Fail closed when it did not
  // resolve, because there is no basis on which to trust a supplied ID.
  if (!authenticatedTenantId) {
    return {
      allowed: false,
      reason: "Tenant identity could not be resolved; refusing caller-supplied tenant_id.",
    };
  }

  // Mirror the gateway scope rule (nephis-gateway isPostgRESTScopeAllowed):
  // besides the tenant ID itself, IDs namespaced under it are in scope. This
  // covers provisioned legacy tenants (<tenant>-<slug>), Mnemon control-plane
  // project IDs (mn_prj_<tenant>_<slug>) and branch IDs (br_...), which the
  // old exact-match rule falsely rejected even though the gateway allows them.
  const t = authenticatedTenantId;
  const inScope =
    requested === t ||
    requested.startsWith(`${t}-`) ||
    requested.startsWith(`${t}_`) ||
    requested.startsWith(`mn_prj_${t}_`) ||
    requested.startsWith(`br_${t}_`) ||
    requested.startsWith(`br_mn_prj_${t}_`);

  if (!inScope) {
    return {
      allowed: false,
      reason: `Cross-tenant access denied: tenant_id '${requested}' is outside authenticated tenant '${authenticatedTenantId}' scope. Set NEPHIS_ALLOW_CROSS_TENANT=1 to override.`,
    };
  }

  return { allowed: true };
}
