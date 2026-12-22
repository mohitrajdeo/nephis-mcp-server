/**
 * NEPHIS Platform & Gateway MCP Tools (`nephis_*` + `command_events`)
 */
import { getAuthenticatedTenantId } from "../http.js";
import { formatEschatonMeshNodesOutput } from "./eschaton.js";
import { checkTenantScope } from "../tenant-scope.js";
import { validateBoundedInteger, validateHttpUrl, validateIdempotencyKey, validateProjectIdentifier, validateRequestId, } from "../security-guards.js";
import { ALLOWED_LAB_PROFILES, buildAutofreezeRequest } from "./course-labs.js";
import { executeQuickstartLab, verifyWebhookReceiptOffline, } from "./workflows.js";
export const NEPHIS_TOOLS = [
    {
        name: "command_events",
        description: "Read server-measured command provenance for the authenticated tenant. Unmeasured values are returned as null, never estimated.",
        inputSchema: {
            type: "object",
            properties: {
                target: {
                    type: "string",
                    description: "Optional project, sandbox or tenant ID to filter events.",
                },
                limit: {
                    type: "number",
                    description: "Maximum events to return (1-200, default 50).",
                },
            },
        },
    },
    {
        name: "nephis_quickstart_lab",
        description: "Composite workflow: creates a course lab from a starter pack (POST /v1/labs), provisions a student branch (POST /v1/labs/{id}/branches), and verifies lab readiness (GET /v1/labs/{id}) in one tool call. Enforces execution_mode: 'sandbox' only and distinct init_command vs start_command.",
        inputSchema: {
            type: "object",
            properties: {
                name: { type: "string", description: "Course lab name/identifier" },
                pack: { type: "string", description: "Starter pack template name (e.g. express-postgres-crud, fastapi-postgres-redis, sql-logical-practical)" },
                branch_name: { type: "string", description: "Student branch name to provision (default: student-1; alias: branch)" },
                branch: { type: "string", description: "Alias for branch_name" },
                execution_mode: { type: "string", enum: ["sandbox"], default: "sandbox", description: "Execution mode ('sandbox' only; 'vm' is rejected client-side)" },
                isolation_mode: { type: "string", enum: ["logical", "process"], description: "Mnemon DB isolation mode ('logical' default; 'process' paid tiers only)" },
                lab_profile: {
                    type: "string",
                    enum: ["browser_zero", "request_pooled", "checkpoint_lean", "dedicated"],
                    description: "Unified lab execution profile (default: checkpoint_lean)",
                },
                databases: {
                    type: "array",
                    items: { type: "string" },
                    description: "Optional database engines to attach (e.g. ['postgres', 'mysql'])",
                },
                starter_files: {
                    type: "object",
                    description: "Optional inline starter files map (<=100 KB; larger packs offload to starter_archive_storage_key)",
                    additionalProperties: { type: "string" },
                },
                starter_archive_storage_key: { type: "string", description: "Optional object storage key for >100 KB starter archive" },
                student_writable_paths: { type: "array", items: { type: "string" }, description: "Relative file/directory paths students are permitted to modify" },
                init_command: { type: "string", description: "One-time initialization command (distinct from start_command)" },
                start_command: { type: "string", description: "Long-running service start command (distinct from init_command)" },
                grade_command: { type: "string", description: "Grader command (sql-logical-practical defaults to 'python3 -m unittest grade.run_sql_grader')" },
                http_path: { type: "string", description: "Default HTTP readiness/grading path (e.g. '/health')" },
                http_assertions: { type: "array", items: { type: "object" }, description: "HTTP assertions persisted on the lab spec" },
                sql_assertions: { type: "array", items: { type: "object" }, description: "SQL assertions ({ name, engine, query, contains, expected_equals }) persisted on the lab spec" },
                seed_sql: { type: "string", description: "Inline PostgreSQL/SQLite seed SQL auto-applied on branch creation" },
                seed_mysql_sql: { type: "string", description: "Inline MySQL seed SQL (alias: seed_sql_mysql) auto-applied on branch creation" },
                auto_start: { type: "boolean", description: "Whether to auto-start services on creation" },
                idle_freeze_seconds: { type: "integer", minimum: 0, maximum: 86400, description: "Inactivity seconds before autofreeze" },
                expires_at: { type: "string", description: "Optional RFC3339 UTC expiry timestamp (metadata.expires_at) for automatic DB/lab reaping" },
                ttl_seconds: { type: "number", description: "Optional lab/branch TTL in seconds (60-2592000)" },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key prefix for safe retries" },
            },
            required: ["name", "pack"],
        },
    },
    {
        name: "nephis_verify_webhook_receipt",
        description: "Offline constant-time HMAC-SHA256 verification for NEPHIS X-Nephis-Signature webhook receipts (sha256=<hex>). Never makes network calls or echoes secrets.",
        inputSchema: {
            type: "object",
            properties: {
                payload: {
                    description: "Raw webhook JSON string (preferred) or parsed JSON payload object",
                },
                signature: { type: "string", description: "X-Nephis-Signature header value (sha256=<hex> or raw 64-char hex)" },
                secret: { type: "string", description: "Webhook signing secret" },
            },
            required: ["payload", "signature", "secret"],
        },
    },
    {
        name: "nephis_fast_batch",
        description: "50-Testcase Parallel Fast-Batch: Dispatches up to 50 testcases in a single HTTP request. Timing is reported only if measured by the provider.",
        inputSchema: {
            type: "object",
            properties: {
                language_id: { type: "number", description: "Language ID (e.g. 54 for C++, 63 for JavaScript, 71/204 for Python 3)", default: 54 },
                source_code: { type: "string", description: "Source code to evaluate against tests" },
                tests: {
                    type: "array",
                    description: "List of up to 50 testcases with stdin and expected_output",
                    items: {
                        type: "object",
                        properties: {
                            stdin: { type: "string" },
                            expected_output: { type: "string" },
                        },
                        required: ["stdin"],
                    },
                },
                submissions: {
                    type: "array",
                    description: "Alternative batch submissions format for backward compatibility",
                    items: {
                        type: "object",
                        properties: {
                            source_code: { type: "string" },
                            language_id: { type: "number" },
                            stdin: { type: "string" },
                            expected_output: { type: "string" },
                        },
                    },
                },
            },
            required: ["source_code"],
        },
    },
    {
        name: "nephis_agent_env_up",
        description: "Provision or clone a paired app branch and selective Mnemon 6-DB branch(es) for an AI coding agent, returning env_id, preview_url, db_urls, and pty_ticket.",
        inputSchema: {
            type: "object",
            properties: {
                name: { type: "string", description: "Optional environment name" },
                base_env_id: { type: "string", description: "Optional existing env_id to clone from" },
                project_id: { type: "string", description: "Optional existing Thanaton project_id to branch from" },
                parent_branch: { type: "string", description: "Parent branch name (default: main)" },
                branch_name: { type: "string", description: "Target branch name" },
                runtime: { type: "string", description: "Runtime (e.g., node, python, go)" },
                template: { type: "string", description: "Optional project template" },
                databases: {
                    type: "array",
                    items: { type: "string", enum: ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"] },
                    description: "Selective Mnemon 6-DB engines to provision or clone",
                },
                db_projects: {
                    type: "object",
                    additionalProperties: { type: "string" },
                    description: "Optional map of engine -> existing Mnemon project_id to branch from",
                },
            },
        },
    },
    {
        name: "nephis_agent_checkpoint",
        description: "Snapshot the paired app state and Mnemon DB branch(es) of an agent environment, returning a checkpoint_id.",
        inputSchema: {
            type: "object",
            properties: {
                env_id: { type: "string", description: "Target agent environment ID" },
            },
            required: ["env_id"],
        },
    },
    {
        name: "nephis_agent_rollback",
        description: "Restore the paired app state and Mnemon DB branch(es) of an agent environment to a checkpoint_id in lockstep.",
        inputSchema: {
            type: "object",
            properties: {
                env_id: { type: "string", description: "Target agent environment ID" },
                checkpoint_id: { type: "string", description: "Checkpoint ID to roll back to" },
            },
            required: ["env_id", "checkpoint_id"],
        },
    },
    {
        name: "nephis_agent_speculate",
        description: "Clone N isolated app+DB branches in parallel from base_env_id, apply candidate patches/commands, verify/grade each with Eschaton, tear down losers, and return ranked results + winner_branch_id.",
        inputSchema: {
            type: "object",
            properties: {
                base_env_id: { type: "string", description: "Base agent environment ID to clone from" },
                verify_command: { type: "string", description: "Verification command to run on each branch (e.g., pytest -q)" },
                eschaton_suite: { type: "string", description: "Optional Eschaton suite (Void, Apex, DBMS, FileIO)" },
                keep_winner: { type: "boolean", default: true, description: "Whether to keep the winning branch alive" },
                timeout_sec: { type: "number", default: 30, description: "Per-candidate timeout in seconds" },
                candidates: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "string", description: "Candidate ID" },
                            patch: { type: "string", description: "Optional unified diff patch" },
                            files: { type: "object", additionalProperties: { type: "string" }, description: "Optional files map" },
                            command: { type: "string", description: "Command to execute in the branch" },
                            language: { type: "string", description: "Optional language for Eschaton" },
                            source_code: { type: "string", description: "Optional source code for Eschaton" },
                            suite: { type: "string", description: "Optional Eschaton suite override" },
                        },
                    },
                    description: "Candidate patches/commands to test concurrently",
                },
            },
            required: ["base_env_id", "candidates"],
        },
    },
    {
        name: "nephis_get_wallet",
        description: "Inspect the authenticated Nephis project credit wallet: balance (USD & credits), tier allocation and compute limits.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "nephis_list_invoices",
        description: "Retrieve the authenticated Nephis project's billing history, invoices, transaction receipts and payment ledger entries.",
        inputSchema: {
            type: "object",
            properties: {
                org_slug: { type: "string", description: "Optional organization slug filter" },
            },
        },
    },
    {
        name: "nephis_whoami",
        description: "Inspect current authenticated identity, tenant ID, active tier, resource ceilings (RAM, vCPU, projects), and security quarantine status.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "nephis_user_metrics",
        description: "Read tenant-scoped usage metrics and execution analytics from /v1/user/metrics with real upstream source and freshness metadata.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "nephis_reliability",
        description: "Inspect real-time platform reliability for your tenant: live upstream Tier 1/2 engine readiness (Thanaton, Mnemon, Eschaton), your recent request traces with request_id/status/latency/errors, and active system alerts.",
        inputSchema: {
            type: "object",
            properties: {
                limit: { type: "number", description: "Max recent tenant requests to return (default 25, max 100)" },
            },
        },
    },
    {
        name: "nephis_health",
        description: "Probe public Nephis gateway health (/healthz) and optionally readiness (/readyz) without consuming credits.",
        inputSchema: {
            type: "object",
            properties: {
                include_readyz: { type: "boolean", description: "Also probe GET /readyz (default: true)" },
            },
        },
    },
    {
        name: "nephis_readyz",
        description: "Probe Nephis gateway readiness (/readyz), surfacing Tier 1 upstream and event-journal status even on HTTP 503.",
        inputSchema: {
            type: "object",
            properties: {
                refresh: { type: "boolean", description: "Bypass readiness cache via ?refresh=1" },
            },
        },
    },
    {
        name: "nephis_account",
        description: "Fetch authenticated tenant account status, active flag, credit expiration, and tier from GET /v1/account.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "nephis_account_usage",
        description: "Fetch authenticated tenant credit balance and daily quota usage from GET /v1/account/usage.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "nephis_account_activity",
        description: "Query per-user & per-API-key audit activity from GET /v1/account/activity with optional filters.",
        inputSchema: {
            type: "object",
            properties: {
                api_key_id: { type: "string", description: "Filter by API key ID." },
                key_prefix: { type: "string", description: "Filter by API key prefix." },
                service: { type: "string", description: "Filter by service (gateway, thanaton, mnemon, eschaton)." },
                status: { type: "string", description: "Filter by status (2xx, 4xx, 5xx, status code, or outcome)." },
                since: { type: "string", description: "Start timestamp (RFC3339) or relative duration (e.g. 24h, 7d)." },
                limit: { type: "number", description: "Maximum entries to return (1-200, default 50)." },
                cursor: { type: "string", description: "Opaque pagination cursor from a previous response." },
            },
        },
    },
    {
        name: "nephis_api_key_usage",
        description: "Fetch per-API-key measured usage rollups (request counts, 2xx/4xx/5xx, last_used_at, top actions, p95 latency, credits consumed) from GET /v1/account/api-keys/usage.",
        inputSchema: {
            type: "object",
            properties: {
                api_key_id: { type: "string", description: "Optional API key ID filter." },
                key_prefix: { type: "string", description: "Optional API key prefix filter." },
                since: { type: "string", description: "Window start (RFC3339 or relative duration like 7d, default 30d)." },
            },
        },
    },
    {
        name: "nephis_user_quotas",
        description: "Fetch tenant resource quotas and current usage from GET /api/v1/user/quotas.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "nephis_recent_logs",
        description: "Fetch recent tenant-scoped gateway logs from GET /api/v1/logs/recent. Requires a project ('project_id', or alias 'project_slug'/'project') because recent logs are project-scoped.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Project ID/slug passed as ?project= (required at runtime; pass a project from thanaton_list_projects)" },
                project_slug: { type: "string", description: "Alias for project_id" },
                project: { type: "string", description: "Alias for project_id" },
                limit: { type: "number", description: "Optional maximum number of log entries to return (1-500)" },
            },
        },
    },
    {
        name: "nephis_trace_request",
        description: "Trace a request across gateway and downstream services using GET /v1/admin/observability/trace?request_id=... for debugging. Sends X-Admin-Secret when configured via env or provided.",
        inputSchema: {
            type: "object",
            properties: {
                request_id: { type: "string", description: "Correlation X-Request-ID to trace (allowed characters: A-Z, a-z, 0-9, ., _, :, -; max 128 chars)" },
                admin_secret: { type: "string", description: "Optional X-Admin-Secret override (falls back to NEPHIS_ADMIN_SECRET / THANATON_ADMIN_SECRET / X_ADMIN_SECRET)" },
            },
            required: ["request_id"],
        },
    },
    {
        name: "nephis_endpoints",
        description: "Discover public gateway endpoint catalog and routes from GET /v1/endpoints.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "nephis_rate_card",
        description: "Fetch billing rate card and per-operation credit pricing from GET /v1/billing/rate-card.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "nephis_admin_waf_pow",
        description: "Admin-scoped: inspect or update gateway WAF Proof-of-Work difficulty via GET/POST /v1/internal/admin/waf/pow-difficulty (requires X-Admin-Secret).",
        inputSchema: {
            type: "object",
            properties: {
                action: { type: "string", enum: ["get", "set"], default: "get", description: "Read ('get') or update ('set') WAF PoW difficulty" },
                difficulty: { type: "number", description: "Leading zero hex nibbles (0-8) required for Hashcash PoW when action='set'" },
                enabled: { type: "boolean", description: "Optional flag to enable/disable WAF PoW challenge" },
                admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
            },
        },
    },
    {
        name: "nephis_admin_rate_card",
        description: "Admin-scoped: inspect or update the gateway dynamic rate-card via GET/POST /v1/internal/admin/finops/rate-card (requires X-Admin-Secret).",
        inputSchema: {
            type: "object",
            properties: {
                action: { type: "string", enum: ["get", "set"], default: "get", description: "Read ('get') or update ('set') dynamic rate-card" },
                rates: { type: "object", description: "Rate-card map of operation names to credit prices when action='set'" },
                operation: { type: "string", description: "Single operation key to update (alternative to rates map)" },
                credits: { type: "number", description: "Credit cost for single operation update" },
                admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
            },
        },
    },
    {
        name: "nephis_admin_maintenance_shield",
        description: "Admin-scoped: inspect or toggle the gateway maintenance shield via GET/POST /v1/internal/admin/maintenance/shield (requires X-Admin-Secret).",
        inputSchema: {
            type: "object",
            properties: {
                action: { type: "string", enum: ["get", "set"], default: "get", description: "Read ('get') or update ('set') maintenance shield" },
                enabled: { type: "boolean", description: "Enable (true) or disable (false) maintenance shield when action='set'" },
                message: { type: "string", description: "Optional maintenance notice returned in 503 responses" },
                allowlist_ips: { type: "array", items: { type: "string" }, description: "Optional CIDR/IP allowlist bypassing maintenance shield" },
                admin_secret: { type: "string", description: "Optional X-Admin-Secret override" },
            },
        },
    },
    {
        name: "nephis_report_client_log",
        description: "Submit a client-side diagnostic or error log event to POST /v1/telemetry/client-logs.",
        inputSchema: {
            type: "object",
            properties: {
                level: { type: "string", description: "Log level (e.g., INFO, WARN, ERROR)" },
                message: { type: "string", description: "Human-readable diagnostic message" },
                portal: { type: "string", description: "Optional source surface/portal name" },
                request_id: { type: "string", description: "Optional correlated X-Request-ID" },
                method: { type: "string", description: "Optional HTTP method" },
                url: { type: "string", description: "Optional request URL" },
                status: { type: "number", description: "Optional HTTP status code" },
                latency_ms: { type: "number", description: "Optional observed latency in ms" },
                error: { type: "string", description: "Optional raw error string" },
                meta: { type: "object", additionalProperties: { type: "string" }, description: "Optional string metadata map" },
            },
            required: ["level", "message"],
        },
    },
    {
        name: "nephis_doctor",
        description: "Run the 7-step non-admin, zero-credit diagnostic matrix (config, /healthz, /readyz, /v1/account, /v1/account/usage, /v1/user/reliability, and preflight) and return an honest DoctorReport.",
        inputSchema: {
            type: "object",
            properties: {
                refresh: { type: "boolean", description: "Pass ?refresh=1 to /readyz" },
                include_endpoints: { type: "boolean", description: "Also fetch /v1/endpoints catalog" },
            },
        },
    },
    {
        name: "nephis_prewarm_cohort",
        description: "Provision a cohort of compute sandboxes (and optional DB branches) in bounded concurrent batches.",
        inputSchema: {
            type: "object",
            properties: {
                count: { type: "number", description: "Number of slots to provision (1-200)" },
                cohort_id: { type: "string", description: "Optional explicit cohort ID" },
                name: { type: "string", description: "Optional cohort name" },
                template: { type: "string", description: "Template name (default: python)" },
                runtime: { type: "string", description: "Runtime (default: python)" },
                db_engine: { type: "string", description: "Optional DB engine (e.g. postgres, sqlite, mongodb, redis, qdrant)" },
                profile: { type: "string", enum: ["warm_pool", "elastic"], description: "Runtime profile" },
                external_ids: { type: "array", items: { type: "string" }, description: "Optional external slot IDs" },
                webhook_url: { type: "string", description: "Optional webhook URL for cohort.ready" },
                webhook_secret: { type: "string", description: "Optional HMAC secret for cohort.ready webhook" },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header" },
            },
            required: ["count"],
        },
    },
    {
        name: "nephis_get_cohort",
        description: "Get cohort provisioning status and slot inventory.",
        inputSchema: {
            type: "object",
            properties: {
                cohort_id: { type: "string", description: "Cohort ID" },
            },
            required: ["cohort_id"],
        },
    },
    {
        name: "nephis_cohort_fleet",
        description: "Query live /proc metrics, state, and preview URLs across all slots in a cohort.",
        inputSchema: {
            type: "object",
            properties: {
                cohort_id: { type: "string", description: "Cohort ID" },
            },
            required: ["cohort_id"],
        },
    },
    {
        name: "nephis_cohort_slot_action",
        description: "Execute a lifecycle action (restart, reset, kill) on a specific cohort slot.",
        inputSchema: {
            type: "object",
            properties: {
                cohort_id: { type: "string", description: "Cohort ID" },
                slot_id: { type: "string", description: "Slot ID" },
                action: { type: "string", enum: ["restart", "reset", "kill"], description: "Lifecycle action" },
            },
            required: ["cohort_id", "slot_id", "action"],
        },
    },
    {
        name: "nephis_teardown_cohort",
        description: "Tear down all sandboxes and DB branches in a cohort.",
        inputSchema: {
            type: "object",
            properties: {
                cohort_id: { type: "string", description: "Cohort ID" },
            },
            required: ["cohort_id"],
        },
    },
    {
        name: "nephis_submit_job",
        description: "Submit a grading job to the bounded in-memory worker pool (returns 202 QUEUED).",
        inputSchema: {
            type: "object",
            properties: {
                cohort_id: { type: "string", description: "Optional cohort ID" },
                external_id: { type: "string", description: "Optional external identifier" },
                kind: { type: "string", enum: ["code", "dbms", "api"], description: "Grading job kind (default: code)" },
                target_url: { type: "string", description: "Target URL for api jobs" },
                payload: { type: "object", description: "Job payload (e.g. source_code, language_id)" },
                webhook_url: { type: "string", description: "Optional webhook URL for job.completed" },
                webhook_secret: { type: "string", description: "Optional HMAC secret for job.completed webhook" },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header" },
            },
        },
    },
    {
        name: "nephis_get_job",
        description: "Poll a grading job's live status (QUEUED | RUNNING | PASSED | FAILED) and raw output.",
        inputSchema: {
            type: "object",
            properties: {
                job_id: { type: "string", description: "Job ID" },
            },
            required: ["job_id"],
        },
    },
    {
        name: "nephis_jobs_leaderboard",
        description: "Retrieve real sorted grading scores and timings for completed jobs.",
        inputSchema: {
            type: "object",
            properties: {
                cohort_id: { type: "string", description: "Optional cohort ID filter" },
                limit: { type: "number", description: "Max entries (1-500, default 50)" },
            },
        },
    },
    {
        name: "nephis_runtime_profile",
        description: "Get or switch the runtime profile (warm_pool | elastic) globally or per cohort (admin).",
        inputSchema: {
            type: "object",
            properties: {
                action: { type: "string", enum: ["get", "set"], description: "get or set (default: get)" },
                profile: { type: "string", enum: ["warm_pool", "elastic"], description: "Profile to set when action=set" },
                cohort_id: { type: "string", description: "Optional cohort ID override" },
                admin_secret: { type: "string", description: "Admin secret (or NEPHIS_ADMIN_SECRET env)" },
            },
        },
    },
    {
        name: "nephis_list_mesh_nodes",
        description: "List registered worker nodes in the multi-node mesh (admin).",
        inputSchema: {
            type: "object",
            properties: {
                kind: { type: "string", enum: ["thanaton", "mnemon", "eschaton"], description: "Optional node kind filter" },
                admin_secret: { type: "string", description: "Admin secret (or NEPHIS_ADMIN_SECRET env)" },
            },
        },
    },
    {
        name: "nephis_list_api_keys",
        description: "List self-service API keys for the authenticated tenant (masked prefixes, status, created_at).",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "nephis_create_api_key",
        description: "Create a new self-service API key for the authenticated tenant.",
        inputSchema: {
            type: "object",
            properties: {
                name: { type: "string", description: "Human-readable name for the API key" },
                environment: { type: "string", description: "Optional environment (e.g. live, test)" },
                rate_limit_rps: { type: "number", description: "Optional rate limit RPS" },
            },
            required: ["name"],
        },
    },
    {
        name: "nephis_revoke_api_key",
        description: "Revoke a self-service API key owned by the authenticated tenant.",
        inputSchema: {
            type: "object",
            properties: {
                key_id: { type: "string", description: "API key ID to revoke" },
            },
            required: ["key_id"],
        },
    },
    {
        name: "nephis_issue_stream_ticket",
        description: "Issue a short-lived single-use SSE stream ticket for logs or telemetry streams.",
        inputSchema: {
            type: "object",
            properties: {
                scope: { type: "string", enum: ["*", "logs:stream", "telemetry:stream", "cdc:stream"], description: "Optional stream scope (default: *)" },
            },
        },
    },
    {
        name: "nephis_github_list_repos",
        description: "List GitHub repositories accessible to the tenant's connected GitHub OAuth account.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "nephis_github_list_branches",
        description: "List branches for a GitHub repository via the tenant's connected GitHub OAuth account.",
        inputSchema: {
            type: "object",
            properties: {
                owner: { type: "string", description: "GitHub repository owner/org" },
                repo: { type: "string", description: "GitHub repository name" },
            },
            required: ["owner", "repo"],
        },
    },
    {
        name: "nephis_autofreeze",
        description: "Trigger or configure diff-backed autofreeze for a Course-Lab branch (POST /api/v1/labs/{id}/branches/{branch}/autofreeze), sandbox (POST /api/v1/sandboxes/{id}/autofreeze), or tenant sweep (POST /v1/autofreeze).",
        inputSchema: {
            type: "object",
            properties: {
                lab_id: { type: "string", description: "Optional target course lab ID (requires 'branch')" },
                branch: { type: "string", description: "Target lab branch name or ID (required when lab_id is provided)" },
                sandbox_id: { type: "string", description: "Optional target sandbox ID (used when lab_id is omitted)" },
                lab_profile: {
                    type: "string",
                    enum: [...ALLOWED_LAB_PROFILES],
                    description: "Optional lab_profile filter or target profile",
                },
                files_diff: {
                    type: "object",
                    description: "Optional relative file diff to persist into the diff-backed freeze snapshot",
                    additionalProperties: { type: ["string", "null"] },
                },
                idle_freeze_seconds: {
                    type: "integer",
                    minimum: 0,
                    maximum: 86400,
                    description: "Idle threshold in seconds before autofreeze triggers (0-86400)",
                },
                dry_run: { type: "boolean", description: "If true, inspect eligible targets without freezing" },
                reason: { type: "string", description: "Optional audit reason (<=256 chars)" },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
            },
        },
    },
];
export async function runNephisDoctor(ctx, opts = {}) {
    const { NEPHIS_GATEWAY_URL, getOrResolveApiKey, probeGatewayRaw } = ctx;
    const checks = [];
    const apiKey = await getOrResolveApiKey();
    const hasKey = Boolean(apiKey);
    const nowIso = () => new Date().toISOString();
    // 1. config
    let urlValid = false;
    try {
        const parsed = new URL(NEPHIS_GATEWAY_URL);
        urlValid = parsed.protocol === "http:" || parsed.protocol === "https:";
    }
    catch {
        urlValid = false;
    }
    if (!urlValid) {
        checks.push({
            name: "config",
            status: "FAIL",
            http_status: null,
            latency_ms: 0,
            request_id: null,
            observed_at: nowIso(),
            detail: { base_url: NEPHIS_GATEWAY_URL, has_api_key: hasKey },
            raw_error: `Invalid gateway base URL: ${NEPHIS_GATEWAY_URL}`,
            remediation: "Set NEPHIS_BASE_URL to a valid http(s) URL.",
        });
    }
    else if (!hasKey) {
        checks.push({
            name: "config",
            status: "WARN",
            http_status: null,
            latency_ms: 0,
            request_id: null,
            observed_at: nowIso(),
            detail: { base_url: NEPHIS_GATEWAY_URL, has_api_key: false },
            raw_error: "No API key resolved from environment or ~/.nephis/credentials.json",
            remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
        });
    }
    else {
        checks.push({
            name: "config",
            status: "PASS",
            http_status: null,
            latency_ms: 0,
            request_id: null,
            observed_at: nowIso(),
            detail: { base_url: NEPHIS_GATEWAY_URL, has_api_key: true },
            raw_error: null,
            remediation: null,
        });
    }
    // 2. gateway_healthz
    const healthProbe = await probeGatewayRaw("/healthz", { withAuth: false });
    const healthStatus = String(healthProbe.data?.status || "").toLowerCase();
    const healthOk = healthProbe.ok && healthProbe.data && (healthStatus === "ok" || healthStatus === "healthy");
    const healthDegraded = healthProbe.ok && healthProbe.data && healthStatus === "degraded";
    checks.push({
        name: "gateway_healthz",
        status: healthOk ? "PASS" : healthDegraded ? "WARN" : "FAIL",
        http_status: healthProbe.http_status || null,
        latency_ms: healthProbe.latency_ms,
        request_id: healthProbe.request_id || null,
        observed_at: nowIso(),
        detail: healthProbe.data || null,
        raw_error: healthOk ? null : (healthProbe.network_error || healthProbe.raw_body || `Unexpected health status: ${healthStatus || "invalid JSON"}`),
        remediation: healthOk ? null : "Inspect degraded upstream(s) and request_id.",
    });
    // 3. gateway_readyz
    const readyzPath = opts.refresh ? "/readyz?refresh=1" : "/readyz";
    const readyzProbe = await probeGatewayRaw(readyzPath, { withAuth: false });
    const readyOk = readyzProbe.http_status === 200 && readyzProbe.data?.ready === true;
    checks.push({
        name: "gateway_readyz",
        status: readyOk ? "PASS" : "FAIL",
        http_status: readyzProbe.http_status || null,
        latency_ms: readyzProbe.latency_ms,
        request_id: readyzProbe.request_id || null,
        observed_at: nowIso(),
        detail: readyzProbe.data || null,
        raw_error: readyOk ? null : (readyzProbe.network_error || readyzProbe.raw_body || `Readiness failed with HTTP ${readyzProbe.http_status}`),
        remediation: readyOk ? null : "Mutations may return 503 until failing upstream/event-journal recovers.",
    });
    // 4. auth_and_account
    if (!hasKey) {
        checks.push({
            name: "auth_and_account",
            status: "SKIP",
            http_status: null,
            latency_ms: 0,
            request_id: null,
            observed_at: nowIso(),
            detail: { reason: "SKIP_NO_KEY" },
            raw_error: null,
            remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
        });
    }
    else {
        const acctProbe = await probeGatewayRaw("/v1/account", { withAuth: true });
        const acctOk = acctProbe.http_status === 200 && acctProbe.data?.active === true && acctProbe.data?.is_credits_expired !== true;
        checks.push({
            name: "auth_and_account",
            status: acctOk ? "PASS" : "FAIL",
            http_status: acctProbe.http_status || null,
            latency_ms: acctProbe.latency_ms,
            request_id: acctProbe.request_id || null,
            observed_at: nowIso(),
            detail: acctProbe.data || null,
            raw_error: acctOk ? null : (acctProbe.network_error || acctProbe.raw_body || `Account check failed (active=${acctProbe.data?.active}, expired=${acctProbe.data?.is_credits_expired})`),
            remediation: acctOk ? null : "Verify/rotate API key or renew expired credits.",
        });
    }
    // 5. credits_and_usage
    if (!hasKey) {
        checks.push({
            name: "credits_and_usage",
            status: "SKIP",
            http_status: null,
            latency_ms: 0,
            request_id: null,
            observed_at: nowIso(),
            detail: { reason: "SKIP_NO_KEY" },
            raw_error: null,
            remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
        });
    }
    else {
        const usageProbe = await probeGatewayRaw("/v1/account/usage", { withAuth: true });
        if (usageProbe.http_status !== 200 || !usageProbe.data) {
            checks.push({
                name: "credits_and_usage",
                status: "FAIL",
                http_status: usageProbe.http_status || null,
                latency_ms: usageProbe.latency_ms,
                request_id: usageProbe.request_id || null,
                observed_at: nowIso(),
                detail: usageProbe.data || null,
                raw_error: usageProbe.network_error || usageProbe.raw_body || `HTTP ${usageProbe.http_status}`,
                remediation: "Verify API key and inspect /v1/account/usage.",
            });
        }
        else {
            const bal = Number(usageProbe.data.balance_credits ?? 0);
            const dailyLimit = Number(usageProbe.data.daily_limit_cr ?? 0);
            const dailyUsage = Number(usageProbe.data.daily_usage_cr ?? 0);
            const exhausted = bal <= 0 || (dailyLimit > 0 && dailyUsage >= dailyLimit);
            const lowOrNear = !exhausted && (bal < 50 || (dailyLimit > 0 && dailyUsage / dailyLimit > 0.9));
            checks.push({
                name: "credits_and_usage",
                status: exhausted ? "FAIL" : lowOrNear ? "WARN" : "PASS",
                http_status: usageProbe.http_status,
                latency_ms: usageProbe.latency_ms,
                request_id: usageProbe.request_id || null,
                observed_at: nowIso(),
                detail: usageProbe.data,
                raw_error: exhausted ? `Credits exhausted or daily quota reached (balance_credits=${bal})` : null,
                remediation: exhausted || lowOrNear ? "Top up credits or wait for 00:00 UTC daily quota reset." : null,
            });
        }
    }
    // 6. reliability
    if (!hasKey) {
        checks.push({
            name: "reliability",
            status: "SKIP",
            http_status: null,
            latency_ms: 0,
            request_id: null,
            observed_at: nowIso(),
            detail: { reason: "SKIP_NO_KEY" },
            raw_error: null,
            remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
        });
    }
    else {
        const relProbe = await probeGatewayRaw("/v1/user/reliability?limit=10", { withAuth: true });
        if (relProbe.http_status !== 200 || !relProbe.data) {
            checks.push({
                name: "reliability",
                status: "FAIL",
                http_status: relProbe.http_status || null,
                latency_ms: relProbe.latency_ms,
                request_id: relProbe.request_id || null,
                observed_at: nowIso(),
                detail: relProbe.data || null,
                raw_error: relProbe.network_error || relProbe.raw_body || `HTTP ${relProbe.http_status}`,
                remediation: "Check /v1/user/reliability and trace request_id.",
            });
        }
        else {
            const verdict = String(relProbe.data.overall_system_verdict || "").toUpperCase();
            const alerts = Array.isArray(relProbe.data.active_system_alerts) ? relProbe.data.active_system_alerts : [];
            const relStatus = verdict === "UP" && alerts.length === 0
                ? "PASS"
                : (verdict === "DOWN" || verdict === "UNCONFIGURED")
                    ? "FAIL"
                    : "WARN";
            checks.push({
                name: "reliability",
                status: relStatus,
                http_status: relProbe.http_status,
                latency_ms: relProbe.latency_ms,
                request_id: relProbe.request_id || null,
                observed_at: nowIso(),
                detail: {
                    overall_system_verdict: verdict,
                    active_system_alerts: alerts,
                    tenant_request_summary: relProbe.data.tenant_request_summary || null,
                },
                raw_error: relStatus === "PASS" ? null : `System verdict=${verdict}, active_alerts=${alerts.length}`,
                remediation: relStatus === "PASS" ? null : "Check active_system_alerts and trace failing request_ids.",
            });
        }
    }
    // 7. preflight_engine
    const preflightProbe = await probeGatewayRaw("/v1/execute/preflight", {
        method: "POST",
        body: JSON.stringify({ source_code: "print(1)", language_id: 204 }),
        withAuth: hasKey,
    });
    const preflightOk = preflightProbe.http_status === 200 &&
        preflightProbe.data?.allowed === true &&
        preflightProbe.data?.verdict === "allowed" &&
        preflightProbe.data?.recommended_backend === "eschaton";
    checks.push({
        name: "preflight_engine",
        status: preflightOk ? "PASS" : "FAIL",
        http_status: preflightProbe.http_status || null,
        latency_ms: preflightProbe.latency_ms,
        request_id: preflightProbe.request_id || null,
        observed_at: nowIso(),
        detail: preflightProbe.data || null,
        raw_error: preflightOk ? null : (preflightProbe.network_error || preflightProbe.raw_body || `Unexpected preflight response (HTTP ${preflightProbe.http_status})`),
        remediation: preflightOk ? null : "Verify Eschaton preflight / gateway routing.",
    });
    const hasFail = checks.some((c) => c.status === "FAIL");
    const hasWarnOrSkip = checks.some((c) => c.status === "WARN" || c.status === "SKIP");
    const overall_verdict = hasFail ? "FAIL" : hasWarnOrSkip ? "DEGRADED" : "HEALTHY";
    const report = {
        overall_verdict,
        base_url: NEPHIS_GATEWAY_URL,
        observed_at: nowIso(),
        checks,
    };
    if (opts.includeEndpoints) {
        const epProbe = await probeGatewayRaw("/v1/endpoints", { withAuth: false });
        report.endpoints = epProbe.ok ? epProbe.data : { error: epProbe.raw_body || epProbe.network_error, http_status: epProbe.http_status };
    }
    return report;
}
export async function handleNephisTool(name, args, ctx) {
    const { callGatewayApi, probeGatewayRaw, dispatchCourseLabRequest, getAdminSecret, isHttpApiError, } = ctx;
    const rawArgs = (args || {});
    const authenticatedTenantId = getAuthenticatedTenantId();
    const allowCrossTenant = process.env.NEPHIS_ALLOW_CROSS_TENANT === "1";
    switch (name) {
        case "command_events": {
            const params = new URLSearchParams();
            if (args?.target)
                params.set("target", String(args.target));
            if (args?.limit !== undefined) {
                const limitNum = Number(args.limit);
                if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 200) {
                    return {
                        content: [{ type: "text", text: "Error: 'limit' must be an integer between 1 and 200." }],
                        isError: true,
                    };
                }
                params.set("limit", String(limitNum));
            }
            const qs = params.toString();
            const result = await callGatewayApi(qs ? `/v1/events?${qs}` : "/v1/events");
            return {
                content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            };
        }
        case "nephis_quickstart_lab": {
            const outcome = await executeQuickstartLab((args || {}), (endpoint, opts) => callGatewayApi(endpoint, opts));
            if (outcome.error || !outcome.result) {
                return { content: [{ type: "text", text: outcome.error || "Error: quickstart lab failed." }], isError: true };
            }
            return { content: [{ type: "text", text: JSON.stringify(outcome.result, null, 2) }] };
        }
        case "nephis_verify_webhook_receipt": {
            const outcome = verifyWebhookReceiptOffline((args || {}));
            if (outcome.error || !outcome.result) {
                return { content: [{ type: "text", text: outcome.error || "Error: webhook verification failed." }], isError: true };
            }
            return { content: [{ type: "text", text: JSON.stringify(outcome.result, null, 2) }] };
        }
        case "nephis_fast_batch":
        case "nephis_agent_env_up": {
            if (rawArgs.base_env_id !== undefined && rawArgs.base_env_id !== null && String(rawArgs.base_env_id).trim() !== "") {
                const baseCheck = validateProjectIdentifier(rawArgs.base_env_id, "base_env_id");
                if (baseCheck.error) {
                    return { content: [{ type: "text", text: baseCheck.error }], isError: true };
                }
            }
            if (rawArgs.project_id !== undefined && rawArgs.project_id !== null && String(rawArgs.project_id).trim() !== "") {
                const projCheck = validateProjectIdentifier(rawArgs.project_id, "project_id");
                if (projCheck.error) {
                    return { content: [{ type: "text", text: projCheck.error }], isError: true };
                }
            }
            if (rawArgs.db_projects !== undefined && rawArgs.db_projects !== null) {
                if (typeof rawArgs.db_projects !== "object" || Array.isArray(rawArgs.db_projects)) {
                    return { content: [{ type: "text", text: "Error: 'db_projects' must be an object mapping engine -> project_id." }], isError: true };
                }
                const validEngines = new Set(["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"]);
                for (const [eng, projId] of Object.entries(rawArgs.db_projects)) {
                    if (!validEngines.has(eng.toLowerCase().trim())) {
                        return { content: [{ type: "text", text: `Error: unsupported database engine '${eng}' in db_projects.` }], isError: true };
                    }
                    const dbProjCheck = validateProjectIdentifier(projId, `db_projects.${eng}`);
                    if (dbProjCheck.error) {
                        return { content: [{ type: "text", text: dbProjCheck.error }], isError: true };
                    }
                    const dbScope = checkTenantScope({ tenant_id: dbProjCheck.value }, authenticatedTenantId, allowCrossTenant);
                    if (!dbScope.allowed) {
                        return { content: [{ type: "text", text: dbScope.reason ?? "Cross-tenant db_projects access denied." }], isError: true };
                    }
                }
            }
            try {
                const res = await callGatewayApi("/v1/agent-env/up", {
                    method: "POST",
                    body: JSON.stringify(args || {}),
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "nephis_agent_checkpoint": {
            const envCheck = validateProjectIdentifier(args?.env_id, "env_id");
            if (envCheck.error) {
                return {
                    content: [{ type: "text", text: envCheck.error }],
                    isError: true,
                };
            }
            const envId = envCheck.value;
            try {
                const res = await callGatewayApi(`/v1/agent-env/${encodeURIComponent(envId)}/checkpoint`, {
                    method: "POST",
                    body: JSON.stringify({}),
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "nephis_agent_rollback": {
            const envCheck = validateProjectIdentifier(args?.env_id, "env_id");
            if (envCheck.error) {
                return {
                    content: [{ type: "text", text: envCheck.error }],
                    isError: true,
                };
            }
            const ckptCheck = validateProjectIdentifier(args?.checkpoint_id, "checkpoint_id");
            if (ckptCheck.error) {
                return {
                    content: [{ type: "text", text: ckptCheck.error }],
                    isError: true,
                };
            }
            const envId = envCheck.value;
            const checkpointId = ckptCheck.value;
            try {
                const res = await callGatewayApi(`/v1/agent-env/${encodeURIComponent(envId)}/rollback`, {
                    method: "POST",
                    body: JSON.stringify({ checkpoint_id: checkpointId }),
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "nephis_agent_speculate": {
            const baseCheck = validateProjectIdentifier(args?.base_env_id, "base_env_id");
            if (baseCheck.error) {
                return {
                    content: [{ type: "text", text: baseCheck.error }],
                    isError: true,
                };
            }
            const candidates = Array.isArray(args?.candidates) ? args.candidates : [];
            if (candidates.length === 0) {
                return {
                    content: [{ type: "text", text: "Error: base_env_id and at least one candidate are required" }],
                    isError: true,
                };
            }
            if (candidates.length > 16) {
                return {
                    content: [{ type: "text", text: "Error: maximum 16 candidates per speculation run" }],
                    isError: true,
                };
            }
            if (args?.timeout_sec !== undefined) {
                const timeoutCheck = validateBoundedInteger(args.timeout_sec, "timeout_sec", 1, 600);
                if (timeoutCheck.error) {
                    return { content: [{ type: "text", text: timeoutCheck.error }], isError: true };
                }
            }
            try {
                const res = await callGatewayApi("/v1/agent-env/speculate", {
                    method: "POST",
                    body: JSON.stringify(args),
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `AgentEnv API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "nephis_get_wallet": {
            const res = await callGatewayApi("/api/v1/billing/wallet");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_list_invoices": {
            const a = (args || {});
            const query = a.org_slug ? `?org_slug=${encodeURIComponent(a.org_slug)}` : "";
            const res = await callGatewayApi(`/api/v1/billing/invoices${query}`);
            // The API marshals a nil invoice slice to JSON null. MCP clients
            // expect a collection; normalize null into an empty array here so the
            // tool contract stays stable without changing the control plane.
            const invoices = Array.isArray(res)
                ? res
                : res && Array.isArray(res.invoices)
                    ? res.invoices
                    : [];
            return { content: [{ type: "text", text: JSON.stringify(invoices, null, 2) }] };
        }
        case "nephis_whoami": {
            const res = await callGatewayApi("/api/v1/auth/whoami");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_user_metrics": {
            const res = await callGatewayApi("/v1/user/metrics");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_reliability": {
            const a = (args || {});
            let query = "";
            if (a.limit !== undefined && a.limit !== null && a.limit !== "") {
                const num = Number(a.limit);
                if (!Number.isFinite(num)) {
                    throw new Error("Invalid 'limit' parameter: must be a finite integer between 1 and 100.");
                }
                const clamped = Math.max(1, Math.min(100, Math.floor(num)));
                query = `?limit=${clamped}`;
            }
            const res = await callGatewayApi(`/v1/user/reliability${query}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_health": {
            const a = (args || {});
            const includeReadyz = a.include_readyz !== false;
            const healthProbe = await probeGatewayRaw("/healthz", { withAuth: false });
            const payload = {
                healthz: healthProbe.data ?? { raw_body: healthProbe.raw_body, network_error: healthProbe.network_error },
                http_status: healthProbe.http_status,
                latency_ms: healthProbe.latency_ms,
                ...(healthProbe.request_id ? { request_id: healthProbe.request_id } : {}),
            };
            if (includeReadyz) {
                const readyzProbe = await probeGatewayRaw("/readyz", { withAuth: false });
                payload.readyz = {
                    ...(readyzProbe.data ?? { raw_body: readyzProbe.raw_body, network_error: readyzProbe.network_error }),
                    http_status: readyzProbe.http_status,
                    latency_ms: readyzProbe.latency_ms,
                    ...(readyzProbe.request_id ? { request_id: readyzProbe.request_id } : {}),
                };
            }
            return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
        }
        case "nephis_readyz": {
            const a = (args || {});
            const qs = a.refresh ? "?refresh=1" : "";
            const probe = await probeGatewayRaw(`/readyz${qs}`, { withAuth: false });
            const payload = {
                ...(probe.data && typeof probe.data === "object" ? probe.data : { raw_body: probe.raw_body }),
                http_status: probe.http_status,
                latency_ms: probe.latency_ms,
                ...(probe.request_id ? { request_id: probe.request_id } : {}),
                ...(probe.network_error ? { network_error: probe.network_error } : {}),
            };
            return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
        }
        case "nephis_account": {
            const res = await callGatewayApi("/v1/account");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_account_usage": {
            const res = await callGatewayApi("/v1/account/usage");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_account_activity": {
            const params = new URLSearchParams();
            if (args?.api_key_id)
                params.set("api_key_id", String(args.api_key_id));
            if (args?.key_prefix)
                params.set("key_prefix", String(args.key_prefix));
            if (args?.service)
                params.set("service", String(args.service));
            if (args?.status)
                params.set("status", String(args.status));
            if (args?.since)
                params.set("since", String(args.since));
            if (args?.limit !== undefined)
                params.set("limit", String(Math.max(1, Math.min(200, Number(args.limit) || 50))));
            if (args?.cursor)
                params.set("cursor", String(args.cursor));
            const qs = params.toString();
            const res = await callGatewayApi(`/v1/account/activity${qs ? `?${qs}` : ""}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_api_key_usage": {
            const params = new URLSearchParams();
            if (args?.api_key_id)
                params.set("api_key_id", String(args.api_key_id));
            if (args?.key_prefix)
                params.set("key_prefix", String(args.key_prefix));
            if (args?.since)
                params.set("since", String(args.since));
            const qs = params.toString();
            const res = await callGatewayApi(`/v1/account/api-keys/usage${qs ? `?${qs}` : ""}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_user_quotas": {
            const res = await callGatewayApi("/api/v1/user/quotas");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_recent_logs": {
            const a = (args || {});
            const rawProject = a.project_id ?? a.project_slug ?? a.project;
            if (rawProject === undefined || rawProject === null || String(rawProject).trim() === "") {
                return { content: [{ type: "text", text: "Error: 'project_id' is required (recent logs are project-scoped; pass a project from thanaton_list_projects)." }], isError: true };
            }
            const projectCheck = validateProjectIdentifier(rawProject, "project_id");
            if (projectCheck.error || !projectCheck.value) {
                return { content: [{ type: "text", text: projectCheck.error || "Error: invalid 'project_id'." }], isError: true };
            }
            const limitCheck = validateBoundedInteger(a.limit, "limit", 1, 500);
            if (limitCheck.error) {
                return { content: [{ type: "text", text: limitCheck.error }], isError: true };
            }
            const qs = new URLSearchParams({ project: projectCheck.value });
            if (limitCheck.value !== undefined)
                qs.set("limit", String(limitCheck.value));
            const res = await callGatewayApi(`/api/v1/logs/recent?${qs.toString()}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_trace_request": {
            const a = (args || {});
            const reqIdCheck = validateRequestId(a.request_id, "request_id");
            if (reqIdCheck.error || !reqIdCheck.value) {
                return { content: [{ type: "text", text: reqIdCheck.error || "Error: 'request_id' is required." }], isError: true };
            }
            const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
            const extraHeaders = {};
            if (adminSecret) {
                extraHeaders["X-Admin-Secret"] = adminSecret;
            }
            const qs = new URLSearchParams({ request_id: reqIdCheck.value });
            const res = await callGatewayApi(`/v1/admin/observability/trace?${qs.toString()}`, {
                headers: extraHeaders,
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_endpoints": {
            const res = await callGatewayApi("/v1/endpoints");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_rate_card": {
            const res = await callGatewayApi("/v1/billing/rate-card");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_admin_waf_pow": {
            const a = (args || {});
            const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
            if (!adminSecret) {
                return {
                    content: [{ type: "text", text: "Error: admin secret is required for nephis_admin_waf_pow (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
                    isError: true,
                };
            }
            const headers = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
            const action = String(a.action || "get").trim().toLowerCase();
            if (action === "get") {
                const res = await callGatewayApi("/v1/internal/admin/waf/pow-difficulty", { headers });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            if (action !== "set") {
                return { content: [{ type: "text", text: "Error: action must be 'get' or 'set'." }], isError: true };
            }
            const diffCheck = validateBoundedInteger(a.difficulty, "difficulty", 0, 8);
            if (diffCheck.error) {
                return { content: [{ type: "text", text: diffCheck.error }], isError: true };
            }
            const payload = {};
            if (diffCheck.value !== undefined) {
                payload.difficulty = diffCheck.value;
                payload.pow_difficulty = diffCheck.value;
            }
            if (a.enabled !== undefined)
                payload.enabled = Boolean(a.enabled);
            if (Object.keys(payload).length === 0) {
                return { content: [{ type: "text", text: "Error: provide 'difficulty' (0-8) and/or 'enabled' when action='set'." }], isError: true };
            }
            const res = await callGatewayApi("/v1/internal/admin/waf/pow-difficulty", {
                method: "POST",
                headers,
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_admin_rate_card": {
            const a = (args || {});
            const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
            if (!adminSecret) {
                return {
                    content: [{ type: "text", text: "Error: admin secret is required for nephis_admin_rate_card (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
                    isError: true,
                };
            }
            const headers = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
            const action = String(a.action || "get").trim().toLowerCase();
            if (action === "get") {
                const res = await callGatewayApi("/v1/internal/admin/finops/rate-card", { headers });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            if (action !== "set") {
                return { content: [{ type: "text", text: "Error: action must be 'get' or 'set'." }], isError: true };
            }
            let rates = {};
            if (a.rates && typeof a.rates === "object" && !Array.isArray(a.rates)) {
                rates = { ...a.rates };
            }
            if (a.operation && a.credits !== undefined) {
                rates[String(a.operation).trim()] = Number(a.credits);
            }
            if (Object.keys(rates).length === 0) {
                return { content: [{ type: "text", text: "Error: provide 'rates' map or 'operation' + 'credits' when action='set'." }], isError: true };
            }
            const res = await callGatewayApi("/v1/internal/admin/finops/rate-card", {
                method: "POST",
                headers,
                body: JSON.stringify({ ...rates, rates }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_admin_maintenance_shield": {
            const a = (args || {});
            const adminSecret = String(a.admin_secret || "").trim() || getAdminSecret();
            if (!adminSecret) {
                return {
                    content: [{ type: "text", text: "Error: admin secret is required for nephis_admin_maintenance_shield (set NEPHIS_ADMIN_SECRET or pass admin_secret)." }],
                    isError: true,
                };
            }
            const headers = { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret };
            const action = String(a.action || "get").trim().toLowerCase();
            if (action === "get") {
                const res = await callGatewayApi("/v1/internal/admin/maintenance/shield", { headers });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            if (action !== "set") {
                return { content: [{ type: "text", text: "Error: action must be 'get' or 'set'." }], isError: true };
            }
            if (typeof a.enabled !== "boolean") {
                return { content: [{ type: "text", text: "Error: boolean 'enabled' is required when action='set'." }], isError: true };
            }
            const payload = {
                active: a.enabled,
                read_only_shield_active: a.enabled,
                enabled: a.enabled,
            };
            if (a.message !== undefined) {
                payload.reason = String(a.message);
                payload.message = String(a.message);
            }
            if (Array.isArray(a.allowlist_ips))
                payload.allowlist_ips = a.allowlist_ips.map((ip) => String(ip).trim()).filter(Boolean);
            const res = await callGatewayApi("/v1/internal/admin/maintenance/shield", {
                method: "POST",
                headers,
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_report_client_log": {
            const a = (args || {});
            const message = String(a.message || "").trim();
            if (!message) {
                return { content: [{ type: "text", text: "Error: 'message' is required." }], isError: true };
            }
            const payload = {
                level: String(a.level || "INFO"),
                message,
            };
            if (a.portal !== undefined)
                payload.portal = String(a.portal);
            if (a.request_id !== undefined)
                payload.request_id = String(a.request_id);
            if (a.method !== undefined)
                payload.method = String(a.method);
            if (a.url !== undefined)
                payload.url = String(a.url);
            if (a.status !== undefined)
                payload.status = Number(a.status);
            if (a.latency_ms !== undefined)
                payload.latency_ms = Number(a.latency_ms);
            if (a.error !== undefined)
                payload.error = String(a.error);
            if (a.meta && typeof a.meta === "object")
                payload.meta = a.meta;
            const res = await callGatewayApi("/v1/telemetry/client-logs", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_doctor": {
            const a = (args || {});
            const report = await runNephisDoctor(ctx, {
                refresh: Boolean(a.refresh),
                includeEndpoints: Boolean(a.include_endpoints),
            });
            return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
        }
        case "nephis_prewarm_cohort": {
            const a = (args || {});
            const count = Number(a.count);
            if (!Number.isInteger(count) || count < 1 || count > 200) {
                return { content: [{ type: "text", text: "Error: 'count' must be an integer between 1 and 200." }], isError: true };
            }
            const idemCheck = validateIdempotencyKey(a.idempotency_key);
            if (idemCheck.error) {
                return { content: [{ type: "text", text: idemCheck.error }], isError: true };
            }
            const webhookCheck = validateHttpUrl(a.webhook_url, "webhook_url");
            if (webhookCheck.error) {
                return { content: [{ type: "text", text: webhookCheck.error }], isError: true };
            }
            const headers = {};
            if (idemCheck.value)
                headers["Idempotency-Key"] = idemCheck.value;
            const res = await callGatewayApi("/v1/cohorts/prewarm", {
                method: "POST",
                headers,
                body: JSON.stringify({
                    cohort_id: a.cohort_id,
                    name: a.name,
                    count,
                    template: a.template,
                    runtime: a.runtime,
                    db_engine: a.db_engine,
                    profile: a.profile,
                    external_ids: a.external_ids,
                    webhook_url: webhookCheck.value,
                    webhook_secret: a.webhook_secret,
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_get_cohort": {
            const cohortId = String(args?.cohort_id || "").trim();
            if (!cohortId) {
                return { content: [{ type: "text", text: "Error: 'cohort_id' is required." }], isError: true };
            }
            const res = await callGatewayApi(`/v1/cohorts/${encodeURIComponent(cohortId)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_cohort_fleet": {
            const cohortId = String(args?.cohort_id || "").trim();
            if (!cohortId) {
                return { content: [{ type: "text", text: "Error: 'cohort_id' is required." }], isError: true };
            }
            const res = await callGatewayApi(`/v1/cohorts/${encodeURIComponent(cohortId)}/fleet`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_cohort_slot_action": {
            const a = (args || {});
            const cohortId = String(a.cohort_id || "").trim();
            const slotId = String(a.slot_id || "").trim();
            const action = String(a.action || "").trim().toLowerCase();
            if (!cohortId || !slotId || !["reset", "reclaim"].includes(action)) {
                return {
                    content: [{ type: "text", text: "Error: 'cohort_id', 'slot_id', and valid 'action' ('reset' or 'reclaim') are required." }],
                    isError: true,
                };
            }
            const res = await callGatewayApi(`/v1/cohorts/${encodeURIComponent(cohortId)}/slots/${encodeURIComponent(slotId)}/${encodeURIComponent(action)}`, { method: "POST" });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_teardown_cohort": {
            const cohortId = String(args?.cohort_id || "").trim();
            if (!cohortId) {
                return { content: [{ type: "text", text: "Error: 'cohort_id' is required." }], isError: true };
            }
            const res = await callGatewayApi(`/v1/cohorts/${encodeURIComponent(cohortId)}/teardown`, {
                method: "POST",
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_submit_job": {
            const a = (args || {});
            const idemCheck = validateIdempotencyKey(a.idempotency_key);
            if (idemCheck.error) {
                return { content: [{ type: "text", text: idemCheck.error }], isError: true };
            }
            const targetCheck = validateHttpUrl(a.target_url, "target_url");
            if (targetCheck.error) {
                return { content: [{ type: "text", text: targetCheck.error }], isError: true };
            }
            const webhookCheck = validateHttpUrl(a.webhook_url, "webhook_url");
            if (webhookCheck.error) {
                return { content: [{ type: "text", text: webhookCheck.error }], isError: true };
            }
            const headers = {};
            if (idemCheck.value)
                headers["Idempotency-Key"] = idemCheck.value;
            const res = await callGatewayApi("/v1/jobs/submit", {
                method: "POST",
                headers,
                body: JSON.stringify({
                    cohort_id: a.cohort_id,
                    external_id: a.external_id,
                    kind: a.kind || "code",
                    target_url: targetCheck.value,
                    payload: a.payload,
                    webhook_url: webhookCheck.value,
                    webhook_secret: a.webhook_secret,
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_get_job": {
            const jobId = String(args?.job_id || "").trim();
            if (!jobId) {
                return { content: [{ type: "text", text: "Error: 'job_id' is required." }], isError: true };
            }
            const res = await callGatewayApi(`/v1/jobs/${encodeURIComponent(jobId)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_jobs_leaderboard": {
            const a = (args || {});
            const params = new URLSearchParams();
            if (a.cohort_id)
                params.set("cohort_id", String(a.cohort_id));
            if (a.limit !== undefined) {
                const limitNum = Number(a.limit);
                if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 500) {
                    return { content: [{ type: "text", text: "Error: 'limit' must be an integer between 1 and 500." }], isError: true };
                }
                params.set("limit", String(limitNum));
            }
            const qs = params.toString();
            const res = await callGatewayApi(`/v1/jobs/leaderboard${qs ? `?${qs}` : ""}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_runtime_profile": {
            const a = (args || {});
            const secret = String(a.admin_secret || getAdminSecret() || "").trim();
            const headers = secret
                ? { "X-Admin-Secret": secret, "X-Admin-Key": secret }
                : {};
            if (a.action === "set" && !String(a.profile || "").trim()) {
                return { content: [{ type: "text", text: "Error: 'profile' is required when action='set'." }], isError: true };
            }
            const res = a.action === "set"
                ? await callGatewayApi("/v1/admin/profile", {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ profile: a.profile, cohort_id: a.cohort_id }),
                })
                : await callGatewayApi("/v1/admin/profile", { headers });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_list_mesh_nodes": {
            const a = (args || {});
            const secret = String(a.admin_secret || getAdminSecret() || "").trim();
            const headers = secret
                ? { "X-Admin-Secret": secret, "X-Admin-Key": secret }
                : {};
            const qs = a.kind ? `?kind=${encodeURIComponent(String(a.kind))}` : "";
            const res = await callGatewayApi(`/v1/internal/nodes${qs}`, { headers });
            return formatEschatonMeshNodesOutput(res);
        }
        case "nephis_list_api_keys": {
            const res = await callGatewayApi("/v1/auth/keys");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_create_api_key": {
            const a = (args || {});
            const keyName = String(a.name || "").trim();
            if (!keyName) {
                return { content: [{ type: "text", text: "Error: 'name' is required." }], isError: true };
            }
            const res = await callGatewayApi("/v1/auth/keys", {
                method: "POST",
                body: JSON.stringify({
                    name: keyName,
                    ...(a.environment ? { environment: String(a.environment) } : {}),
                    ...(a.rate_limit_rps !== undefined ? { rate_limit_rps: Number(a.rate_limit_rps) } : {}),
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_revoke_api_key": {
            const a = (args || {});
            const keyId = String(a.key_id || "").trim();
            if (!keyId) {
                return { content: [{ type: "text", text: "Error: 'key_id' is required." }], isError: true };
            }
            const res = await callGatewayApi(`/v1/auth/keys/${encodeURIComponent(keyId)}`, {
                method: "DELETE",
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_issue_stream_ticket": {
            const a = (args || {});
            const scope = String(a.scope || "*").trim();
            if (!["*", "logs:stream", "telemetry:stream", "cdc:stream"].includes(scope)) {
                return {
                    content: [{ type: "text", text: `Error: invalid stream ticket scope '${scope}'. Allowed: *, logs:stream, telemetry:stream, cdc:stream.` }],
                    isError: true,
                };
            }
            const adminSecret = getAdminSecret();
            const headers = adminSecret
                ? { "X-Admin-Secret": adminSecret, "X-Admin-Key": adminSecret }
                : {};
            const res = await callGatewayApi("/v1/auth/stream-ticket", {
                method: "POST",
                headers,
                body: JSON.stringify({ scope }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_github_list_repos": {
            const res = await callGatewayApi("/v1/github/repos");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_github_list_branches": {
            const a = (args || {});
            const ownerRaw = String(a.owner || "").trim();
            const repoRaw = String(a.repo || "").trim();
            if (!ownerRaw || !repoRaw) {
                return { content: [{ type: "text", text: "Error: 'owner' and 'repo' are required." }], isError: true };
            }
            const owner = encodeURIComponent(ownerRaw);
            const repo = encodeURIComponent(repoRaw);
            const res = await callGatewayApi(`/v1/github/repos/${owner}/${repo}/branches`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "nephis_autofreeze": {
            const built = buildAutofreezeRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await dispatchCourseLabRequest(built.request);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        default:
            return null;
    }
}
