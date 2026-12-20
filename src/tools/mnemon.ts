/**
 * Mnemon product tool module for nephis-mcp-server.
 *
 * Adds Wave 9 high-signal endpoints alongside the existing 6-engine DB
 * branching, query, and 1-call reset tools:
 *   - mnemon_db_warm_pool (alias: db_warm_pool) -> GET  /v1/projects/{id}/warm-pool
 *   - mnemon_db_row_diff  (alias: db_row_diff)  -> POST /v1/projects/{id}/branches/{branch}/row-diff
 *
 * Pure TypeScript module (zero external dependencies).
 */

import {
  validateBoundedInteger,
  validateProjectIdentifier,
} from "../security-guards.js";
import { getToolAnnotations, McpToolAnnotations } from "./annotations.js";
import {
  buildDualToolOutput,
  DualToolResult,
} from "./secret-scrubber.js";

const VALID_SQL_TABLE_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}(?:\.[a-zA-Z_][a-zA-Z0-9_]{0,62})?$/;
const VALID_COLLECTION_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
const VALID_REDIS_PATTERN_RE = /^[a-zA-Z0-9_.:/*?-]{1,64}$/;
const VALID_KEY_COL_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

export const MNEMON_WAVE9_TOOL_NAMES = [
  "mnemon_db_warm_pool",
  "mnemon_db_row_diff",
  "mnemon_wal_flush",
] as const;

export const MNEMON_TOOL_ALIASES: Record<string, string> = {
  db_warm_pool: "mnemon_db_warm_pool",
  db_row_diff: "mnemon_db_row_diff",
  db_wal_flush: "mnemon_wal_flush",
};

export interface MnemonToolDefinition {
  name: string;
  description: string;
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
}

export interface MnemonHttpRequest {
  service: "mnemon";
  method: "GET" | "POST";
  endpoint: string;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
}

export const MNEMON_WAVE9_TOOLS: MnemonToolDefinition[] = [
  {
    name: "mnemon_db_warm_pool",
    description:
      "Inspect live Mnemon WarmSchemaPool telemetry for a project (GET /v1/projects/{id}/warm-pool): ready/leased/warming slot counts, measured acquire latencies (null when unmeasured), slot pressure, pool hits/misses, 6-engine breakdown, PostgreSQL logical role hardening, and SQLGate circuit breaker state.",
    annotations: getToolAnnotations("mnemon_db_warm_pool"),
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Mnemon project ID (e.g., mn_prj_...).",
        },
        parent_branch: {
          type: "string",
          description: "Optional parent branch name (defaults to project's primary branch / 'main').",
        },
      },
      required: ["project_id"],
    },
  },
  {
    name: "mnemon_db_row_diff",
    description:
      "Compute a bounded row/document/point/key diff between a Mnemon branch and its parent branch across all 6 engines (POST /v1/projects/{id}/branches/{branch}/row-diff). Enforces SQLGate inspection and caps rows at limit (1..250, default 50).",
    annotations: getToolAnnotations("mnemon_db_row_diff"),
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Mnemon project ID (e.g., mn_prj_...).",
        },
        branch: {
          type: "string",
          description: "Target branch name to compare against parent_branch.",
        },
        parent_branch: {
          type: "string",
          description: "Optional parent branch name (defaults to primary branch / 'main'; must differ from 'branch').",
        },
        table: {
          type: "string",
          description: "SQL table name (or schema.table) for PostgreSQL, MySQL, or SQLite projects.",
        },
        collection: {
          type: "string",
          description: "Collection name for MongoDB or Qdrant projects.",
        },
        key_prefix: {
          type: "string",
          description: "Redis SCAN match pattern (default '*' for Redis projects).",
        },
        key_column: {
          type: "string",
          description: "Optional key column/field used to align rows/documents across branches.",
        },
        limit: {
          type: "number",
          description: "Maximum rows/items to compare per branch (1..250, default: 50).",
        },
      },
      required: ["project_id", "branch"],
    },
  },
  {
    name: "mnemon_wal_flush",
    description:
      "Trigger a Mnemon WAL checkpoint and optional WAL segment archival flush (POST /v1/internal/wal/flush). Returns real checkpointed count, archived_segments count, fs_synced flag, and any checkpoint/archive errors (never fakes success on partial_error).",
    annotations: getToolAnnotations("mnemon_wal_flush"),
    inputSchema: {
      type: "object",
      properties: {
        node_id: {
          type: "string",
          description: "Optional node identifier for flush audit logging.",
        },
        reason: {
          type: "string",
          description: "Optional flush reason (e.g., 'preemption', 'maintenance').",
        },
        checkpoint: {
          type: "boolean",
          description: "Run PostgreSQL CHECKPOINT across running tenant instances (default: true).",
        },
        archive_wal: {
          type: "boolean",
          description: "Archive pending WAL segments to the configured WAL archive directory.",
        },
        admin_secret: {
          type: "string",
          description: "Optional admin secret (defaults to NEPHIS_ADMIN_SECRET env var).",
        },
      },
    },
  },
];

export function buildDbWarmPoolRequest(
  rawArgs: Record<string, unknown>
): { request?: MnemonHttpRequest; error?: string } {
  const projectId = validateProjectIdentifier(rawArgs.project_id, "project_id");
  if (projectId.error || !projectId.value) {
    return { error: projectId.error || "Error: 'project_id' is required." };
  }

  let query = "";
  if (rawArgs.parent_branch !== undefined && rawArgs.parent_branch !== null && rawArgs.parent_branch !== "") {
    const parent = validateProjectIdentifier(rawArgs.parent_branch, "parent_branch");
    if (parent.error) return { error: parent.error };
    if (parent.value) {
      query = `?parent_branch=${encodeURIComponent(parent.value)}`;
    }
  }

  return {
    request: {
      service: "mnemon",
      method: "GET",
      endpoint: `/v1/projects/${encodeURIComponent(projectId.value)}/warm-pool${query}`,
    },
  };
}

export function buildDbRowDiffRequest(
  rawArgs: Record<string, unknown>
): { request?: MnemonHttpRequest; error?: string } {
  const projectId = validateProjectIdentifier(rawArgs.project_id, "project_id");
  if (projectId.error || !projectId.value) {
    return { error: projectId.error || "Error: 'project_id' is required." };
  }
  const branch = validateProjectIdentifier(rawArgs.branch, "branch");
  if (branch.error || !branch.value) {
    return { error: branch.error || "Error: 'branch' is required." };
  }

  const body: Record<string, unknown> = {};

  if (rawArgs.parent_branch !== undefined && rawArgs.parent_branch !== null && rawArgs.parent_branch !== "") {
    const parent = validateProjectIdentifier(rawArgs.parent_branch, "parent_branch");
    if (parent.error) return { error: parent.error };
    if (parent.value === branch.value) {
      return { error: "Error: 'parent_branch' must differ from 'branch'." };
    }
    if (parent.value) body.parent_branch = parent.value;
  }

  if (rawArgs.table !== undefined && rawArgs.table !== null && rawArgs.table !== "") {
    if (typeof rawArgs.table !== "string" || !VALID_SQL_TABLE_RE.test(rawArgs.table.trim())) {
      return {
        error: "Error: 'table' must be a valid SQL identifier (table or schema.table).",
      };
    }
    body.table = rawArgs.table.trim();
  }

  if (rawArgs.collection !== undefined && rawArgs.collection !== null && rawArgs.collection !== "") {
    if (typeof rawArgs.collection !== "string" || !VALID_COLLECTION_RE.test(rawArgs.collection.trim())) {
      return {
        error: "Error: 'collection' must match ^[a-zA-Z0-9_.-]{1,64}$.",
      };
    }
    body.collection = rawArgs.collection.trim();
  }

  if (rawArgs.key_prefix !== undefined && rawArgs.key_prefix !== null && rawArgs.key_prefix !== "") {
    if (typeof rawArgs.key_prefix !== "string" || !VALID_REDIS_PATTERN_RE.test(rawArgs.key_prefix.trim())) {
      return {
        error: "Error: 'key_prefix' must match ^[a-zA-Z0-9_.:/*?-]{1,64}$.",
      };
    }
    body.key_prefix = rawArgs.key_prefix.trim();
  }

  if (rawArgs.key_column !== undefined && rawArgs.key_column !== null && rawArgs.key_column !== "") {
    if (typeof rawArgs.key_column !== "string" || !VALID_KEY_COL_RE.test(rawArgs.key_column.trim())) {
      return {
        error: "Error: 'key_column' must match ^[a-zA-Z0-9_.-]{1,64}$.",
      };
    }
    body.key_column = rawArgs.key_column.trim();
  }

  const limitCheck = validateBoundedInteger(rawArgs.limit, "limit", 1, 250);
  if (limitCheck.error) return { error: limitCheck.error };
  if (limitCheck.value !== undefined) {
    body.limit = limitCheck.value;
  }

  return {
    request: {
      service: "mnemon",
      method: "POST",
      endpoint: `/v1/projects/${encodeURIComponent(projectId.value)}/branches/${encodeURIComponent(branch.value)}/row-diff`,
      body,
    },
  };
}

function extractMnemonErrorText(res: Record<string, unknown>): string | undefined {
  for (const v of [res.error, res.Error, res.stderr]) {
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

function formatMnemonErrorSummary(prefix: string, res: Record<string, unknown>, errText: string): string {
  const errCode = typeof res.error_code === "string" && res.error_code.trim() ? res.error_code.trim() : undefined;
  const reqId = typeof res.request_id === "string" && res.request_id.trim() ? res.request_id.trim() : undefined;
  const retryAfter = res.retry_after !== undefined && res.retry_after !== null ? String(res.retry_after) : undefined;
  const rem = typeof res.remediation === "string" && res.remediation.trim() ? res.remediation.trim() : undefined;
  return (
    `${prefix} FAILED: ${errText.slice(0, 2000)}` +
    (errCode ? ` (error_code=${errCode})` : "") +
    (reqId ? ` [request_id=${reqId}]` : "") +
    (retryAfter ? ` [retry_after=${retryAfter}]` : "") +
    (rem ? ` Remediation: ${rem}` : "")
  );
}

export function formatDbWarmPoolOutput(res: Record<string, unknown>): DualToolResult {
  const errText = extractMnemonErrorText(res);
  if (errText) {
    return buildDualToolOutput(formatMnemonErrorSummary("Mnemon Warm Pool", res, errText), res, {
      isError: true,
      boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
    });
  }
  const projectId = String(res.project_id || "—");
  const parentBranch = String(res.parent_branch || "main");
  const engine = String(res.engine || "—");
  const iso = String(res.isolation_mode || "logical");
  const avgMs =
    typeof res.avg_acquire_ms === "number" ? `${res.avg_acquire_ms}ms` : "—";
  const pressure =
    typeof res.slot_pressure === "number" ? String(res.slot_pressure) : "—";
  const summary =
    `Mnemon Warm Pool (${projectId} @ ${parentBranch}, engine=${engine}, isolation=${iso}): ` +
    `ready=${res.ready ?? 0}, leased=${res.leased ?? 0}, warming=${res.warming ?? 0}, capacity=${res.total_capacity ?? 0}, ` +
    `avg_acquire_ms=${avgMs}, slot_pressure=${pressure}, hits=${res.pool_hits ?? 0}, misses=${res.pool_misses ?? 0}, ` +
    `circuit_tripped=${Boolean(res.circuit_tripped)}.`;
  return buildDualToolOutput(summary, res, {
    boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
  });
}

export function formatDbRowDiffOutput(res: Record<string, unknown>): DualToolResult {
  const errText = extractMnemonErrorText(res);
  if (errText) {
    return buildDualToolOutput(formatMnemonErrorSummary("Mnemon Row Diff", res, errText), res, {
      isError: true,
      boundOptions: { maxStringChars: 2048, maxArrayItems: 100 },
    });
  }
  const projectId = String(res.project_id || "—");
  const engine = String(res.engine || "—");
  const parent = String(res.parent_branch || "main");
  const branch = String(res.branch || "—");
  const target = String(res.target || "—");
  const s = (res.summary && typeof res.summary === "object" ? res.summary : {}) as Record<string, unknown>;
  const summary =
    `Mnemon Row Diff (${projectId} [${engine}] ${parent} -> ${branch}, target=${target}): ` +
    `inserted=${s.inserted ?? 0}, modified=${s.modified ?? 0}, deleted=${s.deleted ?? 0}, ` +
    `unchanged=${s.unchanged ?? 0}, total_compared=${s.total_compared ?? 0}, ` +
    `truncated=${Boolean(res.truncated)}, parent_ms=${res.parent_duration_ms ?? "—"}, branch_ms=${res.branch_duration_ms ?? "—"}.`;
  return buildDualToolOutput(summary, res, {
    boundOptions: { maxStringChars: 2048, maxArrayItems: 100 },
  });
}

export const MNEMON_AUTOFREEZE_TIER_SECONDS = {
  free: 30,
  paid: 60,
  enterprise: 180,
} as const;

export function buildDbWalFlushRequest(
  rawArgs: Record<string, unknown>,
  defaultAdminSecret: string = ""
): { request?: MnemonHttpRequest; error?: string } {
  const body: Record<string, unknown> = {};

  if (rawArgs.node_id !== undefined && rawArgs.node_id !== null && rawArgs.node_id !== "") {
    const nodeCheck = validateProjectIdentifier(rawArgs.node_id, "node_id");
    if (nodeCheck.error) return { error: nodeCheck.error };
    if (nodeCheck.value) body.node_id = nodeCheck.value;
  }

  if (rawArgs.reason !== undefined && rawArgs.reason !== null && rawArgs.reason !== "") {
    if (typeof rawArgs.reason !== "string" || rawArgs.reason.trim().length > 256 || /[\x00-\x1f\x7f]/.test(rawArgs.reason)) {
      return { error: "Error: 'reason' must be a string <= 256 chars without control characters." };
    }
    body.reason = rawArgs.reason.trim();
  }

  if (rawArgs.checkpoint !== undefined) {
    if (typeof rawArgs.checkpoint !== "boolean") {
      return { error: "Error: 'checkpoint' must be a boolean." };
    }
    body.checkpoint = rawArgs.checkpoint;
  }

  if (rawArgs.archive_wal !== undefined) {
    if (typeof rawArgs.archive_wal !== "boolean") {
      return { error: "Error: 'archive_wal' must be a boolean." };
    }
    body.archive_wal = rawArgs.archive_wal;
  }

  const secret =
    typeof rawArgs.admin_secret === "string" && rawArgs.admin_secret.trim()
      ? rawArgs.admin_secret.trim()
      : defaultAdminSecret.trim();
  const headers: Record<string, string> = secret
    ? { "X-Admin-Secret": secret, "X-Admin-Key": secret }
    : {};

  return {
    request: {
      service: "mnemon",
      method: "POST",
      endpoint: "/v1/internal/wal/flush",
      headers,
      body,
    },
  };
}

export function formatDbWalFlushOutput(res: Record<string, unknown>): DualToolResult {
  const status = String(res.status || "—");
  const checkpointed = typeof res.checkpointed === "number" ? res.checkpointed : 0;
  const failed = typeof res.failed === "number" ? res.failed : 0;
  const archivedSegments = typeof res.archived_segments === "number" ? res.archived_segments : 0;
  const archiveFailed = typeof res.archive_failed === "number" ? res.archive_failed : 0;
  const errors = Array.isArray(res.errors) ? res.errors : [];
  const archiveErrors = Array.isArray(res.archive_errors) ? res.archive_errors : [];
  const fsSynced = typeof res.fs_synced === "boolean" ? res.fs_synced : null;

  const errText = extractMnemonErrorText(res);
  const statusLower = status.toLowerCase();
  const isHardError =
    Boolean(errText) ||
    statusLower === "partial_error" ||
    statusLower === "error" ||
    statusLower === "failed" ||
    ((failed > 0 || archiveFailed > 0) && checkpointed === 0 && archivedSegments === 0);

  const firstErrs = [...errors, ...archiveErrors]
    .slice(0, 3)
    .map((e) => (typeof e === "string" ? e : JSON.stringify(e)))
    .filter(Boolean);
  const errDetail = errText || (firstErrs.length > 0 ? firstErrs.join("; ") : "");

  const summary =
    `Mnemon WAL Flush: status=${status}, checkpointed=${checkpointed}, failed=${failed}, ` +
    `archived_segments=${archivedSegments}, archive_failed=${archiveFailed}, fs_synced=${fsSynced ?? "—"}` +
    (errors.length + archiveErrors.length > 0
      ? `, error_count=${errors.length + archiveErrors.length}`
      : "") +
    (errDetail ? ` | Error: ${errDetail.slice(0, 1000)}` : "") +
    `.`;

  return buildDualToolOutput(
    summary,
    {
      ...res,
      status,
      checkpointed,
      failed,
      archived_segments: archivedSegments,
      archive_failed: archiveFailed,
      errors,
      archive_errors: archiveErrors,
      fs_synced: fsSynced,
    },
    { isError: isHardError, boundOptions: { maxStringChars: 2048, maxArrayItems: 64 } }
  );
}

export function buildAutofreezePolicyRequest(
  rawArgs: Record<string, unknown>,
  defaultAdminSecret: string = ""
): { request?: MnemonHttpRequest; error?: string } {
  const rawProjectId = rawArgs.project_id ?? rawArgs.tenant_id;
  const hasProject =
    rawProjectId !== undefined && rawProjectId !== null && String(rawProjectId).trim() !== "";

  const hasMutation =
    rawArgs.auto_freeze_enabled !== undefined ||
    rawArgs.idle_timeout_seconds !== undefined ||
    rawArgs.idle_freeze_seconds !== undefined ||
    rawArgs.tier !== undefined;

  if (!hasProject) {
    if (hasMutation) {
      return {
        error: "Error: 'project_id' is required to update a project's autofreeze policy; omit mutation args to read fleet autofreeze stats.",
      };
    }
    const secret =
      typeof rawArgs.admin_secret === "string" && rawArgs.admin_secret.trim()
        ? rawArgs.admin_secret.trim()
        : defaultAdminSecret.trim();
    const headers: Record<string, string> = secret
      ? { "X-Admin-Secret": secret, "X-Admin-Key": secret }
      : {};
    return {
      request: {
        service: "mnemon",
        method: "GET",
        endpoint: "/v1/admin/autofreeze/stats",
        headers,
      },
    };
  }

  const projectCheck = validateProjectIdentifier(rawProjectId, "project_id");
  if (projectCheck.error || !projectCheck.value) {
    return { error: projectCheck.error || "Error: invalid 'project_id'." };
  }

  if (!hasMutation) {
    return {
      request: {
        service: "mnemon",
        method: "GET",
        endpoint: `/v1/projects/${encodeURIComponent(projectCheck.value)}/autofreeze`,
      },
    };
  }

  let idleSeconds: number | undefined;
  const rawIdle = rawArgs.idle_timeout_seconds ?? rawArgs.idle_freeze_seconds;
  if (rawIdle !== undefined && rawIdle !== null && rawIdle !== "") {
    const idleCheck = validateBoundedInteger(rawIdle, "idle_timeout_seconds", 0, 86400);
    if (idleCheck.error) return { error: idleCheck.error };
    idleSeconds = idleCheck.value;
  } else if (typeof rawArgs.tier === "string" && rawArgs.tier.trim()) {
    const tierNorm = rawArgs.tier.trim().toLowerCase();
    if (tierNorm === "free" || tierNorm === "paid" || tierNorm === "enterprise") {
      idleSeconds = MNEMON_AUTOFREEZE_TIER_SECONDS[tierNorm];
    } else {
      return { error: `Error: invalid 'tier' '${rawArgs.tier}'. Allowed: free (30s), paid (60s), enterprise (180s).` };
    }
  }

  const enabled =
    rawArgs.auto_freeze_enabled !== undefined
      ? Boolean(rawArgs.auto_freeze_enabled)
      : true;

  const body: Record<string, unknown> = {
    auto_freeze_enabled: enabled,
  };
  if (idleSeconds !== undefined) {
    body.idle_timeout_seconds = idleSeconds;
  }

  return {
    request: {
      service: "mnemon",
      method: "POST",
      endpoint: `/v1/projects/${encodeURIComponent(projectCheck.value)}/autofreeze`,
      body,
    },
  };
}

export function formatAutofreezePolicyOutput(res: Record<string, unknown>): DualToolResult {
  const errText = extractMnemonErrorText(res);
  if (errText) {
    return buildDualToolOutput(formatMnemonErrorSummary("Mnemon Autofreeze Policy", res, errText), res, {
      isError: true,
      boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
    });
  }
  const projectId = typeof res.project_id === "string" ? res.project_id : undefined;
  const idle = typeof res.idle_timeout_seconds === "number" ? res.idle_timeout_seconds : null;
  const tierLabel =
    idle === 30 ? "free (30s)" : idle === 60 ? "paid (60s)" : idle === 180 ? "enterprise (180s)" : idle !== null ? `custom (${idle}s)` : "—";

  const summary = projectId
    ? `Mnemon Autofreeze Policy (${projectId}): enabled=${res.auto_freeze_enabled ?? "—"}, idle_timeout_seconds=${idle ?? "—"} [${tierLabel}], configured=${res.configured ?? "—"}.`
    : `Mnemon Autofreeze Stats: enabled_projects=${res.autofreeze_enabled_projects ?? "—"}, total_projects=${res.total_projects ?? "—"}.`;

  return buildDualToolOutput(
    summary,
    {
      ...res,
      ...(idle !== null ? { autofreeze_tier_label: tierLabel } : {}),
    },
    { boundOptions: { maxStringChars: 2048, maxArrayItems: 64 } }
  );
}
