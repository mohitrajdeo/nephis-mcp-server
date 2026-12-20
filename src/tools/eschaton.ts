/**
 * Eschaton product tool module for nephis-mcp-server.
 *
 * Exposes structured diagnostic runs and bounded telemetry formatting aligned
 * with `eschaton/brain/diagnostics.go`:
 *   - Complexity (Valgrind/Lackey asymptotic class, log-log slope, R^2, probes)
 *   - Sanitizer / MemoryProfile (ASan, UBSan, LSan fault/leak summary, frames, shadow bytes)
 *   - DBMS (3-stage seed -> query -> diff row payloads)
 *   - FileIO (virtual disk byte offsets, CRLF/whitespace mismatch)
 *   - SpecialJudge (dual-track student vs custom checker streams)
 *   - Apex (parallel testcase verdict, wall time, memory peak)
 *   - ToolAbsenceDiagnostic (fail-closed missing toolchain binary errors)
 *
 * Pure TypeScript module (zero external dependencies).
 */

import { validateBoundedInteger } from "../security-guards.js";
import { validateFilesDiffPath } from "../course-labs.js";
import { getToolAnnotations, McpToolAnnotations } from "./annotations.js";
import {
  buildDualToolOutput,
  DualToolResult,
  scrubSecretsDeep,
} from "./secret-scrubber.js";

export const ESCHATON_TOOL_NAMES = [
  "eschaton_execute_suite",
  "eschaton_preflight_check",
  "eschaton_complexity_profile",
  "eschaton_sanitize_check",
  "eschaton_dbms_eval",
  "eschaton_fileio_eval",
  "eschaton_special_judge",
  "eschaton_execute_routed",
  "eschaton_pacing_metrics",
  "eschaton_diagnostics_run",
  "eschaton_admin_workers",
] as const;

export const ALLOWED_DIAGNOSTIC_SUITES = [
  "Complexity",
  "Sanitizer",
  "MemoryProfile",
  "DBMS",
  "FileIO",
  "SpecialJudge",
  "Apex",
] as const;

export type DiagnosticSuite = (typeof ALLOWED_DIAGNOSTIC_SUITES)[number];

const SUITE_ALIAS_MAP: Record<string, DiagnosticSuite> = {
  complexity: "Complexity",
  sanitizer: "Sanitizer",
  memoryprofile: "MemoryProfile",
  memory_profile: "MemoryProfile",
  "memory-profile": "MemoryProfile",
  dbms: "DBMS",
  fileio: "FileIO",
  file_io: "FileIO",
  "file-io": "FileIO",
  specialjudge: "SpecialJudge",
  special_judge: "SpecialJudge",
  "special-judge": "SpecialJudge",
  apex: "Apex",
};

export interface EschatonToolDefinition {
  name: string;
  description: string;
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
}

