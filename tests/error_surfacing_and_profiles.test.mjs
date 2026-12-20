import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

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
  const ts = require("typescript");
  return ts.transpileModule(raw, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
}

async function loadModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-audit-mcp-"));
  fs.mkdirSync(path.join(tmpDir, "tools"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

  const relFiles = [
    "security-guards.ts",
    "course-labs.ts",
    "tools/annotations.ts",
    "tools/secret-scrubber.ts",
    "tools/tool-filter.ts",
    "tools/eschaton.ts",
    "tools/thanaton.ts",
    "tools/mnemon.ts",
  ];

  for (const rel of relFiles) {
    const abs = path.join(MCP_ROOT, "src", rel);
    const jsOut = path.join(tmpDir, rel.replace(/\.ts$/, ".js"));
    fs.writeFileSync(jsOut, transpileTs(fs.readFileSync(abs, "utf8"), rel), "utf8");
  }

  try {
    const [eschaton, thanaton, mnemon, filter, scrubber, courseLabs] = await Promise.all([
      import(pathToFileURL(path.join(tmpDir, "tools/eschaton.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/thanaton.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/mnemon.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/tool-filter.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/secret-scrubber.js")).href),
      import(pathToFileURL(path.join(tmpDir, "course-labs.js")).href),
    ]);
    return { eschaton, thanaton, mnemon, filter, scrubber, courseLabs };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const { eschaton, thanaton, mnemon, filter, scrubber, courseLabs } = await loadModules();
const indexSrc = fs.readFileSync(path.join(MCP_ROOT, "src", "index.ts"), "utf8");
const pkgJson = JSON.parse(fs.readFileSync(path.join(MCP_ROOT, "package.json"), "utf8"));

function getEnabledToolNames() {
  const start = indexSrc.indexOf("const ENABLED_TOOLS = new Set<string>([");
  const end = indexSrc.indexOf("]);", start);
  assert.ok(start !== -1 && end !== -1, "ENABLED_TOOLS block not found");
  return (indexSrc.slice(start, end).match(/"([a-z0-9_]+)"/g) || []).map((s) => s.slice(1, -1));
}

describe("Error-Surfacing Sweep: Eschaton, Thanaton, Mnemon & Course Labs", () => {
  it("preserves Apex C++ compile error surfacing and sets isError: true", () => {
    const out = eschaton.formatEschatonDiagnosticOutput(
      {
        status: "compile_error",
        compile_output: "main.cpp:3:12: error: expected ';' before '}' token",
        exit_code: 1,
        request_id: "req-apex-1",
        diagnostics: {
          suite: "Apex",
          apex: { passed_tests: 0, total_tests: 0, peak_memory_kb: 0, total_wall_time_ms: 0 },
        },
      },
      "Apex"
    );
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /expected ';' before '\}' token/);
    assert.match(out.content[0].text, /exit_code=1/);
    assert.match(out.content[0].text, /request_id=req-apex-1/);
  });

  it("surfaces compile/runtime errors across Complexity, DBMS, FileIO, SpecialJudge, and fallback without fake 'completed'", () => {
    for (const [suite, diagBody] of [
      ["Complexity", { complexity: { probes: [] } }],
      ["DBMS", { dbms: { engine: "sqlite", seed_tables: [], query_cases: [] } }],
      ["FileIO", { file_io: { cases: [] } }],
      ["SpecialJudge", { special_judge: { checker_language_id: 202, cases: [] } }],
    ]) {
      const out = eschaton.formatEschatonDiagnosticOutput(
        {
          stderr: `fatal ${suite} error: syntax failure`,
          exit_code: 2,
          error_code: "EXEC_FAILED",
          diagnostics: { suite, ...diagBody },
        },
        suite
      );
      assert.equal(out.isError, true, `${suite} must set isError: true on stderr/exit_code`);
      assert.match(out.content[0].text, new RegExp(`fatal ${suite} error: syntax failure`));
      assert.match(out.content[0].text, /EXEC_FAILED/);
    }

    // Fallback with no diagnostics and no status must never invent "completed"
    const fallback = eschaton.formatEschatonDiagnosticOutput({ error: "gateway 502 bad gateway" }, "Void");
    assert.equal(fallback.isError, true);
    assert.match(fallback.content[0].text, /gateway 502 bad gateway/);
    assert.doesNotMatch(fallback.content[0].text, /status=completed/);
  });

  it("surfaces errors in formatEschatonWorkersOutput and formatEschatonMeshNodesOutput", () => {
    const w = eschaton.formatEschatonWorkersOutput({ error: "unauthorized admin", error_code: "UNAUTHORIZED", request_id: "req-w1" });
    assert.equal(w.isError, true);
    assert.match(w.content[0].text, /unauthorized admin/);
    assert.match(w.content[0].text, /req-w1/);

    const m = eschaton.formatEschatonMeshNodesOutput({ error: "mesh unreachable", request_id: "req-m1" });
    assert.equal(m.isError, true);
    assert.match(m.content[0].text, /mesh unreachable/);
  });

  it("rejects path traversal in FileIO diagnostics filenames", () => {
    const badIn = eschaton.buildEschatonDiagnosticsRequest({
      suite: "FileIO",
      source_code: "print('hi')",
      input_filename: "../etc/passwd",
    });
    assert.ok(badIn.error);

    const badOut = eschaton.buildEschatonDiagnosticsRequest({
      suite: "FileIO",
      source_code: "print('hi')",
      output_filename: "/tmp/evil.txt",
    });
    assert.ok(badOut.error);
  });

  it("surfaces errors in Thanaton formatters and never fabricates 'ok' on missing status_code", () => {
    const xrayErr = thanaton.formatLabXrayOutput({ error: "branch not found", error_code: "NOT_FOUND", request_id: "req-x1" });
    assert.equal(xrayErr.isError, true);
    assert.match(xrayErr.content[0].text, /branch not found/);

    const cmpErr = thanaton.formatLabCompareProbeOutput({
      lab_id: "lab-1",
      branch: "b1",
      mode: "http",
      main: { reachable: false, error: "connection refused" },
      target: { reachable: false, error: "connection refused" },
      diff: { identical: false },
    });
    assert.equal(cmpErr.isError, true);

    const cmpNoStatus = thanaton.formatLabCompareProbeOutput({
      lab_id: "lab-1",
      branch: "b1",
      mode: "http",
      main: { reachable: true },
      target: { reachable: true },
      diff: { identical: true },
    });
    assert.doesNotMatch(cmpNoStatus.content[0].text, /HTTP ok/);

    const ckptErr = thanaton.formatLabCheckpointsOutput({ error: "db offline", request_id: "req-c1" });
    assert.equal(ckptErr.isError, true);
    assert.match(ckptErr.content[0].text, /db offline/);
  });

  it("surfaces errors in Mnemon formatters including WAL flush error details", () => {
    const wpErr = mnemon.formatDbWarmPoolOutput({ error: "pool disabled", error_code: "FEATURE_DISABLED" });
    assert.equal(wpErr.isError, true);
    assert.match(wpErr.content[0].text, /pool disabled/);

    const rdErr = mnemon.formatDbRowDiffOutput({ error: "sqlgate rejected", request_id: "req-rd1" });
    assert.equal(rdErr.isError, true);
    assert.match(rdErr.content[0].text, /sqlgate rejected/);

    const wfErr = mnemon.formatDbWalFlushOutput({
      status: "failed",
      checkpointed: 0,
      failed: 1,
      errors: ["pg_checkpoint timeout on tenant-1"],
    });
    assert.equal(wfErr.isError, true);
    assert.match(wfErr.content[0].text, /pg_checkpoint timeout on tenant-1/);

    const afErr = mnemon.formatAutofreezePolicyOutput({ error: "forbidden", request_id: "req-af1" });
    assert.equal(afErr.isError, true);
    assert.match(afErr.content[0].text, /forbidden/);
  });

  it("validates env keys and values in course-labs buildCreateLabBranchRequest", () => {
    const badKey = courseLabs.buildCreateLabBranchRequest({
      lab_id: "lab-1",
      env: { ["__proto__"]: "1" },
    });
    assert.ok(badKey.error || Object.keys(badKey.request?.body?.env || {}).length === 0);

    const badVal = courseLabs.buildCreateLabBranchRequest({
      lab_id: "lab-1",
      env: { API_PORT: 3000 },
    });
    assert.ok(badVal.error, "non-string env value must be rejected");
  });

  it("scrubs secrets without prematurely truncating compiler error messages", () => {
    const compilerMsg =
      "main.cpp:42:5: error: no matching function for call to 'solve(int, std::vector<int>&)'\n" +
      "token=mrd_live_supersecretkey1234567890\n" +
      "note: candidate template ignored: deduced conflicting types";
    const scrubbed = scrubber.scrubSecretsInString(compilerMsg);
    assert.match(scrubbed, /\[REDACTED_API_KEY\]/);
    assert.doesNotMatch(scrubbed, /supersecretkey1234567890/);
    assert.match(scrubbed, /no matching function for call to 'solve/);
    assert.match(scrubbed, /deduced conflicting types/);
  });
});

describe("Lean --profile=deploy, Deprecations & zod@4 Packaging", () => {
  it("supports --profile=deploy and NEPHIS_MCP_PROFILE=deploy with <= 25 enabled tools", () => {
    const enabledNames = getEnabledToolNames();
    const enabledSet = new Set(enabledNames);

    const cliFilter = filter.parseToolSuiteFilter(["--profile=deploy"], undefined, undefined);
    assert.equal(cliFilter.error, undefined);
    assert.equal(cliFilter.profile, "deploy");
    assert.equal(cliFilter.isAll, false);

    const envFilter = filter.parseToolSuiteFilter([], undefined, "deploy");
    assert.equal(envFilter.error, undefined);
    assert.equal(envFilter.profile, "deploy");

    const visible = enabledNames.filter((t) => filter.isToolInActiveFilter(t, cliFilter));
    assert.ok(visible.length > 0 && visible.length <= 25, `deploy profile must have <= 25 tools, got ${visible.length}`);
    for (const reqTool of [
      "thanaton_deploy_code",
      "thanaton_manage_env",
      "thanaton_get_logs",
      "thanaton_wake_sandbox",
      "nephis_health",
      "nephis_doctor",
    ]) {
      assert.ok(visible.includes(reqTool), `deploy profile missing ${reqTool}`);
    }
    for (const t of filter.PROFILE_DEPLOY_TOOLS) {
      assert.ok(enabledSet.has(t), `PROFILE_DEPLOY_TOOLS contains non-enabled tool: ${t}`);
    }
  });

  it("marks mnemon_time_travel and mnemon_wal_rewind deprecated with zero PITR claims and notes Void entrypoint", () => {
    const ttIdx = indexSrc.indexOf('name: "mnemon_time_travel"');
    const ttSlice = indexSrc.slice(ttIdx, ttIdx + 400);
    assert.match(ttSlice, /\[DEPRECATED\]/);
    assert.match(ttSlice, /mnemon_create_snapshot/);
    assert.doesNotMatch(ttSlice, /Point-in-Time Recovery|PITR/i);

    const walIdx = indexSrc.indexOf('name: "mnemon_wal_rewind"');
    const walSlice = indexSrc.slice(walIdx, walIdx + 400);
    assert.match(walSlice, /\[DEPRECATED\]/);
    assert.match(walSlice, /mnemon_create_snapshot/);
    assert.doesNotMatch(walSlice, /Point-in-Time Recovery|PITR/i);

    const suiteIdx = indexSrc.indexOf('name: "eschaton_execute_suite"');
    const suiteSlice = indexSrc.slice(suiteIdx, suiteIdx + 600);
    assert.match(suiteSlice, /def solve\(\*args\)/);
    assert.match(suiteSlice, /class Solution/);
  });

  it("targets zod >= 4.6.6 and @modelcontextprotocol/sdk >= 1.25.2 in package.json", () => {
    assert.match(pkgJson.dependencies.zod, /^\^4\.6\.[6-9]|^\^4\.[7-9]|^\^4\.\d{2,}/);
    assert.match(pkgJson.dependencies["@modelcontextprotocol/sdk"], /^\^1\.(2[5-9]|[3-9]\d)\./);
  });
});
