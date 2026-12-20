# NEPHIS MCP Server (`nephis-mcp-server`)

Model Context Protocol server for the **physically verified** NEPHIS launch surface.
It exposes 91 tenant-scoped tools by default — or 95 tools when `NEPHIS_ADMIN_SECRET` / `THANATON_ADMIN_SECRET` is configured (adding 4 admin fleet tools: `thanaton_fleet_metrics`, `thanaton_fleet_projects`, `thanaton_fleet_deployments`, `thanaton_fleet_snapshots`). Breakdown: thanaton 28, mnemon 23, eschaton 8, nephis 35, command_events 1. Tools without live proof are gated fail-closed: they are absent
from `tools/list`, and calling one returns an explicit `isError` message instead of a
stub, fixed value, or fabricated success. Nephis is ephemeral execution — code in,
execute, done — with copies/branches created on demand from a base/parent and
released after use (Nephis Execute for ephemeral runs; Nephis Preview for hosted
copies); trial and paid keys have the same features, only credit balance and
limits differ.

No performance number, free-tier promise, or "100% compatible" claim is made here.
Measure on your own workload and read the raw proof before making a purchase decision.

- Public gateway: https://nephis.theeducode.com
- Frozen 10-question proof: https://eschaton.theeducode.com/proof
- Scoped trial (200 CR, 100/day, 10 RPS, 30 days): https://eschaton.theeducode.com/trial
- Release evidence: `docs/platform/RELEASE_GATING_2026-11-29.md`, `docs/platform/LAUNCH_TOOL_LIST.md`
  and `docs/database/MNEMON_6DB_LIVE_2026-11-29.md` (six live database engines)

## Install and configure

Set `NEPHIS_API_KEY` to a provider-issued key. Check the authenticated account and
the current rate card through the gateway; this package grants no credits and
invents no balance.

### Claude Desktop / Cursor / Windsurf / Cline

