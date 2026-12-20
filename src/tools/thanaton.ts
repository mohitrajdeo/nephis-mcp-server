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

import {
  validateBoundedInteger,
  validateProjectIdentifier,
} from "../security-guards.js";
import { getToolAnnotations, McpToolAnnotations } from "./annotations.js";
import {
  buildDualToolOutput,
  DualToolResult,
} from "./secret-scrubber.js";

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const ALLOWED_COMPARE_MODES = new Set<string>(["http", "sql"]);
const ALLOWED_HTTP_METHODS = new Set<string>([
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
] as const;

export const THANATON_TOOL_ALIASES: Record<string, string> = {
  lab_xray: "thanaton_lab_xray",
  lab_compare_probe: "thanaton_lab_compare_probe",
  sandbox_isolation: "thanaton_sandbox_isolation",
  lab_checkpoints: "thanaton_lab_checkpoints",
};

export interface ThanatonToolDefinition {
  name: string;
  description: string;
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
}

export interface ThanatonHttpRequest {
  service: "thanaton";
  method: "GET" | "POST";
  endpoint: string;
  body?: Record<string, unknown>;
}

export const THANATON_WAVE9_TOOLS: ThanatonToolDefinition[] = [
  {
    name: "thanaton_lab_xray",
    description:
      "Single-call X-Ray inspection of a Thanaton lab branch (GET /api/v1/labs/{id}/branches/{branch}/xray). Returns autofreeze state, idle RAM bytes, bounded files_diff, secret-scrubbed DB bindings, isolation/execution modes, preview URL, parent lineage, and checkpoint count.",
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
    description:
      "Run a live side-by-side HTTP or SQL compare probe against 'main' vs a target lab branch (POST /api/v1/labs/{id}/compare-probe). Returns real status codes, latencies, and structural JSON or line-level text diff.",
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
    description:
      "Inspect the 6-ring Linux Kernel Isolation 'Onion Shield' for a Thanaton sandbox (GET /api/v1/sandboxes/{id}/isolation): OverlayFS, pivot_root, Landlock ABI, Seccomp-BPF, netns, cgroup v2 telemetry, PSI pressure, OOM events, and egress audit blocks. Fails closed (HTTP 503 / isError: true) on non-Linux hosts or when kernel telemetry is absent.",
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
    description:
      "List recorded lifecycle checkpoints for a Thanaton lab branch (GET /api/v1/labs/{id}/branches/{branch}/checkpoints) for replay and diff inspection.",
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

export function buildLabXrayRequest(
  rawArgs: Record<string, unknown>
): { request?: ThanatonHttpRequest; error?: string } {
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
    if (role.error) return { error: role.error };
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

export function buildLabCheckpointsRequest(
  rawArgs: Record<string, unknown>
): { request?: ThanatonHttpRequest; error?: string } {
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
    if (role.error) return { error: role.error };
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

export function buildLabCompareProbeRequest(
  rawArgs: Record<string, unknown>
): { request?: ThanatonHttpRequest; error?: string } {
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

  const modeRaw =
    rawArgs.mode !== undefined && rawArgs.mode !== null && rawArgs.mode !== ""
      ? String(rawArgs.mode).trim().toLowerCase()
      : "http";
  if (!ALLOWED_COMPARE_MODES.has(modeRaw)) {
    return { error: "Error: 'mode' must be 'http' or 'sql'." };
  }

  const timeoutCheck = validateBoundedInteger(rawArgs.timeout_sec, "timeout_sec", 1, 30);
  if (timeoutCheck.error) return { error: timeoutCheck.error };

  const body: Record<string, unknown> = {
    branch: branch.value,
    mode: modeRaw,
    ...(timeoutCheck.value !== undefined ? { timeout_sec: timeoutCheck.value } : {}),
  };

  if (rawArgs.service_role !== undefined && rawArgs.service_role !== null && rawArgs.service_role !== "") {
    const role = validateProjectIdentifier(rawArgs.service_role, "service_role");
    if (role.error) return { error: role.error };
    if (role.value) body.service_role = role.value;
  }

  if (modeRaw === "sql") {
    const sql = typeof rawArgs.sql === "string" ? rawArgs.sql.trim() : "";
    if (!sql) {
      return { error: "Error: 'sql' is required when mode is 'sql'." };
    }
    body.sql = sql;
  } else {
    const method =
      rawArgs.method !== undefined && rawArgs.method !== null && rawArgs.method !== ""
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
      const cleanHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawArgs.headers as Record<string, unknown>)) {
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

export function buildSandboxIsolationRequest(
  rawArgs: Record<string, unknown>
): { request?: ThanatonHttpRequest; error?: string } {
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

function extractThanatonErrorText(res: Record<string, unknown>): string | undefined {
  for (const v of [res.error, res.Error, res.stderr]) {
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

function formatThanatonErrorSummary(prefix: string, res: Record<string, unknown>, errText: string): string {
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

export function formatLabXrayOutput(res: Record<string, unknown>): DualToolResult {
  const errText = extractThanatonErrorText(res);
  if (errText) {
    return buildDualToolOutput(formatThanatonErrorSummary("Lab X-Ray", res, errText), res, {
      isError: true,
      boundOptions: { maxStringChars: 4096, maxArrayItems: 64, maxObjectKeys: 120 },
    });
  }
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
  const summary =
    `Lab X-Ray (${labId} @ ${branch}): status=${status}, autofreeze=${autofreeze}, idle_ram=${idleRam}, ` +
    `files_diff=${fileCount}, isolation_mode=${iso}, execution_mode=${execMode}, checkpoints=${checkpoints}, lineage_depth=${lineageLen}.`;
  return buildDualToolOutput(summary, res, {
    boundOptions: { maxStringChars: 4096, maxArrayItems: 64, maxObjectKeys: 120 },
  });
}

export function formatLabCompareProbeOutput(res: Record<string, unknown>): DualToolResult {
  const errText = extractThanatonErrorText(res);
  if (errText) {
    return buildDualToolOutput(formatThanatonErrorSummary("Compare Probe", res, errText), res, {
      isError: true,
      boundOptions: { maxStringChars: 4096, maxArrayItems: 80 },
    });
  }
  const labId = String(res.lab_id || "—");
  const branch = String(res.branch || "—");
  const mode = String(res.mode || "http");
  const main = (res.main && typeof res.main === "object" ? res.main : {}) as Record<string, unknown>;
  const target = (res.target && typeof res.target === "object" ? res.target : {}) as Record<string, unknown>;
  const diff = (res.diff && typeof res.diff === "object" ? res.diff : {}) as Record<string, unknown>;
  const jsonChanges = Array.isArray(diff.json_changes) ? diff.json_changes.length : 0;
  const textLines = Array.isArray(diff.text_diff_lines) ? diff.text_diff_lines.length : 0;
  const bothUnreachable = main.reachable === false && target.reachable === false;
  const summary =
    `Compare Probe (${labId}: main vs ${branch}, mode=${mode}): ` +
    `main=${main.reachable ? `HTTP ${main.status_code ?? "—"} (${main.duration_ms ?? "—"}ms)` : `unreachable (${main.error || "error"})`}, ` +
    `target=${target.reachable ? `HTTP ${target.status_code ?? "—"} (${target.duration_ms ?? "—"}ms)` : `unreachable (${target.error || "error"})`}, ` +
    `identical=${Boolean(diff.identical)}, status_delta=${Boolean(diff.status_delta)}, ` +
    `json_changes=${jsonChanges}, text_diff_lines=${textLines}.`;
  return buildDualToolOutput(summary, res, {
    isError: bothUnreachable,
    boundOptions: { maxStringChars: 4096, maxArrayItems: 80 },
  });
}

export function formatSandboxIsolationOutput(res: Record<string, unknown>): DualToolResult {
  const sandboxId = String(res.sandbox_id || "—");
  const available = res.available === true;
  if (!available) {
    const errText = extractThanatonErrorText(res);
    const reason = String(res.reason || errText || "kernel isolation telemetry unavailable");
    return buildDualToolOutput(
      `Sandbox Isolation (${sandboxId}): UNAVAILABLE — ${reason}`,
      res,
      { isError: true }
    );
  }
  const rings = Array.isArray(res.rings) ? res.rings : [];
  const enforced = rings.filter(
    (r) => r && typeof r === "object" && (r as Record<string, unknown>).status === "enforced"
  ).length;
  const summary =
    `Sandbox Isolation (${sandboxId}): available=true, rings_enforced=${enforced}/${rings.length}, ` +
    `overlayfs=${String(res.overlayfs || "—")}, pivot_root=${String(res.pivot_root || "—")}, ` +
    `landlock=${String(res.landlock_abi || "—")}, seccomp=${String(res.seccomp_bpf || "—")}, ` +
    `netns=${String(res.netns || "—")}, egress_blocked=${res.egress_blocked_count ?? "—"}.`;
  return buildDualToolOutput(summary, res, {
    boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
  });
}

export function formatLabCheckpointsOutput(res: Record<string, unknown>): DualToolResult {
  const errText = extractThanatonErrorText(res);
  if (errText) {
    return buildDualToolOutput(formatThanatonErrorSummary("Lab Checkpoints", res, errText), res, {
      isError: true,
      boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
    });
  }
  const labId = String(res.lab_id || "—");
  const branch = String(res.branch || "—");
  const checkpoints = Array.isArray(res.checkpoints) ? res.checkpoints : [];
  const count = typeof res.count === "number" ? res.count : checkpoints.length;
  const latest =
    checkpoints.length > 0 && typeof checkpoints[checkpoints.length - 1] === "object"
      ? (checkpoints[checkpoints.length - 1] as Record<string, unknown>)
      : undefined;
  const summary =
    `Lab Checkpoints (${labId} @ ${branch}): count=${count}` +
    (latest ? `, latest=[#${latest.sequence ?? count} ${String(latest.kind || "—")} @ ${String(latest.timestamp || "—")}]` : "") +
    `.`;
  return buildDualToolOutput(summary, res, {
    boundOptions: { maxStringChars: 2048, maxArrayItems: 64 },
  });
}
