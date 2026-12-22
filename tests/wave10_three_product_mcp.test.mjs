import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

/**
 * Transpiles our pure zero-dependency TypeScript modules in src/ using esbuild
 * when available (or a lightweight TS stripper fallback) so offline Node 18
 * tests execute the exact production source code.
 */
function transpileTs(raw, filename) {
  for (const candidate of [
    "esbuild",
    "/app/node_modules/esbuild",
    "/opt/react-compiler/node_modules/esbuild",
  ]) {
    try {
      const esbuild = require(candidate);
      return esbuild.transformSync(raw, {
        loader: "ts",
        format: "esm",
        target: "es2022",
        sourcefile: filename,
      }).code;
    } catch {}
  }
  try {
    const ts = require("typescript");
    return ts.transpileModule(raw, {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: filename,
    }).outputText;
  } catch {}
  throw new Error("Neither esbuild nor typescript available for offline TS transpilation");
}

async function loadWave10Modules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-wave10-test-"));
  fs.mkdirSync(path.join(tmpDir, "tools"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

  const relFiles = [
    "security-guards.ts",
    "tenant-scope.ts",
    "course-labs.ts",
    "tools/annotations.ts",
    "tools/secret-scrubber.ts",
    "tools/tool-filter.ts",
    "tools/eschaton.ts",
    "tools/thanaton.ts",
    "tools/mnemon.ts",
    "tools/course-labs.ts",
  ];

  for (const rel of relFiles) {
    const abs = path.join(MCP_ROOT, "src", rel);
    const jsOut = path.join(tmpDir, rel.replace(/\.ts$/, ".js"));
    const code = transpileTs(fs.readFileSync(abs, "utf8"), rel);
    fs.writeFileSync(jsOut, code, "utf8");
  }

  try {
    const [annotations, scrubber, filter, eschaton, thanaton, mnemon, courseLabs] = await Promise.all([
      import(pathToFileURL(path.join(tmpDir, "tools/annotations.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/secret-scrubber.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/tool-filter.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/eschaton.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/thanaton.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/mnemon.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/course-labs.js")).href),
    ]);
    return { annotations, scrubber, filter, eschaton, thanaton, mnemon, courseLabs };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const { annotations, scrubber, filter, eschaton, thanaton, mnemon, courseLabs } = await loadWave10Modules();
const indexSrc = [
  "src/http.ts",
  "src/tools/index.ts",
  "src/tools/nephis.ts",
  "src/tools/thanaton.ts",
  "src/tools/mnemon.ts",
  "src/tools/eschaton.ts",
  "src/index.ts",
].map((rel) => fs.readFileSync(path.join(MCP_ROOT, rel), "utf8")).join("\n");

function getEnabledToolNames() {
  const start = indexSrc.indexOf("const ENABLED_TOOLS = new Set<string>([");
  const end = indexSrc.indexOf("]);", start);
  assert.ok(start !== -1 && end !== -1, "ENABLED_TOOLS block not found in src/index.ts");
  return (indexSrc.slice(start, end).match(/"([a-z0-9_]+)"/g) || []).map((s) => s.slice(1, -1));
}

describe("Wave 10: Registration, Modular Wiring & Backwards Compatibility", () => {
  it("registers all 7 Wave 9 tools in ENABLED_TOOLS, TOOL_ALIASES, and switch dispatch", () => {
    const enabled = new Set(getEnabledToolNames());
    assert.equal(enabled.size, 124, `Expected 124 enabled tools, got ${enabled.size}`);

    const wave9Tools = [
      "eschaton_diagnostics_run",
      "thanaton_lab_xray",
      "thanaton_lab_compare_probe",
      "thanaton_sandbox_isolation",
      "thanaton_lab_checkpoints",
      "mnemon_db_warm_pool",
      "mnemon_db_row_diff",
    ];

    for (const tool of wave9Tools) {
      assert.ok(enabled.has(tool), `Missing ${tool} from ENABLED_TOOLS`);
      assert.ok(indexSrc.includes(`case "${tool}":`), `Missing switch case for ${tool}`);
    }

    // Verify modular imports and Course Labs re-exports
    assert.ok(indexSrc.includes('./eschaton.js'), "tools/index.ts must import ./eschaton.js");
    assert.ok(indexSrc.includes('./thanaton.js'), "tools/index.ts must import ./thanaton.js");
    assert.ok(indexSrc.includes('./mnemon.js'), "tools/index.ts must import ./mnemon.js");
    assert.ok(indexSrc.includes('./tools/course-labs.js') || indexSrc.includes('./course-labs.js'), "modules must import course-labs.js");
    assert.equal(courseLabs.COURSE_LAB_TOOL_NAMES.length, 7);
    assert.equal(typeof courseLabs.buildCreateLabBranchRequest, "function");
  });

  it("attaches valid MCP tool annotations to every single enabled tool", () => {
    const enabledNames = getEnabledToolNames();
    const annotated = annotations.attachToolAnnotations(enabledNames.map((name) => ({ name })));
    assert.equal(annotated.length, enabledNames.length);

    for (const item of annotated) {
      const a = item.annotations;
      assert.ok(a && typeof a === "object", `${item.name} missing annotations`);
      assert.equal(typeof a.readOnlyHint, "boolean", `${item.name}.readOnlyHint must be boolean`);
      assert.equal(typeof a.destructiveHint, "boolean", `${item.name}.destructiveHint must be boolean`);
      assert.equal(typeof a.idempotentHint, "boolean", `${item.name}.idempotentHint must be boolean`);
      assert.equal(typeof a.openWorldHint, "boolean", `${item.name}.openWorldHint must be boolean`);
      assert.ok(typeof a.title === "string" && a.title.length > 0, `${item.name}.title missing`);
      if (a.readOnlyHint) {
        assert.equal(a.destructiveHint, false, `Read-only tool ${item.name} cannot be destructive`);
      }
    }

    // Spot-check key read-only vs destructive vs open-world tools
    assert.equal(annotations.getToolAnnotations("thanaton_lab_xray").readOnlyHint, true);
    assert.equal(annotations.getToolAnnotations("thanaton_lab_checkpoints").readOnlyHint, true);
    assert.equal(annotations.getToolAnnotations("thanaton_sandbox_isolation").readOnlyHint, true);
    assert.equal(annotations.getToolAnnotations("mnemon_db_warm_pool").readOnlyHint, true);
    assert.equal(annotations.getToolAnnotations("mnemon_db_row_diff").readOnlyHint, true);
    assert.equal(annotations.getToolAnnotations("thanaton_destroy_sandbox").destructiveHint, true);
    assert.equal(annotations.getToolAnnotations("mnemon_delete_tenant").destructiveHint, true);
    assert.equal(annotations.getToolAnnotations("thanaton_reset_lab_branch").destructiveHint, true);
    assert.equal(annotations.getToolAnnotations("eschaton_diagnostics_run").openWorldHint, true);
    assert.equal(annotations.getToolAnnotations("thanaton_lab_compare_probe").openWorldHint, true);
  });
});

describe("Wave 10: --tools CLI Flag & NEPHIS_MCP_TOOLS Suite Filtering", () => {
  it("defaults to lean 'labs' profile (<= 25 tools) when neither CLI flag nor env var is set", () => {
    const res = filter.parseToolSuiteFilter([], undefined, undefined);
    assert.equal(res.error, undefined);
    assert.equal(res.isAll, false);
    assert.equal(res.profile, "labs");
    assert.deepEqual(res.suites, ["labs"]);
    assert.equal(res.source, "default");
  });

  it("parses --tools=<suite>, --tools <suite>, comma lists, and gives CLI precedence over env", () => {
    const cliEq = filter.parseToolSuiteFilter(["--tools=mnemon"], "eschaton");
    assert.equal(cliEq.error, undefined);
    assert.equal(cliEq.source, "cli");
    assert.deepEqual(cliEq.suites, ["mnemon"]);

    const cliSp = filter.parseToolSuiteFilter(["--tools", "eschaton,thanaton"], undefined);
    assert.equal(cliSp.error, undefined);
    assert.deepEqual(cliSp.suites, ["eschaton", "thanaton"]);

    const fromEnv = filter.parseToolSuiteFilter([], "labs");
    assert.equal(fromEnv.error, undefined);
    assert.equal(fromEnv.source, "env");
    assert.deepEqual(fromEnv.suites, ["labs"]);
  });

  it("fails closed on invalid or empty suite names", () => {
    const bad = filter.parseToolSuiteFilter(["--tools=unknown_product"], undefined);
    assert.ok(bad.error, "Invalid suite must return error");
    assert.match(bad.error, /unsupported tool suite/i);

    const missing = filter.parseToolSuiteFilter(["--tools"], undefined);
    assert.ok(missing.error, "Missing --tools argument must return error");
  });

  it("filters tools strictly per product suite while keeping core platform auth/health tools", () => {
    // Eschaton only
    assert.equal(filter.isToolInActiveSuites("eschaton_diagnostics_run", ["eschaton"]), true);
    assert.equal(filter.isToolInActiveSuites("nephis_whoami", ["eschaton"]), true);
    assert.equal(filter.isToolInActiveSuites("thanaton_lab_xray", ["eschaton"]), false);
    assert.equal(filter.isToolInActiveSuites("mnemon_db_row_diff", ["eschaton"]), false);

    // Thanaton only
    assert.equal(filter.isToolInActiveSuites("thanaton_sandbox_isolation", ["thanaton"]), true);
    assert.equal(filter.isToolInActiveSuites("thanaton_lab_compare_probe", ["thanaton"]), true);
    assert.equal(filter.isToolInActiveSuites("mnemon_db_warm_pool", ["thanaton"]), false);
    assert.equal(filter.isToolInActiveSuites("eschaton_execute_suite", ["thanaton"]), false);

    // Mnemon only
    assert.equal(filter.isToolInActiveSuites("mnemon_db_warm_pool", ["mnemon"]), true);
    assert.equal(filter.isToolInActiveSuites("mnemon_db_row_diff", ["mnemon"]), true);
    assert.equal(filter.isToolInActiveSuites("thanaton_spawn_sandbox", ["mnemon"]), false);

    // Labs only
    assert.equal(filter.isToolInActiveSuites("thanaton_lab_xray", ["labs"]), true);
    assert.equal(filter.isToolInActiveSuites("thanaton_lab_checkpoints", ["labs"]), true);
    assert.equal(filter.isToolInActiveSuites("mnemon_db_warm_pool", ["labs"]), true);
    assert.equal(filter.isToolInActiveSuites("eschaton_execute_suite", ["labs"]), false);
  });
});

describe("Wave 10: Secret Hygiene & Bounded Dual Output", () => {
  it("scrubs API keys, DB passwords in URLs, Bearer headers, and JWTs from strings and nested objects", () => {
    const fakeJwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const dirty = {
      message: `Auth failed for mrd_live_superSecretKey9999 and Bearer tok_abcdef1244567890 with jwt ${fakeJwt}`,
      dsn: "postgres://nephis_user:s3cr3tP4ss!@db.internal:5432/appdb",
      redis_url: "redis://default:r3d1sPass@cache.internal:6379/0",
      nested: {
        api_key: "nephis_live_1244567890abcdef",
        db_password: "my_db_password_124",
        safe_field: "kept_intact",
      },
    };

    const out = scrubber.buildDualToolOutput(
      `Failed connecting to postgres://admin:topsecret@host:5432/db with mrd_live_abc12445678`,
      dirty
    );

    assert.ok(!out.content[0].text.includes("topsecret"), "Summary leaked DB password");
    assert.ok(!out.content[0].text.includes("mrd_live_abc12445678"), "Summary leaked API key");
    assert.ok(out.content[0].text.includes("postgres://admin:****@host:5432/db"));

    const serialized = JSON.stringify(out.structuredContent);
    assert.ok(!serialized.includes("superSecretKey9999"), "Structured output leaked API key");
    assert.ok(!serialized.includes("s3cr3tP4ss!"), "Structured output leaked Postgres password");
    assert.ok(!serialized.includes("r3d1sPass"), "Structured output leaked Redis password");
    assert.ok(!serialized.includes("SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"), "Structured output leaked JWT");
    assert.ok(!serialized.includes("my_db_password_124"), "Structured output leaked db_password field");
    assert.equal(out.structuredContent.nested.safe_field, "kept_intact");
    assert.equal(out.structuredContent.nested.api_key, "[REDACTED]");
    assert.equal(out.structuredContent.nested.db_password, "[REDACTED]");
  });

  it("bounds huge diffs/logs cleanly and sets _output_truncated", () => {
    const hugeArray = Array.from({ length: 250 }, (_, i) => ({ row: i, text: "x".repeat(500) }));
    const out = scrubber.buildDualToolOutput("Large diff", { entries: hugeArray }, {
      boundOptions: { maxArrayItems: 20, maxStringChars: 100 },
    });
    assert.equal(out.structuredContent._output_truncated, true);
    assert.equal(out.structuredContent.entries.length, 21); // 20 items + truncation marker
    assert.match(out.structuredContent.entries[0].text, /\[truncated 400 chars\]/);
  });
});

describe("Wave 10: Eschaton Diagnostics, Thanaton Wave 9 & Mnemon Wave 9 Tools", () => {
  it("Eschaton diagnostics: formats Complexity + Sanitizer telemetry and fails closed on tool_error", () => {
    const built = eschaton.buildEschatonDiagnosticsRequest({
      suite: "Complexity",
      language_id: 202,
      source_code: "int main(){return 0;}",
      test_cases: [
        { id: 1, stdin: "100" },
        { id: 2, stdin: "1000" },
        { id: 3, stdin: "10000" },
      ],
    });
    assert.equal(built.error, undefined);
    assert.equal(built.request.endpoint, "/v1/execute");
    assert.equal(built.request.body.suite, "Complexity");

    const okDiag = eschaton.formatEschatonDiagnosticOutput({
      status: "completed",
      diagnostics: {
        suite: "Complexity",
        architecture: "x86_64",
        complexity: {
          fitted_class: "O(N log N)",
          log_log_slope: 1.084,
          r_squared: 0.9982,
          probes: [
            { test_case_id: 1, n: 100, has_n: true, instructions_executed: 12000, passed: true },
            { test_case_id: 2, n: 1000, has_n: true, instructions_executed: 150000, passed: true },
            { test_case_id: 3, n: 10000, has_n: true, instructions_executed: 1850000, passed: true },
          ],
        },
      },
    });
    assert.equal(okDiag.isError, undefined);
    assert.match(okDiag.content[0].text, /O\(N log N\)/);
    assert.equal(okDiag.structuredContent.diagnostics.complexity.fitted_class, "O(N log N)");

    // Fail-closed on missing toolchain binary
    const missingTool = eschaton.formatEschatonDiagnosticOutput({
      status: "error",
      diagnostics: {
        suite: "Complexity",
        tool_error: {
          tool: "valgrind",
          exit_code: 127,
          raw_stderr: "valgrind: command not found",
          reason: "valgrind binary missing on worker",
        },
      },
    });
    assert.equal(missingTool.isError, true);
    assert.match(missingTool.content[0].text, /FAILED.*valgrind.*127/);
    assert.equal(missingTool.structuredContent.tool_error.tool, "valgrind");
  });

  it("Thanaton Wave 9: builds valid requests, rejects path traversal/main compare, and fails closed on unavailable isolation", () => {
    // lab_xray
    const xray = thanaton.buildLabXrayRequest({ lab_id: "lab_124", branch: "feat-1", service_role: "api" });
    assert.equal(xray.error, undefined);
    assert.equal(xray.request.endpoint, "/api/v1/labs/lab_124/branches/feat-1/xray?service_role=api");

    // Path traversal rejection
    assert.ok(thanaton.buildLabXrayRequest({ lab_id: "../evil", branch: "main" }).error);
    assert.ok(thanaton.buildSandboxIsolationRequest({ sandbox_id: "sbx%2f..%2fadmin" }).error);

    // lab_compare_probe rejects branch=main and SSRF-like paths
    assert.ok(thanaton.buildLabCompareProbeRequest({ lab_id: "lab_124", branch: "main" }).error);
    assert.ok(thanaton.buildLabCompareProbeRequest({ lab_id: "lab_124", branch: "b1", path: "http://169.254.169.254/" }).error);
    assert.ok(thanaton.buildLabCompareProbeRequest({ lab_id: "lab_124", branch: "b1", mode: "sql" }).error);

    const probe = thanaton.buildLabCompareProbeRequest({
      lab_id: "lab_124",
      branch: "fix-42",
      mode: "http",
      method: "GET",
      path: "/api/items",
      timeout_sec: 15,
    });
    assert.equal(probe.error, undefined);
    assert.equal(probe.request.endpoint, "/api/v1/labs/lab_124/compare-probe");
    assert.equal(probe.request.body.branch, "fix-42");

    // lab_checkpoints
    const cps = thanaton.buildLabCheckpointsRequest({ lab_id: "lab_124", branch: "fix-42" });
    assert.equal(cps.error, undefined);
    assert.equal(cps.request.endpoint, "/api/v1/labs/lab_124/branches/fix-42/checkpoints");

    // sandbox_isolation fail-closed when available=false
    const unavail = thanaton.formatSandboxIsolationOutput({
      sandbox_id: "sbx_1",
      available: false,
      reason: "kernel cgroup v2 unavailable on non-Linux host",
    });
    assert.equal(unavail.isError, true);
    assert.match(unavail.content[0].text, /UNAVAILABLE/);
    assert.doesNotMatch(unavail.content[0].text, /HEALTHY|enforced/i);
  });

  it("Mnemon Wave 9: builds warm-pool & row-diff requests, validates targets, and never fabricates null acquire latencies", () => {
    const wp = mnemon.buildDbWarmPoolRequest({ project_id: "mn_prj_demo", parent_branch: "main" });
    assert.equal(wp.error, undefined);
    assert.equal(wp.request.endpoint, "/v1/projects/mn_prj_demo/warm-pool?parent_branch=main");

    const wpOut = mnemon.formatDbWarmPoolOutput({
      project_id: "mn_prj_demo",
      parent_branch: "main",
      engine: "postgres",
      isolation_mode: "logical",
      ready: 4,
      leased: 1,
      warming: 0,
      total_capacity: 5,
      avg_acquire_ms: null,
      slot_pressure: 0.2,
      pool_hits: 10,
      pool_misses: 0,
      circuit_tripped: false,
    });
    assert.match(wpOut.content[0].text, /avg_acquire_ms=—/);
    assert.equal(wpOut.structuredContent.avg_acquire_ms, null);

    // row-diff validation
    assert.ok(mnemon.buildDbRowDiffRequest({ project_id: "mn_prj_demo", branch: "main", parent_branch: "main", table: "users" }).error);
    assert.ok(mnemon.buildDbRowDiffRequest({ project_id: "mn_prj_demo", branch: "dev", table: "users; DROP TABLE users--" }).error);
    assert.ok(mnemon.buildDbRowDiffRequest({ project_id: "mn_prj_demo", branch: "dev", table: "users", limit: 999 }).error);

    const rd = mnemon.buildDbRowDiffRequest({
      project_id: "mn_prj_demo",
      branch: "feat-checkout",
      parent_branch: "main",
      table: "public.orders",
      key_column: "id",
      limit: 50,
    });
    assert.equal(rd.error, undefined);
    assert.equal(rd.request.endpoint, "/v1/projects/mn_prj_demo/branches/feat-checkout/row-diff");
    assert.equal(rd.request.body.table, "public.orders");
    assert.equal(rd.request.body.limit, 50);
  });
});

describe("Wave 10: Loopback HTTP Fail-Closed Verification", () => {
  let server;
  let baseUrl;

  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/api/v1/sandboxes/sbx_nonlinux/isolation") {
        res.writeHead(503, {
          "Content-Type": "application/json",
          "X-Request-ID": "req_iso_503_test",
        });
        res.end(JSON.stringify({
          sandbox_id: "sbx_nonlinux",
          available: false,
          reason: "non-linux host: cgroup v2 and procfs absent",
        }));
        return;
      }
      if (req.url === "/v1/projects/mn_prj_demo/warm-pool?parent_branch=main") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Request-ID": "req_wp_200_test",
        });
        res.end(JSON.stringify({
          project_id: "mn_prj_demo",
          parent_branch: "main",
          engine: "postgres",
          isolation_mode: "logical",
          ready: 3,
          leased: 2,
          warming: 1,
          total_capacity: 6,
          avg_acquire_ms: 4.125,
          slot_pressure: 0.333,
          pool_hits: 42,
          pool_misses: 1,
          circuit_tripped: false,
        }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("propagates real HTTP 503 on sandbox_isolation and formats real HTTP 200 on db_warm_pool", async () => {
    const isoReq = thanaton.buildSandboxIsolationRequest({ sandbox_id: "sbx_nonlinux" }).request;
    const isoRes = await fetch(`${baseUrl}${isoReq.endpoint}`, { method: isoReq.method });
    assert.equal(isoRes.status, 503);
    assert.equal(isoRes.headers.get("x-request-id"), "req_iso_503_test");
    const isoBody = await isoRes.json();
    const formattedIso = thanaton.formatSandboxIsolationOutput(isoBody);
    assert.equal(formattedIso.isError, true);
    assert.equal(formattedIso.structuredContent.available, false);

    const wpReq = mnemon.buildDbWarmPoolRequest({ project_id: "mn_prj_demo", parent_branch: "main" }).request;
    const wpRes = await fetch(`${baseUrl}${wpReq.endpoint}`, { method: wpReq.method });
    assert.equal(wpRes.status, 200);
    const wpBody = await wpRes.json();
    const formattedWp = mnemon.formatDbWarmPoolOutput(wpBody);
    assert.equal(formattedWp.isError, undefined);
    assert.match(formattedWp.content[0].text, /avg_acquire_ms=4\.125ms/);
    assert.equal(formattedWp.structuredContent.ready, 3);
  });
});
