# NEPHIS MCP Server (`nephis-mcp-server`)

Production Model Context Protocol (MCP) server for the **NEPHIS 3-Product Suite**:
- **Eschaton** — sandboxed code execution, asymptotic complexity profiling, ASan/UBSan/LSan memory diagnostics, DBMS/FileIO/SpecialJudge grading.
- **Thanaton** — copy-deployment sandboxes, lab branching, single-call X-Ray, live `main` vs branch compare-probes, 6-ring Linux kernel isolation telemetry, and lifecycle checkpoints.
- **Mnemon** — branchable databases (PostgreSQL primary live; MySQL, MongoDB, Redis, SQLite, Qdrant are feature-flagged), WarmSchemaPool telemetry, bounded branch row-diffs, snapshots, and 1-call resets. Mnemon branches route under `/v1/db/v1/projects/{id}/branches` on the gateway.

**Lean by default (`--profile=labs`, 22 curated tools `<= 25`)** so Cursor, Claude Desktop, and Windsurf get fast, high-accuracy tool selection on first install without flooding LLM context. Switch to `--profile=coding-agent` (21 tools) for autonomous coding sandboxes, or opt into the full surface (120 enabled tools) with `--profile=full` or `--tools=all`. Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), returns **dual output** (compact summary in `content` + bounded typed JSON in `structuredContent`), **fails closed** on HTTP/auth/toolchain errors (`isError: true` with real status, `request_id`, and remediation), and **scrubs secrets** (API keys, DB passwords in URLs, Bearer headers, JWTs) from all outputs and logs.

No performance number, free-tier promise, or synthetic latency is claimed here. Measure on your own workload against the 3 active NEPHIS surfaces: `https://nephis.theeducode.com` (public front door & unified gateway), `https://control-nephis.theeducode.com` (customer control console), and `https://example-nephis.theeducode.com` (B2B reference examples). `execution_mode` is strictly `"sandbox"`, `isolation_mode: "process"` on free tier returns `HTTP 403` (`ISOLATION_MODE_FORBIDDEN`), and PITR is dropped (`HTTP 410 Gone`, `PITR_DROPPED`).

---

## 1-Paste Setup (Cursor & Claude Desktop)

