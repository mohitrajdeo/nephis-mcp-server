import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mcpRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(mcpRoot, "..");

const indexTs = [
  "src/http.ts",
  "src/tools/index.ts",
  "src/tools/nephis.ts",
  "src/tools/thanaton.ts",
  "src/tools/mnemon.ts",
  "src/tools/eschaton.ts",
  "src/index.ts",
].map((rel) => fs.readFileSync(path.join(mcpRoot, rel), "utf8")).join("\n");
const pkgJson = JSON.parse(fs.readFileSync(path.join(mcpRoot, "package.json"), "utf8"));

describe("MCP Server Offline Contract Verification", () => {
  it("keeps MCP_SERVER_VERSION aligned with package.json", () => {
    const m = indexTs.match(/const\s+MCP_SERVER_VERSION\s*=\s*"([^"]+)"/);
    assert.ok(m, "MCP_SERVER_VERSION constant must be defined");
    assert.equal(m[1], pkgJson.version);
  });

  it("sends parent_tenant and isolation_mode for sqlite/redis/mongodb/qdrant in mnemon_create_branch", () => {
    const start = indexTs.indexOf('case "mnemon_create_branch":');
    assert.ok(start !== -1, "mnemon_create_branch handler missing");
    const end = indexTs.indexOf('case "mnemon_redis_command":', start);
    assert.ok(end > start, "handler boundary missing");
    const block = indexTs.slice(start, end);

    assert.match(block, /engine === "sqlite" \|\| engine === "redis" \|\| engine === "mongodb" \|\| engine === "qdrant"/);
    assert.match(block, /const parent_tenant\s*=/);
    assert.match(block, /parent_tenant,/);
    assert.match(block, /isolation_mode,/);
    assert.match(block, /callMnemonApi\(`\/v1\/\$\{engine\}\/tenants\/branch`/);
    assert.match(block, /callMnemonApi\("\/v1\/tenants\/branch"/);
    assert.match(block, /normalizeIsolationMode\(a\.isolation_mode\)/);
    assert.match(block, /if\s*\(apiErr instanceof McpApiError\)\s*\{\s*throw apiErr;\s*\}/);
  });

  it("defines isolation_mode enum ['logical', 'process'] with default 'logical' on mnemon_create_branch and mnemon_clone_vector", () => {
    const createSchemaStart = indexTs.indexOf('name: "mnemon_create_branch"');
    const createSchemaEnd = indexTs.indexOf('name: "mnemon_promote_branch"', createSchemaStart);
    const createSchema = indexTs.slice(createSchemaStart, createSchemaEnd);
    assert.match(createSchema, /isolation_mode:\s*\{[^}]*enum:\s*\["logical",\s*"process"\][^}]*default:\s*"logical"/);
    assert.doesNotMatch(createSchema, /Fork an copy-on-write/);

    const vecSchemaStart = indexTs.indexOf('name: "mnemon_clone_vector"');
    const vecSchemaEnd = indexTs.indexOf('name: "mnemon_autofreeze_policy"', vecSchemaStart);
    const vecSchema = indexTs.slice(vecSchemaStart, vecSchemaEnd);
    assert.match(vecSchema, /isolation_mode:\s*\{[^}]*enum:\s*\["logical",\s*"process"\][^}]*default:\s*"logical"/);

    const vecHandlerStart = indexTs.indexOf('case "mnemon_clone_vector":');
    const vecHandlerEnd = indexTs.indexOf('case "mnemon_autofreeze_policy":', vecHandlerStart);
    const vecHandler = indexTs.slice(vecHandlerStart, vecHandlerEnd);
    assert.match(vecHandler, /parent_tenant:\s*project_id/);
    assert.match(vecHandler, /isolation_mode:\s*isoCheck\.value/);
  });

  it("enforces execution_mode 'sandbox' only and drops legacy 'vm'/'microvm' defaults", () => {
    const projSchemaStart = indexTs.indexOf('name: "thanaton_create_project"');
    const projSchemaEnd = indexTs.indexOf('name: "thanaton_stop_project"', projSchemaStart);
    const projSchema = indexTs.slice(projSchemaStart, projSchemaEnd);
    assert.match(projSchema, /execution_mode:\s*\{[^}]*enum:\s*\["sandbox"\]/);
    assert.doesNotMatch(projSchema, /enum:\s*\["sandbox",\s*"vm"\]/);

    const deploySchemaStart = indexTs.indexOf('name: "thanaton_deploy_code"');
    const deploySchemaEnd = indexTs.indexOf('name: "thanaton_get_logs"', deploySchemaStart);
    const deploySchema = indexTs.slice(deploySchemaStart, deploySchemaEnd);
    assert.match(deploySchema, /execution_mode:\s*\{[^}]*enum:\s*\["sandbox"\]/);
    assert.doesNotMatch(deploySchema, /enum:\s*\["sandbox",\s*"vm"\]/);

    const spawnHandlerStart = indexTs.indexOf('case "thanaton_spawn_sandbox":');
    const spawnHandlerEnd = indexTs.indexOf('case "thanaton_list_sandboxes":', spawnHandlerStart);
    const spawnHandler = indexTs.slice(spawnHandlerStart, spawnHandlerEnd);
    assert.match(spawnHandler, /const runtime = \(args\?\.runtime as string\) \|\| "sandbox";/);
    assert.match(spawnHandler, /execution_mode:\s*execCheck\.value/);

    const routedStart = indexTs.indexOf('case "eschaton_execute_routed":');
    const routedEnd = indexTs.indexOf('case "eschaton_complexity_profile":', routedStart);
    const routedHandler = indexTs.slice(routedStart, routedEnd);
    assert.match(routedHandler, /runtime:\s*"sandbox",\s*execution_mode:\s*"sandbox"/);
    assert.doesNotMatch(routedHandler, /body:\s*JSON\.stringify\(\{\s*runtime:\s*"microvm"/);
  });

  it("propagates McpApiError without retrying in callGatewayApi, callThanatonApi, and callMnemonApi", () => {
    for (const fnName of ["callGatewayApi", "callThanatonApi", "callMnemonApi"]) {
      const idx = indexTs.indexOf(`async function ${fnName}(`);
      assert.ok(idx !== -1, `${fnName} not found`);
      const slice = indexTs.slice(idx, idx + 2800);
      assert.match(slice, /if\s*\(err instanceof McpApiError\)\s*\{\s*throw err;\s*\}/, `${fnName} must rethrow McpApiError immediately`);
    }
  });

  it("provides actionable remediation hints for 400/401/402/403/404/409/429/502/503/5xx", () => {
    const start = indexTs.indexOf("function remediationForStatus(");
    const end = indexTs.indexOf("class McpApiError", start);
    const block = indexTs.slice(start, end);
    for (const code of ["400", "401", "402", "403", "404", "409", "429", "502", "503"]) {
      assert.ok(block.includes(`status === ${code}`), `remediationForStatus missing handler for HTTP ${code}`);
    }
    assert.match(block, /fork_read/);
    assert.match(block, /fork_grade/);
    assert.match(block, /isolation_mode/);
  });

  it("includes agent-first --help text documenting mode contracts and error codes", () => {
    const helpStart = indexTs.indexOf('process.argv.includes("--help")');
    assert.ok(helpStart !== -1, "--help flag handler missing");
    const helpBlock = indexTs.slice(helpStart, helpStart + 2500);
    assert.match(helpBlock, /isolation_mode/);
    assert.match(helpBlock, /execution_mode/);
    assert.match(helpBlock, /fork_read/);
    assert.match(helpBlock, /fork_grade/);
    assert.match(helpBlock, /NEPHIS_API_KEY/);
  });

  it("matches Go engineclient branch payload fields (parent_tenant, new_branch, isolation_mode)", () => {
    const goClientPath = path.join(repoRoot, "mnemon-control-plane", "pkg", "engineclient", "client.go");
    const goClient = fs.readFileSync(goClientPath, "utf8");
    assert.match(goClient, /"parent_tenant":\s*parentTarget/);
    assert.match(goClient, /"new_branch":\s*newBranch/);
    assert.match(goClient, /payload\["isolation_mode"\]\s*=\s*isoMode/);
  });

  it("aligns Go defaultExecutionMode to 'sandbox' and database mnemon_branches with isolation_mode", () => {
    const projHandlers = fs.readFileSync(
      path.join(repoRoot, "thanaton-control-plane", "pkg", "api", "project_handlers.go"),
      "utf8"
    );
    const fnStart = projHandlers.indexOf("func defaultExecutionMode(");
    const fnSlice = projHandlers.slice(fnStart, fnStart + 400);
    assert.doesNotMatch(fnSlice, /return "vm"/);
    assert.match(fnSlice, /return "sandbox"/);

    const mnemonSql = fs.readFileSync(
      path.join(repoRoot, "database", "vm_mnemon_storage", "tables.sql"),
      "utf8"
    );
    assert.match(mnemonSql, /isolation_mode VARCHAR\(32\) NOT NULL DEFAULT 'logical'/);
    assert.match(mnemonSql, /'CREATING', 'ACTIVE', 'FROZEN', 'FAILED', 'DELETED'/);
  });
});