```json
{
  "mcpServers": {
    "nephis": {
      "command": "npx",
      "args": ["-y", "nephis-mcp-server@1.1.3"],
      "env": {
        "NEPHIS_API_KEY": "mrd_live_YOUR_KEY",
        "NEPHIS_BASE_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

Stdio transport. The same config works for other MCP clients; use the `nephis-mcp`
or `nephis-mcp-server` binary if installed globally.

### CLI discovery flags

```bash
npx -y nephis-mcp-server@1.1.3 --help
npx -y nephis-mcp-server@1.1.3 --version
```

## Platform Mode Contracts

1. **Tiered DB Isolation (`isolation_mode`):**
   - `"logical"` *(default, all tiers; `"database"` normalizes to `"logical"`)*: Schema/namespace isolation inside the shared parent engine (near-zero extra daemon RAM).
   - `"process"` *(paid tiers only)*: Physical Copy-on-Write (`PGDATA` reflink) + dedicated DB process, port, and cgroup. Free-tier requests for `"process"` are rejected with HTTP `402` or `403`.
   - Recorded across `mnemon_branches`, `deployment_branches`, and `lab_db_bindings`.
2. **Execution Mode (`execution_mode`):**
   - Only `"sandbox"` is supported across `thanaton_spawn_sandbox`, `thanaton_create_project`, `thanaton_deploy_code`, and `eschaton_execute_routed`.
   - Legacy VM (`"vm"` / `"microvm"`) execution mode is dropped and rejected with HTTP `400`. Thanaton compute targets `x86_64` (`linux/amd64`).
3. **Eschaton & Lab Grant Scopes (`database_grants.scope`):**
   - `"fork_read"` — Grantee can fork a branch and run SQL/app workloads; calling `/grade` is rejected with HTTP `403`.
   - `"fork_grade"` — Grantee can fork a branch, run workloads, and submit their own branch (not `main`) to `/grade`. Default for `lab_*` databases; non-lab databases default to `"fork_read"`.
4. **Multi-Engine Branching HTTP Contract (`mnemon_create_branch`):**
   - `postgres`, `mysql`, `mariadb` -> `POST /v1/tenants/branch` with `{"tenant_id", "new_branch", "parent_branch", "target_lsn", "engine", "isolation_mode"}`.
   - `sqlite`, `redis`, `mongodb`, `qdrant` -> `POST /v1/{engine}/tenants/branch` with `{"parent_tenant", "tenant_id", "new_branch", "parent_branch", "engine", "isolation_mode"}` (where `parent_tenant` is `parent_branch` if non-empty and not `"main"`, otherwise `tenant_id`).

## Agent Quickstart Workflows

1. **Auth & Health Check:** Call `nephis_whoami` -> `nephis_health` -> `nephis_readyz` -> `nephis_account` (confirm tenant ID, tier, and credit balance).
2. **Project & Sandbox Lifecycle:** `thanaton_list_projects` -> `thanaton_create_project` (`execution_mode: "sandbox"`) -> `thanaton_deploy_code` -> `thanaton_get_logs` -> `thanaton_stop_project` / `thanaton_destroy_sandbox`.
3. **Database Branching & SQL:** `mnemon_list_tenants` -> `mnemon_create_branch` (`isolation_mode: "logical"` or paid `"process"`) -> `mnemon_execute_sql` (or `mnemon_sqlite_query` / `mnemon_redis_command` / `mnemon_mongo_query` / `mnemon_qdrant_query`) -> `mnemon_delete_tenant` for cleanup.
4. **Routed Code Execution & Grading:** `eschaton_preflight_check` -> `eschaton_execute_routed` (safe code runs in Eschaton; OS-level code falls back to a Thanaton `sandbox`; DBMS + `db_backend: "mnemon"` runs on Mnemon) -> `eschaton_dbms_eval`.

## Error & Remediation Contract

Upstream HTTP errors are never swallowed or turned into fabricated successes. Failed tool calls set `isError: true` and return structured JSON containing `error`, `status_code`, `request_id`, `service`, `raw_body`, and `remediation` (plus `error_code` and `retry_after` when present):

| HTTP Status | Cause | Actionable Remediation |
|---|---|---|
| `400` | Validation error or dropped mode (`execution_mode: "vm"`, invalid `isolation_mode`) | Use `execution_mode: "sandbox"` and `isolation_mode: "logical"` or `"process"`. |
| `401` | Missing or invalid `NEPHIS_API_KEY` | Verify `NEPHIS_API_KEY` (or `~/.nephis/credentials.json`) via `nephis_whoami`. |
| `402` | Credits exhausted or paid tier required for `isolation_mode: "process"` | Inspect balance via `nephis_account`, top up, or retry with `isolation_mode: "logical"`. |
| `403` | Tenant mismatch, free-tier `"process"` rejection, `fork_read` calling `/grade`, or missing `NEPHIS_ADMIN_SECRET` | Switch to `"logical"` on free tier, request `fork_grade` scope for grading, or verify tenant/admin credentials. |
| `404` | Unknown tenant, project, branch, or endpoint | Confirm IDs via `thanaton_list_projects` or `mnemon_list_tenants`. |
| `409` | Branch, project slug, or tenant already exists | Choose a unique name or inspect existing resources. |
| `429` | Rate limit exceeded | Wait for the `Retry-After` interval before retrying. |
| `500` / `502` / `503` | Upstream or gateway error | Capture `request_id`, check `nephis_health` / `nephis_readyz`, and retry idempotent operations. |

## Enabled tool list (95)

### Identity, billing, observability, cohorts, jobs, auth and agent env (nephis 35)
- `nephis_whoami` — authenticated identity and tenant.
- `nephis_get_wallet` — credit wallet for the authenticated Nephis project (USD and credits, tier and compute limits).
- `nephis_list_invoices` — invoices for that same Nephis project.
- `nephis_user_metrics`, `nephis_reliability`, `nephis_health`, `nephis_readyz`, `nephis_account`, `nephis_account_usage`, `nephis_user_quotas`, `nephis_recent_logs`, `nephis_endpoints`, `nephis_rate_card`, `nephis_report_client_log`, `nephis_doctor` — observability, quotas, rate card and diagnostics.
- `nephis_prewarm_cohort`, `nephis_get_cohort`, `nephis_cohort_fleet`, `nephis_cohort_slot_action`, `nephis_teardown_cohort` — prewarm cohorts (confirm charges via `nephis_rate_card`).
- `nephis_submit_job`, `nephis_get_job`, `nephis_jobs_leaderboard`, `nephis_runtime_profile`, `nephis_list_mesh_nodes` — bounded grading queue, runtime profiles and node mesh.
- `nephis_agent_env_up`, `nephis_agent_checkpoint`, `nephis_agent_rollback`, `nephis_agent_speculate` — speculative agent environments (confirm availability via `tools/list`).
- `nephis_list_api_keys`, `nephis_create_api_key`, `nephis_revoke_api_key`, `nephis_issue_stream_ticket`, `nephis_github_list_repos`, `nephis_github_list_branches` — self-service auth, API keys, stream tickets and GitHub OAuth.
- `command_events` — server-measured command provenance for the authenticated tenant.

Credit and billing belong to the whole Nephis project, not to Thanaton. The
legacy names `thanaton_get_wallet` and `thanaton_list_invoices` still dispatch
for one release as hidden aliases, but they are not advertised in `tools/list`.

### Eschaton execution suites (8)
- `eschaton_execute_suite` — metered code execution through a named suite.
- `eschaton_preflight_check` — source preflight verdict.
- `eschaton_complexity_profile` — instruction/complexity profile.
- `eschaton_sanitize_check` — memory and hazard detection.
- `eschaton_dbms_eval` — database-task grading.
- `eschaton_fileio_eval` — filesystem-task grading.
- `eschaton_special_judge` — custom checker evaluation.
- `eschaton_execute_routed` — routed execution (Eschaton/Thanaton sandbox/Mnemon contract).

### Sandbox, project and telemetry (thanaton 28)
- `thanaton_exec_command` — run a command in a live sandbox (billed per the live rate card).
- `thanaton_spawn_sandbox` — provision a sandbox/project record.
- `thanaton_list_projects` — list projects for the authenticated tenant.
- `thanaton_list_deployments` — list deployments.
- `thanaton_get_logs` — read deployment logs.
- `thanaton_deployment_status` — inspect deployment status.
- `thanaton_inspect_environments` — inspect environments.
- `thanaton_project_metrics` — project analytics.
- `thanaton_sandbox_telemetry` — sandbox hardware telemetry.
- `thanaton_fleet_metrics` — aggregate fleet metrics.
- `thanaton_fleet_projects` — per-project fleet records.
- `thanaton_fleet_deployments` — deployment fleet records.
- `thanaton_fleet_snapshots` — snapshot fleet records.
- `thanaton_list_sandboxes`, `thanaton_wake_sandbox`, `thanaton_sleep_sandbox`, `thanaton_destroy_sandbox` — sandbox lifecycle (destroy is destructive).
- `thanaton_create_project`, `thanaton_stop_project`, `thanaton_start_project`, `thanaton_stop_project_branch`, `thanaton_start_project_branch` — project lifecycle.
- `thanaton_manage_env` — project environment variables.
- `thanaton_rollback`, `thanaton_promote` — deployment rollback/promotion (destructive: production traffic moves).
- `thanaton_deploy_code` — deploy code to a project slot (billed per the live rate card; full project deploy 25 CR).
- `thanaton_slot_metrics` — project slot metrics.
- `thanaton_reset_workspace` — reset workspace (destructive: contents cleared).

### Mnemon engines and database control (mnemon 23)
- `mnemon_execute_sql` — PostgreSQL queries.
- `mnemon_mysql_query` — MySQL/MariaDB queries (uses `mysql_<tenant>` internally).
- `mnemon_mongo_query` — MongoDB document queries.
- `mnemon_redis_command` — Redis commands.
- `mnemon_sqlite_query` — SQLite queries.
- `mnemon_vector_search` / `mnemon_vector_upsert` — Qdrant vectors.
- `mnemon_create_tenant` — provision a tenant/engine (quota-enforced).
- `mnemon_create_branch` — copy-on-write database branch.
- `mnemon_create_snapshot` / `mnemon_list_snapshots` — snapshot create/list.
- `mnemon_manage_extensions` — list PostgreSQL extensions.
- `mnemon_reconcile_schema` — analyse a safe migration.
- `mnemon_delete_tenant` — delete a tenant (destructive).
- `mnemon_mysql_tables`, `mnemon_sqlite_tables`, `mnemon_mongodb_collections`, `mnemon_qdrant_collections`, `mnemon_qdrant_query` — engine introspection and query helpers.
- `mnemon_project_mysql_query`, `mnemon_project_sqlite_query`, `mnemon_project_mongodb_query`, `mnemon_project_redis_command` — project-scoped engine queries.

Total: 28 thanaton_* + 23 mnemon_* + 8 eschaton_* + 35 nephis_* + 1 command_events = 95. The authoritative list is the `ENABLED_TOOLS` set in
`src/index.ts`; if the prose and the set ever differ, the set wins. All six
engines were live-verified through the public gateway with tenant separation;
see `docs/database/MNEMON_6DB_LIVE_2026-11-29.md`.

## Gated, not advertised

Not available on the current deployment: fast batch, volume attach/reap, speculative
race, preview switching, cluster live metrics, Ananke checkpoints, and the Mnemon
501/echo surfaces (time travel, branch
diff, pooler, PITR, import, vector clone/autofreeze/stats, WAL rewind, RLS policy,
schema introspection, CDC stats). Metrics routes that return 403/404 are also gated.

Calling a gated tool returns: `Capability '<name>' is not enabled on the current
deployment. It is not available for use and must not be relied on in a purchase
decision.` No result is fabricated.

## Re-enable checklist

A gated tool may be added to `ENABLED_TOOLS` only after all three hold:

1. A live call against the public gateway returns a real, server-measured result.
2. Its wiring test passes with a valid scoped key and the correct tenant fixture.
3. Evidence is recorded in `docs/platform/LAUNCH_TOOL_LIST.md` with the dated observation.

## Honesty notes

- `thanaton_spawn_sandbox` proves a project/sandbox record, not by itself a
  production sandbox. Thanaton is a single-process copy-deployment
  design-partner preview, not a purchasable microVM plan; use separate
  state-preservation evidence for any stronger claim.
- No fixed latency, RPS, cost saving, residency, certification or unlimited-free
  claim is made by this package.

License: Apache-2.0. Author: Mohit Raj Deo.