### 1. Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "nephis": {
      "command": "npx",
      "args": ["-y", "nephis-mcp-server@1.1.3", "--profile=labs"],
      "env": {
        "NEPHIS_API_KEY": "mrd_live_YOUR_KEY",
        "NEPHIS_GATEWAY_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

### 2. Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "nephis": {
      "command": "npx",
      "args": ["-y", "nephis-mcp-server@1.1.3", "--profile=coding-agent"],
      "env": {
        "NEPHIS_API_KEY": "mrd_live_YOUR_KEY",
        "NEPHIS_GATEWAY_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

**Remote Streamable HTTP:**
```json
{
  "mcpServers": {
    "nephis-http": {
      "url": "https://nephis.theeducode.com/mcp",
      "headers": {
        "Authorization": "Bearer mrd_live_YOUR_KEY"
      }
    }
  }
}
```

### 3. VS Code (`.vscode/mcp.json`)

```json
{
  "inputs": [
    {
      "id": "nephis-api-key",
      "type": "promptString",
      "description": "NEPHIS API Key",
      "password": true
    }
  ],
  "servers": {
    "nephis": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "nephis-mcp-server@1.1.3", "--profile=labs"],
      "env": {
        "NEPHIS_API_KEY": "${input:nephis-api-key}",
        "NEPHIS_GATEWAY_URL": "https://nephis.theeducode.com"
      }
    }
  }
}
```

---

## Environment Variables & Curated Profiles

| Variable | Required | Default | Description |
|---|---|---|---|
| `NEPHIS_API_KEY` | Yes | — | Provider-issued API key (or stored in `~/.nephis/credentials.json`). |
| `NEPHIS_GATEWAY_URL` | No | `https://nephis.theeducode.com` | Unified NEPHIS gateway base URL (`NEPHIS_BASE_URL` also accepted). |
| `NEPHIS_MCP_PROFILE` | No | `labs` | Curated MCP profile: `labs` (22 tools, default), `coding-agent` (21 tools), or `full` (all enabled tools). Overridden by `--profile=...`. |
| `NEPHIS_MCP_TOOLS` | No | — | Product suite filter: `all`, `eschaton`, `thanaton`, `mnemon`, `labs`, or comma-separated (e.g., `thanaton,mnemon`). Overridden by `--profile` / `--tools`. |
| `THANATON_API_URL` | No | `NEPHIS_GATEWAY_URL` | Optional override for Thanaton compute control plane. |
| `MNEMON_API_URL` | No | `https://db.theeducode.com` | Optional override for Mnemon database control plane. |
| `ESCHATON_API_URL` | No | `NEPHIS_GATEWAY_URL` | Optional override for Eschaton execution API. |
| `NEPHIS_ADMIN_SECRET` | No | — | Optional operator secret enabling 4 admin fleet tools (visible in `--profile=full` / `--tools=all`). |

### CLI Flags

```bash
# Default lean profile: 22 curated lab, DB, grading, and verification tools
npx -y nephis-mcp-server@1.1.3
npx -y nephis-mcp-server@1.1.3 --profile=labs

# Lean coding-agent profile: 21 curated sandbox, checkpoint, SQL, and diagnostics tools
npx -y nephis-mcp-server@1.1.3 --profile=coding-agent

# Opt-in full tool catalog (power users)
npx -y nephis-mcp-server@1.1.3 --profile=full
npx -y nephis-mcp-server@1.1.3 --tools=all

# Single product suite filters (keeps core platform auth/health/doctor tools active)
npx -y nephis-mcp-server@1.1.3 --tools=eschaton
npx -y nephis-mcp-server@1.1.3 --tools=thanaton
npx -y nephis-mcp-server@1.1.3 --tools=mnemon
npx -y nephis-mcp-server@1.1.3 --tools=labs

# CLI help & version
npx -y nephis-mcp-server@1.1.3 --help
npx -y nephis-mcp-server@1.1.3 --version
```

---

## Composite Workflow Tools (Wave 14)

- **`nephis_quickstart_lab`** — Creates a course lab from a starter pack (`POST /v1/labs`), provisions a student branch (`POST /v1/labs/{id}/branches`), and verifies lab readiness (`GET /v1/labs/{id}`) in one MCP tool call with `Idempotency-Key` headers and fail-closed step error propagation.
- **`nephis_verify_webhook_receipt`** — Offline constant-time HMAC-SHA256 verification (`crypto.timingSafeEqual`) for NEPHIS `X-Nephis-Signature` (`sha256=<hex>`) webhook receipts. Never makes network calls and never echoes the signing secret.

---

## Product Tool Suites & High-Signal Tools

### 1. Eschaton (`--tools=eschaton`)
- **`eschaton_diagnostics_run`** *(alias: `eschaton_diagnostics`)* — Unified structured diagnostics run (`POST /v1/execute`) returning bounded telemetry for `Complexity`, `Sanitizer` / `MemoryProfile`, `DBMS`, `FileIO`, `SpecialJudge`, and `Apex`. Fails closed on missing toolchain binaries (`tool_error`).
- Includes `eschaton_execute_suite`, `eschaton_execute_routed`, `eschaton_preflight_check`, `eschaton_complexity_profile`, `eschaton_sanitize_check`, `eschaton_dbms_eval`, `eschaton_fileio_eval`, `eschaton_special_judge`, `eschaton_pacing_metrics`.

### 2. Thanaton (`--tools=thanaton` & `--profile=labs`)
- **`thanaton_lab_xray`** — Single-call lab/branch X-Ray (`GET /api/v1/labs/{lab_id}/xray`).
- **`thanaton_lab_compare_probe`** — Live `main` vs student-branch HTTP probe diff (`POST /api/v1/labs/{lab_id}/branches/{branch}/compare`).
- **`thanaton_sandbox_isolation`** — Live Linux kernel isolation telemetry (`GET /api/v1/sandboxes/{sandbox_id}/isolation`).
- **`thanaton_lab_checkpoints`** — Lifecycle checkpoint history (`GET /api/v1/labs/{lab_id}/branches/{branch}/checkpoints`).
- Course Labs: `thanaton_create_lab_branch`, `thanaton_reset_lab_branch`, `thanaton_grade_lab_branch`, `thanaton_freeze_lab_branch`, `nephis_autofreeze`.

### 3. Mnemon (`--tools=mnemon`)
- **`mnemon_db_warm_pool`** — Live WarmSchemaPool telemetry (`GET /v1/projects/{project_id}/schema-pool`).
- **`mnemon_db_row_diff`** — Bounded branch row-diff (`GET /v1/projects/{project_id}/branches/diff`).
- 6-engine database tooling (`postgres`, `mysql`, `mongodb`, `redis`, `sqlite`, `qdrant`), branching, snapshots, and WarmSchemaPool operations.