export const ESCHATON_WAVE9_TOOLS: EschatonToolDefinition[] = [
  {
    name: "eschaton_diagnostics_run",
    description:
      "Run code through Eschaton and return structured, bounded diagnostics telemetry (Complexity asymptotic fit & instruction probes, ASan/UBSan/LSan parsed fault & leak summary, DBMS seed/query row diffs, FileIO byte-offset diffs, SpecialJudge dual-track checker streams, or Apex telemetry). Fails closed when a required toolchain binary is missing.",
    annotations: getToolAnnotations("eschaton_diagnostics_run"),
    inputSchema: {
      type: "object",
      properties: {
        suite: {
          type: "string",
          enum: [...ALLOWED_DIAGNOSTIC_SUITES],
          description:
            "Diagnostic suite to execute: Complexity, Sanitizer, MemoryProfile, DBMS, FileIO, SpecialJudge, or Apex.",
        },
        language_id: {
          type: "number",
          description:
            "Eschaton language ID (e.g., 202 for C++20, 201 for C, 204 for Python 3.11, 209 for Go, 210 for Rust). Defaults to 202 (or 204 for DBMS/FileIO).",
        },
        source_code: {
          type: "string",
          description: "Source code (or SQL query for sqlite DBMS mode) to compile and diagnose.",
        },
        test_cases: {
          type: "array",
          description:
            "Optional array of test case objects ({ id, stdin, expected_output, schema_sql, files, output_file }). For Complexity asymptotic fitting, provide >= 3 cases with increasing N in stdin.",
          items: { type: "object" },
        },
        stdin: {
          type: "string",
          description: "Convenience single-case stdin when test_cases is omitted.",
        },
        expected_output: {
          type: "string",
          description: "Convenience single-case expected_output when test_cases is omitted.",
        },
        database: {
          type: "string",
          enum: ["sqlite", "mysql"],
          description: "Database engine for DBMS suite (default: sqlite).",
        },
        schema_sql: {
          type: "string",
          description: "Seed SQL schema/INSERT statements for DBMS suite.",
        },
        input_filename: {
          type: "string",
          description: "Virtual disk input filename for FileIO suite (default: input.txt).",
        },
        input_content: {
          type: "string",
          description: "Virtual disk input file content for FileIO suite.",
        },
        output_filename: {
          type: "string",
          description: "Expected output filename for FileIO suite (default: output.txt).",
        },
        checker_code: {
          type: "string",
          description: "Custom checker source code for SpecialJudge suite.",
        },
        checker_language_id: {
          type: "number",
          description: "Language ID for SpecialJudge custom checker (default: 202).",
        },
        max_cases: {
          type: "number",
          description: "Maximum diagnostic case entries to retain in structuredContent (1..50, default: 25).",
        },
      },
      required: ["suite", "source_code"],
    },
  },
  {
    name: "eschaton_admin_workers",
    description:
      "Inspect live Eschaton worker fleet metadata via GET /v1/admin/judge/workers (or direct /v1/admin/workers). Surfaces real worker region, tier, effective_tier, dial_rtt_ms, ema_rtt_ms, effective_rtt_ms, rtt_probe_samples, admin_drained (draining state), in_flight, capacity, and is_alive without fabricating values.",
    annotations: getToolAnnotations("eschaton_admin_workers"),
    inputSchema: {
      type: "object",
      properties: {
        admin_secret: {
          type: "string",
          description: "Optional admin secret (defaults to NEPHIS_ADMIN_SECRET env var).",
        },
        rpc_token: {
          type: "string",
          description: "Optional Brain RPC token (defaults to ESCHATON_RPC_SECRET env var) forwarded as X-RPC-Token.",
        },
        region: {
          type: "string",
          description: "Optional client-side filter by worker region (e.g., ap-mumbai-1).",
        },
        tier: {
          type: "string",
          description: "Optional client-side filter by worker tier or effective_tier (e.g., primary, overflow).",
        },
        include_draining: {
          type: "boolean",
          description: "Include draining workers in output (default: true).",
        },
        direct: {
          type: "boolean",
          description: "If true, call /v1/admin/workers directly instead of gateway proxy /v1/admin/judge/workers.",
        },
      },
    },
  },
];

export interface EschatonBuiltRequest {
  endpoint: string;
  method: "POST";
  body: Record<string, unknown>;
  suite: DiagnosticSuite;
  maxCases: number;
}

