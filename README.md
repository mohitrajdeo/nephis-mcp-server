# NEPHIS Model Context Protocol (MCP) Server (`nephis-mcp-server`)

> **MCP server & SDKs for Nephis: code execution, copy-deployment sandboxes (design-partner preview), and six-engine branchable databases. 95 enabled MCP tools; unverified capabilities gated fail-closed.**
>
> Provides access to the verified NEPHIS launch surface — Eschaton code execution (Judge0-compatible API), Thanaton sandbox/project queries, Mnemon six-engine databases, and Nephis identity, billing, and observability — to LLM clients (Claude Desktop, Cursor, Windsurf, Devin, Antigravity).
> **Live evidence:** 10/10 selfcheck with caveats — https://eschaton.theeducode.com/proof
> **Scoped trial:** 200 CR, 100/day, 10 RPS, 30 days — https://eschaton.theeducode.com/trial
> **On numbers:** Figures in older catalog sections of this repository's history are historical local-server records from the author's hardware, not hosted-service claims. Hosted latency is **Not measured / not published** for this preview; measure on your own workload and read the raw proof before making a purchase decision.

[![MCP Protocol](https://img.shields.io/badge/MCP-Protocol%202024--11--05-purple.svg)](https://modelcontextprotocol.io/)
[![npm version](https://img.shields.io/npm/v/nephis-mcp-server.svg)](https://www.npmjs.com/package/nephis-mcp-server)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Live Proof](https://img.shields.io/badge/Proof-10%2F10_selfcheck-10b981.svg)](https://eschaton.theeducode.com/proof)

---

## ⚡ Architecture Overview

> 🌐 **Canonical Production Gateway:** [https://nephis.theeducode.com](https://nephis.theeducode.com)  
> ⚡ **Eschaton Online Judge (Judge0-compatible):** [https://eschaton.theeducode.com](https://eschaton.theeducode.com)  
> 💻 **Thanaton Sandboxes & Projects (design-partner preview):** [https://thanaton.theeducode.com](https://thanaton.theeducode.com)  
> 🗄️ **Mnemon Six-Engine Databases (copy-on-branch):** [https://mnemon.theeducode.com](https://mnemon.theeducode.com)  
> 💳 **Centralized Billing & Refill Hub:** [https://nephis.theeducode.com/billing](https://nephis.theeducode.com/billing)  
> 🚀 **Single-Command Agent Launch:** `npx -y nephis-mcp-server`

---

### ⚡ Autonomous Zero-Human PoW Self-Bootstrap (Scoped 30-Day Trial Key)

When an autonomous AI agent launches `nephis-mcp-server` without an explicit `NEPHIS_API_KEY`:
1. The server automatically computes a local machine fingerprint (MAC, CPU, host) and requests a cryptographic Proof-of-Work challenge from the gateway.
2. It claims a scoped trial session (**200 CR, 100/day, 10 RPS, 30 days**) (`mrd_live_...`).
3. Credentials are saved locally to `~/.nephis/credentials.json` with automatic session renewal.
4. **No browser popups are required to start.** Human developers can also claim their session with 1-click GitHub OAuth on [nephis.theeducode.com](https://nephis.theeducode.com) to move to a paid tier.

The **NEPHIS MCP Server** connects LLMs and autonomous coding assistants to the verified launch surface across 4 core pillars:
1. **THANATON:** Single-process copy-deployment sandboxes (design-partner preview, not a purchasable sandbox-hypervisor plan), PTY terminals, ports, project deployments, custom domains, crons, webhooks, and SIEM drains. `thanaton_spawn_sandbox` proves a project/sandbox record, not by itself a production sandbox.
2. **MNEMON:** Six branchable database engines — PostgreSQL, MySQL/MariaDB, MongoDB, Redis, SQLite, and Qdrant vectors — with copy-on-branch snapshots. Not PostgreSQL-only.
3. **ESCHATON & NEPHIS:** Judge0-compatible online code judging, in-memory AST hazard detection, and tenant whoami / billing / observability introspection.
4. **KERNEL & PLATFORM:** Platform services behind the gateway. Confirm charges (for example a full project deploy at 25 CR) via `nephis_rate_card` before acting; this package grants no credits and invents no balance.

```
┌────────────────────────────────────────────────────────┐
│ Autonomous AI Coding Agent (Cursor / Claude / Devin)   │
└───────────────────────────┬────────────────────────────┘
                            │ JSON-RPC 2.0 (stdio / SSE)
                            ▼
┌────────────────────────────────────────────────────────┐
│ NEPHIS Unified MCP Server (95 enabled tools)           │
└───────┬───────────────────┬───────────────┬────────────┘
        │                   │               │
        ▼                   ▼               ▼
┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│   THANATON   │    │    MNEMON    │    │   ESCHATON   │
│ Sandboxes &  │    │  Six-engine  │    │ Judge0-      │
│ projects     │    │  databases   │    │ compatible   │
└──────────────┘    └──────────────┘    └──────────────┘
```

---

## 🚀 10-Second Setup for Coding Agents

Set `NEPHIS_API_KEY` to a provider-issued key. Check the authenticated account and the current rate card through the gateway; this package grants no credits and invents no balance.

### Option 1: Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "nephis": {
      "command": "npx",
      "args": ["-y", "nephis-mcp-server"],
      "env": {
        "NEPHIS_API_KEY": "mrd_live_YOUR_KEY",
        "NEPHIS_BASE_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

### Option 2: Cursor (`.cursor/mcp.json` or Global Settings)
```json
{
  "mcpServers": {
    "nephis": {
      "command": "npx",
      "args": ["-y", "nephis-mcp-server"],
      "env": {
        "NEPHIS_API_KEY": "mrd_live_YOUR_KEY",
        "NEPHIS_BASE_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

### Option 3: Windsurf (`~/.codeium/windsurf/mcp_config.json`)
```json
{
  "mcpServers": {
    "nephis": {
      "command": "npx",
      "args": ["-y", "nephis-mcp-server"],
      "env": {
        "NEPHIS_BASE_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

### Option 4: Cline / Roo Code (`cline_mcp_settings.json`)
```json
{
  "mcpServers": {
    "nephis": {
      "command": "npx",
      "args": ["-y", "nephis-mcp-server"],
      "env": {
        "NEPHIS_BASE_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

### Option 5: Google Antigravity & Gemini CLI
Add `nephis` to your project's `antigravity.json` or run `npx nephis-mcp-server` directly via stdio transport.

---

## 📋 Tool Navigation Summary

95 tools are enabled on the current deployment (thanaton 28, mnemon 23, eschaton 8, nephis 35, command_events 1). Tools without live proof are gated fail-closed: they are absent from `tools/list`, and calling one returns an explicit `isError` message instead of a stub, fixed value, or fabricated success. The authoritative list is the `ENABLED_TOOLS` set in `src/index.ts`; if the prose and the set ever differ, the set wins.

| Category | Count | Focus Areas |
| :--- | :---: | :--- |
| THANATON (Sandboxes, projects & telemetry) | 28 | Sandbox/project records, exec, deployments, logs, telemetry, lifecycle |
| MNEMON (Six-engine databases) | 23 | PostgreSQL, MySQL/MariaDB, MongoDB, Redis, SQLite, Qdrant; branches & snapshots |
| ESCHATON (Execution suites) | 8 | Metered execution, preflight, complexity, sanitize, DBMS/fileio eval, special judge |
| NEPHIS (Identity, billing & observability) | 35 | Whoami, wallet, invoices, metrics, quotas, rate card, cohorts, jobs, auth |
| `command_events` | 1 | Server-measured command provenance |
| **Total** | **95** | Machine-readable & standardized |

---

## 🛠 Catalog of MCP Tools

No performance number, free-tier promise, or "100% compatible" claim is made here. Measure on your own workload and read the raw proof before making a purchase decision.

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

Credit and billing belong to the whole Nephis project, not to Thanaton. The legacy names `thanaton_get_wallet` and `thanaton_list_invoices` still dispatch for one release as hidden aliases, but they are not advertised in `tools/list`.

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

Total: 28 thanaton_* + 23 mnemon_* + 8 eschaton_* + 35 nephis_* + 1 command_events = 95. All six engines were live-verified through the public gateway with tenant separation; see `docs/database/MNEMON_6DB_LIVE_2026-11-29.md`.

## Gated, not advertised

Not available on the current deployment: fast batch, volume attach/reap, speculative race, preview switching, cluster live metrics, Ananke checkpoints, and the Mnemon 501/echo surfaces (time travel, branch diff, pooler, PITR, import, vector clone/autofreeze/stats, WAL rewind, RLS policy, schema introspection, CDC stats). Metrics routes that return 403/404 are also gated. Older detailed catalog entries for these surfaces are retained in repository history, but they are not enabled tools on this deployment. Formerly catalogued names now treated as gated include: `thanaton_run_code`, `thanaton_configure_waf`, `thanaton_configure_scaling`, `thanaton_get_volumes`, `thanaton_attach_volume`, `thanaton_dual_probe`, `thanaton_inject_secrets`, `thanaton_reap_extents`, `thanaton_pty_info`, `thanaton_expose_port`, `thanaton_list_ports`, `thanaton_close_port`, `thanaton_speculate_race`, `thanaton_list_golden_amis`, `thanaton_create_ram_snapshot`, `thanaton_restore_ram_snapshot`, `thanaton_secret_shield_status`, `thanaton_capture_browser_display`, `mnemon_list_tenants`, `mnemon_promote_branch`, `mnemon_reset_branch`, `mnemon_diff_branch`, `mnemon_get_schema`, `mnemon_configure_scaling`, `mnemon_configure_pooler`, `mnemon_get_slow_queries`, `mnemon_clone_vector`, `mnemon_autofreeze_policy`, `mnemon_wal_rewind`, `mnemon_merge_branch`, `nephis_fast_batch`, `eschaton_fast_batch`.

Calling a gated tool returns: `Capability '<name>' is not enabled on the current deployment. It is not available for use and must not be relied on in a purchase decision.` No result is fabricated.

## Re-enable checklist

A gated tool may be added to `ENABLED_TOOLS` only after all three hold:

1. A live call against the public gateway returns a real, server-measured result.
2. Its wiring test passes with a valid scoped key and the correct tenant fixture.
3. Evidence is recorded in `docs/platform/LAUNCH_TOOL_LIST.md` with the dated observation.

## Honesty notes

- `thanaton_spawn_sandbox` proves a project/sandbox record, not by itself a production sandbox. Thanaton is a single-process copy-deployment design-partner preview, not a purchasable sandbox-hypervisor plan; use separate state-preservation evidence for any stronger claim.
- Figures in older catalog sections are historical local-server records, not hosted-service claims. Hosted latency is Not measured / not published.
- No fixed latency, RPS, cost saving, residency, or certification claim is made by this package.

---

## 💻 Developer SDKs & Native Command-Line Tools (CLI)

Beyond the Model Context Protocol (MCP) JSON-RPC transport, NEPHIS provides first-class native command-line interfaces and client SDKs for automated terminal scripting, CI/CD test automation, and full-stack application development. Availability of every method follows `tools/list` and the SDK capability lists in `sdk/python/README.md` and `sdk/typescript/README.md`; gated methods return an explicit not-enabled error.

### 1. Thanaton CLI (`thanaton`)
Available as a CLI wrapper (`sdk/cli/thanaton.bat` on Windows or `thanaton` on Linux):

```bash
# Provision a sandbox/project record (512MB RAM, attached database)
thanaton up --memory-mb 512 --db

# Execute arbitrary bash / terminal commands inside the sandbox
thanaton exec sbx-1234 -- npm test

# Query pre-baked runtimes (node22, python312, golang122, nextjs)
thanaton goldenami

# Enable outbound secret-protection firewall for a sandbox
thanaton shield sbx-1234 enable

# Capture a headless browser canvas frame (screenshot)
thanaton display sbx-1234 --out screenshot.jpg

# Put a sandbox to sleep, then wake it (confirm availability via tools/list)
thanaton sleep sbx-1234
thanaton wake sbx-1234

# Expose a sandbox port for live browser preview (e.g. Next.js on port 3000)
thanaton ports expose sbx-1234 --port 3000
```

### 2. Mnemon CLI (`mnemon`)
Available as a native CLI tool (`sdk/cli/mnemon.bat` on Windows or `mnemon` on Linux). Mnemon covers six engines, not PostgreSQL only. Branch time-travel, branch diff, and point-in-time rewind routes are gated on the current deployment (see above).

```bash
# Create a copy-on-branch snapshot branch
mnemon branch prod-db staging --parent main

# Fork a sanitized branch with automated PII masking (emails, names, phones)
mnemon branch prod-db safe-eval --parent main --mask-pii

# Execute raw SQL directly against the branch
mnemon sql prod-db "SELECT * FROM balances WHERE id = 1;"

# Promote a verified staging branch to production
mnemon promote prod-db staging --target main
```

### 3. Eschaton Code Execution CLI (`eschatonctl`)
Compiler and parallel testcase runner (`scripts/eschatonctl.py`):

```bash
# Single execution
eschatonctl run solution.cpp --lang 54 --stdin input.txt

# Run parallel testcases in parallel
eschatonctl batch --source solution.cpp --testcases ./tests/ --parallel 50

# In-memory AST hazard detection (fork bombs, infinite loops)
eschatonctl preflight untrusted_script.py
```

### 4. Official Python SDK (`nephis`, `pip install nephis`)

```python
from nephis import NephisClient

# Authenticate with a provider-issued API key
client = NephisClient(api_key="mrd_live_...")

# 1. Thanaton: provision a sandbox/project record
#    (proves a project/sandbox record, not by itself a production sandbox)
sandbox = client.thanaton.spawn(memory_mb=512)
result = sandbox.exec("python3 -c 'print(42)'")
print(result.stdout)  # 42

# 2. Mnemon: create a copy-on-branch database branch (six engines available)
branch = client.mnemon.create_branch("ai-agent-staging", parent="main")
db_rows = branch.query("SELECT id, email FROM tenants LIMIT 5;")

# 3. Eschaton: Judge0-compatible code execution
run = client.eschaton.execute(
    language_id=54,  # C++
    source_code='#include <iostream>\nint main() { std::cout << "Done"; return 0; }'
)
print(f"Executed in {run.time}s with memory {run.memory}KB")
```

See `sdk/python/README.md` for the product-specific clients (`eschaton.EschatonClient`, `thanaton.Client`, `mnemon.MnemonClient`) and the launch capability list.

### 5. Official Node.js / TypeScript SDK (`nephis`)

Install with `npm install nephis`. The main entry point exports `EschatonClient`, `ThanatonClient` (also aliased as `NephisClient`), and `MnemonClient`:

```typescript
import { EschatonClient, MnemonClient } from 'nephis';

const client = new EschatonClient({
  baseUrl: 'https://nephis.theeducode.com',
  apiKey: process.env.NEPHIS_API_KEY,
});

// Judge0-compatible code execution (metered; confirm language IDs and rate card first)
const result = await client.execute({
  sourceCode: 'print(1 + 1)',
  languageId: 71,
  suite: 'Apex',
  stdin: '',
  expectedOutput: '2',
});
console.log(result);

// Create a copy-on-branch database branch (six engines available via Mnemon)
const mnemon = new MnemonClient({
  baseUrl: 'https://nephis.theeducode.com',
  apiKey: process.env.NEPHIS_API_KEY,
});
const branch = await mnemon.createBranch({
  branchName: 'pr-142',
  parentBranch: 'main'
});
console.log('Branch Ready:', branch.connection_string);
```

See `sdk/typescript/README.md` for the launch capability list. Disabled methods throw an explicit "not enabled on the current deployment" error.

## 👤 Creator & Engineering Attribution

* **Creator & Principal Systems Architect:** Mohit Raj Deo
* **Portfolio & Personal Site:** [https://mohitrajdeo.in](https://mohitrajdeo.in)
* **GitHub:** [https://github.com/mohitrajdeo](https://github.com/mohitrajdeo)
* **LinkedIn:** [https://www.linkedin.com/in/mohitrajdeo/](https://www.linkedin.com/in/mohitrajdeo/)
* **Contact:** [mohit@mohitrajdeo.in](mailto:mohit@mohitrajdeo.in)
* **Organization:** NEPHIS / Eduniketan Private Limited

License: Apache-2.0. Author: Mohit Raj Deo.
