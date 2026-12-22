import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(MCP_ROOT, "..");
const require = createRequire(import.meta.url);

const indexTs = [
  "src/http.ts",
  "src/tools/index.ts",
  "src/tools/nephis.ts",
  "src/tools/thanaton.ts",
  "src/tools/mnemon.ts",
  "src/tools/eschaton.ts",
  "src/index.ts",
].map((rel) => fs.readFileSync(path.join(MCP_ROOT, rel), "utf8")).join("\n");
const pkgJson = JSON.parse(fs.readFileSync(path.join(MCP_ROOT, "package.json"), "utf8"));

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-w2a-sync-"));
  fs.mkdirSync(path.join(tmpDir, "tools"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

  const files = [
    ["src/security-guards.ts", "security-guards.js"],
    ["src/course-labs.ts", "course-labs.js"],
    ["src/tools/workflows.ts", "tools/workflows.js"],
    ["src/tools/tool-filter.ts", "tools/tool-filter.js"],
  ];

  for (const [srcRel, dstRel] of files) {
    const raw = fs.readFileSync(path.join(MCP_ROOT, srcRel), "utf8");
    fs.writeFileSync(path.join(tmpDir, dstRel), transpileTs(raw, srcRel), "utf8");
  }

  try {
    const guards = await import(pathToFileURL(path.join(tmpDir, "security-guards.js")).href);
    const courseLabs = await import(pathToFileURL(path.join(tmpDir, "course-labs.js")).href);
    const workflows = await import(pathToFileURL(path.join(tmpDir, "tools/workflows.js")).href);
    const filter = await import(pathToFileURL(path.join(tmpDir, "tools/tool-filter.js")).href);
    return { guards, courseLabs, workflows, filter };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("Wave 2-A (w2a-mcp-server) Final Wave 1 Contract Sync", () => {
  it("enforces execution_mode: 'sandbox' only and rejects 'vm'/'microvm' client-side", async () => {
    const { guards, courseLabs, workflows } = await loadModules();

    assert.equal(guards.validateExecutionModeStrict(undefined).value, "sandbox");
    assert.equal(guards.validateExecutionModeStrict("sandbox").value, "sandbox");
    assert.ok(guards.validateExecutionModeStrict("vm").error, "vm must be rejected");
    assert.ok(guards.validateExecutionModeStrict("microvm").error, "microvm must be rejected");

    const branchVm = courseLabs.buildCreateLabBranchRequest({
      lab_id: "lab-1",
      branch_name: "student-1",
      execution_mode: "vm",
    });
    assert.ok(branchVm.error && branchVm.error.includes("sandbox"));

    const qsVm = workflows.validateQuickstartLabArgs({
      name: "lab-1",
      pack: "express-postgres-crud",
      execution_mode: "vm",
    });
    assert.ok(qsVm.error && qsVm.error.includes("sandbox"));
  });

  it("exposes Wave 1 lab spec fields and distinct init_command vs start_command in quickstart, create_lab_branch, and grade_lab_branch", async () => {
    const { courseLabs, workflows } = await loadModules();

    // 1. sql-logical-practical uses canonical python3 -m unittest grade.run_sql_grader
    const calls = [];
    const mockGateway = async (endpoint, opts) => {
      calls.push({ endpoint, method: opts?.method, body: opts?.body ? JSON.parse(opts.body) : undefined });
      if (endpoint === "/v1/labs") return { id: "lab_123" };
      return { ok: true, name: "student-1", branch: "student-1", branch_name: "student-1" };
    };

    const qsRes = await workflows.executeQuickstartLab(
      {
        name: "sql-lab",
        pack: "sql-logical-practical",
        branch: "student-42",
        init_command: "pip install -r requirements.txt",
        start_command: "python3 app.py",
        http_path: "/health",
        http_assertions: [{ name: "health", path: "/health", expect_status: 200 }],
        sql_assertions: [{ name: "row-count", engine: "postgres", query: "SELECT COUNT(*) FROM items", expected_equals: 3 }],
        student_writable_paths: ["src/solution.sql"],
        seed_sql: "CREATE TABLE items(id INT);",
        seed_sql_mysql: "CREATE TABLE items(id INT);",
        starter_archive_storage_key: "labs/sql-lab/starter.tar.gz",
        expires_at: "2026-12-22T00:00:00Z",
        isolation_mode: "logical",
      },
      mockGateway
    );

    assert.equal(qsRes.error, undefined);
    const labBody = calls[0].body;
    assert.equal(labBody.execution_mode, "sandbox");
    assert.equal(labBody.init_command, "pip install -r requirements.txt");
    assert.equal(labBody.start_command, "python3 app.py");
    assert.equal(labBody.services[0].init_command, "pip install -r requirements.txt");
    assert.equal(labBody.services[0].start_command, "python3 app.py");
    assert.equal(labBody.grade_command, "python3 -m unittest grade.run_sql_grader");
    assert.equal(labBody.http_path, "/health");
    assert.equal(labBody.seed_sql, "CREATE TABLE items(id INT);");
    assert.equal(labBody.seed_mysql_sql, "CREATE TABLE items(id INT);");
    assert.equal(labBody.starter_archive_storage_key, "labs/sql-lab/starter.tar.gz");
    assert.deepEqual(labBody.student_writable_paths, ["src/solution.sql"]);
    assert.equal(labBody.metadata.expires_at, "2026-12-22T00:00:00Z");

    const branchBody = calls[1].body;
    assert.equal(branchBody.name, "student-42");
    assert.equal(branchBody.branch_name, "student-42");
    assert.equal(branchBody.isolation_mode, "logical");
    assert.equal(branchBody.expires_at, "2026-12-22T00:00:00Z");

    // 2. grade_lab_branch forwards Wave 1 HTTP & SQL assertions + command + timeout_sec
    const gradeReq = courseLabs.buildGradeLabBranchRequest({
      lab_id: "lab_123",
      branch_name: "student-42",
      grade_command: "python3 -m unittest grade.run_sql_grader",
      http_path: "/api/health",
      expect_status: 200,
      http_assertions: [{ name: "ok", method: "GET", path: "/api/health", expect_status: 200, contains: "ok" }],
      sql_assertions: [{ name: "check", engine: "mysql", query: "SELECT 1", expected_equals: 1 }],
      timeout_sec: 45,
    });
    assert.equal(gradeReq.error, undefined);
    assert.equal(gradeReq.request.body.command, "python3 -m unittest grade.run_sql_grader");
    assert.equal(gradeReq.request.body.http_path, "/api/health");
    assert.equal(gradeReq.request.body.expect_status, 200);
    assert.equal(gradeReq.request.body.timeout_sec, 45);
    assert.equal(gradeReq.request.body.sql_assertions[0].expected_equals, 1);
  });

  it("surfaces error_code and hint verbatim on 400 Eschaton validation failures and handles 501/503/504/507", async () => {
    const { guards } = await loadModules();

    // Bounded Retry-After parser
    assert.equal(guards.parseRetryAfterMs("2", 5000), 2000);
    assert.equal(guards.parseRetryAfterMs("30", 5000), 5000);
    assert.equal(guards.parseRetryAfterMs("0", 5000), 200);

    // McpApiError & parseApiResponse capture and emit hint verbatim
    assert.match(indexTs, /hint\?:\s*string;/);
    assert.match(indexTs, /parsedErr\.hint/);
    assert.match(indexTs, /\.\.\.\(err\.hint \? \{ hint: err\.hint \} : \{\}\)/);

    // Structured 400 Eschaton codes + 501/503/504/507 remediation
    for (const token of [
      "VOID_ENTRYPOINT_REQUIRED",
      "CHECKER_CODE_REQUIRED",
      "UNSUPPORTED_CHECKER_LANGUAGE",
      "TEST_CASES_REQUIRED",
      "INVALID_DBMS_BACKEND",
      "FEATURE_DISABLED",
      "INSUFFICIENT_STORAGE",
      "gateway_timeout",
      "database is recovering",
    ]) {
      assert.ok(indexTs.includes(token), `index.ts missing handling for ${token}`);
    }
  });

  it("routes Mnemon unified SQL (/v1/projects/{id}/sql), defaults PG to 256 MB with expires_at/ttl_seconds, and deprecates legacy PITR/WAL-rewind tools", () => {
    const createTenantStart = indexTs.indexOf('case "mnemon_create_tenant":');
    const createTenantEnd = indexTs.indexOf('case "mnemon_delete_tenant":', createTenantStart);
    const createTenantBlock = indexTs.slice(createTenantStart, createTenantEnd);
    assert.match(createTenantBlock, /Number\(a\.memory_mb \|\| 256\)/);
    assert.match(createTenantBlock, /validateRfc3339Timestamp/);
    assert.match(createTenantBlock, /metadata:\s*\{\s*expires_at:\s*resolvedExpiresAt\s*\}/);

    const sqlStart = indexTs.indexOf('case "mnemon_execute_sql":');
    const sqlEnd = indexTs.indexOf('case "mnemon_get_schema":', sqlStart);
    const sqlBlock = indexTs.slice(sqlStart, sqlEnd);
    assert.match(sqlBlock, /\/v1\/projects\/\$\{encodeURIComponent\(projectId\)\}\/sql/);
    assert.match(sqlBlock, /branch_id:\s*branchName/);

    // Legacy tools deprecated and NOT in ENABLED_TOOLS
    const enabledStart = indexTs.indexOf("const ENABLED_TOOLS = new Set");
    const enabledEnd = indexTs.indexOf("]);", enabledStart);
    const enabledBlock = indexTs.slice(enabledStart, enabledEnd);
    assert.doesNotMatch(enabledBlock, /"mnemon_time_travel"/);
    assert.doesNotMatch(enabledBlock, /"mnemon_wal_rewind"/);
    assert.match(enabledBlock, /"eschaton_fast_batch"/);

    assert.match(indexTs, /Tool 'mnemon_time_travel' is deprecated/);
    assert.match(indexTs, /Tool 'mnemon_wal_rewind' is deprecated/);
  });

  it("supports zod@4 in package.json and keeps lean profiles (labs, coding-agent, deploy, full)", async () => {
    const { filter } = await loadModules();

    assert.match(pkgJson.dependencies.zod, /\^4\.0\.0/);
    assert.deepEqual([...filter.ALLOWED_MCP_PROFILES], ["labs", "coding-agent", "deploy", "full"]);

    assert.ok(filter.PROFILE_LABS_TOOLS.size <= 25);
    assert.ok(filter.PROFILE_CODING_AGENT_TOOLS.size <= 25);
    assert.ok(filter.PROFILE_DEPLOY_TOOLS.size <= 25);

    const parsedDeploy = filter.parseToolSuiteFilter(["--profile=deploy"], undefined, undefined);
    assert.equal(parsedDeploy.profile, "deploy");
    assert.equal(parsedDeploy.error, undefined);
    assert.equal(filter.isToolInActiveFilter("thanaton_deploy_code", parsedDeploy), true);
    assert.equal(filter.isToolInActiveFilter("mnemon_wal_flush", parsedDeploy), true);

    // Cross-check every tool in PROFILE_DEPLOY_TOOLS is in ENABLED_TOOLS
    const enabledStart = indexTs.indexOf("const ENABLED_TOOLS = new Set");
    const enabledEnd = indexTs.indexOf("]);", enabledStart);
    const enabledBlock = indexTs.slice(enabledStart, enabledEnd);
    for (const tool of filter.PROFILE_DEPLOY_TOOLS) {
      assert.ok(enabledBlock.includes(`"${tool}"`), `PROFILE_DEPLOY_TOOLS tool ${tool} must be in ENABLED_TOOLS`);
    }
  });

  it("matches exact Wave 1 Go JSON tags in thanaton-control-plane/pkg/api/tier3_branches_labs.go", () => {
    const goLabsPath = path.join(REPO_ROOT, "thanaton-control-plane", "pkg", "api", "tier3_branches_labs.go");
    const goLabs = fs.readFileSync(goLabsPath, "utf8");
    for (const tag of [
      "http_path",
      "http_assertions",
      "sql_assertions",
      "student_writable_paths",
      "grade_command",
      "seed_sql",
      "seed_mysql_sql",
      "starter_archive_storage_key",
      "branch_name",
    ]) {
      assert.ok(goLabs.includes(`json:"${tag}`), `Go ground truth missing json tag ${tag}`);
      assert.ok(indexTs.includes(`${tag}:`), `index.ts schema missing field ${tag}`);
    }
  });
});