export function buildEschatonDiagnosticsRequest(
  rawArgs: Record<string, unknown>
): { request?: EschatonBuiltRequest; error?: string } {
  const rawSuite = typeof rawArgs.suite === "string" ? rawArgs.suite.trim() : "";
  const normalizedSuite = SUITE_ALIAS_MAP[rawSuite.toLowerCase()];
  if (!normalizedSuite) {
    return {
      error: `Error: 'suite' must be one of ${ALLOWED_DIAGNOSTIC_SUITES.join(", ")}.`,
    };
  }

  const sourceCode =
    typeof rawArgs.source_code === "string" ? rawArgs.source_code : "";
  if (!sourceCode.trim()) {
    return { error: "Error: 'source_code' is required and must be non-empty." };
  }

  const maxCasesCheck = validateBoundedInteger(
    rawArgs.max_cases,
    "max_cases",
    1,
    50
  );
  if (maxCasesCheck.error) {
    return { error: maxCasesCheck.error };
  }
  const maxCases = maxCasesCheck.value ?? 25;

  const defaultLangId =
    normalizedSuite === "DBMS" || normalizedSuite === "FileIO" ? 204 : 202;
  const langCheck = validateBoundedInteger(
    rawArgs.language_id,
    "language_id",
    1,
    10000
  );
  if (langCheck.error) {
    return { error: langCheck.error };
  }
  const languageId = langCheck.value ?? defaultLangId;

  let testCases: Record<string, unknown>[];
  if (Array.isArray(rawArgs.test_cases) && rawArgs.test_cases.length > 0) {
    if (rawArgs.test_cases.length > 50) {
      return { error: "Error: 'test_cases' supports at most 50 cases per diagnostic run." };
    }
    testCases = rawArgs.test_cases as Record<string, unknown>[];
  } else if (normalizedSuite === "DBMS") {
    testCases = [
      {
        id: 1,
        schema_sql: typeof rawArgs.schema_sql === "string" ? rawArgs.schema_sql : "",
        stdin: typeof rawArgs.stdin === "string" ? rawArgs.stdin : "",
        ...(rawArgs.expected_output !== undefined
          ? { expected_output: String(rawArgs.expected_output) }
          : {}),
      },
    ];
  } else if (normalizedSuite === "FileIO") {
    const rawInName =
      typeof rawArgs.input_filename === "string" && rawArgs.input_filename.trim()
        ? rawArgs.input_filename.trim()
        : "input.txt";
    const inCheck = validateFilesDiffPath(rawInName, "input_filename");
    if (inCheck.error || !inCheck.value) {
      return { error: inCheck.error || "Error: invalid 'input_filename'." };
    }
    const inName = inCheck.value;
    const inContent =
      rawArgs.input_content !== undefined ? String(rawArgs.input_content) : "";
    const rawOutName =
      typeof rawArgs.output_filename === "string" && rawArgs.output_filename.trim()
        ? rawArgs.output_filename.trim()
        : "output.txt";
    const outCheck = validateFilesDiffPath(rawOutName, "output_filename");
    if (outCheck.error || !outCheck.value) {
      return { error: outCheck.error || "Error: invalid 'output_filename'." };
    }
    const outName = outCheck.value;
    testCases = [
      {
        id: 1,
        files: { [inName]: inContent },
        output_file: outName,
        ...(rawArgs.expected_output !== undefined
          ? { expected_output: String(rawArgs.expected_output) }
          : {}),
      },
    ];
  } else {
    testCases = [
      {
        id: 1,
        stdin: rawArgs.stdin !== undefined ? String(rawArgs.stdin) : "",
        ...(rawArgs.expected_output !== undefined
          ? { expected_output: String(rawArgs.expected_output) }
          : {}),
      },
    ];
  }

  let effectiveSource = sourceCode;
  const database =
    typeof rawArgs.database === "string" && rawArgs.database.trim()
      ? rawArgs.database.trim().toLowerCase()
      : undefined;

  if (
    normalizedSuite === "DBMS" &&
    (database === undefined || database === "sqlite") &&
    !effectiveSource.includes("import sqlite3") &&
    !effectiveSource.includes("def ") &&
    !effectiveSource.includes("print(")
  ) {
    effectiveSource =
      `import sqlite3\nconn = sqlite3.connect('app.db')\nquery = ${JSON.stringify(effectiveSource)}\nfor row in conn.execute(query):\n    print('|'.join(str(c) for c in row))\n`;
  }

  const body: Record<string, unknown> = {
    language_id: languageId,
    source_code: effectiveSource,
    suite: normalizedSuite,
    test_cases: testCases,
    verbose: 1,
  };

  if (normalizedSuite === "DBMS") {
    body.database = database || "sqlite";
  }
  if (normalizedSuite === "SpecialJudge") {
    const checkerCode =
      typeof rawArgs.checker_code === "string" ? rawArgs.checker_code : "";
    if (!checkerCode.trim()) {
      return {
        error: "Error: 'checker_code' is required when suite is 'SpecialJudge'.",
      };
    }
    body.checker_code = checkerCode;
    const checkerLangCheck = validateBoundedInteger(
      rawArgs.checker_language_id,
      "checker_language_id",
      1,
      10000
    );
    if (checkerLangCheck.error) {
      return { error: checkerLangCheck.error };
    }
    body.checker_language_id = checkerLangCheck.value ?? 202;
  }

  return {
    request: {
      endpoint: "/v1/execute",
      method: "POST",
      body,
      suite: normalizedSuite,
      maxCases,
    },
  };
}

function asObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/**
 * Formats an Eschaton execution response (with Wave 9 `diagnostics` payload from
 * `eschaton/brain/diagnostics.go`) into bounded dual output (`content` summary +
 * `structuredContent` typed JSON). Fails closed when `diagnostics.tool_error` is present.
 */
