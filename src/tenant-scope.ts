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

const MAX_TENANT_ID_LENGTH = 128;
const FORBIDDEN_ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|00|0a|0d|25|3f|23)/i;
const FORBIDDEN_CONTROL_OR_SPACE_RE = /[\x01-\x1f\x7f\s]/;
const TENANT_SCOPE_FIELDS = [
  "tenant_id",
  "parent_tenant",
  "source_tenant_id",
  "target_tenant_id",
] as const;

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
  if (requested.length > MAX_TENANT_ID_LENGTH) {
    return {
      error: `Invalid ${fieldName}: exceeds maximum length of ${MAX_TENANT_ID_LENGTH} characters.`,
    };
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

function checkSingleTenantField(
  rawValue: unknown,
  fieldName: string,
  authenticatedTenantId: string | undefined,
  allowCrossTenant: boolean
): TenantScopeDecision {
  const checked = validateTenantIdentifier(rawValue, fieldName);
  if (checked.error) {
    return {
      allowed: false,
      reason: checked.error,
    };
  }

  const requested = checked.value || "";

  // No tenant argument: the gateway derives scope from the API key itself.
  if (!requested) return { allowed: true };

  if (allowCrossTenant) return { allowed: true };

  // Identity lookup is best-effort at startup. Fail closed when it did not
  // resolve, because there is no basis on which to trust a supplied ID.
  const t = (authenticatedTenantId || "").trim();
  if (!t) {
    return {
      allowed: false,
      reason: `Tenant identity could not be resolved; refusing caller-supplied ${fieldName}.`,
    };
  }

  // Mirror the gateway scope rule (nephis-gateway isPostgRESTScopeAllowed):
  // besides the tenant ID itself, IDs namespaced under it are in scope. This
  // covers provisioned legacy tenants (<tenant>-<slug>), Mnemon control-plane
  // project IDs (mn_prj_<tenant>_<slug>) and branch IDs (br_...), which the
  // old exact-match rule falsely rejected even though the gateway allows them.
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
      reason: `Cross-tenant access denied: ${fieldName} '${requested}' is outside authenticated tenant '${t}' scope. Set NEPHIS_ALLOW_CROSS_TENANT=1 to override.`,
    };
  }

  return { allowed: true };
}

export function checkTenantScope(
  args: Record<string, unknown> | undefined,
  authenticatedTenantId: string | undefined,
  allowCrossTenant: boolean
): TenantScopeDecision {
  if (!args) return { allowed: true };
  for (const field of TENANT_SCOPE_FIELDS) {
    if (args[field] !== undefined && args[field] !== null) {
      const decision = checkSingleTenantField(
        args[field],
        field,
        authenticatedTenantId,
        allowCrossTenant
      );
      if (!decision.allowed) {
        return decision;
      }
    }
  }
  return { allowed: true };
}
