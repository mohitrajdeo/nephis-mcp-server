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
import { validateBoundedInteger, validateProjectIdentifier, } from "../security-guards.js";
import { getToolAnnotations } from "./annotations.js";
import { buildDualToolOutput, } from "./secret-scrubber.js";
import { getAuthenticatedTenantId } from "../http.js";
import { buildMongoShellQuery, buildRlsPolicySql, validateQdrantPath, validateRfc3339Timestamp, validateRlsExpression, } from "../security-guards.js";
import { buildSchemaPoolStatusRequest, buildWarmSchemaPoolRequest, } from "./course-labs.js";
const VALID_SQL_TABLE_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}(?:\.[a-zA-Z_][a-zA-Z0-9_]{0,62})?$/;
const VALID_COLLECTION_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
const VALID_REDIS_PATTERN_RE = /^[a-zA-Z0-9_.:/*?-]{1,64}$/;
const VALID_KEY_COL_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
export const MNEMON_WAVE9_TOOL_NAMES = [
    "mnemon_db_warm_pool",
    "mnemon_db_row_diff",
    "mnemon_wal_flush",
];
export const MNEMON_TOOL_ALIASES = {
    db_warm_pool: "mnemon_db_warm_pool",
    db_row_diff: "mnemon_db_row_diff",
    db_wal_flush: "mnemon_wal_flush",
};
export const MNEMON_WAVE9_TOOLS = [
    {
        name: "mnemon_db_warm_pool",
        description: "Inspect live Mnemon WarmSchemaPool telemetry for a project (GET /v1/projects/{id}/warm-pool): ready/leased/warming slot counts, measured acquire latencies (null when unmeasured), slot pressure, pool hits/misses, 6-engine breakdown, PostgreSQL logical role hardening, and SQLGate circuit breaker state.",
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
        description: "Compute a bounded row/document/point/key diff between a Mnemon branch and its parent branch across all 6 engines (POST /v1/projects/{id}/branches/{branch}/row-diff). Enforces SQLGate inspection and caps rows at limit (1..250, default 50).",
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
        description: "Trigger a Mnemon WAL checkpoint and optional WAL segment archival flush (POST /v1/internal/wal/flush). Returns real checkpointed count, archived_segments count, fs_synced flag, and any checkpoint/archive errors (never fakes success on partial_error).",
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
export function buildDbWarmPoolRequest(rawArgs) {
    const projectId = validateProjectIdentifier(rawArgs.project_id, "project_id");
    if (projectId.error || !projectId.value) {
        return { error: projectId.error || "Error: 'project_id' is required." };
    }
    let query = "";
    if (rawArgs.parent_branch !== undefined && rawArgs.parent_branch !== null && rawArgs.parent_branch !== "") {
        const parent = validateProjectIdentifier(rawArgs.parent_branch, "parent_branch");
        if (parent.error)
            return { error: parent.error };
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
export function buildDbRowDiffRequest(rawArgs) {
    const projectId = validateProjectIdentifier(rawArgs.project_id, "project_id");
    if (projectId.error || !projectId.value) {
        return { error: projectId.error || "Error: 'project_id' is required." };
    }
    const branch = validateProjectIdentifier(rawArgs.branch, "branch");
    if (branch.error || !branch.value) {
        return { error: branch.error || "Error: 'branch' is required." };
    }
    const body = {};
    if (rawArgs.parent_branch !== undefined && rawArgs.parent_branch !== null && rawArgs.parent_branch !== "") {
        const parent = validateProjectIdentifier(rawArgs.parent_branch, "parent_branch");
        if (parent.error)
            return { error: parent.error };
        if (parent.value === branch.value) {
            return { error: "Error: 'parent_branch' must differ from 'branch'." };
        }
        if (parent.value)
            body.parent_branch = parent.value;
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
    if (limitCheck.error)
        return { error: limitCheck.error };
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
export function formatDbWarmPoolOutput(res) {
    const projectId = String(res.project_id || "—");
    const parentBranch = String(res.parent_branch || "main");
    const engine = String(res.engine || "—");
    const iso = String(res.isolation_mode || "logical");
    const avgMs = typeof res.avg_acquire_ms === "number" ? `${res.avg_acquire_ms}ms` : "—";
    const pressure = typeof res.slot_pressure === "number" ? String(res.slot_pressure) : "—";
    const summary = `Mnemon Warm Pool (${projectId} @ ${parentBranch}, engine=${engine}, isolation=${iso}): ` +
        `ready=${res.ready ?? 0}, leased=${res.leased ?? 0}, warming=${res.warming ?? 0}, capacity=${res.total_capacity ?? 0}, ` +
        `avg_acquire_ms=${avgMs}, slot_pressure=${pressure}, hits=${res.pool_hits ?? 0}, misses=${res.pool_misses ?? 0}, ` +
        `circuit_tripped=${Boolean(res.circuit_tripped)}.`;
    return buildDualToolOutput(summary, res, {
        boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
    });
}
export function formatDbRowDiffOutput(res) {
    const projectId = String(res.project_id || "—");
    const engine = String(res.engine || "—");
    const parent = String(res.parent_branch || "main");
    const branch = String(res.branch || "—");
    const target = String(res.target || "—");
    const s = (res.summary && typeof res.summary === "object" ? res.summary : {});
    const summary = `Mnemon Row Diff (${projectId} [${engine}] ${parent} -> ${branch}, target=${target}): ` +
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
};
export function buildDbWalFlushRequest(rawArgs, defaultAdminSecret = "") {
    const body = {};
    if (rawArgs.node_id !== undefined && rawArgs.node_id !== null && rawArgs.node_id !== "") {
        const nodeCheck = validateProjectIdentifier(rawArgs.node_id, "node_id");
        if (nodeCheck.error)
            return { error: nodeCheck.error };
        if (nodeCheck.value)
            body.node_id = nodeCheck.value;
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
    const secret = typeof rawArgs.admin_secret === "string" && rawArgs.admin_secret.trim()
        ? rawArgs.admin_secret.trim()
        : defaultAdminSecret.trim();
    const headers = secret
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
export function formatDbWalFlushOutput(res) {
    const status = String(res.status || "—");
    const checkpointed = typeof res.checkpointed === "number" ? res.checkpointed : 0;
    const failed = typeof res.failed === "number" ? res.failed : 0;
    const archivedSegments = typeof res.archived_segments === "number" ? res.archived_segments : 0;
    const archiveFailed = typeof res.archive_failed === "number" ? res.archive_failed : 0;
    const errors = Array.isArray(res.errors) ? res.errors : [];
    const archiveErrors = Array.isArray(res.archive_errors) ? res.archive_errors : [];
    const fsSynced = typeof res.fs_synced === "boolean" ? res.fs_synced : null;
    const isHardError = status === "partial_error" ||
        ((failed > 0 || archiveFailed > 0) && checkpointed === 0 && archivedSegments === 0);
    const summary = `Mnemon WAL Flush: status=${status}, checkpointed=${checkpointed}, failed=${failed}, ` +
        `archived_segments=${archivedSegments}, archive_failed=${archiveFailed}, fs_synced=${fsSynced ?? "—"}` +
        (errors.length + archiveErrors.length > 0
            ? `, error_count=${errors.length + archiveErrors.length}`
            : "") +
        `.`;
    return buildDualToolOutput(summary, {
        ...res,
        status,
        checkpointed,
        failed,
        archived_segments: archivedSegments,
        archive_failed: archiveFailed,
        errors,
        archive_errors: archiveErrors,
        fs_synced: fsSynced,
    }, { isError: isHardError, boundOptions: { maxStringChars: 2048, maxArrayItems: 64 } });
}
export function buildAutofreezePolicyRequest(rawArgs, defaultAdminSecret = "") {
    const rawProjectId = rawArgs.project_id ?? rawArgs.tenant_id;
    const hasProject = rawProjectId !== undefined && rawProjectId !== null && String(rawProjectId).trim() !== "";
    const hasMutation = rawArgs.auto_freeze_enabled !== undefined ||
        rawArgs.idle_timeout_seconds !== undefined ||
        rawArgs.idle_freeze_seconds !== undefined ||
        rawArgs.tier !== undefined;
    if (!hasProject) {
        if (hasMutation) {
            return {
                error: "Error: 'project_id' is required to update a project's autofreeze policy; omit mutation args to read fleet autofreeze stats.",
            };
        }
        const secret = typeof rawArgs.admin_secret === "string" && rawArgs.admin_secret.trim()
            ? rawArgs.admin_secret.trim()
            : defaultAdminSecret.trim();
        const headers = secret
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
    let idleSeconds;
    const rawIdle = rawArgs.idle_timeout_seconds ?? rawArgs.idle_freeze_seconds;
    if (rawIdle !== undefined && rawIdle !== null && rawIdle !== "") {
        const idleCheck = validateBoundedInteger(rawIdle, "idle_timeout_seconds", 0, 86400);
        if (idleCheck.error)
            return { error: idleCheck.error };
        idleSeconds = idleCheck.value;
    }
    else if (typeof rawArgs.tier === "string" && rawArgs.tier.trim()) {
        const tierNorm = rawArgs.tier.trim().toLowerCase();
        if (tierNorm === "free" || tierNorm === "paid" || tierNorm === "enterprise") {
            idleSeconds = MNEMON_AUTOFREEZE_TIER_SECONDS[tierNorm];
        }
        else {
            return { error: `Error: invalid 'tier' '${rawArgs.tier}'. Allowed: free (30s), paid (60s), enterprise (180s).` };
        }
    }
    const enabled = rawArgs.auto_freeze_enabled !== undefined
        ? Boolean(rawArgs.auto_freeze_enabled)
        : true;
    const body = {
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
export function formatAutofreezePolicyOutput(res) {
    const projectId = typeof res.project_id === "string" ? res.project_id : undefined;
    const idle = typeof res.idle_timeout_seconds === "number" ? res.idle_timeout_seconds : null;
    const tierLabel = idle === 30 ? "free (30s)" : idle === 60 ? "paid (60s)" : idle === 180 ? "enterprise (180s)" : idle !== null ? `custom (${idle}s)` : "—";
    const summary = projectId
        ? `Mnemon Autofreeze Policy (${projectId}): enabled=${res.auto_freeze_enabled ?? "—"}, idle_timeout_seconds=${idle ?? "—"} [${tierLabel}], configured=${res.configured ?? "—"}.`
        : `Mnemon Autofreeze Stats: enabled_projects=${res.autofreeze_enabled_projects ?? "—"}, total_projects=${res.total_projects ?? "—"}.`;
    return buildDualToolOutput(summary, {
        ...res,
        ...(idle !== null ? { autofreeze_tier_label: tierLabel } : {}),
    }, { boundOptions: { maxStringChars: 2048, maxArrayItems: 64 } });
}
// ---------------------------------------------------------------------------
// Mnemon Database, Branching, SQL & WarmSchemaPool Tool Schemas + Handlers
// ---------------------------------------------------------------------------
export const MNEMON_TOOLS = [
    {
        name: "mnemon_metrics_catalog",
        description: "Mnemon inventory metrics: project, branch and snapshot counts with value, unit, observed_at, source and stale state.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "mnemon_metrics_branches",
        description: "Per-branch timeline metrics: branch IDs, parents, states, LSNs, age in seconds and creation timestamps.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "mnemon_metrics_snapshots",
        description: "Snapshot inventory with measured size_mb, LSN and created_at timestamps.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "mnemon_project_metrics",
        description: "Measured values for one Mnemon project including branch and snapshot counts with provenance.",
        inputSchema: { type: "object", properties: { project_id: { type: "string", description: "Target project ID" } }, required: ["project_id"] },
    },
    {
        name: "mnemon_create_tenant",
        description: "Provision a new serverless database tenant across PostgreSQL 16, MySQL/MariaDB 10.11, MongoDB 8.0, Redis 7.2, SQLite 3.45, or Qdrant Vector. Defaults to 256 MB lab PG reservation; pass expires_at (RFC3339 UTC) or ttl_seconds on ephemeral lab DBs so ReapFailedOrExpiredProjects reclaims capacity automatically.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                engine: { type: "string", enum: ["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"], description: "Storage engine (default: postgres)" },
                memory_mb: { type: "number", description: "Memory limit in MB (default: 256)" },
                vcpus: { type: "number", description: "vCPU quota (default: 2)" },
                port: { type: "number", description: "Custom port (0 = auto)" },
                expires_at: { type: "string", description: "Optional RFC3339 UTC expiry timestamp (persisted into metadata.expires_at for automatic reaping)" },
                ttl_seconds: { type: "number", description: "Optional TTL in seconds (60-2592000) converted to metadata.expires_at for ephemeral lab DBs" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_delete_tenant",
        description: "Delete a provisioned serverless database tenant and release its resources.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier to delete" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_redis_command",
        description: "Execute an atomic Redis command (GET, SET, INCR, HSET, EXPIRE) via Unix domain socket (/run/mnemon/redis/<tenant>.sock) or TCP bridge with latency.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                command: { type: "string", description: "Redis command to execute (e.g. GET, SET, INCR, HSET, EXPIRE)" },
                args: { type: "array", items: { type: "string" }, description: "Command arguments" },
            },
            required: ["tenant_id", "command"],
        },
    },
    {
        name: "mnemon_mongo_query",
        description: "Query or mutate a MongoDB collection with zero-copy WiredTiger B-Tree storage isolation.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                collection: { type: "string", description: "MongoDB collection name" },
                action: { type: "string", enum: ["find", "findOne", "insertOne", "insertMany", "aggregate", "count"], description: "Action to execute (default: find)" },
                filter: { type: "object", description: "BSON/JSON query filter" },
                projection: { type: "object", description: "Field projection specification" },
                pipeline: { type: "array", description: "Aggregation pipeline stages" },
                document: { type: "object", description: "Document to insert" },
                documents: { type: "array", description: "Documents to insert" },
            },
            required: ["tenant_id", "collection"],
        },
    },
    {
        name: "mnemon_vector_search",
        description: "Execute SIMD-accelerated HNSW vector similarity search on Qdrant with optional scalar/binary quantization.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                collection: { type: "string", description: "Vector collection name" },
                vector: { type: "array", items: { type: "number" }, description: "Float embedding vector" },
                limit: { type: "number", description: "Max nearest neighbors to return (default: 10)" },
                filter: { type: "object", description: "Optional metadata payload filter" },
                with_payload: { type: "boolean", description: "Return point payload metadata (default: true)" },
            },
            required: ["tenant_id", "collection", "vector"],
        },
    },
    {
        name: "mnemon_vector_upsert",
        description: "Upsert vector embeddings and associated payload metadata into a Qdrant vector collection.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                collection: { type: "string", description: "Vector collection name" },
                points: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            id: { description: "Point identifier (string or number)" },
                            vector: { type: "array", items: { type: "number" } },
                            payload: { type: "object" },
                        },
                        required: ["id", "vector"],
                    },
                    description: "List of vector points to upsert",
                },
            },
            required: ["tenant_id", "collection", "points"],
        },
    },
    {
        name: "mnemon_sqlite_query",
        description: "Execute embedded SQL on an isolated single-file zero-daemon SQLite branch (FICLONE copy-on-write; idle pricing per live rate card).",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                query: { type: "string", description: "SQL query to execute" },
            },
            required: ["tenant_id", "query"],
        },
    },
    {
        name: "mnemon_list_tenants",
        description: "List active database tenants across all 6 engines (Postgres, MySQL, Mongo, Redis, SQLite, Qdrant), clusters, and copy-on-write branches with replication and fork telemetry.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Optional tenant filter" },
            },
        },
    },
    {
        name: "mnemon_create_branch",
        description: "Fork a copy-on-write database branch across PostgreSQL, MySQL, MariaDB, MongoDB, Redis, SQLite, or Qdrant. Supports tiered isolation_mode ('logical' for all tiers; 'process' for paid tiers only, rejected with 402/403 on free tier).",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant/cluster identifier (sent as parent_tenant for sqlite/redis/mongodb/qdrant)" },
                new_branch: { type: "string", description: "Name for the new branch (e.g. 'feature-migration')" },
                parent_branch: { type: "string", default: "main", description: "Parent branch name (default: 'main')" },
                engine: { type: "string", enum: ["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"], default: "postgres", description: "Storage engine (default: postgres)" },
                branch: { type: "string", description: "Alias for new_branch" },
                branch_id: { type: "string", description: "Alias for new_branch" },
                target_lsn: { type: "number", description: "Optional WAL LSN for fork (postgres)" },
                isolation_mode: { type: "string", enum: ["logical", "process"], default: "logical", description: "Isolation mode: 'logical' (default, schema/namespace isolation, all tiers; 'database' aliases to 'logical') or 'process' (physical CoW + dedicated process, paid tiers only; free tier returns 402/403)" },
                ttl_seconds: { type: "number", description: "Optional ephemeral branch TTL in seconds (60-2592000)" },
                expires_at: { type: "string", description: "Optional RFC3339 UTC expiry timestamp for ephemeral branch reaping" },
            },
            required: ["tenant_id", "new_branch"],
        },
    },
    {
        name: "mnemon_promote_branch",
        description: "Promote a preview/ephemeral database branch to primary production root with atomic pointer swap.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                branch_id: { type: "string", description: "Branch ID to promote to primary root" },
            },
            required: ["tenant_id", "branch_id"],
        },
    },
    {
        name: "mnemon_reset_branch",
        description: "Reset an ephemeral database branch back to its parent snapshot, wiping all test mutations.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                branch_id: { type: "string", description: "Branch ID to reset" },
            },
            required: ["tenant_id", "branch_id"],
        },
    },
    {
        name: "mnemon_diff_branch",
        description: "Inspect SQL DDL schema diff and migration script between a branch and its parent.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                branch_id: { type: "string", description: "Branch ID to diff" },
                parent_branch: { type: "string", description: "Parent branch (default: 'main')" },
            },
            required: ["tenant_id", "branch_id"],
        },
    },
    {
        name: "mnemon_execute_sql",
        description: "Execute SQL via Mnemon unified SQL route (POST /v1/projects/{id}/sql for postgres, mysql, sqlite with branch or branch_id) or legacy /v1/tenants/sql for tenant-scoped Postgres. Tenant ownership is enforced server-side.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant or project identifier (mn_prj_... uses unified /v1/projects/{id}/sql)" },
                project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...) to route through unified POST /v1/projects/{id}/sql" },
                branch: { type: "string", description: "Optional branch name (alias: branch_id; default: 'main')" },
                branch_id: { type: "string", description: "Optional branch ID alias for 'branch'" },
                engine: { type: "string", enum: ["postgres", "mysql", "sqlite"], description: "Optional SQL engine hint for unified SQL route (postgres, mysql, sqlite)" },
                query: { type: "string", description: "SQL query statement to execute" },
            },
            required: ["tenant_id", "query"],
        },
    },
    {
        name: "mnemon_mysql_query",
        description: "Execute SQL on a MySQL/MariaDB tenant provisioned with engine 'mysql' or 'mariadb'. Tenant ownership is enforced server-side.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "MySQL tenant identifier" },
                project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); when given, the MySQL project query route is used" },
                query: { type: "string", description: "SQL query statement to execute" },
            },
            required: ["tenant_id", "query"],
        },
    },
    {
        name: "mnemon_get_schema",
        description: "Introspect database schema tables, column types, and primary key constraints.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_configure_scaling",
        description: "Configure Aurora Serverless v2 / Neon ACU scaling limits (min ACU, max ACU, scale-to-zero timeout).",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                min_acu: { type: "number", description: "Minimum ACU capacity (e.g. 0.0 for scale-to-zero)" },
                max_acu: { type: "number", description: "Maximum ACU capacity (e.g. 16.0 or 128.0)" },
                idle_timeout_sec: { type: "number", description: "Inactivity seconds before scaling to zero (default: 300)" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_configure_pooler",
        description: "Inspect or configure PgBouncer connection pooling mode and max connection limits.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                pool_mode: { type: "string", enum: ["transaction", "session"], description: "Pooling mode" },
                max_pool_size: { type: "number", description: "Maximum pooled backend connections" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_manage_extensions",
        description: "Manage PostgreSQL extensions (vector, pg_search, postgis, uuid-ossp).",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                action: { type: "string", enum: ["list", "enable", "disable"], description: "Action to perform" },
                name: { type: "string", description: "Extension name (for enable/disable)" },
            },
            required: ["tenant_id", "action"],
        },
    },
    {
        name: "mnemon_get_slow_queries",
        description: "Inspect slow query execution diagnostics, call frequencies, and buffer cache hit rates.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_time_travel",
        description: "[DEPRECATED] Removed in Wave 1/2. Use mnemon_create_snapshot, mnemon_restore_snapshot, or mnemon_create_branch instead.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                target_time: { type: "string", description: "ISO 8601 target timestamp (e.g., 2026-11-15T01:00:00Z)" },
                target_lsn: { type: "number", description: "Numeric WAL Log Sequence Number" },
                target_branch: { type: "string", description: "Target branch name to instantiate (default: time-travel)" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_branch_lineage",
        description: "Inspect the visual DAG ancestry and branch lineage tree of CoW database branches.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_reconcile_schema",
        description: "Perform 3-way schema reconciliation and migration dry-run before merging an ephemeral branch into target.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); used for the control-plane reconcile route" },
                branch: { type: "string", description: "Source branch identifier to reconcile" },
                target_branch: { type: "string", description: "Target branch to reconcile against (default: main)" },
            },
            required: ["tenant_id", "branch"],
        },
    },
    {
        name: "mnemon_query_advisor",
        description: "Inspect slow query execution plans, automated FinOps index recommendations, and circuit breaker health.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_create_snapshot",
        description: "Create a persistent point-in-time storage snapshot of a database cluster branch.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); used for the control-plane snapshots fallback" },
                name: { type: "string", description: "Optional snapshot identifier label" },
                branch_id: { type: "string", description: "Branch to snapshot (default: main)" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_list_snapshots",
        description: "List all persistent snapshots taken on a database cluster.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                project_id: { type: "string", description: "Optional Mnemon project ID (mn_prj_...); used for the control-plane snapshots fallback" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_restore_snapshot",
        description: "Restore a Mnemon project snapshot via POST /v1/projects/{id}/snapshots/{snapshot_id}/restore across supported engines (postgres, mysql, sqlite, redis, mongodb, qdrant).",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target Mnemon project or tenant identifier" },
                tenant_id: { type: "string", description: "Alias for project_id" },
                snapshot_id: { type: "string", description: "Snapshot identifier to restore" },
                target_branch: { type: "string", description: "Optional destination branch name for restored snapshot" },
                engine: {
                    type: "string",
                    enum: ["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"],
                    description: "Optional database engine override",
                },
            },
            required: ["snapshot_id"],
        },
    },
    {
        name: "mnemon_cdc_stats",
        description: "Inspect PostgreSQL real-time Change Data Capture (CDC) streaming stats, buffer saturation, and subscriber lag.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_import_database",
        description: "Initiate a database migration/import from Neon, Supabase, or AWS RDS.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Destination database tenant identifier" },
                source_url: { type: "string", description: "Source PostgreSQL connection URI" },
            },
            required: ["tenant_id", "source_url"],
        },
    },
    {
        name: "mnemon_import_status",
        description: "Query current progress, replication lag, and dual-write replication status of active database import.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_import_cutover",
        description: "Execute cutover, routing all connection pool traffic to Mnemon-DB.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_vector_quantize",
        description: "Configure pgvector + HNSW-PQ vector quantization with disk-spill indexing for billion-vector search.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
                table: { type: "string", description: "Target vector table" },
                column: { type: "string", description: "Target vector embedding column" },
                dimensions: { type: "number", description: "Vector dimensions (default: 1536)" },
                quantization_type: { type: "string", enum: ["PQ", "SQ", "BINARY"], description: "Quantization algorithm (default: PQ)" },
                disk_spill: { type: "boolean", description: "Enable disk-spill indexing for RAM conservation" },
            },
            required: ["tenant_id", "table", "column"],
        },
    },
    {
        name: "mnemon_vector_stats",
        description: "Inspect vector index memory savings, quantization ratios, and disk usage across pgvector tables.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Database tenant identifier" },
            },
            required: ["tenant_id"],
        },
    },
    {
        name: "mnemon_admin_kill_query",
        description: "Emergency termination of an active query/operation via POST /v1/admin/queries/kill: accepts pid (Postgres/MySQL), op_id (MongoDB), or client_id (Redis), plus optional branch, engine, project_id, query_id, or duration_sec.",
        inputSchema: {
            type: "object",
            properties: {
                pid: { type: "number", description: "PostgreSQL or MySQL backend process/connection ID" },
                op_id: { type: "string", description: "MongoDB operation ID (op_id)" },
                client_id: { type: "string", description: "Redis client ID (client_id)" },
                branch: { type: "string", description: "Optional database branch name" },
                project_id: { type: "string", description: "Optional project or tenant identifier" },
                tenant_id: { type: "string", description: "Optional alias for project_id" },
                engine: {
                    type: "string",
                    enum: ["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"],
                    description: "Optional database engine",
                },
                query_id: { type: "string", description: "Optional query identifier" },
                duration_sec: { type: "number", description: "Kill queries running longer than this duration (seconds)" },
                admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
            },
        },
    },
    {
        name: "mnemon_admin_reap_branches",
        description: "Prune and reclaim storage extents from orphaned ephemeral sandbox or pull-request branches.",
        inputSchema: {
            type: "object",
            properties: {
                max_age_hours: { type: "number", description: "Reap branches older than this threshold in hours (default: 24)" },
                dry_run: { type: "boolean", description: "Dry run preview mode without actual extent deletion" },
            },
        },
    },
    {
        name: "mnemon_clone_vector",
        description: "pgvector HNSW index clone: Duplicates vector index graphs across branches using XFS/Btrfs zero-copy reflink extents.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project / tenant ID" },
                branch: { type: "string", description: "New branch name for the cloned vector collection/index" },
                index_name: { type: "string", description: "pgvector HNSW index name" },
                isolation_mode: { type: "string", enum: ["logical", "process"], default: "logical", description: "Isolation mode: 'logical' (default, all tiers) or 'process' (paid tiers only)" },
            },
            required: ["project_id", "branch", "index_name"],
        },
    },
    {
        name: "mnemon_autofreeze_policy",
        description: "Inspect or configure Mnemon project autofreeze policy (GET/POST /v1/projects/{id}/autofreeze) or fleet stats (GET /v1/admin/autofreeze/stats when project_id is omitted). Supports tier defaults (free=30s, paid=60s, enterprise=180s).",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID (omit to read fleet autofreeze stats)" },
                auto_freeze_enabled: { type: "boolean", description: "Enable or disable automatic idle freezing for the project" },
                idle_timeout_seconds: { type: "number", description: "Inactivity seconds before auto-freezing (tier defaults: 30s free, 60s paid, 180s enterprise)" },
                tier: { type: "string", enum: ["free", "paid", "enterprise"], description: "Optional tier shorthand (free=30s, paid=60s, enterprise=180s)" },
            },
        },
    },
    {
        name: "mnemon_wal_rewind",
        description: "Point-in-Time Recovery & WAL rewind: request an isolated PostgreSQL branch from a historical timestamp or LSN.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Optional sandbox ID to rewind" },
                project_id: { type: "string", description: "Optional project ID" },
                target_time: { type: "string", description: "Target ISO-8601 UTC timestamp to rewind to" },
                target_lsn: { type: "string", description: "Target PostgreSQL WAL LSN position" },
            },
        },
    },
    {
        name: "mnemon_rls_policy",
        description: "Configure PostgreSQL Row-Level Security (RLS) tenant isolation policies on a table to guarantee zero cross-tenant data leakage.",
        inputSchema: {
            type: "object",
            properties: {
                tenant_id: { type: "string", description: "Target tenant or database ID" },
                table: { type: "string", description: "Database table to secure with RLS" },
                policy_name: { type: "string", description: "Custom policy name (default: tenant_isolation_<table_name>)" },
                expression: { type: "string", description: "RLS SQL check expression (default: tenant_id = current_setting('app.current_tenant', true))" },
                action: { type: "string", enum: ["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"], default: "ALL", description: "SQL action covered by the policy" },
            },
            required: ["tenant_id", "table"],
        },
    },
    {
        name: "mnemon_mysql_tables",
        description: "List tables and columns in a Mnemon MySQL project.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "mnemon_sqlite_tables",
        description: "List tables and columns in a Mnemon SQLite project.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "mnemon_mongodb_collections",
        description: "List collections in a Mnemon MongoDB project.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "mnemon_qdrant_collections",
        description: "List collections in a Mnemon Qdrant vector project.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "mnemon_qdrant_query",
        description: "Execute a Qdrant REST/query operation on a Mnemon Qdrant project.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                query: { type: "string", description: "Optional query string (e.g. GET /collections)" },
                method: { type: "string", description: "HTTP method (GET, POST, PUT, DELETE)" },
                path: { type: "string", description: "Qdrant API path (e.g. /collections)" },
                body: { type: "object", description: "Optional JSON body" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "mnemon_project_mysql_query",
        description: "Execute a SQL query on a Mnemon MySQL project via /v1/projects/{id}/mysql/query.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                query: { type: "string", description: "SQL query to execute" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id", "query"],
        },
    },
    {
        name: "mnemon_project_sqlite_query",
        description: "Execute a SQL query on a Mnemon SQLite project via /v1/projects/{id}/sqlite/query.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                query: { type: "string", description: "SQL query to execute" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id", "query"],
        },
    },
    {
        name: "mnemon_project_mongodb_query",
        description: "Execute a query on a Mnemon MongoDB project via /v1/projects/{id}/mongodb/query.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                query: { type: "string", description: "MongoDB query/command JSON or expression" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id", "query"],
        },
    },
    {
        name: "mnemon_project_redis_command",
        description: "Execute a Redis command on a Mnemon Redis project via /v1/projects/{id}/redis/command.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                command: { description: "Redis command string or array of args (e.g. ['PING'])" },
                branch: { type: "string", description: "Optional branch name" },
            },
            required: ["project_id", "command"],
        },
    },
    {
        name: "mnemon_warm_schema_pool",
        description: "Pre-warm Mnemon WarmSchemaPool logical schemas for a project via POST /v1/projects/{id}/schema-pool/warm so student lab branches claim ready schemas without cold DDL latency.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
                target_size: {
                    type: "integer",
                    minimum: 1,
                    maximum: 500,
                    description: "Target number of pre-warmed logical schemas in the pool (1-500)",
                },
                parent_branch: { type: "string", description: "Optional parent branch to clone schema structure from (default: 'main')" },
                ttl_seconds: {
                    type: "integer",
                    minimum: 60,
                    maximum: 86400,
                    description: "Optional TTL in seconds for pooled warm schemas (60-86400)",
                },
                engine: {
                    type: "string",
                    description: "Optional database engine (e.g. 'postgres', 'mysql', 'sqlite', 'mongodb', 'redis', 'qdrant')",
                },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "mnemon_schema_pool_status",
        description: "Inspect live Mnemon WarmSchemaPool status (ready, claimed, warming counts and capacity) via GET /v1/projects/{id}/schema-pool.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Mnemon project ID" },
            },
            required: ["project_id"],
        },
    },
    ...MNEMON_WAVE9_TOOLS,
];
export async function handleMnemonTool(name, args, ctx) {
    const { callMnemonApi, dispatchCourseLabRequest, getAdminSecret, isHttpApiError, normalizeIsolationMode, McpApiError, } = ctx;
    const authenticatedTenantId = getAuthenticatedTenantId();
    switch (name) {
        case "mnemon_metrics_catalog": {
            const res = await callMnemonApi("/v1/metrics/catalog");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_metrics_branches": {
            const res = await callMnemonApi("/v1/metrics/branches");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_metrics_snapshots": {
            const res = await callMnemonApi("/v1/metrics/snapshots");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_project_metrics": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/metrics/overview`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_list_tenants": {
            try {
                const tenants = await callMnemonApi("/v1/tenants");
                return { content: [{ type: "text", text: JSON.stringify(tenants, null, 2) }] };
            }
            catch (err) {
                if (err instanceof McpApiError)
                    throw err;
                return {
                    content: [{ type: "text", text: `Mnemon API error: ${err?.message || err}` }],
                    isError: true,
                };
            }
        }
        case "mnemon_create_tenant": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "").trim();
            const engine = String(a.engine || "postgres").toLowerCase();
            const memory_mb = Number(a.memory_mb || 256);
            const vcpus = Number(a.vcpus || 2);
            const port = Number(a.port || 0);
            if (!tenant_id) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }],
                    isError: true,
                };
            }
            const expiresCheck = validateRfc3339Timestamp(a.expires_at, "expires_at");
            if (expiresCheck.error) {
                return { content: [{ type: "text", text: expiresCheck.error }], isError: true };
            }
            const ttlCheck = validateBoundedInteger(a.ttl_seconds, "ttl_seconds", 60, 2592000);
            if (ttlCheck.error) {
                return { content: [{ type: "text", text: ttlCheck.error }], isError: true };
            }
            const resolvedExpiresAt = expiresCheck.value ||
                (ttlCheck.value !== undefined
                    ? new Date(Date.now() + ttlCheck.value * 1000).toISOString().replace(/\.000Z$/, "Z")
                    : undefined);
            const expiryFields = {
                ...(resolvedExpiresAt ? { expires_at: resolvedExpiresAt, metadata: { expires_at: resolvedExpiresAt } } : {}),
                ...(ttlCheck.value !== undefined ? { ttl_seconds: ttlCheck.value } : {}),
            };
            try {
                let res;
                if (engine === "sqlite") {
                    res = await callMnemonApi("/v1/sqlite/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id, ...expiryFields }),
                    });
                }
                else if (engine === "redis") {
                    res = await callMnemonApi("/v1/redis/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id, max_memory_mb: memory_mb, ...expiryFields }),
                    });
                }
                else if (engine === "mongodb") {
                    res = await callMnemonApi("/v1/mongodb/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id, memory_max_mb: memory_mb, ...expiryFields }),
                    });
                }
                else if (engine === "qdrant") {
                    res = await callMnemonApi("/v1/qdrant/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id, ...expiryFields }),
                    });
                }
                else {
                    const idleCheck = validateBoundedInteger(a.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
                    if (idleCheck.error) {
                        return { content: [{ type: "text", text: idleCheck.error }], isError: true };
                    }
                    const provBody = {
                        tenant_id,
                        engine,
                        memory_mb,
                        memory_max_mb: memory_mb,
                        vcpus,
                        port,
                        ...expiryFields,
                    };
                    if (idleCheck.value !== undefined && idleCheck.value > 0) {
                        provBody.idle_freeze_seconds = idleCheck.value;
                    }
                    res = await callMnemonApi("/v1/tenants/provision", {
                        method: "POST",
                        body: JSON.stringify(provBody),
                    });
                }
                const overspillPeer = res?.overspill_peer ?? res?._trace?.overspill_peer ?? null;
                const peerConnStr = res?.peer_connection_string ?? res?.connection_string ?? res?.dsn ?? null;
                const enriched = res && typeof res === "object" && !Array.isArray(res) && overspillPeer
                    ? {
                        ...res,
                        overspill_peer: overspillPeer,
                        ...(peerConnStr ? { peer_connection_string: peerConnStr } : {}),
                    }
                    : res;
                return { content: [{ type: "text", text: JSON.stringify(enriched, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_delete_tenant": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "").trim();
            if (!tenant_id) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }],
                    isError: true,
                };
            }
            try {
                const res = await callMnemonApi(`/v1/tenants/${encodeURIComponent(tenant_id)}`, {
                    method: "DELETE",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_create_branch": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            const new_branch = String(a.new_branch || a.branch || a.branch_id || a.name || "").trim();
            const parent_branch = String(a.parent_branch || "main").trim() || "main";
            const target_lsn = Number(a.target_lsn || 0);
            const engine = String(a.engine || "postgres").toLowerCase();
            const isoCheck = normalizeIsolationMode(a.isolation_mode);
            if (!tenant_id) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }],
                    isError: true,
                };
            }
            if (!new_branch) {
                return {
                    content: [{ type: "text", text: "Error: 'new_branch' argument is required and cannot be empty." }],
                    isError: true,
                };
            }
            if (isoCheck.error) {
                return {
                    content: [{ type: "text", text: isoCheck.error }],
                    isError: true,
                };
            }
            const isolation_mode = isoCheck.value;
            try {
                let res;
                if (engine === "sqlite" || engine === "redis" || engine === "mongodb" || engine === "qdrant") {
                    const parent_tenant = parent_branch && parent_branch !== "main" ? parent_branch : tenant_id;
                    const multiEngineBody = {
                        parent_tenant,
                        tenant_id,
                        new_branch,
                        branch: new_branch,
                        branch_id: new_branch,
                        parent_branch,
                        engine,
                        isolation_mode,
                        ...(a.ttl_seconds !== undefined ? { ttl_seconds: Number(a.ttl_seconds) } : {}),
                        ...(a.expires_at ? { expires_at: String(a.expires_at) } : {}),
                    };
                    res = await callMnemonApi(`/v1/${engine}/tenants/branch`, {
                        method: "POST",
                        body: JSON.stringify(multiEngineBody),
                    });
                }
                else {
                    const branchBody = {
                        tenant_id,
                        new_branch,
                        branch: new_branch,
                        branch_id: new_branch,
                        parent_branch,
                        target_lsn,
                        engine,
                        isolation_mode,
                        ...(a.ttl_seconds !== undefined ? { ttl_seconds: Number(a.ttl_seconds) } : {}),
                        ...(a.expires_at ? { expires_at: String(a.expires_at) } : {}),
                    };
                    res = await callMnemonApi("/v1/tenants/branch", {
                        method: "POST",
                        body: JSON.stringify(branchBody),
                    });
                }
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (apiErr instanceof McpApiError) {
                    throw apiErr;
                }
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_redis_command": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "").trim();
            const command = String(a.command || "").toUpperCase().trim();
            const cmdArgs = Array.isArray(a.args) ? a.args.map(String) : [];
            if (!tenant_id || !command) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id' and 'command' are required." }],
                    isError: true,
                };
            }
            try {
                try {
                    await callMnemonApi("/v1/redis/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id }),
                    });
                }
                catch (provErr) {
                    if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
                        throw provErr;
                    }
                }
                const res = await callMnemonApi(`/v1/redis/tenants/query`, {
                    method: "POST",
                    body: JSON.stringify({ tenant_id, command: [command, ...cmdArgs] }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_mongo_query": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "").trim();
            const collection = String(a.collection || "documents").trim();
            const action = String(a.action || "find");
            let query = String(a.query || "").trim();
            if (!tenant_id) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id' is required." }],
                    isError: true,
                };
            }
            if (!query) {
                const built = buildMongoShellQuery({
                    collection,
                    action,
                    document: a.document,
                    documents: a.documents,
                    filter: a.filter,
                    projection: a.projection,
                    pipeline: a.pipeline,
                });
                if (built.error) {
                    return {
                        content: [{ type: "text", text: built.error }],
                        isError: true,
                    };
                }
                query = built.query;
            }
            try {
                try {
                    await callMnemonApi("/v1/mongodb/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id }),
                    });
                }
                catch (provErr) {
                    if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
                        throw provErr;
                    }
                }
                const res = await callMnemonApi(`/v1/mongodb/tenants/query`, {
                    method: "POST",
                    body: JSON.stringify({
                        tenant_id,
                        query,
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_vector_search": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            const collection = String(a.collection || "kb_docs").trim();
            const vector = a.vector;
            if (!tenant_id || !collection || !Array.isArray(vector)) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id', 'collection', and 'vector' array are required." }],
                    isError: true,
                };
            }
            try {
                try {
                    await callMnemonApi("/v1/qdrant/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id, max_memory_mb: 64 }),
                    });
                }
                catch (provErr) {
                    if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
                        throw provErr;
                    }
                }
                const res = await callMnemonApi("/v1/qdrant/tenants/proxy", {
                    method: "POST",
                    body: JSON.stringify({
                        tenant_id,
                        method: "POST",
                        path: `/collections/${encodeURIComponent(collection)}/points/search`,
                        body: {
                            vector,
                            limit: Number(a.limit || 10),
                            with_payload: a.with_payload !== false,
                            filter: a.filter,
                        },
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_vector_upsert": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            const collection = String(a.collection || "kb_docs").trim();
            const points = a.points;
            if (!tenant_id || !collection || !Array.isArray(points)) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id', 'collection', and 'points' array are required." }],
                    isError: true,
                };
            }
            try {
                try {
                    await callMnemonApi("/v1/qdrant/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id, max_memory_mb: 64 }),
                    });
                }
                catch (provErr) {
                    if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
                        throw provErr;
                    }
                }
                const dim = points[0]?.vector?.length || 4;
                try {
                    await callMnemonApi("/v1/qdrant/tenants/proxy", {
                        method: "POST",
                        body: JSON.stringify({
                            tenant_id,
                            method: "PUT",
                            path: `/collections/${encodeURIComponent(collection)}`,
                            body: { vectors: { size: dim, distance: "Cosine" } },
                        }),
                    });
                }
                catch (collErr) {
                    if (!(collErr instanceof McpApiError && collErr.statusCode === 409)) {
                        throw collErr;
                    }
                }
                const res = await callMnemonApi("/v1/qdrant/tenants/proxy", {
                    method: "POST",
                    body: JSON.stringify({
                        tenant_id,
                        method: "PUT",
                        path: `/collections/${encodeURIComponent(collection)}/points?wait=true`,
                        body: { points },
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_sqlite_query": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "").trim();
            const query = String(a.query || "").trim();
            if (!tenant_id || !query) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id' and 'query' are required." }],
                    isError: true,
                };
            }
            try {
                try {
                    await callMnemonApi("/v1/sqlite/tenants", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id }),
                    });
                }
                catch (provErr) {
                    if (!(provErr instanceof McpApiError && provErr.statusCode === 409)) {
                        throw provErr;
                    }
                }
                const res = await callMnemonApi(`/v1/sqlite/tenants/query`, {
                    method: "POST",
                    body: JSON.stringify({ tenant_id, query }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_promote_branch": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "").trim();
            const branch_id = String(a.branch_id || a.branch || "").trim();
            if (!branch_id) {
                return {
                    content: [{ type: "text", text: "Error: 'branch_id' argument is required and cannot be empty." }],
                    isError: true,
                };
            }
            try {
                const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id || "default")}/branches/${encodeURIComponent(branch_id)}/promote`, {
                    method: "POST",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_reset_branch": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "").trim();
            const branch_id = String(a.branch_id || a.branch || "").trim();
            if (!branch_id) {
                return {
                    content: [{ type: "text", text: "Error: 'branch_id' argument is required and cannot be empty." }],
                    isError: true,
                };
            }
            try {
                const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id || "default")}/branches/${encodeURIComponent(branch_id)}/reset`, {
                    method: "POST",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_diff_branch": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            if (!tenant_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
            }
            const branch_id = String(a.branch_id || a.branch || "main").trim();
            const parent_branch = String(a.parent_branch || "main");
            try {
                const res = await callMnemonApi("/v1/tenants/branch/diff", {
                    method: "POST",
                    body: JSON.stringify({
                        tenant_id,
                        branch_id,
                        parent_branch,
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_execute_sql":
        case "mnemon_mysql_query": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            const query = String(a.query || "").trim();
            if (!tenant_id || !query) {
                return {
                    content: [{ type: "text", text: "Error: 'tenant_id' and 'query' are required." }],
                    isError: true,
                };
            }
            try {
                // MySQL must not fall through to the Postgres /v1/tenants/sql route:
                // when a control-plane project ID is available use the MySQL query route.
                const projectId = String(a.project_id || (tenant_id.startsWith("mn_prj_") ? tenant_id : "")).trim();
                if (name === "mnemon_mysql_query" && !projectId) {
                    return {
                        content: [{ type: "text", text: "Error: mnemon_mysql_query requires a control-plane project_id (or an mn_prj_ tenant_id); there is no tenant-scoped MySQL query route, refusing to fall through to the Postgres route." }],
                        isError: true,
                    };
                }
                const branchName = String(a.branch || a.branch_id || "").trim() || undefined;
                const engineHint = a.engine ? String(a.engine).trim().toLowerCase() : undefined;
                const res = name === "mnemon_mysql_query" && projectId
                    ? await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/sql`, {
                        method: "POST",
                        body: JSON.stringify({
                            query,
                            engine: "mysql",
                            ...(branchName ? { branch: branchName, branch_id: branchName } : {}),
                        }),
                    })
                    : projectId
                        ? await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/sql`, {
                            method: "POST",
                            body: JSON.stringify({
                                query,
                                ...(engineHint ? { engine: engineHint } : {}),
                                ...(branchName ? { branch: branchName, branch_id: branchName } : {}),
                            }),
                        })
                        : await callMnemonApi("/v1/tenants/sql", {
                            method: "POST",
                            body: JSON.stringify({
                                tenant_id,
                                query,
                                ...(branchName ? { branch: branchName, branch_id: branchName } : {}),
                            }),
                        });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "mnemon_get_schema": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/tables`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_configure_scaling": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "");
            const min_acu = a.min_acu !== undefined ? Number(a.min_acu) : 0.0;
            const max_acu = a.max_acu !== undefined ? Number(a.max_acu) : 16.0;
            const idle_suspend_seconds = a.idle_suspend_seconds !== undefined ? Number(a.idle_suspend_seconds) : (a.idle_timeout_sec !== undefined ? Number(a.idle_timeout_sec) : 300);
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/scaling`, {
                method: "POST",
                body: JSON.stringify({
                    min_acu,
                    max_acu,
                    idle_suspend_seconds,
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_configure_pooler": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            if (!tenant_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
            }
            if (a.pool_mode !== undefined || a.max_pool_size !== undefined) {
                const body = {};
                if (a.pool_mode !== undefined)
                    body.pool_mode = a.pool_mode;
                if (a.max_pool_size !== undefined)
                    body.max_pool_size = Number(a.max_pool_size);
                const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/pooler`, {
                    method: "POST",
                    body: JSON.stringify(body),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            const res = await callMnemonApi(`/v1/tenants/pooler?tenant_id=${encodeURIComponent(tenant_id)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_manage_extensions": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            if (!tenant_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
            }
            const action = String(a.action || "list");
            const extName = String(a.name || "");
            if (action === "list") {
                const res = await callMnemonApi(`/v1/tenants/extensions?tenant=${encodeURIComponent(tenant_id)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            const res = await callMnemonApi(`/v1/tenants/extensions`, {
                method: "POST",
                body: JSON.stringify({
                    tenant: tenant_id,
                    action,
                    name: extName,
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_get_slow_queries": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            if (!tenant_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
            }
            const res = await callMnemonApi(`/v1/tenants/queries/slow?tenant_id=${encodeURIComponent(tenant_id)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_time_travel": {
            return {
                content: [{
                        type: "text",
                        text: JSON.stringify({
                            error: "Tool 'mnemon_time_travel' is deprecated and removed.",
                            error_code: "DEPRECATED_TOOL",
                            hint: "Use mnemon_create_snapshot, mnemon_restore_snapshot, or mnemon_create_branch instead.",
                        }, null, 2),
                    }],
                isError: true,
            };
        }
        case "mnemon_branch_lineage": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/branches/lineage`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_reconcile_schema": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            if (!tenant_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
            }
            const branch = String(a.branch || a.branch_id || "main").trim();
            const target_branch = String(a.target_branch || "main").trim();
            const projectId = String(a.project_id || tenant_id).trim();
            const res = a.sql && !a.target_branch
                ? await callMnemonApi("/v1/tenants/branch/analyze-migration", {
                    method: "POST",
                    body: JSON.stringify({ tenant_id, branch, sql: String(a.sql) }),
                })
                : await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branch)}/reconcile`, {
                    method: "POST",
                    body: JSON.stringify({ target_branch }),
                });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_query_advisor": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/queries/advisor`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_create_snapshot": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            if (!tenant_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
            }
            const name = a.name || `snap_${Date.now()}`;
            try {
                const res = await callMnemonApi("/v1/tenants/backups", {
                    method: "POST",
                    body: JSON.stringify({ tenant_id, name }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (apiErr instanceof McpApiError && apiErr.statusCode !== 404 && apiErr.statusCode !== 405) {
                    throw apiErr;
                }
                try {
                    const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(String(a.project_id || tenant_id))}/snapshots`, {
                        method: "POST",
                        body: JSON.stringify({ name, branch_id: a.branch_id || "main" }),
                    });
                    return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
                }
                catch (fallbackErr) {
                    if (fallbackErr instanceof McpApiError)
                        throw fallbackErr;
                    if (apiErr instanceof McpApiError)
                        throw apiErr;
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
            }
        }
        case "mnemon_list_snapshots": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || authenticatedTenantId || "").trim();
            if (!tenant_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' argument is required." }], isError: true };
            }
            try {
                const res = await callMnemonApi(`/v1/tenants/backups?tenant=${encodeURIComponent(tenant_id)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (apiErr instanceof McpApiError && apiErr.statusCode !== 404 && apiErr.statusCode !== 405) {
                    throw apiErr;
                }
                try {
                    const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(String(a.project_id || tenant_id))}/snapshots`);
                    return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
                }
                catch (fallbackErr) {
                    if (fallbackErr instanceof McpApiError)
                        throw fallbackErr;
                    if (apiErr instanceof McpApiError)
                        throw apiErr;
                    return {
                        content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
            }
        }
        case "mnemon_restore_snapshot": {
            const a = (args || {});
            const rawProject = a.project_id ?? a.tenant_id ?? authenticatedTenantId;
            const projCheck = validateProjectIdentifier(rawProject, "project_id");
            if (projCheck.error || !projCheck.value) {
                return { content: [{ type: "text", text: projCheck.error || "Error: 'project_id' (or 'tenant_id') is required." }], isError: true };
            }
            const snapCheck = validateProjectIdentifier(a.snapshot_id, "snapshot_id");
            if (snapCheck.error || !snapCheck.value) {
                return { content: [{ type: "text", text: snapCheck.error || "Error: 'snapshot_id' is required." }], isError: true };
            }
            const payload = {};
            if (a.target_branch)
                payload.target_branch = String(a.target_branch).trim();
            if (a.engine) {
                const eng = String(a.engine).trim().toLowerCase();
                if (!["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"].includes(eng)) {
                    return { content: [{ type: "text", text: `Error: unsupported engine '${eng}'. Expected one of: postgres, mysql, sqlite, redis, mongodb, qdrant.` }], isError: true };
                }
                payload.engine = eng;
            }
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projCheck.value)}/snapshots/${encodeURIComponent(snapCheck.value)}/restore`, {
                method: "POST",
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_cdc_stats": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/cdc/stats`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_import_database": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/import`, {
                method: "POST",
                body: JSON.stringify({ source_url: a.source_url }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_import_status": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/import/status`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_import_cutover": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/import/cutover`, {
                method: "POST",
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_vector_quantize": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/vector/quantize`, {
                method: "POST",
                body: JSON.stringify({
                    table: a.table,
                    column: a.column,
                    dimensions: a.dimensions || 1536,
                    quantization_type: a.quantization_type || "PQ",
                    disk_spill: a.disk_spill !== false,
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_vector_stats": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(tenant_id)}/vector/stats`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_admin_kill_query": {
            const a = (args || {});
            const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
            if (!adminSecret) {
                return {
                    content: [{ type: "text", text: "Error: admin secret is required for mnemon_admin_kill_query (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
                    isError: true,
                };
            }
            const payload = {};
            if (a.pid !== undefined && a.pid !== null)
                payload.pid = Number(a.pid);
            if (a.op_id !== undefined && a.op_id !== null && String(a.op_id).trim() !== "")
                payload.op_id = String(a.op_id).trim();
            if (a.client_id !== undefined && a.client_id !== null && String(a.client_id).trim() !== "")
                payload.client_id = String(a.client_id).trim();
            if (a.branch !== undefined && a.branch !== null && String(a.branch).trim() !== "")
                payload.branch = String(a.branch).trim();
            const proj = a.project_id ?? a.tenant_id;
            if (proj !== undefined && proj !== null && String(proj).trim() !== "")
                payload.project_id = String(proj).trim();
            if (a.engine !== undefined && a.engine !== null && String(a.engine).trim() !== "") {
                const eng = String(a.engine).trim().toLowerCase();
                if (!["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"].includes(eng)) {
                    return { content: [{ type: "text", text: `Error: unsupported engine '${eng}'.` }], isError: true };
                }
                payload.engine = eng;
            }
            if (a.query_id !== undefined && a.query_id !== null && String(a.query_id).trim() !== "")
                payload.query_id = String(a.query_id).trim();
            if (a.duration_sec !== undefined && a.duration_sec !== null)
                payload.duration_sec = Number(a.duration_sec);
            if (payload.pid === undefined &&
                payload.op_id === undefined &&
                payload.client_id === undefined &&
                payload.query_id === undefined &&
                payload.duration_sec === undefined) {
                return {
                    content: [{ type: "text", text: "Error: specify at least one target: pid (Postgres/MySQL), op_id (MongoDB), client_id (Redis), query_id, or duration_sec." }],
                    isError: true,
                };
            }
            const headers = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
            const res = await callMnemonApi(`/v1/admin/queries/kill`, {
                method: "POST",
                headers,
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_admin_reap_branches": {
            const a = (args || {});
            const adminSecret = getAdminSecret();
            const headers = adminSecret
                ? { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret }
                : {};
            const res = await callMnemonApi(`/v1/admin/branches/reap`, {
                method: "POST",
                headers,
                body: JSON.stringify({ max_age_hours: a.max_age_hours || 24, dry_run: !!a.dry_run }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_clone_vector": {
            const a = (args || {});
            const project_id = String(a.project_id || a.tenant_id || authenticatedTenantId || "").trim();
            if (!project_id) {
                return { content: [{ type: "text", text: "Error: 'tenant_id' or 'project_id' is required." }], isError: true };
            }
            const isoCheck = normalizeIsolationMode(a.isolation_mode);
            if (isoCheck.error) {
                return { content: [{ type: "text", text: isoCheck.error }], isError: true };
            }
            const branch = String(a.branch || a.new_branch || `vec_clone_${Date.now()}`);
            try {
                const res = await callMnemonApi("/v1/qdrant/tenants/branch", {
                    method: "POST",
                    body: JSON.stringify({
                        parent_tenant: project_id,
                        new_branch: branch,
                        isolation_mode: isoCheck.value,
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (apiErr instanceof McpApiError) {
                    throw apiErr;
                }
                return {
                    content: [{ type: "text", text: `Mnemon API Error: ${apiErr.message}` }],
                    isError: true,
                };
            }
        }
        case "mnemon_autofreeze_policy": {
            const built = buildAutofreezePolicyRequest((args || {}), getAdminSecret());
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callMnemonApi(built.request.endpoint, {
                method: built.request.method,
                ...(built.request.headers ? { headers: built.request.headers } : {}),
                ...(built.request.body !== undefined ? { body: JSON.stringify(built.request.body) } : {}),
            });
            return formatAutofreezePolicyOutput((res || {}));
        }
        case "mnemon_wal_rewind": {
            return {
                content: [{
                        type: "text",
                        text: JSON.stringify({
                            error: "Tool 'mnemon_wal_rewind' is deprecated and removed.",
                            error_code: "DEPRECATED_TOOL",
                            hint: "Use mnemon_create_snapshot, mnemon_restore_snapshot, or mnemon_wal_flush instead.",
                        }, null, 2),
                    }],
                isError: true,
            };
        }
        case "mnemon_rls_policy": {
            const a = (args || {});
            const tenant_id = String(a.tenant_id || "default");
            const table = String(a.table || "").trim();
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) {
                return {
                    content: [{ type: "text", text: "Error: 'table' must be a valid SQL identifier matching ^[a-zA-Z_][a-zA-Z0-9_]*$." }],
                    isError: true,
                };
            }
            const policy_name = String(a.policy_name || `tenant_isolation_${table}`).trim();
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(policy_name)) {
                return {
                    content: [{ type: "text", text: "Error: 'policy_name' must be a valid SQL identifier matching ^[a-zA-Z_][a-zA-Z0-9_]*$." }],
                    isError: true,
                };
            }
            const action = String(a.action || "ALL").trim().toUpperCase();
            if (!["ALL", "SELECT", "INSERT", "UPDATE", "DELETE"].includes(action)) {
                return {
                    content: [{ type: "text", text: `Error: invalid RLS action '${action}'. Allowed: ALL, SELECT, INSERT, UPDATE, DELETE.` }],
                    isError: true,
                };
            }
            const rawExpr = String(a.expression || "tenant_id = current_setting('app.current_tenant', true)");
            const exprCheck = validateRlsExpression(rawExpr);
            if (exprCheck.error) {
                return {
                    content: [{ type: "text", text: exprCheck.error }],
                    isError: true,
                };
            }
            const sql = buildRlsPolicySql(table, policy_name, action, exprCheck.value);
            const res = await callMnemonApi("/v1/tenants/sql", {
                method: "POST",
                body: JSON.stringify({ tenant_id, query: sql }),
            });
            return {
                content: [{
                        type: "text",
                        text: JSON.stringify({
                            status: "RLS_POLICY_APPLIED",
                            tenant_id,
                            table,
                            policy_name,
                            sql,
                            result: res,
                        }, null, 2),
                    }],
            };
        }
        case "mnemon_mysql_tables": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            if (!projectId) {
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            }
            const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mysql/tables${qs}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_sqlite_tables": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            if (!projectId) {
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            }
            const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/sqlite/tables${qs}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_mongodb_collections": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            if (!projectId) {
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            }
            const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mongodb/collections${qs}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_qdrant_collections": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            if (!projectId) {
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            }
            const qs = a.branch ? `?branch=${encodeURIComponent(String(a.branch))}` : "";
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/qdrant/collections${qs}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_qdrant_query": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            if (!projectId) {
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            }
            const pathCheck = validateQdrantPath(a.path);
            if (pathCheck.error) {
                return { content: [{ type: "text", text: pathCheck.error }], isError: true };
            }
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/qdrant/query`, {
                method: "POST",
                body: JSON.stringify({
                    query: a.query,
                    method: a.method,
                    path: pathCheck.value,
                    body: a.body,
                    branch: a.branch,
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_project_mysql_query": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            const query = String(a.query || "").trim();
            if (!projectId || !query) {
                return { content: [{ type: "text", text: "Error: 'project_id' and 'query' are required." }], isError: true };
            }
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mysql/query`, {
                method: "POST",
                body: JSON.stringify({ query, branch: a.branch }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_project_sqlite_query": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            const query = String(a.query || "").trim();
            if (!projectId || !query) {
                return { content: [{ type: "text", text: "Error: 'project_id' and 'query' are required." }], isError: true };
            }
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/sqlite/query`, {
                method: "POST",
                body: JSON.stringify({ query, branch: a.branch }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_project_mongodb_query": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            const query = String(a.query || "").trim();
            if (!projectId || !query) {
                return { content: [{ type: "text", text: "Error: 'project_id' and 'query' are required." }], isError: true };
            }
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/mongodb/query`, {
                method: "POST",
                body: JSON.stringify({ query, branch: a.branch }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_project_redis_command": {
            const a = (args || {});
            const projectId = String(a.project_id || "").trim();
            const hasCommand = typeof a.command === "string"
                ? a.command.trim().length > 0
                : Array.isArray(a.command) && a.command.length > 0;
            if (!projectId || !hasCommand) {
                return { content: [{ type: "text", text: "Error: 'project_id' and 'command' are required." }], isError: true };
            }
            const body = typeof a.command === "string"
                ? { query: a.command, branch: a.branch }
                : { command: a.command, branch: a.branch };
            const res = await callMnemonApi(`/v1/projects/${encodeURIComponent(projectId)}/redis/command`, {
                method: "POST",
                body: JSON.stringify(body),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_warm_schema_pool": {
            const built = buildWarmSchemaPoolRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await dispatchCourseLabRequest(built.request);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_schema_pool_status": {
            const built = buildSchemaPoolStatusRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await dispatchCourseLabRequest(built.request);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "mnemon_db_warm_pool": {
            const built = buildDbWarmPoolRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callMnemonApi(built.request.endpoint, { method: built.request.method });
            return formatDbWarmPoolOutput((res || {}));
        }
        case "mnemon_db_row_diff": {
            const built = buildDbRowDiffRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callMnemonApi(built.request.endpoint, {
                method: built.request.method,
                body: JSON.stringify(built.request.body),
            });
            return formatDbRowDiffOutput((res || {}));
        }
        case "mnemon_wal_flush": {
            const built = buildDbWalFlushRequest((args || {}), getAdminSecret());
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callMnemonApi(built.request.endpoint, {
                method: built.request.method,
                ...(built.request.headers ? { headers: built.request.headers } : {}),
                ...(built.request.body !== undefined ? { body: JSON.stringify(built.request.body) } : {}),
            });
            return formatDbWalFlushOutput((res || {}));
        }
        default:
            return null;
    }
}
