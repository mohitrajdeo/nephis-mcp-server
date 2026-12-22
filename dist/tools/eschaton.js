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
import { getToolAnnotations } from "./annotations.js";
import { buildDualToolOutput, scrubSecretsDeep, } from "./secret-scrubber.js";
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
];
export const ALLOWED_DIAGNOSTIC_SUITES = [
    "Void",
    "Apex",
    "FastBatch",
    "Complexity",
    "Sanitizer",
    "MemoryProfile",
    "DBMS",
    "FileIO",
    "SpecialJudge",
];
const SUITE_ALIAS_MAP = {
    void: "Void",
    fastbatch: "Apex",
    fast_batch: "Apex",
    "fast-batch": "Apex",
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
export const ESCHATON_WAVE9_TOOLS = [
    {
        name: "eschaton_diagnostics_run",
        description: "Run code through Eschaton and return structured, bounded diagnostics telemetry (Complexity asymptotic fit & instruction probes, ASan/UBSan/LSan parsed fault & leak summary, DBMS seed/query row diffs, FileIO byte-offset diffs, SpecialJudge dual-track checker streams, or Apex telemetry). Fails closed when a required toolchain binary is missing.",
        annotations: getToolAnnotations("eschaton_diagnostics_run"),
        inputSchema: {
            type: "object",
            properties: {
                suite: {
                    type: "string",
                    enum: [...ALLOWED_DIAGNOSTIC_SUITES],
                    description: "Diagnostic suite to execute: Complexity, Sanitizer, MemoryProfile, DBMS, FileIO, SpecialJudge, or Apex.",
                },
                language_id: {
                    type: "number",
                    description: "Eschaton language ID (e.g., 202 for C++20, 201 for C, 204 for Python 3.11, 209 for Go, 210 for Rust). Defaults to 202 (or 204 for DBMS/FileIO).",
                },
                source_code: {
                    type: "string",
                    description: "Source code (or SQL query for sqlite DBMS mode) to compile and diagnose.",
                },
                test_cases: {
                    type: "array",
                    description: "Optional array of test case objects ({ id, stdin, expected_output, schema_sql, files, output_file }). For Complexity asymptotic fitting, provide >= 3 cases with increasing N in stdin.",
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
                    enum: ["sqlite", "postgres", "mysql", "oracle"],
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
        description: "Inspect live Eschaton worker fleet metadata via GET /v1/admin/judge/workers (or direct /v1/admin/workers). Surfaces real worker region, tier, effective_tier, dial_rtt_ms, ema_rtt_ms, effective_rtt_ms, rtt_probe_samples, admin_drained (draining state), in_flight, capacity, and is_alive without fabricating values.",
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
export function buildEschatonDiagnosticsRequest(rawArgs) {
    const rawSuite = typeof rawArgs.suite === "string" ? rawArgs.suite.trim() : "";
    const normalizedSuite = SUITE_ALIAS_MAP[rawSuite.toLowerCase()];
    if (!normalizedSuite) {
        return {
            error: `Error: 'suite' must be one of ${ALLOWED_DIAGNOSTIC_SUITES.join(", ")}.`,
        };
    }
    const sourceCode = typeof rawArgs.source_code === "string" ? rawArgs.source_code : "";
    if (!sourceCode.trim()) {
        return { error: "Error: 'source_code' is required and must be non-empty." };
    }
    const maxCasesCheck = validateBoundedInteger(rawArgs.max_cases, "max_cases", 1, 50);
    if (maxCasesCheck.error) {
        return { error: maxCasesCheck.error };
    }
    const maxCases = maxCasesCheck.value ?? 25;
    const defaultLangId = normalizedSuite === "DBMS" || normalizedSuite === "FileIO" ? 204 : 202;
    const langCheck = validateBoundedInteger(rawArgs.language_id, "language_id", 1, 10000);
    if (langCheck.error) {
        return { error: langCheck.error };
    }
    const languageId = langCheck.value ?? defaultLangId;
    let testCases;
    if (Array.isArray(rawArgs.test_cases) && rawArgs.test_cases.length > 0) {
        const maxAllowedCases = normalizedSuite === "Void" ? 500 : 50;
        if (rawArgs.test_cases.length > maxAllowedCases) {
            return { error: `Error: 'test_cases' supports at most ${maxAllowedCases} cases for suite '${normalizedSuite}'.` };
        }
        testCases = rawArgs.test_cases;
    }
    else if (normalizedSuite === "DBMS") {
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
    }
    else if (normalizedSuite === "FileIO") {
        const inName = typeof rawArgs.input_filename === "string" && rawArgs.input_filename.trim()
            ? rawArgs.input_filename.trim()
            : "input.txt";
        const inContent = rawArgs.input_content !== undefined ? String(rawArgs.input_content) : "";
        const outName = typeof rawArgs.output_filename === "string" && rawArgs.output_filename.trim()
            ? rawArgs.output_filename.trim()
            : "output.txt";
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
    }
    else {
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
    const database = typeof rawArgs.database === "string" && rawArgs.database.trim()
        ? rawArgs.database.trim().toLowerCase()
        : undefined;
    if (normalizedSuite === "DBMS" &&
        (database === undefined || database === "sqlite") &&
        !effectiveSource.includes("import sqlite3") &&
        !effectiveSource.includes("def ") &&
        !effectiveSource.includes("print(")) {
        effectiveSource =
            `import sqlite3\nconn = sqlite3.connect('app.db')\nquery = ${JSON.stringify(effectiveSource)}\nfor row in conn.execute(query):\n    print('|'.join(str(c) for c in row))\n`;
    }
    const body = {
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
        const checkerCode = typeof rawArgs.checker_code === "string" ? rawArgs.checker_code : "";
        if (!checkerCode.trim()) {
            return {
                error: "Error [CHECKER_CODE_REQUIRED]: 'checker_code' is required when suite is 'SpecialJudge'. Hint: Provide C++ (language_id 202) or Python (language_id 204) checker_code accepting (in_file, out_file, ans_file) and exiting 0 for Accepted or non-zero for Wrong Answer.",
            };
        }
        body.checker_code = checkerCode;
        const checkerLangCheck = validateBoundedInteger(rawArgs.checker_language_id, "checker_language_id", 0, 10000);
        if (checkerLangCheck.error) {
            return { error: checkerLangCheck.error };
        }
        const checkerLangId = checkerLangCheck.value ?? 202;
        if (![0, 201, 202, 204].includes(checkerLangId)) {
            return {
                error: `Error [UNSUPPORTED_CHECKER_LANGUAGE]: SpecialJudge checker_language_id ${checkerLangId} is unsupported. Hint: Set checker_language_id to 202 (C++), 204 (Python 3.11), 201 (C), or 0 for auto-detection.`,
            };
        }
        body.checker_language_id = checkerLangId;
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
function asObj(v) {
    return v && typeof v === "object" && !Array.isArray(v)
        ? v
        : undefined;
}
function asArr(v) {
    return Array.isArray(v) ? v : [];
}
/**
 * Formats an Eschaton execution response (with Wave 9 `diagnostics` payload from
 * `eschaton/brain/diagnostics.go`) into bounded dual output (`content` summary +
 * `structuredContent` typed JSON). Fails closed when `diagnostics.tool_error` is present.
 */
export function formatEschatonDiagnosticOutput(rawResponse, suiteHint, maxCases = 25) {
    const resp = asObj(rawResponse) || { raw: rawResponse };
    const diag = asObj(resp.diagnostics);
    const suite = String(diag?.suite || resp.suite || suiteHint || "Unknown");
    const arch = typeof diag?.architecture === "string" ? diag.architecture : undefined;
    const lines = [];
    const toolError = asObj(diag?.tool_error);
    if (toolError) {
        const tool = String(toolError.tool || "unknown");
        const exitCode = toolError.exit_code ?? "—";
        const reason = String(toolError.reason || "required toolchain binary unavailable");
        lines.push(`Eschaton ${suite} FAILED (missing toolchain binary '${tool}', exit_code=${exitCode}): ${reason}`);
        return buildDualToolOutput(lines.join("\n"), {
            suite,
            ...(arch ? { architecture: arch } : {}),
            tool_error: toolError,
            status: resp.status ?? "tool_error",
        }, { isError: true });
    }
    const structuredDiag = {
        suite,
        ...(arch ? { architecture: arch } : {}),
    };
    // Complexity telemetry
    const complexity = asObj(diag?.complexity);
    if (complexity) {
        const probes = asArr(complexity.probes);
        const boundedProbes = probes.slice(0, maxCases);
        const fitted = complexity.fitted_class ? String(complexity.fitted_class) : "—";
        const slope = typeof complexity.log_log_slope === "number"
            ? complexity.log_log_slope.toFixed(3)
            : "—";
        const r2 = typeof complexity.r_squared === "number"
            ? complexity.r_squared.toFixed(4)
            : "—";
        lines.push(`Complexity (${probes.length} probe(s)): fitted_class=${fitted}, log_log_slope=${slope}, r_squared=${r2}${complexity.insufficient_probes ? " [insufficient_probes: need >=3 positive N]" : ""}`);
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
        }
        else {
            lines.push(`Sanitizer (${tool}): fault=${faultType || "none"}, access=${sanitizer.access_kind || "—"} (${sanitizer.access_size_bytes ?? "—"}B @ ${sanitizer.fault_address || "—"}), leaked=${leakedBytes}B in ${leakedObjs} object(s), stack_frames=${frames.length}.`);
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
        lines.push(`DBMS (${String(dbms.engine || "sqlite")}): ${passed}/${queryCases.length} query case(s) passed, ${seedTables.length} seed table(s).`);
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
        lines.push(`SpecialJudge (checker_language_id=${sj.checker_language_id ?? "—"}): ${passed}/${cases.length} case(s) passed.`);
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
        lines.push(`Apex: ${apex.passed_tests ?? 0}/${apex.total_tests ?? cases.length} passed, peak_memory_kb=${apex.peak_memory_kb ?? "—"}, total_wall_time_ms=${apex.total_wall_time_ms ?? "—"}.`);
        structuredDiag.apex = {
            total_tests: apex.total_tests ?? cases.length,
            passed_tests: apex.passed_tests ?? 0,
            failed_tests: apex.failed_tests ?? 0,
            peak_memory_kb: apex.peak_memory_kb ?? null,
            total_wall_time_ms: apex.total_wall_time_ms ?? null,
            cases: cases.slice(0, maxCases),
            ...(cases.length > maxCases ? { cases_truncated: true } : {}),
        };
    }
    if (lines.length === 0) {
        const results = asArr(resp.results);
        const status = resp.status ?? resp.verdict ?? "completed";
        lines.push(`Eschaton ${suite}: status=${String(status)}${results.length > 0 ? `, test_cases=${results.length}` : ""}${arch ? `, arch=${arch}` : ""}.`);
    }
    const structuredPayload = {
        ...scrubSecretsDeep(resp),
        diagnostics: diag ? structuredDiag : resp.diagnostics ?? null,
    };
    return buildDualToolOutput(lines.join("\n"), structuredPayload, {
        boundOptions: {
            maxStringChars: 4096,
            maxArrayItems: maxCases,
        },
    });
}
export function buildEschatonAdminWorkersRequest(rawArgs, defaultAdminSecret = "", defaultRpcToken = "") {
    const secret = typeof rawArgs.admin_secret === "string" && rawArgs.admin_secret.trim()
        ? rawArgs.admin_secret.trim()
        : defaultAdminSecret.trim();
    const rpcToken = typeof rawArgs.rpc_token === "string" && rawArgs.rpc_token.trim()
        ? rawArgs.rpc_token.trim()
        : defaultRpcToken.trim();
    const regionFilter = typeof rawArgs.region === "string" && rawArgs.region.trim()
        ? rawArgs.region.trim().toLowerCase()
        : undefined;
    const tierFilter = typeof rawArgs.tier === "string" && rawArgs.tier.trim()
        ? rawArgs.tier.trim().toLowerCase()
        : undefined;
    const includeDraining = rawArgs.include_draining === undefined ? true : Boolean(rawArgs.include_draining);
    const direct = Boolean(rawArgs.direct);
    const headers = {};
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
function optStr(v) {
    if (typeof v !== "string")
        return null;
    const t = v.trim();
    return t ? t : null;
}
function optNum(v) {
    if (typeof v === "number" && Number.isFinite(v))
        return v;
    return null;
}
/**
 * Parses real Eschaton worker metadata from GET /v1/admin/workers (or /v1/admin/judge/workers).
 * Never synthesizes region, tier, latency, or health values when absent.
 */
export function formatEschatonWorkersOutput(rawResponse, opts = {}) {
    const resp = asObj(rawResponse) || {};
    const rawWorkers = asArr(resp.workers);
    const parsed = [];
    for (const item of rawWorkers) {
        const w = asObj(item);
        if (!w)
            continue;
        const adminDrained = Boolean(w.admin_drained);
        const statusStr = typeof w.status === "string" ? w.status.trim().toLowerCase() : "";
        const draining = adminDrained || statusStr === "draining" || Boolean(w.draining);
        const region = optStr(w.region);
        const tier = optStr(w.tier);
        const effectiveTier = optStr(w.effective_tier);
        if (opts.includeDraining === false && draining)
            continue;
        if (opts.regionFilter && (region || "").toLowerCase() !== opts.regionFilter)
            continue;
        if (opts.tierFilter &&
            (tier || "").toLowerCase() !== opts.tierFilter &&
            (effectiveTier || "").toLowerCase() !== opts.tierFilter) {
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
    const lines = [
        `Eschaton Workers: total=${totalWorkers}, shown=${parsed.length}, alive=${aliveCount}, draining=${drainingCount}.`,
    ];
    for (const w of parsed.slice(0, 20)) {
        const rtt = w.dial_rtt_ms !== null ? `${w.dial_rtt_ms}ms` : "—";
        lines.push(`- ${w.rpc_addr} (${w.type}): region=${w.region ?? "—"}, tier=${w.effective_tier ?? w.tier ?? "—"}, dial_rtt_ms=${rtt}, draining=${w.draining}, alive=${w.is_alive ?? "—"}, in_flight=${w.in_flight ?? "—"}/${w.capacity ?? "—"}`);
    }
    if (parsed.length > 20) {
        lines.push(`... (${parsed.length - 20} additional workers in structuredContent)`);
    }
    return buildDualToolOutput(lines.join("\n"), {
        total_workers: totalWorkers,
        shown_workers: parsed.length,
        alive_workers: aliveCount,
        draining_workers: drainingCount,
        workers: parsed,
    }, { boundOptions: { maxStringChars: 2048, maxArrayItems: 100 } });
}
/**
 * Formats Gateway NodeMesh status (GET /v1/internal/nodes) surfacing real
 * draining state and optional worker metadata without fabricating defaults.
 */
export function formatEschatonMeshNodesOutput(rawResponse) {
    const resp = asObj(rawResponse) || {};
    const rawNodes = asArr(resp.nodes);
    const nodes = rawNodes
        .map((item) => {
        const n = asObj(item);
        if (!n)
            return null;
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
        .filter((n) => n !== null);
    const totalNodes = typeof resp.total_nodes === "number" ? resp.total_nodes : nodes.length;
    const drainingNodes = typeof resp.draining_nodes === "number"
        ? resp.draining_nodes
        : nodes.filter((n) => n.draining).length;
    const summary = `Gateway NodeMesh: total_nodes=${totalNodes}, draining_nodes=${drainingNodes}.`;
    return buildDualToolOutput(summary, {
        ...scrubSecretsDeep(resp),
        total_nodes: totalNodes,
        draining_nodes: drainingNodes,
        nodes,
    }, { boundOptions: { maxStringChars: 2048, maxArrayItems: 100 } });
}
// ---------------------------------------------------------------------------
// Eschaton Execution, Routing & Diagnostics Tool Schemas + Handlers
// ---------------------------------------------------------------------------
export const ESCHATON_TOOLS = [
    {
        name: "eschaton_preflight_check",
        description: "In-memory AST syntax and hazard detection: detects infinite loops, fork bombs, and banned syscalls before sandbox dispatch. Detection latency: Not measured / not published.",
        inputSchema: {
            type: "object",
            properties: {
                code: { type: "string", description: "Source code to analyze" },
                language: { type: "string", description: "Programming language (python, javascript, c, cpp, bash, go)" },
            },
            required: ["code", "language"],
        },
    },
    {
        name: "eschaton_fast_batch",
        description: "Parallel FastBatch execution via POST /v1/execute/fast-batch (FastBatch canonicalizes to Apex; Void suite supports >50 test cases). Accepts source_code or source_files; 400 validation errors return {error, error_code, hint} with 0 CR charged.",
        inputSchema: {
            type: "object",
            properties: {
                language_id: { type: "number", default: 202 },
                source_code: { type: "string" },
                source_files: { type: "object", additionalProperties: { type: "string" }, description: "Optional multi-file map (filename -> content)" },
                suite: { type: "string", enum: ["FastBatch", "Apex", "Void"], default: "FastBatch", description: "Suite (FastBatch canonicalizes to Apex; Void allows >50 test cases)" },
                tests: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "number" },
                            stdin: { type: "string" },
                            expected_output: { type: "string" },
                        },
                        required: ["stdin"],
                    },
                },
                test_cases: {
                    type: "array",
                    description: "Alias for tests (accepts objects or stdin shorthand strings)",
                    items: {},
                },
                submissions: {
                    type: "array",
                    description: "List of code submissions to evaluate",
                    items: {
                        type: "object",
                        properties: {
                            source_code: { type: "string" },
                            language_id: { type: "number" },
                            stdin: { type: "string" },
                            expected_output: { type: "string" },
                        },
                        required: ["source_code", "language_id"],
                    },
                },
            },
        },
    },
    {
        name: "eschaton_pacing_metrics",
        description: "Fetch live Eschaton pacing telemetry from GET /v1/metrics/pacing. Propagates HTTP 503 telemetry_unavailable honestly without fabricating numbers.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "eschaton_execute_suite",
        description: "Execute code across Eschaton engine suites (Void, Apex [default], FastBatch [canonicalized to Apex], Complexity, Sanitizer, MemoryProfile, FileIO, DBMS, SpecialJudge). Python Void requires def solve/def main/class Solution; 400 validation errors return {error, error_code, hint} with 0 CR charged.",
        inputSchema: {
            type: "object",
            properties: {
                database: {
                    type: "string",
                    enum: ["sqlite", "postgres", "mysql", "oracle"],
                    default: "sqlite",
                    description: "Database engine backend for DBMS suite (sqlite, postgres, mysql, oracle)",
                },
                language_id: { type: "number", description: "Language ID (e.g. 54 for C++, 71 for Python 3, 201 for C, 202 for C++20, 204 for Python 3.11)" },
                source_code: { type: "string", description: "Source code to execute" },
                source_files: { type: "object", additionalProperties: { type: "string" }, description: "Optional multi-file map (filename -> content)" },
                suite: { type: "string", enum: ["Void", "Apex", "FastBatch", "Complexity", "Sanitizer", "MemoryProfile", "FileIO", "DBMS", "SpecialJudge"], default: "Apex", description: "Execution suite (FastBatch canonicalizes to Apex)" },
                test_cases: {
                    type: "array",
                    description: "List of testcases with stdin, expected_output, and optional schema_sql or files",
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "number" },
                            stdin: { type: "string" },
                            expected_output: { type: "string" },
                            schema_sql: { type: "string" },
                            files: { type: "object" },
                            output_file: { type: "string" },
                        },
                    },
                },
                checker_code: { type: "string", description: "Custom validator checker source code for SpecialJudge suite" },
                checker_language_id: { type: "number", description: "Checker language ID (default 202)" },
                verbose: { type: "number", enum: [0, 1], description: "Verbose mode (0=early-exit short-circuit, 1=full diagnostics for Void suite)" },
            },
            required: ["language_id", "source_code"],
        },
    },
    {
        name: "eschaton_execute_routed",
        description: "Execute with the Eschaton/Thanaton/Mnemon routing contract. Safe source runs in Eschaton; OS-level source rejected by preflight runs in a Thanaton sandbox (execution_mode: 'sandbox'); DBMS work with db_backend=mnemon runs against a real Mnemon database. For lab grading, database_grants scope 'fork_read' allows clone+run while 'fork_grade' is required for /grade.",
        inputSchema: {
            type: "object",
            properties: {
                language_id: { type: "number", description: "Language ID (e.g. 204 for Python 3.11, 202 for C++20)" },
                source_code: { type: "string", description: "Source code or SQL to execute" },
                suite: { type: "string", enum: ["Apex", "Void", "Complexity", "Sanitizer", "MemoryProfile", "FileIO", "DBMS", "SpecialJudge"], default: "Apex" },
                test_cases: { type: "array", items: { type: "object" }, description: "Optional Eschaton test cases" },
                db_backend: { type: "string", enum: ["mnemon"], description: "Use a real Mnemon database for DBMS suite" },
                tenant_id: { type: "string", description: "Mnemon tenant ID when db_backend=mnemon" },
                sql: { type: "string", description: "SQL override when db_backend=mnemon" },
            },
            required: ["language_id", "source_code"],
        },
    },
    {
        name: "eschaton_complexity_profile",
        description: "Deterministic cycle and instruction counter via Valgrind Lackey: measures exact guest instruction counts to mathematically prove O(N) vs O(N^2) complexity immune to CPU jitter.",
        inputSchema: {
            type: "object",
            properties: {
                language_id: { type: "number", default: 202, description: "C or C++ language ID (e.g. 50, 54, 201, 202)" },
                source_code: { type: "string", description: "C/C++ algorithm source code to profile" },
                stdin: { type: "string", default: "100", description: "Standard input for algorithm" },
            },
            required: ["source_code"],
        },
    },
    {
        name: "eschaton_sanitize_check",
        description: "AddressSanitizer (ASan) + UndefinedBehaviorSanitizer (UBSan) safety check: detects buffer overflows, memory leaks, and use-after-free bugs.",
        inputSchema: {
            type: "object",
            properties: {
                language_id: { type: "number", default: 202, description: "C or C++ language ID (e.g. 50, 54, 201, 202)" },
                source_code: { type: "string", description: "C/C++ source code to sanitize" },
                stdin: { type: "string", default: "", description: "Standard input" },
            },
            required: ["source_code"],
        },
    },
    {
        name: "eschaton_dbms_eval",
        description: "Automated SQL database grading across SQLite, PostgreSQL, MySQL, and Oracle: seeds an ephemeral database per testcase with schema_sql DDL/DML and evaluates queries.",
        inputSchema: {
            type: "object",
            properties: {
                source_code: { type: "string", description: "Python database query/app code" },
                schema_sql: { type: "string", description: "DDL/DML SQL statements to seed the test database" },
                database: { type: "string", enum: ["sqlite", "postgres", "mysql", "oracle"], default: "sqlite", description: "Database engine backend (sqlite, postgres, mysql, oracle)" },
                expected_output: { type: "string", description: "Expected query stdout" },
                stdin: { type: "string", default: "", description: "Optional standard input" },
            },
            required: ["source_code", "schema_sql"],
        },
    },
    {
        name: "eschaton_fileio_eval",
        description: "Isolated filesystem sandbox grading: seeds input files into sandbox disk, runs learner code that reads/writes files, and grades generated output file.",
        inputSchema: {
            type: "object",
            properties: {
                language_id: { type: "number", default: 204, description: "Language ID" },
                source_code: { type: "string", description: "Source code performing file I/O" },
                input_filename: { type: "string", default: "input.txt", description: "Input file name to seed" },
                input_content: { type: "string", default: "DATA", description: "Content of input file" },
                output_filename: { type: "string", default: "output.txt", description: "Expected output file to read and grade" },
                expected_output: { type: "string", description: "Expected content of the output file" },
            },
            required: ["source_code"],
        },
    },
    {
        name: "eschaton_special_judge",
        description: "Custom competitive programming checker binary validator: evaluates solutions with custom tolerances (e.g. 1e-6 float precision), multiple valid outputs, or graph permutations.",
        inputSchema: {
            type: "object",
            properties: {
                language_id: { type: "number", default: 202, description: "Solution language ID" },
                source_code: { type: "string", description: "Solution source code" },
                checker_code: { type: "string", description: "Custom validator checker source code (required; 0 CR CHECKER_CODE_REQUIRED if empty)" },
                checker_language_id: { type: "number", default: 202, description: "Checker language ID: 202 (C++), 204 (Python 3.11), 201 (C), or 0 for auto-detection" },
                test_cases: { type: "array", items: { type: "object" }, description: "Optional array of test cases ({ id, stdin, expected_output })" },
                stdin: { type: "string", default: "5.0", description: "Single-case stdin (used when test_cases is omitted)" },
                expected_output: { type: "string", default: "2.5", description: "Single-case reference answer (used when test_cases is omitted)" },
            },
            required: ["source_code", "checker_code"],
        },
    },
    ...ESCHATON_WAVE9_TOOLS,
];
export async function handleEschatonTool(name, args, ctx) {
    const { callThanatonApi, callMnemonApi, callEschatonApi, getAdminSecret, isHttpApiError, McpApiError, } = ctx;
    switch (name) {
        case "eschaton_preflight_check": {
            const a = (args || {});
            const code = String(a.code || "");
            const language = String(a.language || "python").toLowerCase();
            const langMap = {
                c: 201, cpp: 202, "c++": 202, python: 204, py: 204, python3: 204,
                java: 205, javascript: 63, js: 63, node: 63, typescript: 74, ts: 74,
                go: 209, golang: 209, rust: 210, csharp: 208, php: 211, ruby: 216,
                bash: 212, kotlin: 214, swift: 223, dart: 217, sql: 213,
            };
            const languageId = a.language_id ? Number(a.language_id) : (langMap[language] ?? 204);
            try {
                const res = await callEschatonApi("/v1/execute/preflight", {
                    method: "POST",
                    body: JSON.stringify({ source_code: code, code, language, language_id: languageId }),
                });
                return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
            }
            catch (apiErr) {
                if (apiErr instanceof McpApiError)
                    throw apiErr;
                return {
                    content: [{ type: "text", text: `Eschaton preflight failed; no safety verdict was produced: ${apiErr.message}` }],
                    isError: true,
                };
            }
        }
        case "eschaton_fast_batch": {
            const a = (args || {});
            let langId = Number(a.language_id || 202);
            let code = String(a.source_code || "");
            const sourceFiles = a.source_files && typeof a.source_files === "object" && !Array.isArray(a.source_files)
                ? a.source_files
                : undefined;
            const suite = String(a.suite || "FastBatch").trim() || "FastBatch";
            let tests = (a.test_cases || a.tests || []);
            if (tests.length === 0 && Array.isArray(a.submissions) && a.submissions.length > 0) {
                tests = a.submissions.map((s) => ({
                    stdin: s.stdin || "",
                    ...(s.expected_output !== undefined ? { expected_output: s.expected_output } : {}),
                }));
                if (!code && a.submissions[0].source_code) {
                    code = a.submissions[0].source_code;
                    langId = a.submissions[0].language_id || langId;
                }
            }
            const maxCases = suite.toLowerCase() === "void" ? 500 : 50;
            if (tests.length < 1 || tests.length > maxCases) {
                return {
                    content: [{ type: "text", text: `Error [TEST_CASES_REQUIRED]: tests must contain between 1 and ${maxCases} test cases for suite '${suite}'.` }],
                    isError: true,
                };
            }
            const payload = {
                language_id: langId,
                ...(code ? { source_code: code } : {}),
                ...(sourceFiles ? { source_files: sourceFiles } : {}),
                suite,
                test_cases: tests.map((test, index) => typeof test === "string"
                    ? { id: index + 1, stdin: test }
                    : { id: test.id ?? index + 1, ...test }),
            };
            try {
                const res = await callEschatonApi("/v1/execute/fast-batch", {
                    method: "POST",
                    body: JSON.stringify(payload),
                });
                return {
                    content: [{
                            type: "text",
                            text: JSON.stringify(res, null, 2),
                        }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return {
                        content: [{ type: "text", text: `Eschaton API Error: ${apiErr.message}` }],
                        isError: true,
                    };
                }
                throw apiErr;
            }
        }
        case "eschaton_pacing_metrics": {
            const res = await callEschatonApi("/v1/metrics/pacing");
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "eschaton_execute_suite": {
            const a = (args || {});
            const sourceCode = String(a.source_code ?? "");
            const sourceFiles = a.source_files && typeof a.source_files === "object" && !Array.isArray(a.source_files)
                ? a.source_files
                : undefined;
            if (!sourceCode.trim() && (!sourceFiles || Object.keys(sourceFiles).length === 0)) {
                return {
                    content: [{ type: "text", text: "Error [MISSING_SOURCE_CODE]: 'source_code' or 'source_files' is required." }],
                    isError: true,
                };
            }
            const payload = {
                language_id: Number(a.language_id || 202),
                ...(sourceCode.trim() ? { source_code: sourceCode } : {}),
                ...(sourceFiles ? { source_files: sourceFiles } : {}),
                suite: a.suite || "Apex",
                test_cases: a.test_cases || [{ id: 1, stdin: "" }],
                ...(a.database !== undefined ? { database: a.database } : {}),
                ...(a.checker_code !== undefined ? { checker_code: a.checker_code } : {}),
                ...(a.checker_language_id !== undefined ? { checker_language_id: Number(a.checker_language_id) } : {}),
                ...(a.verbose !== undefined ? { verbose: Number(a.verbose) } : {}),
            };
            const res = await callEschatonApi("/v1/execute", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            if (res && typeof res === "object" && "diagnostics" in res && res.diagnostics) {
                return formatEschatonDiagnosticOutput(res, String(payload.suite || "Apex"));
            }
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "eschaton_execute_routed": {
            const a = (args || {});
            const languageId = Number(a.language_id || 204);
            const sourceCode = String(a.source_code || "");
            const suite = String(a.suite || "Apex");
            if (!sourceCode) {
                return { content: [{ type: "text", text: "Error: 'source_code' is required." }], isError: true };
            }
            try {
                const preflight = await callEschatonApi("/v1/execute/preflight", {
                    method: "POST",
                    body: JSON.stringify({ source_code: sourceCode, language_id: languageId, suite }),
                });
                if (!preflight || preflight.allowed === false || preflight.verdict === "blocked") {
                    // Never silently drop with_db: true and bill a DB-less sandbox.
                    if (a.with_db === true) {
                        const dbPayload = {
                            language_id: languageId,
                            source_code: sourceCode,
                            with_os: true,
                            with_db: true,
                        };
                        if (a.database && typeof a.database === "object") {
                            dbPayload.database = a.database;
                        }
                        const routed = await ctx.callGatewayApi("/v1/submissions?wait=true", {
                            method: "POST",
                            body: JSON.stringify(dbPayload),
                        });
                        return {
                            content: [{
                                    type: "text",
                                    text: JSON.stringify({ routed_to: "thanaton_with_db", preflight, result: routed }, null, 2),
                                }],
                        };
                    }
                    const language = {
                        50: "c", 201: "c", 221: "c", 54: "cpp", 202: "cpp", 222: "cpp",
                        71: "python", 204: "python", 62: "java", 205: "java", 215: "java",
                        63: "javascript", 206: "javascript", 207: "javascript", 74: "typescript",
                        60: "go", 209: "go", 73: "rust", 210: "rust", 51: "csharp", 208: "csharp",
                        211: "php", 212: "bash", 214: "kotlin", 216: "ruby", 218: "scala",
                    }[languageId];
                    if (!language) {
                        return {
                            content: [{ type: "text", text: `Unsupported language_id ${languageId} for thanaton_sandbox fallback.` }],
                            isError: true,
                        };
                    }
                    const b64 = Buffer.from(sourceCode, "utf-8").toString("base64");
                    const cmdByLang = {
                        python: `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`,
                        javascript: `node -e "eval(Buffer.from('${b64}', 'base64').toString('utf-8'))"`,
                        typescript: `printf '%s' '${b64}' | base64 -d > /tmp/main.ts && node --experimental-strip-types /tmp/main.ts`,
                        bash: `printf '%s' '${b64}' | base64 -d | bash`,
                        c: `printf '%s' '${b64}' | base64 -d > /tmp/main.c && gcc -O2 /tmp/main.c -o /tmp/a.out && /tmp/a.out`,
                        cpp: `printf '%s' '${b64}' | base64 -d > /tmp/main.cpp && g++ -O2 -std=c++20 /tmp/main.cpp -o /tmp/a.out && /tmp/a.out`,
                        go: `printf '%s' '${b64}' | base64 -d > /tmp/main.go && go run /tmp/main.go`,
                        rust: `printf '%s' '${b64}' | base64 -d > /tmp/main.rs && rustc -O /tmp/main.rs -o /tmp/a.out && /tmp/a.out`,
                        java: `printf '%s' '${b64}' | base64 -d > /tmp/Main.java && javac /tmp/Main.java && java -cp /tmp Main`,
                        kotlin: `printf '%s' '${b64}' | base64 -d > /tmp/Main.kt && kotlinc /tmp/Main.kt -include-runtime -d /tmp/Main.jar && java -jar /tmp/Main.jar`,
                        scala: `printf '%s' '${b64}' | base64 -d > /tmp/Main.scala && scalac -d /tmp /tmp/Main.scala && scala -cp /tmp Main`,
                        php: `printf '%s' '${b64}' | base64 -d | php`,
                        ruby: `printf '%s' '${b64}' | base64 -d | ruby`,
                    };
                    const cmd = cmdByLang[language];
                    if (!cmd) {
                        return {
                            content: [{ type: "text", text: `No thanaton_sandbox runner configured for language '${language}'.` }],
                            isError: true,
                        };
                    }
                    const sbx = await callThanatonApi("/v1/sandboxes", {
                        method: "POST",
                        body: JSON.stringify({ runtime: "sandbox", execution_mode: "sandbox", memory_mb: 256, with_db: false }),
                    });
                    if (!sbx?.id) {
                        throw new Error(`Thanaton sandbox creation returned no id: ${JSON.stringify(sbx)}`);
                    }
                    let res;
                    try {
                        res = await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sbx.id)}/exec`, {
                            method: "POST",
                            body: JSON.stringify({ command: cmd, timeout_ms: 10000 }),
                        });
                    }
                    finally {
                        await callThanatonApi(`/v1/sandboxes/${encodeURIComponent(sbx.id)}`, { method: "DELETE" }).catch(() => { });
                    }
                    return {
                        content: [{
                                type: "text",
                                text: JSON.stringify({ routed_to: preflight?.recommended_backend || preflight?.route || "thanaton_sandbox", preflight, result: res }, null, 2),
                            }],
                    };
                }
                if (suite.toLowerCase() === "dbms" && String(a.db_backend || "").toLowerCase() === "mnemon") {
                    const tenantId = String(a.tenant_id || "");
                    if (!tenantId) {
                        return { content: [{ type: "text", text: "Error: 'tenant_id' is required when db_backend=mnemon." }], isError: true };
                    }
                    const res = await callMnemonApi("/v1/tenants/sql", {
                        method: "POST",
                        body: JSON.stringify({ tenant_id: tenantId, query: String(a.sql || sourceCode) }),
                    });
                    return {
                        content: [{
                                type: "text",
                                text: JSON.stringify({ routed_to: "mnemon", preflight, result: res }, null, 2),
                            }],
                    };
                }
                const payload = {
                    language_id: languageId,
                    source_code: sourceCode,
                    suite,
                    test_cases: a.test_cases || [{ id: 1, stdin: "" }],
                };
                const res = await callEschatonApi("/v1/execute", { method: "POST", body: JSON.stringify(payload) });
                return {
                    content: [{
                            type: "text",
                            text: JSON.stringify({ routed_to: "eschaton", preflight, result: res }, null, 2),
                        }],
                };
            }
            catch (apiErr) {
                if (isHttpApiError(apiErr)) {
                    return { content: [{ type: "text", text: `API Error: ${apiErr.message}` }], isError: true };
                }
                throw apiErr;
            }
        }
        case "eschaton_complexity_profile": {
            const a = (args || {});
            const payload = {
                language_id: Number(a.language_id || 202),
                source_code: String(a.source_code || ""),
                suite: "Complexity",
                test_cases: [{ id: 1, stdin: a.stdin !== undefined ? String(a.stdin) : "100" }],
            };
            const res = await callEschatonApi("/v1/execute", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "eschaton_sanitize_check": {
            const a = (args || {});
            const payload = {
                language_id: Number(a.language_id || 202),
                source_code: String(a.source_code || ""),
                suite: "Sanitizer",
                test_cases: [{ id: 1, stdin: String(a.stdin || "") }],
            };
            const res = await callEschatonApi("/v1/execute", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "eschaton_dbms_eval": {
            const a = (args || {});
            const database = String(a.database || "sqlite");
            let sourceCode = String(a.source_code || "");
            if (database === "sqlite" && !sourceCode.includes("import sqlite3") && !sourceCode.includes("def ") && !sourceCode.includes("print(")) {
                sourceCode = `import sqlite3\nconn = sqlite3.connect('app.db')\nquery = ${JSON.stringify(sourceCode)}\nfor row in conn.execute(query):\n    print('|'.join(str(c) for c in row))\n`;
            }
            const payload = {
                language_id: 204, // Python 3.11 for DBMS
                source_code: sourceCode,
                suite: "DBMS",
                database,
                test_cases: [
                    {
                        id: 1,
                        schema_sql: String(a.schema_sql || ""),
                        stdin: String(a.stdin ?? ""),
                        expected_output: a.expected_output !== undefined ? String(a.expected_output) : undefined,
                    },
                ],
            };
            const res = await callEschatonApi("/v1/execute", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "eschaton_fileio_eval": {
            const a = (args || {});
            const inName = String(a.input_filename || "input.txt");
            const inContent = a.input_content !== undefined ? String(a.input_content) : "DATA";
            const outName = String(a.output_filename || "output.txt");
            const payload = {
                language_id: Number(a.language_id || 204),
                source_code: String(a.source_code || ""),
                suite: "FileIO",
                test_cases: [
                    {
                        id: 1,
                        files: { [inName]: inContent },
                        output_file: outName,
                        expected_output: a.expected_output !== undefined ? String(a.expected_output) : undefined,
                    },
                ],
            };
            const res = await callEschatonApi("/v1/execute", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "eschaton_special_judge": {
            const a = (args || {});
            const payload = {
                language_id: Number(a.language_id || 202),
                source_code: String(a.source_code || ""),
                suite: "SpecialJudge",
                checker_code: String(a.checker_code || ""),
                checker_language_id: a.checker_language_id !== undefined ? Number(a.checker_language_id) : 202,
                test_cases: Array.isArray(a.test_cases) && a.test_cases.length > 0
                    ? a.test_cases
                    : [
                        {
                            id: 1,
                            stdin: a.stdin !== undefined ? String(a.stdin) : "5.0",
                            expected_output: a.expected_output !== undefined ? String(a.expected_output) : "2.5",
                        },
                    ],
            };
            const res = await callEschatonApi("/v1/execute", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "eschaton_diagnostics_run": {
            const built = buildEschatonDiagnosticsRequest((args || {}));
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callEschatonApi(built.request.endpoint, {
                method: built.request.method,
                body: JSON.stringify(built.request.body),
            });
            return formatEschatonDiagnosticOutput(res, built.request.suite, built.request.maxCases);
        }
        case "eschaton_admin_workers": {
            const built = buildEschatonAdminWorkersRequest((args || {}), getAdminSecret(), (process.env.ESCHATON_RPC_SECRET || "").trim());
            if (built.error || !built.request) {
                return { content: [{ type: "text", text: built.error || "Error: invalid arguments." }], isError: true };
            }
            const res = await callEschatonApi(built.request.endpoint, {
                method: built.request.method,
                headers: built.request.headers,
            });
            return formatEschatonWorkersOutput(res, {
                regionFilter: built.request.regionFilter,
                tierFilter: built.request.tierFilter,
                includeDraining: built.request.includeDraining,
            });
        }
        default:
            return null;
    }
}