const ESCHATON_ERROR_STATUSES = new Set<string>([
  "error",
  "failed",
  "fail",
  "compile_error",
  "compilation_error",
  "runtime_error",
  "timeout",
  "tle",
  "mle",
  "ole",
  "internal_error",
  "tool_error",
]);

function firstNonEmptyStr(...vals: unknown[]): string | undefined {
  for (const v of vals) {
    if (typeof v === "string" && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

function collectEschatonErrorDetails(
  resp: Record<string, unknown>,
  diag?: Record<string, unknown>,
  suiteObj?: Record<string, unknown>
): {
  errText?: string;
  exitCode?: number;
  errorCode?: string;
  requestId?: string;
  remediation?: string;
  retryAfter?: string | number;
  isHardError: boolean;
} {
  const errText = firstNonEmptyStr(
    resp.error,
    resp.Error,
    resp.compile_output,
    resp.compile_error,
    resp.stderr,
    suiteObj?.error,
    suiteObj?.compile_error,
    suiteObj?.compile_output,
    suiteObj?.stderr,
    diag?.error,
    diag?.stderr
  );
  const exitCode =
    typeof resp.exit_code === "number" && resp.exit_code !== 0
      ? resp.exit_code
      : typeof suiteObj?.exit_code === "number" && suiteObj.exit_code !== 0
      ? suiteObj.exit_code
      : undefined;
  const errorCode = firstNonEmptyStr(resp.error_code, diag?.error_code);
  const requestId = firstNonEmptyStr(resp.request_id);
  const remediation = firstNonEmptyStr(resp.remediation);
  const retryAfter =
    typeof resp.retry_after === "string" || typeof resp.retry_after === "number"
      ? resp.retry_after
      : undefined;
  const rawStatus = firstNonEmptyStr(resp.status, resp.verdict);
  const statusIsError = rawStatus ? ESCHATON_ERROR_STATUSES.has(rawStatus.toLowerCase()) : false;
  const isHardError = Boolean(errText || statusIsError || exitCode !== undefined || errorCode);
  return { errText, exitCode, errorCode, requestId, remediation, retryAfter, isHardError };
}

export function formatEschatonDiagnosticOutput(
  rawResponse: unknown,
  suiteHint?: string,
  maxCases: number = 25
): DualToolResult {
  const resp = asObj(rawResponse) || { raw: rawResponse };
  const diag = asObj(resp.diagnostics);
  const suite = String(diag?.suite || resp.suite || suiteHint || "Unknown");
  const arch = typeof diag?.architecture === "string" ? diag.architecture : undefined;

  const lines: string[] = [];
  const toolError = asObj(diag?.tool_error);

  if (toolError) {
    const tool = String(toolError.tool || "unknown");
    const exitCode = toolError.exit_code ?? "—";
    const reason = String(toolError.reason || "required toolchain binary unavailable");
    lines.push(
      `Eschaton ${suite} FAILED (missing toolchain binary '${tool}', exit_code=${exitCode}): ${reason}`
    );
    return buildDualToolOutput(
      lines.join("\n"),
      {
        suite,
        ...(arch ? { architecture: arch } : {}),
        tool_error: toolError,
        status: resp.status ?? "tool_error",
      },
      { isError: true }
    );
  }

  const structuredDiag: Record<string, unknown> = {
    suite,
    ...(arch ? { architecture: arch } : {}),
  };

  // Complexity telemetry
  const complexity = asObj(diag?.complexity);
  if (complexity) {
    const probes = asArr(complexity.probes);
    const boundedProbes = probes.slice(0, maxCases);
    const fitted = complexity.fitted_class ? String(complexity.fitted_class) : "—";
    const slope =
      typeof complexity.log_log_slope === "number"
        ? complexity.log_log_slope.toFixed(3)
        : "—";
    const r2 =
      typeof complexity.r_squared === "number"
        ? complexity.r_squared.toFixed(4)
        : "—";
    lines.push(
      `Complexity (${probes.length} probe(s)): fitted_class=${fitted}, log_log_slope=${slope}, r_squared=${r2}${
        complexity.insufficient_probes ? " [insufficient_probes: need >=3 positive N]" : ""
      }`
    );
    structuredDiag.complexity = {
      fitted_class: complexity.fitted_class ?? null,
      log_log_slope: complexity.log_log_slope ?? null,
      r_squared: complexity.r_squared ?? null,
      insufficient_probes: Boolean(complexity.insufficient_probes),
      probe_count: probes.length,
      probes: boundedProbes,
      ...(probes.length > maxCases ? { probes_truncated: true } : {}),
    };
  }

  // Sanitizer (ASan / UBSan / LSan)
  const sanitizer = asObj(diag?.sanitizer);
  if (sanitizer) {
    const tool = String(sanitizer.tool || "Sanitizer");
    const clean = Boolean(sanitizer.clean_exit);
    const faultType = sanitizer.fault_type ? String(sanitizer.fault_type) : undefined;
    const leakedBytes = Number(sanitizer.total_leaked_bytes || 0);
    const leakedObjs = Number(sanitizer.total_leaked_objects || 0);
    const frames = asArr(sanitizer.stack_frames);
    const shadowRows = asArr(sanitizer.shadow_bytes);
    const leaks = asArr(sanitizer.leaks);

    if (clean && !faultType && leakedBytes === 0) {
      lines.push(`Sanitizer (${tool}): clean_exit=true, 0 faults, 0 leaked bytes.`);
    } else {
      lines.push(
        `Sanitizer (${tool}): fault=${faultType || "none"}, access=${sanitizer.access_kind || "—"} (${sanitizer.access_size_bytes ?? "—"}B @ ${sanitizer.fault_address || "—"}), leaked=${leakedBytes}B in ${leakedObjs} object(s), stack_frames=${frames.length}.`
      );
      if (sanitizer.summary) {
        lines.push(`Summary: ${String(sanitizer.summary)}`);
      }
    }

    structuredDiag.sanitizer = {
      tool,
      clean_exit: clean,
      fault_type: sanitizer.fault_type ?? null,
      access_kind: sanitizer.access_kind ?? null,
      access_size_bytes: sanitizer.access_size_bytes ?? null,
      fault_address: sanitizer.fault_address ?? null,
      region_size_bytes: sanitizer.region_size_bytes ?? null,
      offset_bytes: sanitizer.offset_bytes ?? null,
      offset_relation: sanitizer.offset_relation ?? null,
      summary: sanitizer.summary ?? null,
      total_leaked_bytes: leakedBytes,
      total_leaked_objects: leakedObjs,
      stack_frames: frames.slice(0, 16),
      shadow_bytes: shadowRows.slice(0, 12),
      leaks: leaks.slice(0, 16),
      ...(frames.length > 16 || shadowRows.length > 12 || leaks.length > 16
        ? { details_truncated: true }
        : {}),
    };
  }

  // DBMS 3-stage telemetry
  const dbms = asObj(diag?.dbms);
  if (dbms) {
    const queryCases = asArr(dbms.query_cases);
    const passed = queryCases.filter((c) => Boolean(asObj(c)?.passed)).length;
    const seedTables = asArr(dbms.seed_tables);
    lines.push(
      `DBMS (${String(dbms.engine || "sqlite")}): ${passed}/${queryCases.length} query case(s) passed, ${seedTables.length} seed table(s).`
    );
    structuredDiag.dbms = {
      engine: dbms.engine ?? "sqlite",
      seed_table_count: seedTables.length,
      seed_tables: seedTables.slice(0, 20),
      query_cases: queryCases.slice(0, maxCases),
      ...(queryCases.length > maxCases ? { cases_truncated: true } : {}),
    };
  }

  // FileIO virtual disk telemetry
  const fileIo = asObj(diag?.file_io);
  if (fileIo) {
    const cases = asArr(fileIo.cases);
    const passed = cases.filter((c) => Boolean(asObj(c)?.passed)).length;
    lines.push(`FileIO: ${passed}/${cases.length} case(s) passed.`);
    structuredDiag.file_io = {
      case_count: cases.length,
      cases: cases.slice(0, maxCases),
      ...(cases.length > maxCases ? { cases_truncated: true } : {}),
    };
  }

  // SpecialJudge dual-track telemetry
  const sj = asObj(diag?.special_judge);
  if (sj) {
    const cases = asArr(sj.cases);
    const passed = cases.filter((c) => Boolean(asObj(c)?.passed)).length;
    lines.push(
      `SpecialJudge (checker_language_id=${sj.checker_language_id ?? "—"}): ${passed}/${cases.length} case(s) passed.`
    );
    structuredDiag.special_judge = {
      checker_language_id: sj.checker_language_id ?? null,
      case_count: cases.length,
      cases: cases.slice(0, maxCases),
      ...(cases.length > maxCases ? { cases_truncated: true } : {}),
    };
  }

  // Apex telemetry
  const apex = asObj(diag?.apex);
  if (apex) {
    const cases = asArr(apex.cases);
    lines.push(
      `Apex: ${apex.passed_tests ?? 0}/${apex.total_tests ?? cases.length} passed, peak_memory_kb=${apex.peak_memory_kb ?? "—"}, total_wall_time_ms=${apex.total_wall_time_ms ?? "—"}.`
    );
    const errText = [resp.error, resp.Error, resp.compile_output, resp.stderr, apex.error, apex.compile_error]
      .find((v) => typeof v === "string" && v.trim().length > 0) as string | undefined;
    if (errText) {
      lines.push(`Error/stderr: ${errText.trim().slice(0, 1000)}`);
    }
    structuredDiag.apex = {
      total_tests: apex.total_tests ?? cases.length,
      passed_tests: apex.passed_tests ?? 0,
      failed_tests: apex.failed_tests ?? 0,
      peak_memory_kb: apex.peak_memory_kb ?? null,
      total_wall_time_ms: apex.total_wall_time_ms ?? null,
      ...(errText ? { error: errText.trim().slice(0, 2000) } : {}),
      cases: cases.slice(0, maxCases),
      ...(cases.length > maxCases ? { cases_truncated: true } : {}),
    };
  }

  const activeSuiteObj = apex || complexity || sanitizer || dbms || fileIo || sj;
  const errMeta = collectEschatonErrorDetails(resp, diag, activeSuiteObj);

  // Surface compile_output / stderr / error / non-zero exit_code across ALL suites
  // (Apex already appended Error/stderr above when errText matched; avoid duplicating the exact line)
  const alreadyHasErrLine = lines.some((l) => l.startsWith("Error/stderr:"));
  if (errMeta.errText && !alreadyHasErrLine) {
    lines.push(`Error/stderr: ${errMeta.errText.slice(0, 2000)}`);
  }
  const metaParts: string[] = [];
  if (errMeta.exitCode !== undefined) metaParts.push(`exit_code=${errMeta.exitCode}`);
  if (errMeta.errorCode) metaParts.push(`error_code=${errMeta.errorCode}`);
  if (errMeta.requestId) metaParts.push(`request_id=${errMeta.requestId}`);
  if (errMeta.retryAfter !== undefined) metaParts.push(`retry_after=${errMeta.retryAfter}`);
  if (metaParts.length > 0) {
    lines.push(`Error metadata: ${metaParts.join(", ")}.`);
  }
  if (errMeta.remediation) {
    lines.push(`Remediation: ${errMeta.remediation}`);
  }

  if (lines.length === 0) {
    const results = asArr(resp.results);
    const status = resp.status ?? resp.verdict ?? (errMeta.isHardError ? "error" : "—");
    lines.push(
      `Eschaton ${suite}: status=${String(status)}${
        results.length > 0 ? `, test_cases=${results.length}` : ""
      }${arch ? `, arch=${arch}` : ""}.`
    );
  }

  const structuredPayload: Record<string, unknown> = {
    ...scrubSecretsDeep(resp),
    diagnostics: diag ? structuredDiag : resp.diagnostics ?? null,
  };

  return buildDualToolOutput(lines.join("\n"), structuredPayload, {
    isError: errMeta.isHardError,
    boundOptions: {
      maxStringChars: 4096,
      maxArrayItems: maxCases,
    },
  });
}

export interface EschatonAdminWorkersRequest {
  endpoint: string;
  method: "GET";
  headers: Record<string, string>;
  regionFilter?: string;
  tierFilter?: string;
  includeDraining: boolean;
}

export function buildEschatonAdminWorkersRequest(
  rawArgs: Record<string, unknown>,
  defaultAdminSecret: string = "",
  defaultRpcToken: string = ""
): { request?: EschatonAdminWorkersRequest; error?: string } {
  const secret =
    typeof rawArgs.admin_secret === "string" && rawArgs.admin_secret.trim()
      ? rawArgs.admin_secret.trim()
      : defaultAdminSecret.trim();
  const rpcToken =
    typeof rawArgs.rpc_token === "string" && rawArgs.rpc_token.trim()
      ? rawArgs.rpc_token.trim()
      : defaultRpcToken.trim();

  const regionFilter =
    typeof rawArgs.region === "string" && rawArgs.region.trim()
      ? rawArgs.region.trim().toLowerCase()
      : undefined;
  const tierFilter =
    typeof rawArgs.tier === "string" && rawArgs.tier.trim()
      ? rawArgs.tier.trim().toLowerCase()
      : undefined;
  const includeDraining =
    rawArgs.include_draining === undefined ? true : Boolean(rawArgs.include_draining);
  const direct = Boolean(rawArgs.direct);

  const headers: Record<string, string> = {};
  if (secret) {
    headers["X-Admin-Secret"] = secret;
    headers["X-Admin-Key"] = secret;
  }
  if (rpcToken) {
    headers["X-RPC-Token"] = rpcToken;
  }

  return {
    request: {
      endpoint: direct ? "/v1/admin/workers" : "/v1/admin/judge/workers",
      method: "GET",
      headers,
      regionFilter,
      tierFilter,
      includeDraining,
    },
  };
}

export interface ParsedEschatonWorker {
  rpc_addr: string;
  type: string;
  region: string | null;
  tier: string | null;
  effective_tier: string | null;
  dial_rtt_ms: number | null;
  ema_rtt_ms: number | null;
  effective_rtt_ms: number | null;
  rtt_probe_samples: number | null;
  last_rtt_probe: string | null;
  draining: boolean;
  admin_drained: boolean;
  is_alive: boolean | null;
  in_flight: number | null;
  capacity: number | null;
  consecutive_timeouts: number | null;
  last_seen: string | null;
}

function optStr(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t : null;
}

function optNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return null;
}

/**
 * Parses real Eschaton worker metadata from GET /v1/admin/workers (or /v1/admin/judge/workers).
 * Never synthesizes region, tier, latency, or health values when absent.
 */
export function formatEschatonWorkersOutput(
  rawResponse: unknown,
  opts: { regionFilter?: string; tierFilter?: string; includeDraining?: boolean } = {}
): DualToolResult {
  const resp = asObj(rawResponse) || {};
  const workerErr = firstNonEmptyStr(resp.error, resp.Error, resp.stderr);
  if (workerErr) {
    const errCode = firstNonEmptyStr(resp.error_code);
    const reqId = firstNonEmptyStr(resp.request_id);
    const rem = firstNonEmptyStr(resp.remediation);
    const msg =
      `Eschaton Workers FAILED: ${workerErr}` +
      (errCode ? ` (error_code=${errCode})` : "") +
      (reqId ? ` [request_id=${reqId}]` : "") +
      (rem ? ` Remediation: ${rem}` : "");
    return buildDualToolOutput(msg, resp, { isError: true });
  }
  const rawWorkers = asArr(resp.workers);
  const parsed: ParsedEschatonWorker[] = [];

  for (const item of rawWorkers) {
    const w = asObj(item);
    if (!w) continue;
    const adminDrained = Boolean(w.admin_drained);
    const statusStr = typeof w.status === "string" ? w.status.trim().toLowerCase() : "";
    const draining = adminDrained || statusStr === "draining" || Boolean(w.draining);
    const region = optStr(w.region);
    const tier = optStr(w.tier);
    const effectiveTier = optStr(w.effective_tier);

    if (opts.includeDraining === false && draining) continue;
    if (opts.regionFilter && (region || "").toLowerCase() !== opts.regionFilter) continue;
    if (
      opts.tierFilter &&
      (tier || "").toLowerCase() !== opts.tierFilter &&
      (effectiveTier || "").toLowerCase() !== opts.tierFilter
    ) {
      continue;
    }

    parsed.push({
      rpc_addr: optStr(w.rpc_addr) || optStr(w.node_id) || "—",
      type: optStr(w.type) || optStr(w.kind) || "—",
      region,
      tier,
      effective_tier: effectiveTier,
      dial_rtt_ms: optNum(w.dial_rtt_ms),
      ema_rtt_ms: optNum(w.ema_rtt_ms),
      effective_rtt_ms: optNum(w.effective_rtt_ms),
      rtt_probe_samples: optNum(w.rtt_probe_samples),
      last_rtt_probe: optStr(w.last_rtt_probe),
      draining,
      admin_drained: adminDrained,
      is_alive: typeof w.is_alive === "boolean" ? w.is_alive : null,
      in_flight: optNum(w.in_flight),
      capacity: optNum(w.capacity),
      consecutive_timeouts: optNum(w.consecutive_timeouts),
      last_seen: optStr(w.last_seen),
    });
  }

  const totalWorkers = typeof resp.total_workers === "number" ? resp.total_workers : rawWorkers.length;
  const aliveCount = parsed.filter((w) => w.is_alive === true).length;
  const drainingCount = parsed.filter((w) => w.draining).length;

  const lines: string[] = [
    `Eschaton Workers: total=${totalWorkers}, shown=${parsed.length}, alive=${aliveCount}, draining=${drainingCount}.`,
  ];
  for (const w of parsed.slice(0, 20)) {
    const rtt = w.dial_rtt_ms !== null ? `${w.dial_rtt_ms}ms` : "—";
    lines.push(
      `- ${w.rpc_addr} (${w.type}): region=${w.region ?? "—"}, tier=${w.effective_tier ?? w.tier ?? "—"}, dial_rtt_ms=${rtt}, draining=${w.draining}, alive=${w.is_alive ?? "—"}, in_flight=${w.in_flight ?? "—"}/${w.capacity ?? "—"}`
    );
  }
  if (parsed.length > 20) {
    lines.push(`... (${parsed.length - 20} additional workers in structuredContent)`);
  }

  return buildDualToolOutput(
    lines.join("\n"),
    {
      total_workers: totalWorkers,
      shown_workers: parsed.length,
      alive_workers: aliveCount,
      draining_workers: drainingCount,
      workers: parsed,
    },
    { boundOptions: { maxStringChars: 2048, maxArrayItems: 100 } }
  );
}

/**
 * Formats Gateway NodeMesh status (GET /v1/internal/nodes) surfacing real
 * draining state and optional worker metadata without fabricating defaults.
 */
export function formatEschatonMeshNodesOutput(rawResponse: unknown): DualToolResult {
  const resp = asObj(rawResponse) || {};
  const meshErr = firstNonEmptyStr(resp.error, resp.Error, resp.stderr);
  if (meshErr) {
    const errCode = firstNonEmptyStr(resp.error_code);
    const reqId = firstNonEmptyStr(resp.request_id);
    const rem = firstNonEmptyStr(resp.remediation);
    const msg =
      `Gateway NodeMesh FAILED: ${meshErr}` +
      (errCode ? ` (error_code=${errCode})` : "") +
      (reqId ? ` [request_id=${reqId}]` : "") +
      (rem ? ` Remediation: ${rem}` : "");
    return buildDualToolOutput(msg, resp, { isError: true });
  }
  const rawNodes = asArr(resp.nodes);
  const nodes = rawNodes
    .map((item) => {
      const n = asObj(item);
      if (!n) return null;
      const status = optStr(n.status) || "—";
      const draining = status.toLowerCase() === "draining" || Boolean(n.draining) || Boolean(n.admin_drained);
      return {
        node_id: optStr(n.node_id) || "—",
        kind: optStr(n.kind) || "—",
        vcn_addr: optStr(n.vcn_addr),
        status,
        draining,
        region: optStr(n.region),
        tier: optStr(n.tier),
        dial_rtt_ms: optNum(n.dial_rtt_ms),
        reason: optStr(n.reason),
        updated_at: optStr(n.updated_at),
      };
    })
    .filter((n): n is NonNullable<typeof n> => n !== null);

  const totalNodes = typeof resp.total_nodes === "number" ? resp.total_nodes : nodes.length;
  const drainingNodes =
    typeof resp.draining_nodes === "number"
      ? resp.draining_nodes
      : nodes.filter((n) => n.draining).length;

  const summary = `Gateway NodeMesh: total_nodes=${totalNodes}, draining_nodes=${drainingNodes}.`;
  return buildDualToolOutput(
    summary,
    {
      ...scrubSecretsDeep(resp),
      total_nodes: totalNodes,
      draining_nodes: drainingNodes,
      nodes,
    },
    { boundOptions: { maxStringChars: 2048, maxArrayItems: 100 } }
  );
}
