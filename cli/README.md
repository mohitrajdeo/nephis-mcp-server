# Nephis CLI Tools (`sdk/cli/`)

Python launchers, lab/branch extensions, and local manual-page providers for `thanaton`, `mnemon`, `eschatonctl`, and `nephisctl`.

- `thanaton lab ...` and `thanaton|mnemon|eschatonctl man [COMMAND]` run standalone directly from `sdk/cli/`.
- All other commands delegate to the installed Python SDK (`sdk/python`).

## Quickstart Workflows for Agents & Developers

```bash
# 1. Self-discover commands and full manual pages offline
python3 sdk/cli/thanaton man
python3 sdk/cli/thanaton man lab
python3 sdk/cli/mnemon man branch
python3 sdk/cli/eschatonctl man
python3 sdk/cli/thanaton lab --help

# 2. Auth, account tier & credit check
python3 sdk/cli/thanaton whoami
python3 sdk/cli/eschatonctl account --json

# 3. Provision an isolated sandbox (execution_mode="sandbox" only)
python3 sdk/cli/thanaton up --execution-mode sandbox --memory-mb 512

# 4. Create a full-stack lab with selective Mnemon DBs, fork a branch, and grade it
python3 sdk/cli/thanaton lab create my-lab --service backend:nodejs:3000 --database postgres --json
python3 sdk/cli/thanaton lab list --json
python3 sdk/cli/thanaton lab branch create lab_my-lab_12345 student-1 --isolation-mode logical --json
python3 sdk/cli/thanaton lab grade lab_my-lab_12345 student-1 --http-path /health --expect-status 200 --json
python3 sdk/cli/thanaton lab branch delete lab_my-lab_12345 student-1 --yes
python3 sdk/cli/thanaton lab delete lab_my-lab_12345 --yes

# 5. Mnemon database branching (logical vs process) & SQL
python3 sdk/cli/mnemon branch prod-db staging --parent main --isolation-mode logical --json
python3 sdk/cli/mnemon branch prod-db perf-eval --parent main --isolation-mode process --json
python3 sdk/cli/mnemon sql prod-db "SELECT count(*) FROM users;" --branch staging --json
```

> `nephisctl` currently prints a static summary; some commands named in that summary are not wired as dispatchable subcommands. Use `thanaton`, `mnemon`, and `eschatonctl` directly.

## Platform Contracts Enforced by the CLI

1. **Compute Execution Mode (`execution_mode: "sandbox"`):**
   - `thanaton up`, `thanaton lab create`, and `thanaton lab branch create` always send `execution_mode: "sandbox"`.
   - Legacy MicroVM/vm modes (`vm`, `microvm`, `firecracker`) are dropped and rejected locally (exit code `2`) and by `nephis-gateway` / `thanaton-control-plane` (HTTP `400`).
2. **Tiered Database Isolation (`isolation_mode: "logical" | "process"`):**
   - `logical` (default; all tiers): shares the parent database instance with per-branch `ROLE` + `SCHEMA` + `search_path`. Required for free tiers and student copy-deployments/labs.
   - `process` (paid tiers only): physical copy-on-write clone of `PGDATA` (Linux FICLONE reflinks) with a dedicated DB process, port, and cgroup. Rejected on the free tier (`HTTP 403` at `nephis-gateway`, `HTTP 402 UPGRADE_REQUIRED` at `thanaton-control-plane` / `mnemon-control-plane`).
   - Legacy alias `database` is normalized to `logical`.
   - `X-User-Tier` and `isolation_mode` propagate end-to-end (`nephis-gateway` -> `thanaton-control-plane` -> `mnemon-control-plane` -> `mnemon-daemon`) and are persisted in `mnemon_branches`, `deployment_branches`, and `lab_db_bindings`.
3. **Database & Lab Grant Scopes (`fork_read` vs `fork_grade`):**
   - `fork_read`: grantee can fork and read the lab/database; `POST /grade` returns HTTP `403`.
   - `fork_grade`: grantee can fork, read, and submit their branch for grading (grantees still cannot grade `main`).
   - When `--scope` is omitted, `lab_*` IDs default to `fork_grade` and all other database IDs default to `fork_read`.

## Complete Lab & Grant Command Reference (`sdk/cli/thanaton`)

