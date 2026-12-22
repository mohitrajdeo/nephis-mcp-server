/**
 * Thanaton product tool module for nephis-mcp-server.
 *
 * Adds Wave 9 high-signal endpoints:
 *   - thanaton_lab_xray (alias: lab_xray)                 -> GET  /api/v1/labs/{id}/branches/{branch}/xray
 *   - thanaton_lab_compare_probe (alias: lab_compare_probe) -> POST /api/v1/labs/{id}/compare-probe
 *   - thanaton_sandbox_isolation (alias: sandbox_isolation) -> GET  /api/v1/sandboxes/{id}/isolation
 *   - thanaton_lab_checkpoints (alias: lab_checkpoints)   -> GET  /api/v1/labs/{id}/branches/{branch}/checkpoints
 *
 * Pure TypeScript module (zero external dependencies).
 */
import { validateBoundedInteger, validateProjectIdentifier, } from "../security-guards.js";
import { getToolAnnotations } from "./annotations.js";
import { buildDualToolOutput, } from "./secret-scrubber.js";
import { validateHttpUrl, validateOptionalCommand, } from "../security-guards.js";
import { ALLOWED_FRONTEND_MODES, ALLOWED_LAB_PROFILES, buildCreateLabBranchRequest, buildFreezeLabBranchRequest, buildGradeLabBranchRequest, buildResetLabBranchRequest, validateStarterFiles, } from "./course-labs.js";
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const ALLOWED_COMPARE_MODES = new Set(["http", "sql"]);
const ALLOWED_HTTP_METHODS = new Set([
    "GET",
    "HEAD",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
]);
export const THANATON_WAVE9_TOOL_NAMES = [
    "thanaton_lab_xray",
    "thanaton_lab_compare_probe",
    "thanaton_sandbox_isolation",
    "thanaton_lab_checkpoints",
];
export const THANATON_TOOL_ALIASES = {
    lab_xray: "thanaton_lab_xray",
    lab_compare_probe: "thanaton_lab_compare_probe",
    sandbox_isolation: "thanaton_sandbox_isolation",
    lab_checkpoints: "thanaton_lab_checkpoints",
};
export const THANATON_WAVE9_TOOLS = [
    {
        name: "thanaton_lab_xray",
        description: "Single-call X-Ray inspection of a Thanaton lab branch (GET /api/v1/labs/{id}/branches/{branch}/xray). Returns autofreeze state, idle RAM bytes, bounded files_diff, secret-scrubbed DB bindings, isolation/execution modes, preview URL, parent lineage, and checkpoint count.",
        annotations: getToolAnnotations("thanaton_lab_xray"),
        inputSchema: {
            type: "object",
            properties: {
                lab_id: {
                    type: "string",
                    description: "Lab ID or slug.",
                },
                branch: {
                    type: "string",
                    description: "Branch name to inspect (e.g., 'main' or a student/agent branch name).",
                },
                service_role: {
                    type: "string",
                    description: "Optional service_role query filter for multi-service labs.",
                },
            },
            required: ["lab_id", "branch"],
        },
    },
    {
        name: "thanaton_lab_compare_probe",
        description: "Run a live side-by-side HTTP or SQL compare probe against 'main' vs a target lab branch (POST /api/v1/labs/{id}/compare-probe). Returns real status codes, latencies, and structural JSON or line-level text diff.",
        annotations: getToolAnnotations("thanaton_lab_compare_probe"),
        inputSchema: {
            type: "object",
            properties: {
                lab_id: {
                    type: "string",
                    description: "Lab ID or slug.",
                },
                branch: {
                    type: "string",
                    description: "Target non-main branch name to compare against 'main'.",
                },
                service_role: {
                    type: "string",
                    description: "Optional service role in multi-service labs.",
                },
                mode: {
                    type: "string",
                    enum: ["http", "sql"],
                    description: "Probe mode: 'http' (default) or 'sql'.",
                },
                method: {
                    type: "string",
                    enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
                    description: "HTTP method when mode='http' (default: GET). Grantees are restricted to GET/HEAD.",
                },
                path: {
                    type: "string",
                    description: "Relative HTTP path starting with '/' when mode='http' (e.g., '/api/health').",
                },
                headers: {
                    type: "object",
                    description: "Optional HTTP request headers map when mode='http'.",
                },
                body: {
                    type: "string",
                    description: "Optional HTTP request body string when mode='http'.",
                },
                sql: {
                    type: "string",
                    description: "Read-only SQL query to compare between main and branch when mode='sql'.",
                },
                timeout_sec: {
                    type: "number",
                    description: "Probe timeout in seconds (1..30, default: 10).",
                },
            },
            required: ["lab_id", "branch"],
        },
    },
    {
        name: "thanaton_sandbox_isolation",
        description: "Inspect the 6-ring Linux Kernel Isolation 'Onion Shield' for a Thanaton sandbox (GET /api/v1/sandboxes/{id}/isolation): OverlayFS, pivot_root, Landlock ABI, Seccomp-BPF, netns, cgroup v2 telemetry, PSI pressure, OOM events, and egress audit blocks. Fails closed (HTTP 503 / isError: true) on non-Linux hosts or when kernel telemetry is absent.",
        annotations: getToolAnnotations("thanaton_sandbox_isolation"),
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: {
                    type: "string",
                    description: "Sandbox, project, or deployment branch ID/slug.",
                },
            },
            required: ["sandbox_id"],
        },
    },
    {
        name: "thanaton_lab_checkpoints",
        description: "List recorded lifecycle checkpoints for a Thanaton lab branch (GET /api/v1/labs/{id}/branches/{branch}/checkpoints) for replay and diff inspection.",
        annotations: getToolAnnotations("thanaton_lab_checkpoints"),
        inputSchema: {
            type: "object",
            properties: {
                lab_id: {
                    type: "string",
                    description: "Lab ID or slug.",
                },
                branch: {
                    type: "string",
                    description: "Branch name (e.g., 'main' or a forked branch).",
                },
                service_role: {
                    type: "string",
                    description: "Optional service_role query filter.",
                },
            },
            required: ["lab_id", "branch"],
        },
    },
];
export function buildLabXrayRequest(rawArgs) {
    const labId = validateProjectIdentifier(rawArgs.lab_id, "lab_id");
    if (labId.error || !labId.value) {
        return { error: labId.error || "Error: 'lab_id' is required." };
    }
    const branch = validateProjectIdentifier(rawArgs.branch, "branch");
    if (branch.error || !branch.value) {
        return { error: branch.error || "Error: 'branch' is required." };
    }
    let query = "";
    if (rawArgs.service_role !== undefined && rawArgs.service_role !== null && rawArgs.service_role !== "") {
        const role = validateProjectIdentifier(rawArgs.service_role, "service_role");
        if (role.error)
            return { error: role.error };
        if (role.value) {
            query = `?service_role=${encodeURIComponent(role.value)}`;
        }
    }
    return {
        request: {
            service: "thanaton",
            method: "GET",
            endpoint: `/api/v1/labs/${encodeURIComponent(labId.value)}/branches/${encodeURIComponent(branch.value)}/xray${query}`,
        },
    };
}
export function buildLabCheckpointsRequest(rawArgs) {
    const labId = validateProjectIdentifier(rawArgs.lab_id, "lab_id");
    if (labId.error || !labId.value) {
        return { error: labId.error || "Error: 'lab_id' is required." };
    }
    const branch = validateProjectIdentifier(rawArgs.branch, "branch");
    if (branch.error || !branch.value) {
        return { error: branch.error || "Error: 'branch' is required." };
    }
    let query = "";
    if (rawArgs.service_role !== undefined && rawArgs.service_role !== null && rawArgs.service_role !== "") {
        const role = validateProjectIdentifier(rawArgs.service_role, "service_role");
        if (role.error)
            return { error: role.error };
        if (role.value) {
            query = `?service_role=${encodeURIComponent(role.value)}`;
        }
    }
    return {
        request: {
            service: "thanaton",
            method: "GET",
            endpoint: `/api/v1/labs/${encodeURIComponent(labId.value)}/branches/${encodeURIComponent(branch.value)}/checkpoints${query}`,
        },
    };
}
export function buildLabCompareProbeRequest(rawArgs) {
    const labId = validateProjectIdentifier(rawArgs.lab_id, "lab_id");
    if (labId.error || !labId.value) {
        return { error: labId.error || "Error: 'lab_id' is required." };
    }
    const branch = validateProjectIdentifier(rawArgs.branch, "branch");
    if (branch.error || !branch.value) {
        return { error: branch.error || "Error: 'branch' is required." };
    }
    if (branch.value.toLowerCase() === "main") {
        return { error: "Error: 'branch' must be a non-main target branch to compare against 'main'." };
    }
    const modeRaw = rawArgs.mode !== undefined && rawArgs.mode !== null && rawArgs.mode !== ""
        ? String(rawArgs.mode).trim().toLowerCase()
        : "http";
    if (!ALLOWED_COMPARE_MODES.has(modeRaw)) {
        return { error: "Error: 'mode' must be 'http' or 'sql'." };
    }
    const timeoutCheck = validateBoundedInteger(rawArgs.timeout_sec, "timeout_sec", 1, 30);
    if (timeoutCheck.error)
        return { error: timeoutCheck.error };
    const body = {
        branch: branch.value,
        mode: modeRaw,
        ...(timeoutCheck.value !== undefined ? { timeout_sec: timeoutCheck.value } : {}),
    };
    if (rawArgs.service_role !== undefined && rawArgs.service_role !== null && rawArgs.service_role !== "") {
        const role = validateProjectIdentifier(rawArgs.service_role, "service_role");
        if (role.error)
            return { error: role.error };
        if (role.value)
            body.service_role = role.value;
    }
    if (modeRaw === "sql") {
        const sql = typeof rawArgs.sql === "string" ? rawArgs.sql.trim() : "";
        if (!sql) {
            return { error: "Error: 'sql' is required when mode is 'sql'." };
        }
        body.sql = sql;
    }
    else {
        const method = rawArgs.method !== undefined && rawArgs.method !== null && rawArgs.method !== ""
            ? String(rawArgs.method).trim().toUpperCase()
            : "GET";
        if (!ALLOWED_HTTP_METHODS.has(method)) {
            return {
                error: `Error: unsupported HTTP method '${method}'. Allowed: GET, HEAD, POST, PUT, PATCH, DELETE.`,
            };
        }
        body.method = method;
        if (rawArgs.path !== undefined && rawArgs.path !== null && rawArgs.path !== "") {
            if (typeof rawArgs.path !== "string") {
                return { error: "Error: 'path' must be a string starting with '/'." };
            }
            const p = rawArgs.path.trim();
            if (!p.startsWith("/") || p.startsWith("//") || CONTROL_CHAR_RE.test(p)) {
                return {
                    error: "Error: 'path' must be a relative path starting with a single '/' and contain no control characters.",
                };
            }
            body.path = p;
        }
        if (rawArgs.headers !== undefined && rawArgs.headers !== null) {
            if (typeof rawArgs.headers !== "object" || Array.isArray(rawArgs.headers)) {
                return { error: "Error: 'headers' must be a JSON object of string key/value pairs." };
            }
            const cleanHeaders = {};
            for (const [k, v] of Object.entries(rawArgs.headers)) {
                if (typeof v !== "string" || CONTROL_CHAR_RE.test(k) || CONTROL_CHAR_RE.test(v)) {
                    return { error: `Error: invalid header '${k}'.` };
                }
                cleanHeaders[k] = v;
            }
            body.headers = cleanHeaders;
        }
        if (rawArgs.body !== undefined && rawArgs.body !== null) {
            if (typeof rawArgs.body !== "string") {
                return { error: "Error: 'body' must be a string." };
            }
            body.body = rawArgs.body;
        }
    }
    return {
        request: {
            service: "thanaton",
            method: "POST",
            endpoint: `/api/v1/labs/${encodeURIComponent(labId.value)}/compare-probe`,
            body,
        },
    };
}
export function buildSandboxIsolationRequest(rawArgs) {
    const sandboxId = validateProjectIdentifier(rawArgs.sandbox_id, "sandbox_id");
    if (sandboxId.error || !sandboxId.value) {
        return { error: sandboxId.error || "Error: 'sandbox_id' is required." };
    }
    return {
        request: {
            service: "thanaton",
            method: "GET",
            endpoint: `/api/v1/sandboxes/${encodeURIComponent(sandboxId.value)}/isolation`,
        },
    };
}
export function formatLabXrayOutput(res) {
    const labId = String(res.lab_id || "—");
    const branch = String(res.branch || "—");
    const status = String(res.status || "—");
    const autofreeze = String(res.autofreeze_state || "—");
    const idleRam = res.idle_ram_bytes !== null && res.idle_ram_bytes !== undefined ? `${res.idle_ram_bytes}B` : "—";
    const fileCount = res.file_count ?? 0;
    const iso = String(res.isolation_mode || "—");
    const execMode = String(res.execution_mode || "—");
    const checkpoints = res.checkpoints_count ?? 0;
    const lineageLen = Array.isArray(res.parent_lineage) ? res.parent_lineage.length : 0;
    const summary = `Lab X-Ray (${labId} @ ${branch}): status=${status}, autofreeze=${autofreeze}, idle_ram=${idleRam}, ` +
        `files_diff=${fileCount}, isolation_mode=${iso}, execution_mode=${execMode}, checkpoints=${checkpoints}, lineage_depth=${lineageLen}.`;
    return buildDualToolOutput(summary, res, {
        boundOptions: { maxStringChars: 4096, maxArrayItems: 64, maxObjectKeys: 120 },
    });
}
export function formatLabCompareProbeOutput(res) {
    const labId = String(res.lab_id || "—");
    const branch = String(res.branch || "—");
    const mode = String(res.mode || "http");
    const main = (res.main && typeof res.main === "object" ? res.main : {});
    const target = (res.target && typeof res.target === "object" ? res.target : {});
    const diff = (res.diff && typeof res.diff === "object" ? res.diff : {});
    const jsonChanges = Array.isArray(diff.json_changes) ? diff.json_changes.length : 0;
    const textLines = Array.isArray(diff.text_diff_lines) ? diff.text_diff_lines.length : 0;
    const summary = `Compare Probe (${labId}: main vs ${branch}, mode=${mode}): ` +
        `main=${main.reachable ? `HTTP ${main.status_code ?? "ok"} (${main.duration_ms ?? "—"}ms)` : `unreachable (${main.error || "error"})`}, ` +
        `target=${target.reachable ? `HTTP ${target.status_code ?? "ok"} (${target.duration_ms ?? "—"}ms)` : `unreachable (${target.error || "error"})`}, ` +
        `identical=${Boolean(diff.identical)}, status_delta=${Boolean(diff.status_delta)}, ` +
        `json_changes=${jsonChanges}, text_diff_lines=${textLines}.`;
    return buildDualToolOutput(summary, res, {
        boundOptions: { maxStringChars: 4096, maxArrayItems: 80 },
    });
}
export function formatSandboxIsolationOutput(res) {
    const sandboxId = String(res.sandbox_id || "—");
    const available = res.available === true;
    if (!available) {
        const reason = String(res.reason || "kernel isolation telemetry unavailable");
        return buildDualToolOutput(`Sandbox Isolation (${sandboxId}): UNAVAILABLE — ${reason}`, res, { isError: true });
    }
    const rings = Array.isArray(res.rings) ? res.rings : [];
    const enforced = rings.filter((r) => r && typeof r === "object" && r.status === "enforced").length;
    const summary = `Sandbox Isolation (${sandboxId}): available=true, rings_enforced=${enforced}/${rings.length}, ` +
        `overlayfs=${String(res.overlayfs || "—")}, pivot_root=${String(res.pivot_root || "—")}, ` +
        `landlock=${String(res.landlock_abi || "—")}, seccomp=${String(res.seccomp_bpf || "—")}, ` +
        `netns=${String(res.netns || "—")}, egress_blocked=${res.egress_blocked_count ?? "—"}.`;
    return buildDualToolOutput(summary, res, {
        boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
    });
}
export function formatLabCheckpointsOutput(res) {
    const labId = String(res.lab_id || "—");
    const branch = String(res.branch || "—");
    const checkpoints = Array.isArray(res.checkpoints) ? res.checkpoints : [];
    const count = typeof res.count === "number" ? res.count : checkpoints.length;
    const latest = checkpoints.length > 0 && typeof checkpoints[checkpoints.length - 1] === "object"
        ? checkpoints[checkpoints.length - 1]
        : undefined;
    const summary = `Lab Checkpoints (${labId} @ ${branch}): count=${count}` +
        (latest ? `, latest=[#${latest.sequence ?? count} ${String(latest.kind || "—")} @ ${String(latest.timestamp || "—")}]` : "") +
        `.`;
    return buildDualToolOutput(summary, res, {
        boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
    });
}
// ---------------------------------------------------------------------------
// Thanaton Compute, Sandbox & Course Lab Tool Schemas + Handlers
// ---------------------------------------------------------------------------
export const THANATON_TOOLS = [
    {
        name: "thanaton_exec_command",
        description: "Execute an arbitrary shell command (bash, sh) inside an isolated sandbox (copy deployment; design-partner preview). Returns stdout, stderr, exit code, and any execution latency reported by the provider. Billed per the live rate card.",
        inputSchema: {
            type: "object",
            properties: {
                command: {
                    type: "string",
                    description: "The shell command to execute inside the sandbox (e.g., 'python3 -c \"print(2+2)\"', 'npm test', 'git status')",
                },
                sandbox_id: {
                    type: "string",
                    description: "Optional existing sandbox ID. If omitted, an ephemeral sandbox is requested from the provider.",
                },
                timeout_ms: {
                    type: "number",
                    description: "Maximum execution timeout in milliseconds (default: 15000)",
                },
            },
            required: ["command"],
        },
    },
    {
        name: "thanaton_run_code",
        description: "Directly run a standalone, single-file code snippet in an ephemeral, stateless sandbox (copy deployment; design-partner preview; automatically destroyed after execution; billed per the live rate card). For stateful multi-step terminal interactions, filesystem persistence, or long-running processes, use 'thanaton_spawn_sandbox' followed by 'thanaton_exec_command' passing the 'sandbox_id'.",
        inputSchema: {
            type: "object",
            properties: {
                language: {
                    type: "string",
                    enum: ["python", "javascript", "typescript", "go", "rust", "c", "cpp", "bash"],
                    description: "Programming language runtime",
                },
                code: {
                    type: "string",
                    description: "The complete source code snippet to compile and execute",
                },
                timeout_ms: {
                    type: "number",
                    description: "Timeout in milliseconds (default: 10000)",
                },
            },
            required: ["language", "code"],
        },
    },
    {
        name: "thanaton_spawn_sandbox",
        description: "Provision a new isolated sandbox (copy deployment; design-partner preview). Supports scale-to-zero stasis (0 CR per the live rate card), memory snapshots, and an optional embedded PostgreSQL database. Billed per the live rate card — confirm charges before provisioning.",
        inputSchema: {
            type: "object",
            properties: {
                runtime: {
                    type: "string",
                    enum: ["sandbox", "node", "python", "silicon"],
                    default: "sandbox",
                    description: "Runtime environment type (default: 'sandbox'; always executes in single-process sandbox mode)",
                },
                execution_mode: {
                    type: "string",
                    enum: ["sandbox"],
                    default: "sandbox",
                    description: "Execution isolation mode: only 'sandbox' is supported (legacy MicroVM 'vm' mode is dropped and rejected with 400)",
                },
                memory_mb: {
                    type: "number",
                    description: "Allocated RAM in MiB (default: 256)",
                },
                with_db: {
                    type: "boolean",
                    description: "Whether to bundle an isolated PostgreSQL database inside the sandbox",
                },
                starter_files: {
                    type: "object",
                    description: "Optional map of clean relative file paths to initial file content strings seeded into the sandbox workspace",
                    additionalProperties: { type: "string" },
                },
                auto_start: {
                    type: "boolean",
                    description: "Whether to automatically start the sandbox service command on creation",
                },
                init_command: {
                    type: "string",
                    description: "Optional initialization command to run when starting the sandbox",
                },
                idle_freeze_seconds: {
                    type: "integer",
                    minimum: 0,
                    maximum: 86400,
                    description: "Optional inactivity timeout before auto-freeze (0 or omitted lets backend resolve 30s/60s/180s by org tier)",
                },
            },
        },
    },
    {
        name: "thanaton_list_sandboxes",
        description: "List all active, sleeping, and managed sandboxes across the current tenant.",
        inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
    {
        name: "thanaton_wake_sandbox",
        description: "Request wake of a sleeping/hibernated sandbox from its memory snapshot. Any latency reported comes from the provider; no fixed wake time is published.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: {
                    type: "string",
                    description: "The ID of the sleeping sandbox to wake",
                },
            },
            required: ["sandbox_id"],
        },
    },
    {
        name: "thanaton_sleep_sandbox",
        description: "Scale a sandbox to zero (hibernates RAM to snapshot; stasis is 0 CR per the live rate card).",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: {
                    type: "string",
                    description: "The ID of the running sandbox to put to sleep",
                },
            },
            required: ["sandbox_id"],
        },
    },
    {
        name: "thanaton_destroy_sandbox",
        description: "Terminate processes, tear down TAP network interface, cgroups, and reclaim all sandbox resources. Destructive: the sandbox is removed.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: {
                    type: "string",
                    description: "The ID of the sandbox to destroy",
                },
            },
            required: ["sandbox_id"],
        },
    },
    {
        name: "thanaton_list_projects",
        description: "List all Thanaton serverless application projects and their live domains.",
        inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
    {
        name: "thanaton_create_project",
        description: "Create a new project/application deployment target in Thanaton.",
        inputSchema: {
            type: "object",
            properties: {
                name: { type: "string", description: "Project name" },
                slug: { type: "string", description: "Optional custom project slug" },
                runtime: { type: "string", enum: ["nodejs", "python", "go", "rust", "docker"], description: "Application runtime (default: nodejs)" },
                execution_mode: { type: "string", enum: ["sandbox"], default: "sandbox", description: "Execution isolation mode: 'sandbox' only (legacy MicroVM 'vm' mode is dropped and rejected with 400)" },
                app_port: { type: "number", description: "Internal HTTP listening port (default: 3000)" },
                starter_files: {
                    type: "object",
                    description: "Optional map of clean relative file paths to initial file contents",
                    additionalProperties: { type: "string" },
                },
                auto_start: { type: "boolean", description: "Whether to automatically start the project service after creation" },
                init_command: { type: "string", description: "Optional initialization command for the project service" },
                idle_freeze_seconds: {
                    type: "integer",
                    minimum: 0,
                    maximum: 86400,
                    description: "Optional idle auto-freeze timeout in seconds (0 or omitted lets backend resolve 30s/60s/180s by org tier)",
                },
            },
            required: ["name"],
        },
    },
    {
        name: "thanaton_stop_project",
        description: "Stop (sleep) a running Thanaton project workload and mark its state SLEEPING in Postgres.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_start_project",
        description: "Start (wake) a stopped/sleeping Thanaton project workload and mark its state READY.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_stop_project_branch",
        description: "Stop (sleep) a running deployment branch workload and mark its state SLEEPING.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                branch_id: { type: "string", description: "Target deployment branch ID or name (not 'main')" },
            },
            required: ["project_id", "branch_id"],
        },
    },
    {
        name: "thanaton_start_project_branch",
        description: "Start (wake) a stopped/sleeping deployment branch workload and mark its state READY.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                branch_id: { type: "string", description: "Target deployment branch ID or name (not 'main')" },
            },
            required: ["project_id", "branch_id"],
        },
    },
    {
        name: "thanaton_deploy_code",
        description: "Deploy code directly to a Thanaton project or application slot. Starts the workload (copy deployment; design-partner preview) and routes public domain traffic to it. Billed per the live rate card (full project deploy: 25 CR); confirm before deploying.",
        inputSchema: {
            type: "object",
            properties: {
                project_slug: { type: "string", description: "Target project slug or ID" },
                project_id: { type: "string", description: "Target project ID" },
                environment: {
                    type: "string",
                    enum: ["production", "staging"],
                    description: "Target deployment slot: production (live domain) or staging (preview)",
                    default: "production",
                },
                branch: {
                    type: "string",
                    description: "Linked Mnemon DB or git branch for zero-copy staging isolation",
                },
                bundle_tar_b64: { type: "string", description: "Base64 encoded tarball of code" },
                image: { type: "string", description: "Base OCI/sandbox image to use" },
                code: { type: "string", description: "Source code of the application entrypoint (e.g. FastAPI, Flask, Express, or Next.js code)" },
                filename: { type: "string", description: "Entrypoint filename (default: app.py for python, server.js for nodejs)" },
                runtime: { type: "string", enum: ["python", "nodejs"], description: "Runtime environment" },
                execution_mode: { type: "string", enum: ["sandbox"], default: "sandbox", description: "Execution mode: 'sandbox' only (legacy MicroVM 'vm' mode is dropped and rejected with 400)" },
            },
            required: ["project_slug"],
        },
    },
    {
        name: "thanaton_get_logs",
        description: "Retrieve runtime stdout/stderr logs from a deployed Thanaton project workload (GET /api/v1/projects/{slug}/logs). Supports JSON snapshot (default) or unbuffered SSE (?stream=1, X-Accel-Buffering: no).",
        inputSchema: {
            type: "object",
            properties: {
                project_slug: { type: "string", description: "Target project slug or ID" },
                branch: { type: "string", description: "Optional deployment branch name/ID" },
                stream: { type: "boolean", description: "Optional: if true, request live tailing SSE stream (?stream=1 with Accept: text/event-stream)" },
            },
            required: ["project_slug"],
        },
    },
    {
        name: "thanaton_manage_env",
        description: "List, set, or delete project environment variables.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["list", "set", "delete"], description: "Action to perform" },
                key: { type: "string", description: "Environment variable key" },
                value: { type: "string", description: "Variable value (for set action)" },
                environment: { type: "string", enum: ["production", "preview", "development", "all"], description: "Target environment" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_rollback",
        description: "Request rollback of production traffic to a previous deployment snapshot. Destructive: production traffic moves to the previous deployment.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                deployment_id: { type: "string", description: "Target snapshot deployment ID to restore (optional, defaults to prior healthy)" },
                atomic: { type: "boolean", description: "Execute via atomic rollback coordinator (default: true)" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_promote",
        description: "Promote staging preview deployment snapshot to production traffic. Destructive: production traffic moves to the staging preview deployment.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                atomic: { type: "boolean", description: "Execute via atomic coordinator with 5-stage health gate (default: true)" },
                skip_health_gate: { type: "boolean", description: "Bypass 5-stage pre-flight health gate" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_inspect_environments",
        description: "Inspect side-by-side Staging Preview Slot vs Production Live Slot, port allocations, live health, and Mnemon DB branch state.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_diff_deployments",
        description: "Inspect Git commit differences, line changes, file stats, and Mnemon zero-copy schema diff between Staging and Production.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                from: { type: "string", description: "From commit or deployment tag (optional)" },
                to: { type: "string", description: "To commit or deployment tag (optional)" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_list_deployments",
        description: "List deployment history for a Thanaton project with staging/production slots, commit hashes, build durations, and health statuses.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_deployment_status",
        description: "Inspect specific deployment build status, duration, bundle size, worker node allocation, and live health.",
        inputSchema: {
            type: "object",
            properties: {
                id: { type: "string", description: "Deployment ID" },
            },
            required: ["id"],
        },
    },
    {
        name: "thanaton_set_preview",
        description: "Pin a deployment snapshot to the Staging Preview slot with synchronized zero-copy Mnemon database branch.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                deployment_id: { type: "string", description: "Deployment ID to pin to staging preview" },
            },
            required: ["project_id", "deployment_id"],
        },
    },
    {
        name: "thanaton_project_metrics",
        description: "Fetch live operational analytics for a Thanaton project: requests/min, p50/p95/p99 latency, HTTP status distribution, and active connections.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
            },
            required: ["project_id"],
        },
    },
    {
        name: "thanaton_sandbox_telemetry",
        description: "Fetch real-time telemetry for a Thanaton sandbox (CPU utilization %, RSS memory MB, provider-reported timings, network rx/tx, disk I/O).",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Sandbox ID (defaults to active sandbox)" },
            },
        },
    },
    {
        name: "thanaton_cluster_live_metrics",
        description: "Fetch physical cluster host telemetry (CPU %, memory used/total GB, swap, PPS, active workloads, engine score).",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "thanaton_fleet_metrics",
        description: "Thanaton fleet aggregate metrics: organizations, projects, deployments and explicitly missing guest VM / idle cost values. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "thanaton_fleet_projects",
        description: "Per-project fleet records with state, runtime, resource allocation, deployment counts and timestamps. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "thanaton_fleet_deployments",
        description: "Deployment metrics: build duration, snapshot size, status, node ID and creation timestamps. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "thanaton_fleet_snapshots",
        description: "Volume snapshot inventory with measured size_mb, state, rootfs hash and creation timestamps. Admin credentials required: set THANATON_ADMIN_SECRET (gateway admin key), otherwise the gateway returns 403.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "thanaton_configure_waf",
        description: "Inspect or configure edge Web Application Firewall (WAF) Attack Mode, rate limits, and blocklist.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["get", "set"], description: "Action to perform" },
                attack_mode: { type: "boolean", description: "Enable Under Attack Mode (cryptographic PoW challenge)" },
                rate_limit_rps: { type: "number", description: "Per-IP rate limit RPS threshold" },
                blocklist: { type: "array", items: { type: "string" }, description: "CIDR blocklist IP blocks" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_configure_scaling",
        description: "Inspect or configure Thanaton compute scaling: toggle between Serverless (scale-to-zero) and Always-On stateful execution, RAM allocation, and idle timeout.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["get", "set"], description: "Action to perform ('get' or 'set')" },
                always_on: { type: "boolean", description: "Enable 24/7 Always-On stateful background execution (Indie/Pro)" },
                idle_timeout_seconds: { type: "number", description: "Inactivity seconds before scaling to zero (min 15s)" },
                memory_mb: { type: "number", description: "RAM allocation in MB (e.g. 256, 1024, 4096)" },
                vcpu_count: { type: "number", description: "vCPU count (e.g. 1, 2, 4)" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_get_volumes",
        description: "List persistent ext4 sparse volumes attached to a sandbox for SQLite, PocketBase, or local file storage, with scale-to-zero persistence (stasis is 0 CR per the live rate card).",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Sandbox ID (default: sbx-default)" },
            },
        },
    },
    {
        name: "thanaton_attach_volume",
        description: "Attach a persistent sparse ext4 volume mounted at /data with scale-to-zero snapshot persistence.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Sandbox ID" },
                mount_path: { type: "string", description: "Target mount path inside the sandbox (default: /data)" },
                size_gb: { type: "number", description: "Virtual volume size in gigabytes (default: 10)" },
            },
            required: ["sandbox_id"],
        },
    },
    {
        name: "thanaton_inject_secrets",
        description: "Environment variable and secret injection for a sandbox without rebuilding the rootfs. Injection timing is reported only if measured by the provider; no fixed timing is published.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Sandbox ID" },
                secrets: {
                    type: "object",
                    description: "Key-value map of secrets and environment variables to inject",
                    additionalProperties: { type: "string" },
                },
            },
            required: ["sandbox_id", "secrets"],
        },
    },
    {
        name: "thanaton_pty_info",
        description: "Get real-time bidirectional WebSocket PTY terminal gateway connection details for an attached interactive sandbox shell.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Target sandbox ID" },
            },
            required: ["sandbox_id"],
        },
    },
    {
        name: "thanaton_expose_port",
        description: "Allocate and expose a Layer 4 TCP wire forwarding port (antinat) from ephemeral host pool (12000-20000) for PostgreSQL, gRPC, or custom daemons.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Target sandbox ID" },
                guest_port: { type: "number", description: "Internal port inside the sandbox (e.g. 5432, 8080)" },
                protocol: { type: "string", enum: ["tcp"], default: "tcp", description: "Layer 4 transport protocol" },
                service_name: { type: "string", default: "custom", description: "Descriptive service name (e.g. postgres, grpc)" },
            },
            required: ["sandbox_id", "guest_port"],
        },
    },
    {
        name: "thanaton_list_ports",
        description: "List all active Layer 4 TCP port forwardings for a specific sandbox.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Target sandbox ID" },
            },
            required: ["sandbox_id"],
        },
    },
    {
        name: "thanaton_close_port",
        description: "Close an active Layer 4 TCP port forwarding and return the host port to the pool.",
        inputSchema: {
            type: "object",
            properties: {
                sandbox_id: { type: "string", description: "Target sandbox ID" },
                host_port: { type: "number", description: "Allocated host port number to release" },
            },
            required: ["sandbox_id", "host_port"],
        },
    },
    {
        name: "thanaton_speculate_race",
        description: "Execute multi-candidate speculative branch racing: runs N candidate code patches in parallel ephemeral sandboxes, commits the fastest passing candidate, and reaps losers.",
        inputSchema: {
            type: "object",
            properties: {
                problem_id: { type: "string", default: "default_problem", description: "Unique identifier for the task or problem" },
                candidates: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "string", description: "Unique candidate patch ID" },
                            code: { type: "string", description: "Candidate source code or patch" },
                            command: { type: "string", description: "Command to execute (e.g. pytest tests/)" },
                            language: { type: "string", description: "Language runtime (e.g. python, node)" },
                        },
                        required: ["id"],
                    },
                    description: "List of candidate hypotheses/patches to race in parallel",
                },
                timeout_ms: { type: "number", default: 30000, description: "Maximum race timeout in milliseconds" },
            },
            required: ["candidates"],
        },
    },
    {
        name: "thanaton_manage_domains",
        description: "List, add, or delete custom domains and verify SSL/TLS provisioning for a project.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["list", "add", "delete"], description: "Action to perform" },
                domain: { type: "string", description: "Domain name (e.g., api.example.com), required for add and delete" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_manage_crons",
        description: "List, register, or delete scheduled cron jobs for serverless background invocations.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["list", "add", "delete"], description: "Action to perform" },
                path: { type: "string", description: "HTTP route path to invoke (for add, e.g., /api/cron/cleanup)" },
                schedule: { type: "string", description: "Cron expression (for add, e.g., '0 * * * *')" },
                cron_id: { type: "string", description: "Cron job ID (required for delete)" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_manage_deploy_hooks",
        description: "List, create, or delete Git / CI/CD deployment webhook triggers for autonomous build execution.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["list", "create", "delete"], description: "Action to perform" },
                name: { type: "string", description: "Hook label (for create, e.g. GitHub Main Push)" },
                branch: { type: "string", description: "Target branch (for create, default: main)" },
                hook_id: { type: "string", description: "Hook ID (required for delete)" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_manage_routes",
        description: "List, set, or delete edge routing rules, rewrites, custom redirects, and HTTP security headers.",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["list", "set", "delete"], description: "Action to perform" },
                source: { type: "string", description: "Incoming path regex or pattern (for set, e.g. /api/(.*))" },
                destination: { type: "string", description: "Target URL or rewrite path (for set, e.g. /$1)" },
                type: { type: "string", enum: ["rewrite", "redirect", "header"], description: "Route rule type (default: rewrite)" },
                status: { type: "number", description: "HTTP redirect status code (e.g. 301, 302, 307, 308)" },
                route_id: { type: "string", description: "Route ID (required for delete)" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_manage_log_drains",
        description: "List, configure, or remove external SIEM log drains (Datadog, Papertrail, Axiom, HTTPS Webhooks).",
        inputSchema: {
            type: "object",
            properties: {
                project_id: { type: "string", description: "Target project ID" },
                action: { type: "string", enum: ["list", "add", "delete"], description: "Action to perform" },
                name: { type: "string", description: "Drain name / label" },
                provider: { type: "string", enum: ["webhook", "datadog", "papertrail", "axiom"], description: "SIEM provider" },
                url: { type: "string", description: "HTTPS or syslog destination URL (required for add)" },
                batch_size: { type: "number", description: "Flush batch size (default: 100)" },
                drain_id: { type: "string", description: "Drain ID (required for delete)" },
            },
            required: ["project_id", "action"],
        },
    },
    {
        name: "thanaton_slot_metrics",
        description: "Read live /proc PSS memory, CPU, and state metrics for a Thanaton project slot.",
        inputSchema: {
            type: "object",
            properties: {
                slug: { type: "string", description: "Project slug or ID" },
            },
            required: ["slug"],
        },
    },
    {
        name: "thanaton_reset_workspace",
        description: "Reset a Thanaton project's workspace to a clean state. Destructive: existing workspace contents are cleared.",
        inputSchema: {
            type: "object",
            properties: {
                slug: { type: "string", description: "Project slug or ID" },
            },
            required: ["slug"],
        },
    },
    {
        name: "thanaton_create_lab_branch",
        description: "Create an isolated Course-Lab or Practical Exam branch via POST /api/v1/labs/{id}/branches. Supports lab_profile (browser_zero, request_pooled, checkpoint_lean, dedicated), selective Mnemon databases, grants, relative-path files_diff, and idle_freeze_seconds.",
        inputSchema: {
            type: "object",
            properties: {
                lab_id: { type: "string", description: "Target course lab ID" },
                branch_name: { type: "string", description: "Optional student or agent branch name (e.g. 'student-42'; aliases: branch, name)" },
                branch: { type: "string", description: "Alias for branch_name" },
                name: { type: "string", description: "Alias for branch_name" },
                execution_mode: { type: "string", enum: ["sandbox"], default: "sandbox", description: "Execution mode ('sandbox' only; 'vm' is rejected client-side)" },
                lab_profile: {
                    type: "string",
                    enum: [...ALLOWED_LAB_PROFILES],
                    description: "Course-lab compute/isolation profile: 'browser_zero', 'request_pooled', 'checkpoint_lean', or 'dedicated'",
                },
                isolation_mode: {
                    type: "string",
                    enum: ["logical", "process"],
                    description: "Mnemon database branch isolation mode ('logical' default for student labs; 'process' paid tiers only)",
                },
                databases: {
                    type: "array",
                    description: "Selective Mnemon databases to bind/branch (engine names such as 'postgres', 'mysql', 'sqlite', 'mongodb', 'redis', 'qdrant' or config objects)",
                },
                grants: {
                    type: "array",
                    description: "Access grants or scopes (e.g. 'fork_read', 'fork_grade') to attach or validate on the branch",
                },
                files_diff: {
                    type: "object",
                    description: "Map of clean relative file paths to file content strings (or null to delete) applied over the lab's main branch",
                    additionalProperties: { type: ["string", "null"] },
                },
                starter_files: {
                    type: "object",
                    description: "Optional map of clean relative file paths to initial starter file content strings",
                    additionalProperties: { type: "string" },
                },
                auto_start: {
                    type: "boolean",
                    description: "Whether to automatically start the lab branch service on creation",
                },
                init_command: {
                    type: "string",
                    description: "Optional one-time initialization command for the lab branch service (distinct from start_command)",
                },
                idle_freeze_seconds: {
                    type: "integer",
                    minimum: 0,
                    maximum: 86400,
                    description: "Seconds of inactivity before diff-backed autofreeze suspends the branch (0 or omitted lets backend resolve 30s/60s/180s by org tier)",
                },
                start_command: {
                    type: "string",
                    description: "Optional service start command (distinct from init_command)",
                },
                grade_command: {
                    type: "string",
                    description: "Optional lab grader command",
                },
                http_path: {
                    type: "string",
                    description: "Optional default HTTP readiness/grading path (starting with '/')",
                },
                http_assertions: {
                    type: "array",
                    items: { type: "object" },
                    description: "Optional HTTP assertions for lab grading",
                },
                sql_assertions: {
                    type: "array",
                    items: { type: "object" },
                    description: "Optional SQL assertions ({ name, engine, query, contains, expected_equals })",
                },
                student_writable_paths: {
                    type: "array",
                    items: { type: "string" },
                    description: "Optional relative paths students are allowed to edit",
                },
                seed_sql: {
                    type: "string",
                    description: "Optional inline PostgreSQL/SQLite seed SQL",
                },
                seed_mysql_sql: {
                    type: "string",
                    description: "Optional inline MySQL seed SQL (alias: seed_sql_mysql)",
                },
                starter_archive_storage_key: {
                    type: "string",
                    description: "Optional object storage key for >100 KB starter archive",
                },
                expires_at: {
                    type: "string",
                    description: "Optional RFC3339 UTC expiry timestamp for automatic reaping",
                },
                ttl_seconds: {
                    type: "integer",
                    minimum: 60,
                    maximum: 2592000,
                    description: "Optional branch TTL in seconds (60-2592000)",
                },
                env: {
                    type: "object",
                    description: "Optional extra environment variables injected into the lab branch",
                    additionalProperties: { type: "string" },
                },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
            },
            required: ["lab_id"],
        },
    },
    {
        name: "thanaton_reset_lab_branch",
        description: "Reset a Course-Lab branch workspace and/or bound Mnemon databases back to clean parent state via POST /api/v1/labs/{id}/branches/{branch}/reset.",
        inputSchema: {
            type: "object",
            properties: {
                lab_id: { type: "string", description: "Target course lab ID" },
                branch: { type: "string", description: "Target lab branch name or ID to reset" },
                reset_databases: {
                    type: "boolean",
                    description: "Whether to also reset bound Mnemon database branches to parent state",
                },
                files_diff: {
                    type: "object",
                    description: "Optional relative-path file overrides to apply immediately after reset",
                    additionalProperties: { type: ["string", "null"] },
                },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
            },
            required: ["lab_id", "branch"],
        },
    },
    {
        name: "thanaton_grade_lab_branch",
        description: "Grade a Course-Lab or Practical Exam branch via POST /api/v1/labs/{id}/branches/{branch}/grade. Supports { files_diff } external Playwright grading, frontend_mode, client_bundle_ref, and webhook_url, returning the real grader_mode, tests_passed/tests_total, and signed HMAC receipt.",
        inputSchema: {
            type: "object",
            properties: {
                lab_id: { type: "string", description: "Target course lab ID" },
                branch: { type: "string", description: "Target lab branch name or ID to grade (requires fork_grade grant scope; alias: branch_name)" },
                files_diff: {
                    type: "object",
                    description: "Relative file path -> content map (or null to delete) submitted for diff-backed / external Playwright grading",
                    additionalProperties: { type: ["string", "null"] },
                },
                frontend_mode: {
                    type: "string",
                    enum: [...ALLOWED_FRONTEND_MODES],
                    description: "Frontend grading mode: 'browser_react' or 'server'",
                },
                client_bundle_ref: {
                    type: "string",
                    description: "Reference/identifier for a pre-built client bundle used in frontend/browser_zero grading",
                },
                webhook_url: {
                    type: "string",
                    description: "Optional http:// or https:// callback URL for signed grading results",
                },
                timeout_seconds: {
                    type: "integer",
                    minimum: 1,
                    maximum: 600,
                    description: "Optional grading timeout in seconds (1-600; alias: timeout_sec)",
                },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
                branch_name: { type: "string", description: "Alias for branch" },
                service_role: { type: "string", description: "Optional service role in multi-service labs" },
                mode: { type: "string", description: "Optional grading mode (command, http, sql, hybrid, playwright, pytest, external_diff)" },
                command: { type: "string", description: "Optional grader command override (alias: grade_command)" },
                grade_command: { type: "string", description: "Alias for command" },
                http_path: { type: "string", description: "Optional HTTP path to probe during grading (starting with '/')" },
                expect_status: { type: "integer", minimum: 100, maximum: 599, description: "Optional expected HTTP status code for http_path" },
                http_assertions: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            name: { type: "string" },
                            method: { type: "string" },
                            path: { type: "string" },
                            headers: { type: "object" },
                            body: {},
                            expect_status: { type: "integer" },
                            contains: { type: "string" },
                            not_contains: { type: "string" },
                        },
                    },
                    description: "Optional HTTP assertions to evaluate against the lab branch",
                },
                sql_assertions: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            name: { type: "string" },
                            engine: { type: "string" },
                            query: { type: "string" },
                            contains: { type: "string" },
                            expected_equals: {},
                        },
                        required: ["query"],
                    },
                    description: "Optional SQL assertions ({ name, engine, query, contains, expected_equals })",
                },
                async: { type: "boolean", description: "Optional: run grading asynchronously and return job_id" },
            },
            required: ["lab_id", "branch"],
        },
    },
    {
        name: "thanaton_freeze_lab_branch",
        description: "Freeze a Course-Lab branch (with optional diff-backed workspace snapshot) via POST /api/v1/labs/{id}/branches/{branch}/freeze.",
        inputSchema: {
            type: "object",
            properties: {
                lab_id: { type: "string", description: "Target course lab ID" },
                branch: { type: "string", description: "Target lab branch name or ID to freeze" },
                files_diff: {
                    type: "object",
                    description: "Optional relative file diff to persist into the freeze checkpoint",
                    additionalProperties: { type: ["string", "null"] },
                },
                preserve_db: {
                    type: "boolean",
                    description: "Whether to preserve/snapshot bound Mnemon database state while freezing compute",
                },
                reason: { type: "string", description: "Optional audit reason for freezing (<=256 chars)" },
                idempotency_key: { type: "string", description: "Optional Idempotency-Key header for safe retries" },
            },
            required: ["lab_id", "branch"],
        },
    },
    ...THANATON_WAVE9_TOOLS,
];
export async function handleThanatonTool(name, args, ctx) {
    const { callThanatonApi, dispatchCourseLabRequest, getAdminSecret, localSandboxes, trackLocalSandbox, isHttpApiError, validateExecutionMode, McpApiError, } = ctx;
    switch (name) {
        case "thanaton_spawn_sandbox": {
            const execCheck = validateExecutionMode(args?.execution_mode);
            if (execCheck.error) {
                return { content: [{ type: "text", text: execCheck.error }], isError: true };
            }
            const starterCheck = validateStarterFiles(args?.starter_files, "starter_files");
            if (starterCheck.error) {
                return { content: [{ type: "text", text: starterCheck.error }], isError: true };
            }
            const initCmdCheck = validateOptionalCommand(args?.init_command, "init_command");
            if (initCmdCheck.error) {
                return { content: [{ type: "text", text: initCmdCheck.error }], isError: true };
            }
            if (args?.auto_start !== undefined && typeof args.auto_start !== "boolean") {
                return { content: [{ type: "text", text: "Error: 'auto_start' must be a boolean." }], isError: true };
            }
            const idleCheck = validateBoundedInteger(args?.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
            if (idleCheck.error) {
                return { content: [{ type: "text", text: idleCheck.error }], isError: true };
            }
            const runtime = args?.runtime || "sandbox";
            const memoryMb = args?.memory_mb || 256;
            const withDb = Boolean(args?.with_db);
            const spawnBody = {
                runtime,
                execution_mode: execCheck.value,
                memory_mb: memoryMb,
                with_db: withDb,
            };
            if (starterCheck.value !== undefined)
                spawnBody.starter_files = starterCheck.value;
            if (args?.auto_start !== undefined)
                spawnBody.auto_start = args.auto_start;
            if (initCmdCheck.value !== undefined)
                spawnBody.init_command = initCmdCheck.value;
            // Omit idle_freeze_seconds when omitted or 0 so backend resolves 30s/60s/180s by org tier
            if (idleCheck.value !== undefined && idleCheck.value > 0) {
                spawnBody.idle_freeze_seconds = idleCheck.value;
            }
            try {
                const res = await callThanatonApi("/v1/sandboxes", {
                    method: "POST",
                    body: JSON.stringify(spawnBody),
                });
                if (typeof res?.id === "string" && res.id.trim()) {
                    trackLocalSandbox({
                        id: res.id,
                        runtime,
                        state: "running",
                        memoryMb,
                        hasDb: withDb,
                        dbUrl: res.db_url,
                        createdAt: new Date().toISOString(),
                    });
                }
                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify({
                                status: res.status ?? null,
                                sandbox_id: res.id ?? null,
                                node_id: res.node_id ?? res._trace?.node_id ?? null,
                                overspill_target: res.overspill_target ?? res._trace?.overspill_target ?? null,
                                overspill_reason: res.overspill_reason ?? res._trace?.overspill_reason ?? null,
                                idle_freeze_seconds: res.idle_freeze_seconds ?? null,
                                runtime: res.runtime ?? null,
                                state: res.state ?? null,
                                boot_duration_ms: res.boot_duration_ms ?? null,
                                db_url: res.db_url ?? null,
                                raw_response: res,
                            }, null, 2),
                        },
                    ],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_exec_command": {
            const command = String(args?.command || "").trim();
            if (!command) {
                return {
                    content: [{ type: "text", text: "Error: 'command' argument is required and cannot be empty." }],
                    isError: true,
                };
            }
            const timeoutMs = Number(args?.timeout_ms) || 15000;
            let sandboxId = args?.sandbox_id;
            if (sandboxId !== undefined && sandboxId !== null && String(sandboxId).trim() !== "") {
                const sbxCheck = validateProjectIdentifier(sandboxId, "sandbox_id");
                if (sbxCheck.error) {
                    return { content: [{ type: "text", text: sbxCheck.error }], isError: true };
                }
                sandboxId = sbxCheck.value;
            }
            else {
                sandboxId = undefined;
            }
            if (!sandboxId) {
                const running = Array.from(localSandboxes.values()).find((s) => s.state === "running");
                sandboxId = running?.id;
            }
            try {
                const res = sandboxId
                    ? await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/exec`, {
                        method: "POST",
                        body: JSON.stringify({
                            command,
                            timeout_ms: timeoutMs,
                        }),
                    })
                    : await callThanatonApi("/v1/sandboxes/run", {
                        method: "POST",
                        body: JSON.stringify({
                            command,
                            timeout_ms: timeoutMs,
                        }),
                    });
                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify({
                                sandbox_id: res.sandbox_id ?? sandboxId ?? null,
                                command,
                                stdout: res.stdout ?? res.output ?? null,
                                stderr: res.stderr ?? null,
                                exit_code: res.exit_code ?? null,
                                duration_ms: res.duration_ms ?? null,
                                raw_response: res,
                            }, null, 2),
                        },
                    ],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_run_code": {
            const language = String(args?.language || "python");
            const code = String(args?.code || "").trim();
            const timeoutMs = Number(args?.timeout_ms) || 10000;
            if (!code) {
                return {
                    content: [{ type: "text", text: "Error: 'code' argument is required and cannot be empty." }],
                    isError: true,
                };
            }
            const b64 = Buffer.from(code, "utf-8").toString("base64");
            let runnerCmd = "";
            switch (language.toLowerCase()) {
                case "python":
                    runnerCmd = `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`;
                    break;
                case "javascript":
                case "node":
                    runnerCmd = `node -e "eval(Buffer.from('${b64}', 'base64').toString('utf-8'))"`;
                    break;
                case "typescript":
                    runnerCmd = `npx -y tsx -e "eval(Buffer.from('${b64}', 'base64').toString('utf-8'))"`;
                    break;
                case "bash":
                case "sh":
                    runnerCmd = `echo '${b64}' | base64 -d | bash`;
                    break;
                default:
                    runnerCmd = `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`;
            }
            try {
                const res = await callThanatonApi(`/v1/execute`, {
                    method: "POST",
                    body: JSON.stringify({
                        language,
                        code,
                        timeout_ms: timeoutMs,
                    }),
                });
                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify({
                                language,
                                stdout: res.stdout ?? null,
                                stderr: res.stderr ?? null,
                                exit_code: res.exit_code ?? null,
                                execution_time_ms: res.execution_time_ms ?? null,
                                timing_status: res.execution_time_ms == null ? "not_measured" : "reported_by_provider",
                                raw_response: res,
                            }, null, 2),
                        },
                    ],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_list_sandboxes": {
            try {
                const remoteSandboxes = await callThanatonApi("/v1/sandboxes");
                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify(remoteSandboxes, null, 2),
                        },
                    ],
                };
            }
            catch (err) {
                if (err instanceof McpApiError && err.statusCode !== 404 && err.statusCode !== 405) {
                    throw err;
                }
                try {
                    const resp = await callThanatonApi("/api/v1/sandboxes");
                    const list = Array.isArray(resp) ? resp : (resp?.sandboxes || resp?.projects || []);
                    return {
                        content: [
                            {
                                type: "text",
                                text: JSON.stringify({ total: list.length, sandboxes: list }, null, 2),
                            },
                        ],
                    };
                }
                catch (fallbackErr) {
                    if (fallbackErr instanceof McpApiError)
                        throw fallbackErr;
                    if (err instanceof McpApiError)
                        throw err;
                    return {
                        content: [
                            {
                                type: "text",
                                text: `Thanaton API Error: failed to list sandboxes (${fallbackErr?.message || err?.message || "unreachable"})`,
                            },
                        ],
                        isError: true,
                    };
                }
            }
        }
        case "thanaton_wake_sandbox": {
            const sbxCheck = validateProjectIdentifier(args?.sandbox_id, "sandbox_id");
            if (sbxCheck.error) {
                return {
                    content: [{ type: "text", text: sbxCheck.error }],
                    isError: true,
                };
            }
            const sandboxId = sbxCheck.value;
            try {
                const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/wake`, { method: "POST" });
                let sbx = localSandboxes.get(sandboxId);
                if (sbx) {
                    sbx.state = "running";
                }
                else {
                    localSandboxes.set(sandboxId, {
                        id: sandboxId,
                        runtime: "sandbox",
                        state: "running",
                        memoryMb: 256,
                        hasDb: false,
                        createdAt: new Date().toISOString(),
                    });
                }
                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify({ status: "woken", sandbox_id: sandboxId, latency_ms: res.result?.latency_ms ?? res.wake_duration_ms ?? null }, null, 2),
                        },
                    ],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_sleep_sandbox": {
            const sbxCheck = validateProjectIdentifier(args?.sandbox_id, "sandbox_id");
            if (sbxCheck.error) {
                return {
                    content: [{ type: "text", text: sbxCheck.error }],
                    isError: true,
                };
            }
            const sandboxId = sbxCheck.value;
            try {
                const sleepRes = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/sleep`, { method: "POST" });
                let sbx = localSandboxes.get(sandboxId);
                if (sbx) {
                    sbx.state = "sleeping";
                }
                else {
                    localSandboxes.set(sandboxId, {
                        id: sandboxId,
                        runtime: "sandbox",
                        state: "sleeping",
                        memoryMb: 256,
                        hasDb: false,
                        createdAt: new Date().toISOString(),
                    });
                }
                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify(typeof sleepRes === "object" && sleepRes !== null
                                ? { sandbox_id: sandboxId, ...sleepRes }
                                : { status: "hibernated", sandbox_id: sandboxId }, null, 2),
                        },
                    ],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_destroy_sandbox": {
            const sbxCheck = validateProjectIdentifier(args?.sandbox_id, "sandbox_id");
            if (sbxCheck.error) {
                return {
                    content: [{ type: "text", text: sbxCheck.error }],
                    isError: true,
                };
            }
            const sandboxId = sbxCheck.value;
            try {
                await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}`, { method: "DELETE" });
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
            localSandboxes.delete(sandboxId);
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({ status: "destroyed", sandbox_id: sandboxId }, null, 2),
                    },
                ],
            };
        }
        case "thanaton_list_projects": {
            try {
                const res = await callThanatonApi("/api/v1/projects");
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (err) {
                if (err instanceof McpApiError)
                    throw err;
                return {
                    content: [{ type: "text", text: `Thanaton API error: ${err?.message || err}` }],
                    isError: true,
                };
            }
        }
        case "thanaton_create_project": {
            const a = (args || {});
            const execCheck = validateExecutionMode(a.execution_mode);
            if (execCheck.error) {
                return { content: [{ type: "text", text: execCheck.error }], isError: true };
            }
            const starterCheck = validateStarterFiles(a.starter_files, "starter_files");
            if (starterCheck.error) {
                return { content: [{ type: "text", text: starterCheck.error }], isError: true };
            }
            const initCmdCheck = validateOptionalCommand(a.init_command, "init_command");
            if (initCmdCheck.error) {
                return { content: [{ type: "text", text: initCmdCheck.error }], isError: true };
            }
            if (a.auto_start !== undefined && typeof a.auto_start !== "boolean") {
                return { content: [{ type: "text", text: "Error: 'auto_start' must be a boolean." }], isError: true };
            }
            const idleCheck = validateBoundedInteger(a.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
            if (idleCheck.error) {
                return { content: [{ type: "text", text: idleCheck.error }], isError: true };
            }
            const projBody = {
                name: a.name,
                slug: a.slug || "",
                runtime: a.runtime || "nodejs",
                execution_mode: execCheck.value,
                app_port: a.app_port || 3000,
            };
            if (starterCheck.value !== undefined)
                projBody.starter_files = starterCheck.value;
            if (a.auto_start !== undefined)
                projBody.auto_start = a.auto_start;
            if (initCmdCheck.value !== undefined)
                projBody.init_command = initCmdCheck.value;
            if (idleCheck.value !== undefined && idleCheck.value > 0) {
                projBody.idle_freeze_seconds = idleCheck.value;
            }
            const res = await callThanatonApi("/api/v1/projects", {
                method: "POST",
                body: JSON.stringify(projBody),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_stop_project": {
            const a = (args || {});
            const pid = String(a.project_id || "").trim();
            if (!pid)
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/stop`, { method: "POST" });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_start_project": {
            const a = (args || {});
            const pid = String(a.project_id || "").trim();
            if (!pid)
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/start`, { method: "POST" });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_stop_project_branch": {
            const a = (args || {});
            const pid = String(a.project_id || "").trim();
            const bid = String(a.branch_id || "").trim();
            if (!pid || !bid)
                return { content: [{ type: "text", text: "Error: 'project_id' and 'branch_id' are required." }], isError: true };
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/branches/${encodeURIComponent(bid)}/stop`, { method: "POST" });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_start_project_branch": {
            const a = (args || {});
            const pid = String(a.project_id || "").trim();
            const bid = String(a.branch_id || "").trim();
            if (!pid || !bid)
                return { content: [{ type: "text", text: "Error: 'project_id' and 'branch_id' are required." }], isError: true };
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(pid)}/branches/${encodeURIComponent(bid)}/start`, { method: "POST" });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_deploy_code": {
            const a = (args || {});
            const slug = String(a.project_slug || a.project_id || "").trim();
            if (!slug) {
                return {
                    content: [{ type: "text", text: "Error: 'project_slug' (or 'project_id') is required." }],
                    isError: true,
                };
            }
            const execCheck = validateExecutionMode(a.execution_mode);
            if (execCheck.error) {
                return { content: [{ type: "text", text: execCheck.error }], isError: true };
            }
            const runtime = String(a.runtime || "python");
            const defaultFilename = runtime === "nodejs" ? "server.js" : "app.py";
            const body = {
                code: a.code || "",
                filename: a.filename || defaultFilename,
                runtime,
                execution_mode: execCheck.value,
            };
            if (a.environment)
                body.environment = String(a.environment);
            if (a.branch)
                body.branch = String(a.branch);
            if (a.bundle_tar_b64)
                body.bundle_tar_b64 = String(a.bundle_tar_b64);
            if (a.image)
                body.image = String(a.image);
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/deploy`, {
                method: "POST",
                body: JSON.stringify(body),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_get_logs": {
            const a = (args || {});
            const slug = String(a.project_slug || a.project_id || "");
            if (!slug) {
                return { content: [{ type: "text", text: "Error: 'project_slug' (or 'project_id') is required." }], isError: true };
            }
            const wantsStream = a.stream === true || a.stream === "1" || a.stream === "true";
            const qs = new URLSearchParams();
            if (a.branch && String(a.branch).trim()) {
                qs.set("branch", String(a.branch).trim());
            }
            if (wantsStream) {
                qs.set("stream", "1");
            }
            const suffix = qs.toString() ? `?${qs.toString()}` : "";
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/logs${suffix}`, {
                ...(wantsStream ? { headers: { Accept: "text/event-stream" } } : {}),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_manage_env": {
            const a = (args || {});
            const project_id = String(a.project_id || "");
            if (!project_id) {
                return { content: [{ type: "text", text: "Error: 'project_id' is required." }], isError: true };
            }
            const action = String(a.action || "list");
            if (action === "list") {
                const res = await callThanatonApi(`/api/v1/projects/env?project_id=${encodeURIComponent(project_id)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "set") {
                const res = await callThanatonApi("/api/v1/projects/env", {
                    method: "POST",
                    body: JSON.stringify({
                        project_id,
                        key: a.key,
                        value: a.value,
                        environment: a.environment || "all",
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "delete") {
                const res = await callThanatonApi(`/api/v1/projects/env?project_id=${encodeURIComponent(project_id)}&key=${encodeURIComponent(a.key)}`, {
                    method: "DELETE",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            throw new Error(`Unsupported action: ${action}`);
        }
        case "thanaton_rollback": {
            const a = (args || {});
            const endpoint = a.atomic !== false ? "/api/v1/projects/rollback-atomic" : "/api/v1/projects/rollback";
            const res = await callThanatonApi(endpoint, {
                method: "POST",
                body: JSON.stringify({
                    project_id: a.project_id,
                    target_deployment_id: a.deployment_id || "",
                    deployment_id: a.deployment_id || "",
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_promote": {
            const a = (args || {});
            const endpoint = a.atomic !== false ? "/api/v1/projects/promote-atomic" : "/api/v1/projects/promote";
            const res = await callThanatonApi(endpoint, {
                method: "POST",
                body: JSON.stringify({
                    project_id: a.project_id,
                    skip_health_gate: Boolean(a.skip_health_gate),
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_inspect_environments": {
            const a = (args || {});
            const res = await callThanatonApi(`/api/v1/projects/environments?project_id=${encodeURIComponent(a.project_id)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_diff_deployments": {
            const a = (args || {});
            let url = `/api/v1/projects/diff?project_id=${encodeURIComponent(a.project_id)}`;
            if (a.from)
                url += `&from=${encodeURIComponent(a.from)}`;
            if (a.to)
                url += `&to=${encodeURIComponent(a.to)}`;
            const res = await callThanatonApi(url);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_list_deployments": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const res = await callThanatonApi(`/api/v1/projects/deployments?project_id=${encodeURIComponent(projectId)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_deployment_status": {
            const a = (args || {});
            const depId = String(a.id || "");
            const res = await callThanatonApi(`/api/v1/deployments/status?id=${encodeURIComponent(depId)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_set_preview": {
            const a = (args || {});
            const res = await callThanatonApi("/api/v1/projects/set-preview", {
                method: "POST",
                body: JSON.stringify({
                    project_id: String(a.project_id || ""),
                    deployment_id: String(a.deployment_id || ""),
                }),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_project_metrics": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const res = await callThanatonApi(`/api/v1/analytics/overview?project_id=${encodeURIComponent(projectId)}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_sandbox_telemetry": {
            const a = (args || {});
            const sbxId = a.sandbox_id ? `?sandbox_id=${encodeURIComponent(a.sandbox_id)}` : "";
            const res = await callThanatonApi(`/api/v1/user/sandboxes/telemetry${sbxId}`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_cluster_live_metrics": {
            const adminSecret = process.env.THANATON_ADMIN_SECRET || process.env.X_ADMIN_SECRET || "";
            const headers = {};
            if (adminSecret) {
                headers["X-Admin-Secret"] = adminSecret;
            }
            const res = await callThanatonApi("/api/v1/admin/metrics/live", { headers });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_fleet_metrics": {
            const adminSecret = getAdminSecret();
            const headers = {};
            if (adminSecret) {
                headers["X-Admin-Secret"] = adminSecret;
                headers["X-Admin-Key"] = adminSecret;
            }
            const res = await callThanatonApi("/api/v1/metrics/fleet/overview", { headers });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_fleet_projects": {
            const adminSecret = getAdminSecret();
            const headers = {};
            if (adminSecret) {
                headers["X-Admin-Secret"] = adminSecret;
                headers["X-Admin-Key"] = adminSecret;
            }
            const res = await callThanatonApi("/api/v1/metrics/fleet/projects", { headers });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_fleet_deployments": {
            const adminSecret = getAdminSecret();
            const headers = {};
            if (adminSecret) {
                headers["X-Admin-Secret"] = adminSecret;
                headers["X-Admin-Key"] = adminSecret;
            }
            const res = await callThanatonApi("/api/v1/metrics/fleet/deployments", { headers });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_fleet_snapshots": {
            const adminSecret = getAdminSecret();
            const headers = {};
            if (adminSecret) {
                headers["X-Admin-Secret"] = adminSecret;
                headers["X-Admin-Key"] = adminSecret;
            }
            const res = await callThanatonApi("/api/v1/metrics/fleet/snapshots", { headers });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_configure_waf": {
            const a = (args || {});
            const project_id = String(a.project_id || "");
            const action = String(a.action || "get");
            if (action === "get") {
                const res = await callThanatonApi(`/api/v1/projects/waf?project_id=${encodeURIComponent(project_id)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else {
                const res = await callThanatonApi("/api/v1/projects/waf", {
                    method: "POST",
                    body: JSON.stringify({
                        project_id,
                        attack_mode: Boolean(a.attack_mode),
                        rate_limit_rps: a.rate_limit_rps || 1000,
                        blocked_ips: a.blocked_ips || a.blocklist || [],
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
        }
        case "thanaton_configure_scaling": {
            const a = (args || {});
            const project_id = String(a.project_id || "");
            const action = String(a.action || "get");
            if (action === "get") {
                const res = await callThanatonApi(`/api/v1/projects/scaling?project_id=${encodeURIComponent(project_id)}`, {
                    method: "GET",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else {
                const payload = { project_id };
                if (a.always_on !== undefined)
                    payload.always_on = Boolean(a.always_on);
                if (a.idle_timeout_seconds !== undefined)
                    payload.idle_timeout_seconds = Number(a.idle_timeout_seconds);
                if (a.memory_mb !== undefined)
                    payload.memory_mb = Number(a.memory_mb);
                if (a.vcpu_count !== undefined)
                    payload.vcpu_count = Number(a.vcpu_count);
                const res = await callThanatonApi("/api/v1/projects/scaling", {
                    method: "POST",
                    body: JSON.stringify(payload),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
        }
        // --- Mnemon-DB Serverless PostgreSQL Tools ---
        case "thanaton_get_volumes": {
            const a = (args || {});
            const sandbox_id = String(a.sandbox_id || "sbx-default");
            try {
                const res = await callThanatonApi(`/api/v1/sandboxes/volumes?sandbox_id=${encodeURIComponent(sandbox_id)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_attach_volume": {
            const a = (args || {});
            const sandbox_id = String(a.sandbox_id || "sbx-default");
            const mount_path = String(a.mount_path || "/data");
            const size_gb = Number(a.size_gb || 10);
            try {
                const res = await callThanatonApi("/api/v1/sandboxes/volumes", {
                    method: "POST",
                    body: JSON.stringify({ sandbox_id, mount_path, size_gb }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_inject_secrets": {
            const a = (args || {});
            const sandbox_id = String(a.sandbox_id || "sbx-default");
            const secrets = (a.secrets || {});
            try {
                const res = await callThanatonApi("/api/v1/sandboxes/secrets/inject", {
                    method: "POST",
                    body: JSON.stringify({ sandbox_id, secrets }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_pty_info": {
            const sandboxId = args?.sandbox_id || "";
            try {
                const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/pty`);
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_expose_port": {
            const sandboxId = args?.sandbox_id || "";
            const guestPort = Number(args?.guest_port || 5432);
            const protocol = args?.protocol || "tcp";
            const serviceName = args?.service_name || "custom";
            try {
                const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/ports`, {
                    method: "POST",
                    body: JSON.stringify({ guest_port: guestPort, protocol, service_name: serviceName }),
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_list_ports": {
            const sandboxId = args?.sandbox_id || "";
            try {
                const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/ports`);
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_close_port": {
            const sandboxId = args?.sandbox_id || "";
            const hostPort = Number(args?.host_port || 0);
            try {
                const res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sandboxId)}/ports/${hostPort}`, {
                    method: "DELETE",
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_speculate_race": {
            const problemId = args?.problem_id || "default_problem";
            const rawCandidates = args?.candidates || [];
            const timeoutMs = Number(args?.timeout_ms || 30000);
            // The control plane executes candidates as sandboxed shell commands;
            // MCP callers supply a `code` string. Translate it into a command
            // instead of sending an unknown field that executes nothing.
            const candidates = rawCandidates.map((c) => ({
                ...c,
                command: c.command || (c.code ? `python3 -c ${JSON.stringify(c.code)}` : ""),
            }));
            try {
                const res = await callThanatonApi("/api/v1/speculate/race", {
                    method: "POST",
                    body: JSON.stringify({ problem_id: problemId, candidates, timeout_ms: timeoutMs }),
                });
                return {
                    content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Thanaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "thanaton_manage_domains": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const action = String(a.action || "list");
            if (action === "list") {
                const res = await callThanatonApi(`/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "add") {
                const res = await callThanatonApi("/api/v1/projects/domains", {
                    method: "POST",
                    body: JSON.stringify({
                        project_id: projectId,
                        domain: a.domain,
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "delete") {
                const res = await callThanatonApi(`/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}&domain=${encodeURIComponent(a.domain)}`, {
                    method: "DELETE",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            throw new Error(`Unsupported action: ${action}. Expected list, add, or delete.`);
        }
        case "thanaton_manage_crons": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const action = String(a.action || "list");
            if (action === "list") {
                const res = await callThanatonApi(`/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "add") {
                const res = await callThanatonApi("/api/v1/projects/crons", {
                    method: "POST",
                    body: JSON.stringify({
                        project_id: projectId,
                        path: a.path,
                        schedule: a.schedule,
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "delete") {
                const res = await callThanatonApi(`/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}&cron_id=${encodeURIComponent(a.cron_id)}`, {
                    method: "DELETE",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            throw new Error(`Unsupported action: ${action}. Expected list, add, or delete.`);
        }
        case "thanaton_manage_deploy_hooks": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const action = String(a.action || "list");
            if (action === "list") {
                const res = await callThanatonApi(`/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "create") {
                const res = await callThanatonApi("/api/v1/projects/deploy-hooks", {
                    method: "POST",
                    body: JSON.stringify({
                        project_id: projectId,
                        name: a.name,
                        branch: a.branch || "main",
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "delete") {
                const res = await callThanatonApi(`/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}&hook_id=${encodeURIComponent(a.hook_id)}`, {
                    method: "DELETE",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            throw new Error(`Unsupported action: ${action}. Expected list, create, or delete.`);
        }
        case "thanaton_manage_routes": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const action = String(a.action || "list");
            if (action === "list") {
                const res = await callThanatonApi(`/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "set") {
                const res = await callThanatonApi("/api/v1/projects/routes", {
                    method: "POST",
                    body: JSON.stringify({
                        project_id: projectId,
                        source: a.source,
                        destination: a.destination,
                        type: a.type || "rewrite",
                        status: a.status ? Number(a.status) : undefined,
                        headers: a.headers,
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "delete") {
                const res = await callThanatonApi(`/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}&route_id=${encodeURIComponent(a.route_id)}`, {
                    method: "DELETE",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            throw new Error(`Unsupported action: ${action}. Expected list, set, or delete.`);
        }
        case "thanaton_manage_log_drains": {
            const a = (args || {});
            const projectId = String(a.project_id || "");
            const action = String(a.action || "list");
            if (action === "list") {
                const res = await callThanatonApi(`/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}`);
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "add") {
                const urlCheck = validateHttpUrl(a.url, "url");
                if (urlCheck.error || !urlCheck.value) {
                    return {
                        content: [{ type: "text", text: urlCheck.error || "Error: 'url' is required to add a log drain." }],
                        isError: true,
                    };
                }
                const res = await callThanatonApi("/api/v1/projects/log-drains", {
                    method: "POST",
                    body: JSON.stringify({
                        project_id: projectId,
                        name: a.name || "External SIEM Drain",
                        provider: a.provider || "webhook",
                        url: urlCheck.value,
                        batch_size: a.batch_size ? Number(a.batch_size) : 100,
                    }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            else if (action === "delete") {
                const res = await callThanatonApi(`/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}&drain_id=${encodeURIComponent(a.drain_id)}`, {
                    method: "DELETE",
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            throw new Error(`Unsupported action: ${action}. Expected list, add, or delete.`);
        }
        case "thanaton_slot_metrics": {
            const slug = String(args?.slug || "");
            if (!slug) {
                return { content: [{ type: "text", text: "Error: 'slug' is required." }], isError: true };
            }
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/metrics`);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_reset_workspace": {
            const slug = String(args?.slug || "");
            if (!slug) {
                return { content: [{ type: "text", text: "Error: 'slug' is required." }], isError: true };
            }
            const res = await callThanatonApi(`/api/v1/projects/${encodeURIComponent(slug)}/reset-workspace`, {
                method: "POST",
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_create_lab_branch": {
            const built = buildCreateLabBranchRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await dispatchCourseLabRequest(built.request);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_reset_lab_branch": {
            const built = buildResetLabBranchRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await dispatchCourseLabRequest(built.request);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_grade_lab_branch": {
            const built = buildGradeLabBranchRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await dispatchCourseLabRequest(built.request);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_freeze_lab_branch": {
            const built = buildFreezeLabBranchRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await dispatchCourseLabRequest(built.request);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "thanaton_lab_xray": {
            const built = buildLabXrayRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callThanatonApi(built.request.endpoint, { method: built.request.method });
            return formatLabXrayOutput((res || {}));
        }
        case "thanaton_lab_compare_probe": {
            const built = buildLabCompareProbeRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callThanatonApi(built.request.endpoint, {
                method: built.request.method,
                body: JSON.stringify(built.request.body),
            });
            return formatLabCompareProbeOutput((res || {}));
        }
        case "thanaton_sandbox_isolation": {
            const built = buildSandboxIsolationRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callThanatonApi(built.request.endpoint, { method: built.request.method });
            return formatSandboxIsolationOutput((res || {}));
        }
        case "thanaton_lab_checkpoints": {
            const built = buildLabCheckpointsRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callThanatonApi(built.request.endpoint, { method: built.request.method });
            return formatLabCheckpointsOutput((res || {}));
        }
        default:
            return null;
    }
}