| Command | HTTP Method & Route | Key Flags & Defaults |
|---|---|---|
| `lab create NAME` | `POST /api/v1/labs` | `--service ROLE:RUNTIME[:PORT]` (req, repeatable; `backend\|frontend\|worker`), `--database ENGINE` (`postgres\|mysql\|mongodb\|redis\|sqlite\|qdrant`), `--slug`, `--init-command`, `--json` |
| `lab list` | `GET /api/v1/labs` | `--json` |
| `lab get LAB_ID` | `GET /api/v1/labs/{id}` | `--json` |
| `lab delete LAB_ID --yes` | `DELETE /api/v1/labs/{id}` | `--yes` (required), `--json` |
| `lab branch create LAB_ID NAME` | `POST /api/v1/labs/{id}/branches` | `--parent` (default `main`), `--isolation-mode logical\|process` (default `logical`), `--ttl-seconds SEC`, `--json` |
| `lab branch delete LAB_ID BRANCH --yes` | `DELETE /api/v1/labs/{id}/branches/{branch}` | `--yes` (required), `--json` |
| `lab grade LAB_ID BRANCH` | `POST /api/v1/labs/{id}/branches/{branch}/grade` | `--service-role`, `--command`, `--http-path`, `--expect-status`, `--timeout`, `--http-assertions FILE`, `--sql-assertions FILE`, `--json` |
| `lab grant create` | `POST /v1/admin/database/grant` | `--database DB` (req), `--grantee TENANT` (defaults to `*` when `--visibility public`), `--owner`, `--scope fork_read\|fork_grade`, `--visibility granted\|public\|private`, `--expires-at RFC3339`, `--json` |
| `lab grant list` | `GET /v1/admin/database/grant` | `--tenant TENANT`, `--json` |
| `lab grant revoke GRANT_ID` | `DELETE /v1/admin/database/grant?id=...` | `--json` |
| `lab grant audit` | `GET /v1/admin/database/grant/audit` | `--grant-id ID`, `--json` |

`nephis-gateway` proxies `GET`, `POST`, and `DELETE` on `/v1/admin/database/grant` as well as `GET /v1/admin/database/grant/audit` to `thanaton-control-plane` (`/api/v1/admin/database/grant*`), and `thanaton-control-plane` also exposes `/v1/admin/database/grant*` directly when `THANATON_ADMIN_URL` is configured.

## Authentication, Headers & Environment Variables

| Variable | Purpose |
|---|---|
| `NEPHIS_API_KEY` / `THANATON_API_KEY` / `MNEMON_API_KEY` | Primary bearer / API key (`Authorization: Bearer <key>` and `X-API-Key: <key>`) |
| `NEPHIS_BASE_URL` / `THANATON_URL` / `THANATON_BASE_URL` | Gateway base URL (default: `https://nephis.theeducode.com`) |
| `MNEMON_API_URL` / `ESCHATON_API_URL` | Product-specific gateway URL overrides |
| `THANATON_ADMIN_SECRET` / `NEPHIS_ADMIN_SECRET` | Admin credential sent as `X-Admin-Secret` for `lab grant` routes |
| `THANATON_ADMIN_URL` | Optional direct `thanaton-control-plane` URL for `lab grant` routes (defaults to base URL) |
| `NEPHIS_TIMEOUT` | HTTP request timeout in seconds (default: `60`) |

All `POST` requests include an auto-generated `Idempotency-Key` UUID header.

## Exit Codes & Error Responses

- **Exit `0`:** Command succeeded.
- **Exit `1`:** HTTP or transport failure (prints raw HTTP status, verbatim backend response body, and an actionable hint to `stderr` — errors are never swallowed or masked).
- **Exit `2`:** CLI usage error, local validation error (e.g. dropped `vm` mode, invalid engine, missing `--yes`), or missing required flag.

| HTTP Status | Meaning & Actionable Remediation |
|---|---|
| `400` | Validation error (e.g. dropped `execution_mode="vm"`, invalid `isolation_mode`, duplicate/unsupported engine, invalid branch name). Check `--help`. |
| `401` | Missing or invalid `NEPHIS_API_KEY` / `THANATON_API_KEY` / `X-Admin-Secret`. |
| `402` | Insufficient credits, plan quota reached, or free tier requesting `isolation_mode="process"` (`UPGRADE_REQUIRED`). Check `thanaton whoami` or use `--isolation-mode logical`. |
| `403` | Forbidden: free/guest tier requesting `isolation_mode="process"` at gateway, `fork_read` grant calling `/grade`, grantee grading `main`, or cross-tenant access. |
| `404` | Resource (lab, sandbox, project, or branch) not found or not visible to your tenant. |
| `409` | Conflict: branch or resource already exists, or child branches depend on the branch being deleted. |
| `429` | Rate limit exceeded; back off and retry. |
| `500` / `502` / `503` | Backend or upstream control-plane/daemon error; retry shortly or check `/health`. |

## Offline Unit Tests

```bash
python3 -m unittest discover -s sdk/cli -p "test_*.py" -v
```
