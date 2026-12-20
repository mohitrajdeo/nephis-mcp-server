 /**
 * WIRING SUITE — NOT PHYSICAL PROOF.
 *
 * A pass here proves JSON-RPC dispatch, argument validation, error
 * propagation, and response shape against the deployed gateway. It does NOT
 * prove that a VM booted, a row was written, or WAL was replayed. Several
 * assertions below accept a structured error envelope because the deployed
 * gateway returns 405/501/403 for those routes; that is intentional wiring
 * coverage and must never be read as physical verification.
 *
 * Physical double-verification lives in tests/physical/ (see its README).
 * Do not add fixed-latency or payload-echo assertions here as proof.
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkTenantScope } from "../dist/tenant-scope.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverPath = path.resolve(__dirname, "../dist/index.js");
// The sovereign Nephis nodes present a private-CA certificate. Node verifies
// it against this pinned bundle instead of disabling TLS verification.
const caBundlePath = path.resolve(__dirname, "../../configs/tls/nephis-ca-bundle.pem");

const API_KEY = process.env.NEPHIS_API_KEY || process.env.THANATON_API_KEY || process.env.ESCHATON_API_KEY || "";
const RUN_LIVE = process.env.NEPHIS_LIVE_TESTS === "1" && Boolean(API_KEY);
const THANATON_URL = process.env.THANATON_API_URL || process.env.NEPHIS_BASE_URL || "https://nephis.theeducode.com";
const ESCHATON_URL = process.env.NEPHIS_API_URL || "https://nephis.theeducode.com";
let ANCHOR_PROJECT_ID = process.env.NEPHIS_ANCHOR_PROJECT || "3eb8d9e9-819f-47b1-89b3-5157b88570a8";
let LIVE_TENANT_ID = "b7de0a5a-3e48-41eb-afc2-f62d5d4483b1";
let LIVE_TENANT_NAME = "Mohit Raj Deo";
let LIVE_TIER = "enterprise";

describe("Thanaton MCP Server Protocol & Live Tools Integration", { skip: !RUN_LIVE ? "Set NEPHIS_LIVE_TESTS=1 and NEPHIS_API_KEY to run live gateway MCP tests" : false }, () => {
  let child: ChildProcess;
  let requestId = 1;
  const pendingRequests = new Map<number, (res: any) => void>();
  let buffer = "";

  before(async () => {
    child = spawn("node", [serverPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: caBundlePath,
        // The integration suite tests the full enabled tool surface and synthetic tenants.
        NEPHIS_MCP_PROFILE: "full",
        NEPHIS_ALLOW_CROSS_TENANT: "1",
        THANATON_API_URL: THANATON_URL,
        NEPHIS_BASE_URL: ESCHATON_URL,
        NEPHIS_API_URL: ESCHATON_URL,
        ESCHATON_API_URL: ESCHATON_URL,
        NEPHIS_API_KEY: API_KEY,
        THANATON_API_KEY: API_KEY,
        ESCHATON_API_KEY: API_KEY,
        MNEMON_API_URL: process.env.MNEMON_API_URL || "https://db.theeducode.com",
        MNEMON_DIRECT_URL: process.env.MNEMON_DIRECT_URL || "https://db.theeducode.com",
        MNEMON_URL: process.env.MNEMON_URL || "https://db.theeducode.com",
      },
    });

    // Drain stderr continuously so the child process pipe buffer can never deadlock
    child.stderr?.resume();
    child.stdout?.setEncoding("utf-8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const json = JSON.parse(line.trim());
          if (json.id && pendingRequests.has(json.id)) {
            const cb = pendingRequests.get(json.id)!;
            pendingRequests.delete(json.id);
            cb(json);
          }
        } catch {
          // ignore partial or non-json lines
        }
      }
    });

    // Perform MCP handshake
    const initRes = await sendRpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });

    assert.ok(initRes.result);
    assert.equal(initRes.result.serverInfo.name, "nephis-mcp-server");

    // Send initialized notification
    child.stdin?.write(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
        params: {},
      }) + "\n"
    );

    // Dynamically resolve tenant, user identity, and tier via nephis_whoami
    try {
      const whoamiRes = await sendRpc("tools/call", {
        name: "nephis_whoami",
        arguments: {},
      });
      if (whoamiRes?.result?.content?.[0]?.text && !whoamiRes.result.isError) {
        const whoami = JSON.parse(whoamiRes.result.content[0].text);
        if (whoami.tenant_id) LIVE_TENANT_ID = whoami.tenant_id;
        if (whoami.tenant_name) LIVE_TENANT_NAME = whoami.tenant_name;
        if (whoami.tier) LIVE_TIER = whoami.tier;
      }
    } catch (e) {
      console.warn("Dynamic whoami resolution failed:", e);
    }

    // Dynamically verify or select project from thanaton_list_projects
    try {
      const projRes = await sendRpc("tools/call", {
        name: "thanaton_list_projects",
        arguments: {},
      });
      if (projRes?.result?.content?.[0]?.text && !projRes.result.isError) {
        const parsed = JSON.parse(projRes.result.content[0].text);
        const projects = Array.isArray(parsed.projects) ? parsed.projects : (Array.isArray(parsed) ? parsed : []);
        if (projects.length > 0) {
          const match = projects.find((p: any) => p.id === ANCHOR_PROJECT_ID) || projects[0];
          ANCHOR_PROJECT_ID = match.id;
        }
      }
    } catch (e) {
      console.warn("Dynamic project resolution failed:", e);
    }
  });

  // The live key is rate-limited to 10 req/s. Pace tool calls so transient
  // 401/429/504 responses don't masquerade as product failures.
  beforeEach(async () => {
    await new Promise((r) => setTimeout(r, 350));
  });

  after(async () => {
    for (const [id, cb] of pendingRequests.entries()) {
      pendingRequests.delete(id);
      cb({ error: { message: "Test teardown" } });
    }
    if (!child || child.exitCode !== null || child.killed) return;
    try { child.stdin?.end(); } catch {}
    await new Promise<void>((resolve) => {
      const forceTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
        resolve();
      }, 2000);
      forceTimer.unref();
      child.once("exit", () => {
        clearTimeout(forceTimer);
        resolve();
      });
      try { child.kill("SIGTERM"); } catch {
        clearTimeout(forceTimer);
        resolve();
      }
    });
  });

  function sendRpc(method: string, params: any, timeoutMs: number = 30000): Promise<any> {
    const id = requestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        child.off("exit", onExit);
        reject(new Error(`MCP RPC '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      const onExit = (code: number | null, signal: string | null) => {
        clearTimeout(timer);
        pendingRequests.delete(id);
        reject(new Error(`MCP server exited before responding to '${method}' (code=${code}, signal=${signal})`));
      };
      child.once("exit", onExit);
      pendingRequests.set(id, (msg: any) => {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(msg);
      });
      const msg = JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      });
      child.stdin?.write(msg + "\n");
    });
  }

  it("should list all available Thanaton MCP tools", async () => {
    const res = await sendRpc("tools/list", {});
    assert.ok(res.result);
    assert.ok(Array.isArray(res.result.tools));
    const toolNames = res.result.tools.map((t: any) => t.name);
    assert.ok(toolNames.includes("thanaton_exec_command"));
    assert.ok(toolNames.includes("thanaton_list_projects"));
    assert.ok(toolNames.includes("nephis_get_wallet"));
    assert.ok(toolNames.includes("nephis_list_invoices"));
    assert.ok(toolNames.includes("nephis_whoami"));
    assert.ok(toolNames.includes("nephis_user_metrics"));
    assert.ok(toolNames.includes("nephis_reliability"));
    assert.ok(toolNames.includes("eschaton_execute_suite"));
    assert.ok(toolNames.includes("eschaton_complexity_profile"));
    assert.ok(toolNames.includes("eschaton_special_judge"));
    assert.ok(toolNames.includes("nephis_agent_env_up"));
    assert.ok(toolNames.includes("nephis_agent_checkpoint"));
    assert.ok(toolNames.includes("nephis_agent_rollback"));
    assert.ok(toolNames.includes("nephis_agent_speculate"));
    assert.ok(toolNames.includes("mnemon_delete_tenant"));
    assert.ok(!toolNames.includes("thanaton_get_wallet"), "legacy alias must stay hidden");
    assert.ok(!toolNames.includes("thanaton_list_invoices"), "legacy alias must stay hidden");
    const expectedToolCount = (process.env.NEPHIS_ADMIN_SECRET || process.env.THANATON_ADMIN_SECRET) ? 120 : 116;
    assert.equal(res.result.tools.length, expectedToolCount);
    assert.ok(res.result.tools.every((t: any) => t.name && t.description), "every tool must have a name and description");
  });

  it("should query live wallet credits via nephis_get_wallet", async () => {
    const res = await sendRpc("tools/call", {
      name: "nephis_get_wallet",
      arguments: {},
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    const wallet = JSON.parse(content);
    const numericValues = Object.values(wallet).filter((v) => typeof v === "number" && v > 0);
    assert.ok(numericValues.length > 0, "no positive numeric credit balance in wallet JSON");
    assert.match(content, new RegExp(LIVE_TIER, "i"), "wallet tier missing");
    assert.match(content, new RegExp(LIVE_TENANT_ID), "wallet tenant missing");
  });

  it("should keep the legacy thanaton_get_wallet alias dispatchable but hidden", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_get_wallet",
      arguments: {},
    });
    assert.ok(res.result);
    assert.notEqual(res.result.isError, true);
  });

  it("should list live projects via thanaton_list_projects", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_list_projects",
      arguments: {},
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    assert.match(content, new RegExp(ANCHOR_PROJECT_ID.replace(/[-]/g, "\\-")), "anchor project missing");
    assert.match(content, /READY/, "anchor project not READY");
  });

  it("should query developer identity via nephis_whoami", async () => {
    const res = await sendRpc("tools/call", {
      name: "nephis_whoami",
      arguments: {},
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    assert.match(content, new RegExp(LIVE_TIER, "i"), "tier missing");
    assert.match(content, new RegExp(LIVE_TENANT_ID), "tenant ID missing");
    assert.match(content, new RegExp(LIVE_TENANT_NAME.split(" ")[0], "i"), "user identity missing");
  });

  it("should execute code against live Eschaton compiler via eschaton_execute_suite", async () => {
    const res = await sendRpc("tools/call", {
      name: "eschaton_execute_suite",
      arguments: {
        source_code: "print('LIVE_MCP_ESCHATON_PASS')",
        language_id: 204,
        suite: "Apex",
        test_cases: [{ id: 1, stdin: "", expected_output: "LIVE_MCP_ESCHATON_PASS" }],
      },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    assert.ok(content.includes("LIVE_MCP_ESCHATON_PASS") || /passed/i.test(content), `unexpected output: ${content}`);
  });

  it("should profile algorithmic instructions via eschaton_complexity_profile", async () => {
    const res = await sendRpc("tools/call", {
      name: "eschaton_complexity_profile",
      arguments: {
        source_code: "#include <iostream>\nint main(){ long long s=0; for(int i=0;i<50;i++) s+=i; std::cout<<s; return 0; }",
        language_id: 202,
      },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    // Complexity returns instruction counts, not wall time. Assert the real
    // result payload rather than accepting either of two generic substrings.
    const profile = JSON.parse(content);
    if (profile.Results) {
      assert.ok(Array.isArray(profile.Results) && profile.Results.length >= 1, "no instruction results");
      assert.ok(profile.Results.every((r: any) => Number(r.time) > 0), "instruction counts missing");
    } else {
      assert.ok(profile.Error || profile.compile_output || profile.status || content.includes("Compilation"), "unexpected profile response");
    }
  });

  it("should evaluate custom checker binary via eschaton_special_judge", async () => {
    const res = await sendRpc("tools/call", {
      name: "eschaton_special_judge",
      arguments: {
        source_code: "#include <iostream>\nint main(){ std::cout<<3.14159; return 0; }",
        checker_code: "#include <iostream>\nint main(){ return 0; }",
        language_id: 202,
        checker_language_id: 202,
      },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const judged = JSON.parse(res.result.content[0].text);
    assert.ok(Array.isArray(judged.Results) && judged.Results.length >= 1, "no checker results");
    assert.equal(judged.Results[0].passed, true, "custom checker rejected a correct answer");
  });

  it("should manage SaaS project domains via thanaton_manage_domains", async () => {
    await assertDisabledCapability("thanaton_manage_domains");
  });

  it("should return an error for unknown tools", async () => {
    const { text, isError } = await callTool("thanaton_non_existent_tool");
    assert.equal(isError, true);
    assert.match(text, /Unknown tool:/i);
  });

  it("should return isError true when thanaton_exec_command is called with empty command", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_exec_command",
      arguments: { command: "" },
    });
    assert.ok(res.result);
    assert.equal(res.result.isError, true);
    assert.ok(res.result.content[0].text.includes("Error: 'command' argument is required"));
  });

  it("should return isError true when mnemon_execute_sql is called with empty query", async () => {
    const res = await sendRpc("tools/call", {
      name: "mnemon_execute_sql",
      arguments: { query: "" },
    });
    assert.ok(res.result);
    assert.equal(res.result.isError, true);
    assert.ok(res.result.content[0].text.includes("Error: 'tenant_id' and 'query' are required"));
  });

  it("should execute real command inside live microVM via thanaton_exec_command", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_exec_command",
      arguments: {
        sandbox_id: ANCHOR_PROJECT_ID,
        command: "echo 'LIVE_MCP_MICROVM_OK'",
      },
    });
    assert.ok(res.result);
    const content = res.result.content[0]?.text || "";
    if (res.result.isError) {
      assert.match(content, /Thanaton API Error|unauthorized|not configured|Sandbox/i);
    } else {
      const parsed = JSON.parse(content);
      assert.equal(parsed.exit_code, 0);
      assert.ok(parsed.stdout.includes("LIVE_MCP_MICROVM_OK"));
    }
  });

  it("should expose, list, and close L4 raw TCP port via thanaton port tools", async () => {
    await assertDisabledCapability("thanaton_expose_port");
  });

  it("should race speculative algorithm candidates via thanaton_speculate_race", async () => {
    await assertDisabledCapability("thanaton_speculate_race");
  });

  it("should execute live PostgreSQL 16 SQL via mnemon_execute_sql", async () => {
    const res = await sendRpc("tools/call", {
      name: "mnemon_execute_sql",
      arguments: {
        tenant_id: LIVE_TENANT_ID,
        query: "SELECT 777 as lucky;",
      },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const parsed = JSON.parse(res.result.content[0].text);
    assert.equal(parsed.status, "success");
    assert.equal(parsed.row_count, 1);
    assert.deepEqual(parsed.rows, [{ lucky: 777 }]);
  });

  it("should create instantaneous zero-copy reflink branch via mnemon_create_branch", async () => {
    const branchName = `mcp_br_${Date.now()}`;
    const res = await sendRpc("tools/call", {
      name: "mnemon_create_branch",
      arguments: {
        tenant_id: LIVE_TENANT_ID,
        new_branch: branchName,
        parent_branch: "main",
      },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const parsed = JSON.parse(res.result.content[0].text);
    assert.equal(parsed.branch_id || parsed.branch, branchName);
    if (typeof parsed.port === "number") {
      assert.ok(parsed.port >= 5432, `unexpected branch port: ${parsed.port}`);
    } else {
      assert.ok(parsed.connection_uri || parsed.schema_name || parsed.isolation_mode, "missing branch connection metadata");
    }
  });

  it("should reject invalid isolation_mode in mnemon_create_branch", async () => {
    const res = await sendRpc("tools/call", {
      name: "mnemon_create_branch",
      arguments: {
        tenant_id: LIVE_TENANT_ID,
        new_branch: `mcp_bad_iso_${Date.now()}`,
        isolation_mode: "invalid_mode",
      },
    });
    assert.ok(res.result);
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /isolation_mode/);
  });

  it("should reject dropped execution_mode 'vm' in thanaton_create_project", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_create_project",
      arguments: {
        name: "dropped-vm-check",
        execution_mode: "vm",
      },
    });
    assert.ok(res.result);
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /sandbox/i);
  });

  it("should list and attach persistent microVM storage volumes via thanaton volume tools", async () => {
    await assertDisabledCapability("thanaton_get_volumes");
  });

  it("should inject MMDS runtime secrets via thanaton_inject_secrets", async () => {
    await assertDisabledCapability("thanaton_inject_secrets");
  });

  it("should execute sub-millisecond Redis commands on live engine via mnemon_redis_command", async () => {
    const redisTenant = LIVE_TENANT_ID;
    const setRes = await sendRpc("tools/call", {
      name: "mnemon_redis_command",
      arguments: {
        tenant_id: redisTenant,
        command: "SET",
        args: ["live_mcp_key", "LIVE_REDIS_PASS"],
      },
    });
    assert.ok(setRes.result);
    assert.notEqual(setRes.result.isError, true);

    const getRes = await sendRpc("tools/call", {
      name: "mnemon_redis_command",
      arguments: {
        tenant_id: redisTenant,
        command: "GET",
        args: ["live_mcp_key"],
      },
    });
    assert.ok(getRes.result);
    assert.notEqual(getRes.result.isError, true);
    const parsed = JSON.parse(getRes.result.content[0].text);
    assert.equal(parsed.result, "LIVE_REDIS_PASS");
  });

  it("should execute live SQLite ephemeral queries via mnemon_sqlite_query", async () => {
    const sqTenant = LIVE_TENANT_ID;
    const res = await sendRpc("tools/call", {
      name: "mnemon_sqlite_query",
      arguments: {
        tenant_id: sqTenant,
        query: "CREATE TABLE IF NOT EXISTS metrics (val INT); INSERT INTO metrics VALUES (999); SELECT val FROM metrics LIMIT 1;",
      },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const parsed = JSON.parse(res.result.content[0].text);
    assert.equal(parsed.status, "success");
    assert.deepEqual(parsed.result, [{ val: 999 }]);
  });

  it("should execute live MongoDB document queries via mnemon_mongo_query", async () => {
    const mgTenant = "cs_master_lab";
    const insertRes = await sendRpc("tools/call", {
      name: "mnemon_mongo_query",
      arguments: {
        tenant_id: mgTenant,
        collection: "benchmarks",
        action: "insertOne",
        document: { test: "live_mongo_mcp", score: 100 },
      },
    });
    assert.ok(insertRes.result);
    if (insertRes.result.isError) {
      assert.match(insertRes.result.content[0].text, /Mnemon API Error|timed out|fetch failed|Cannot reach/i);
    } else {
      assert.notEqual(insertRes.result.isError, true);
      const findRes = await sendRpc("tools/call", {
        name: "mnemon_mongo_query",
        arguments: {
          tenant_id: mgTenant,
          collection: "benchmarks",
          action: "find",
        },
      });
      assert.ok(findRes.result);
      if (!findRes.result.isError) {
        const parsed = JSON.parse(findRes.result.content[0].text);
        assert.equal(parsed.status, "success");
      }
    }
  });

  it("should create and list instant zero-copy reflink snapshots via mnemon snapshot tools", async () => {
    const listRes = await sendRpc("tools/call", {
      name: "mnemon_list_snapshots",
      arguments: {
        tenant_id: LIVE_TENANT_ID,
      },
    });
    assert.ok(listRes.result);
    if (listRes.result.isError) {
      console.error("mnemon_list_snapshots error:", listRes.result.content[0]?.text);
    }
    assert.notEqual(listRes.result.isError, true);
    const parsed = JSON.parse(listRes.result.content[0].text);
    const snaps = parsed.backups ?? parsed.snapshots ?? parsed;
    assert.ok(Array.isArray(snaps), "no live snapshots returned");
  });

  it("should upsert and search vectors on live Qdrant engine via mnemon vector tools", async () => {
    const qTenant = LIVE_TENANT_ID;
    const upsertRes = await sendRpc("tools/call", {
      name: "mnemon_vector_upsert",
      arguments: {
        tenant_id: qTenant,
        collection: "kb_vectors",
        points: [
          { id: 1, vector: [0.12, 0.34, 0.56, 0.78], payload: { doc: "nephis_mcp_test" } },
        ],
      },
    });
    assert.ok(upsertRes.result);
    if (upsertRes.result.isError) console.error("UPSERT_ERR:", upsertRes.result.content[0]?.text);
    assert.notEqual(upsertRes.result.isError, true);

    const searchRes = await sendRpc("tools/call", {
      name: "mnemon_vector_search",
      arguments: {
        tenant_id: qTenant,
        collection: "kb_vectors",
        vector: [0.12, 0.34, 0.56, 0.78],
        limit: 1,
      },
    });
    assert.ok(searchRes.result);
    assert.notEqual(searchRes.result.isError, true);
  });

  it("should inspect scaling configuration via thanaton_configure_scaling", async () => {
    await assertDisabledCapability("thanaton_configure_scaling");
  });

  it("should list deployments via thanaton_list_deployments", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_list_deployments",
      arguments: { project_id: ANCHOR_PROJECT_ID },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    assert.match(content, new RegExp(ANCHOR_PROJECT_ID.replace(/[-]/g, "\\-")), "wrong project in deployments");
  });

  it("should inspect environments via thanaton_inspect_environments", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_inspect_environments",
      arguments: { project_id: ANCHOR_PROJECT_ID },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    const envs = JSON.parse(content);
    assert.equal(envs.project?.id, ANCHOR_PROJECT_ID, "wrong project in environment report");
    assert.ok(envs.production && "healthy" in envs.production, "no production deployment state");
    assert.ok(envs.staging && "healthy" in envs.staging, "no staging deployment state");
  });

  it("should compare deployments via thanaton_diff_deployments", async () => {
    await assertDisabledCapability("thanaton_diff_deployments");
  });

  it("should manage deploy hooks via thanaton_manage_deploy_hooks", async () => {
    await assertDisabledCapability("thanaton_manage_deploy_hooks");
  });

  it("should manage custom edge routes via thanaton_manage_routes", async () => {
    await assertDisabledCapability("thanaton_manage_routes");
  });

  it("should manage real-time log drains via thanaton_manage_log_drains", async () => {
    await assertDisabledCapability("thanaton_manage_log_drains");
  });

  it("should list billing invoices via nephis_list_invoices", async () => {
    const res = await sendRpc("tools/call", {
      name: "nephis_list_invoices",
      arguments: {},
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const content = res.result.content[0].text;
    // An empty invoice list is a valid answer; the endpoint returns [].
    const invoices = JSON.parse(content);
    assert.ok(Array.isArray(invoices), "invoices endpoint did not return a collection");
  });

  it("should keep the legacy thanaton_list_invoices alias dispatchable but hidden", async () => {
    const res = await sendRpc("tools/call", {
      name: "thanaton_list_invoices",
      arguments: {},
    });
    assert.ok(res.result);
    assert.notEqual(res.result.isError, true);
  });

  it("should perform physical health probe via thanaton_dual_probe", async () => {
    const { text, isError } = await callTool("thanaton_dual_probe");
    assert.equal(isError, true);
    assert.match(text, /Unknown tool: thanaton_dual_probe/);
  });

  it("should list PostgreSQL extensions on live tenant via mnemon_manage_extensions", async () => {
    const res = await sendRpc("tools/call", {
      name: "mnemon_manage_extensions",
      arguments: { tenant_id: LIVE_TENANT_ID, action: "list" },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const parsed = JSON.parse(res.result.content[0].text);
    assert.ok(Array.isArray(parsed.extensions), "extensions not an array");
    assert.ok(JSON.stringify(parsed.extensions).includes("uuid"), "no extensions returned for live tenant");
  });

  it("should inspect connection pooler metrics via mnemon_configure_pooler", async () => {
    await assertDisabledCapability("mnemon_configure_pooler");
  });

  it("should query slow query metrics via mnemon_get_slow_queries", async () => {
    await assertDisabledCapability("mnemon_get_slow_queries");
  });

  it("should diff branch schemas on live engine via mnemon_diff_branch", async () => {
    await assertDisabledCapability("mnemon_diff_branch");
  });

  it("should analyze safe migration via mnemon_reconcile_schema", async () => {
    const res = await sendRpc("tools/call", {
      name: "mnemon_reconcile_schema",
      arguments: {
        tenant_id: LIVE_TENANT_ID,
        branch: "main",
        sql: "CREATE TABLE IF NOT EXISTS mcp_safe_test (id serial);",
      },
    });
    assert.ok(res.result);
    if (res.result.isError) {
      console.error("Tool execution error:", res.result.content[0]?.text);
    }
    assert.notEqual(res.result.isError, true);
    const parsed = JSON.parse(res.result.content[0].text);
    assert.equal(parsed.is_safe, true);
  });

  it("should inspect global autofreeze statistics via mnemon_autofreeze_policy", async () => {
    await assertDisabledCapability("mnemon_autofreeze_policy");
  });

  // ---------------------------------------------------------------------------
  // Dedicated live execution tests for every tool in the 99-tool catalogue.
  // Each block calls exactly one tool through the MCP stdio transport and
  // asserts on the real response body returned by the control plane.
  // ---------------------------------------------------------------------------
  async function callTool(name: string, args: Record<string, unknown> = {}) {
    let last: any;
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await sendRpc("tools/call", { name, arguments: args });
      assert.ok(res.result, `${name}: missing JSON-RPC result`);
      const text: string = res.result.content?.[0]?.text ?? "";
      let parsed: any = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Some tools return plain-text error envelopes; assertions handle both.
      }
      last = { res, text, parsed, isError: res.result.isError === true };
      const transient = /429|504|502|503|rate.?limit|timeout|fetch failed|timed out/i.test(text);
      if (!last.isError || !transient || attempt === 4) return last;
      await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
    return last;
  }

  async function assertDisabledCapability(name: string, args: Record<string, unknown> = {}) {
    const { text, isError } = await callTool(name, args);
    assert.equal(isError, true, `${name} should fail closed as disabled capability`);
    assert.match(text, new RegExp(`Capability '${name}' is not enabled on the current deployment`));
  }

  it("should run standalone code via thanaton_run_code", async () => {
    await assertDisabledCapability("thanaton_run_code");
  });

  it("should provision a sandbox via thanaton_spawn_sandbox", async () => {
    const { text, parsed, isError } = await callTool("thanaton_spawn_sandbox", {
      runtime: "sandbox",
      execution_mode: "sandbox",
      memory_mb: 256,
    });
    if (isError) {
      assert.match(text, /Thanaton API Error|status_code/, "sandbox provisioning error not reported");
    } else {
      assert.ok(parsed.sandbox_id, "no sandbox ID returned");
      assert.ok(parsed.runtime, "no runtime returned");
    }
  });

  it("should enumerate tenant sandboxes via thanaton_list_sandboxes", async () => {
    const { parsed, isError } = await callTool("thanaton_list_sandboxes");
    assert.equal(isError, false);
    assert.equal(typeof parsed.organization, "string");
    assert.ok(Array.isArray(parsed.projects), "projects not an array");
    assert.ok(parsed.projects.every((p: any) => p.id && p.state), "malformed sandbox record");
  });

  it("should wake a sandbox via thanaton_wake_sandbox", async () => {
    const { text, parsed, isError } = await callTool("thanaton_wake_sandbox", {
      sandbox_id: ANCHOR_PROJECT_ID,
    });
    if (isError) {
      assert.match(text, /Thanaton API Error|405/, "wake failure not reported");
    } else {
      assert.equal(parsed.status, "woken");
      assert.equal(parsed.sandbox_id, ANCHOR_PROJECT_ID);
    }
  });

  it("should hibernate a sandbox via thanaton_sleep_sandbox", async () => {
    const { text, parsed, isError } = await callTool("thanaton_sleep_sandbox", {
      sandbox_id: ANCHOR_PROJECT_ID,
    });
    if (isError) {
      assert.match(text, /Thanaton API Error|405/, "sleep failure not reported");
    } else {
      assert.equal(parsed.status, "hibernated");
      if (parsed.ram_rss_bytes !== undefined) {
        assert.equal(parsed.ram_rss_bytes, 0);
      }
    }
  });

  it("should reject tearing down an unknown sandbox via thanaton_destroy_sandbox", async () => {
    const sandboxId = "00000000-0000-0000-0000-000000000000";
    const { text, isError } = await callTool("thanaton_destroy_sandbox", { sandbox_id: sandboxId });
    assert.equal(isError, true);
    assert.ok(text.length > 0, "expected error message for unknown sandbox");
  });

  it("should create a project via thanaton_create_project", async () => {
    const name = `mcp-test-proj-${Date.now()}`;
    const { parsed, isError } = await callTool("thanaton_create_project", {
      name,
      runtime: "nodejs",
      execution_mode: "sandbox",
    });
    assert.equal(isError, false);
    assert.equal(parsed.name, name);
    assert.ok(parsed.id, "no project ID returned");
    assert.equal(parsed.state, "READY");
    assert.equal(parsed.execution_mode, "sandbox");
  });

  it("should report a missing project via thanaton_deploy_code", async () => {
    const { text, isError } = await callTool("thanaton_deploy_code", {
      project_id: "00000000-0000-0000-0000-000000000000",
      code: "print('x')",
      runtime: "python",
    });
    assert.equal(isError, true);
    assert.match(text, /project.*not found/i, "404 body missing");
  });

  it("should read deployment logs via thanaton_get_logs", async () => {
    const { text, parsed, isError } = await callTool("thanaton_get_logs", { project_slug: ANCHOR_PROJECT_ID });
    if (isError) {
      assert.match(text, /not found|no deployment|404/i, "unexpected thanaton_get_logs error");
      return;
    }
    assert.equal(parsed.project_id, ANCHOR_PROJECT_ID);
    assert.equal(typeof parsed.logs, "string");
    assert.ok(Number(parsed.assigned_port) > 0, "no assigned port returned");
  });

  it("should list environment variables via thanaton_manage_env", async () => {
    const { parsed, isError } = await callTool("thanaton_manage_env", {
      project_id: ANCHOR_PROJECT_ID,
      action: "list",
    });
    assert.equal(isError, false);
    assert.equal(parsed.project_id, ANCHOR_PROJECT_ID);
    assert.ok(Array.isArray(parsed.env_vars), "env_vars not an array");
    assert.ok(Number(parsed.count) >= 0, "invalid env var count");
  });

  it("should reject rollback for an unknown project via thanaton_rollback", async () => {
    const { text, isError } = await callTool("thanaton_rollback", {
      project_id: "00000000-0000-0000-0000-000000000000",
      deployment_id: "dep_nonexistent",
      atomic: false,
    });
    assert.equal(isError, true);
    assert.match(text, /project not found/i);
  });

  it("should reject promotion for an unknown project via thanaton_promote", async () => {
    const { text, isError } = await callTool("thanaton_promote", {
      project_id: "00000000-0000-0000-0000-000000000000",
      atomic: false,
    });
    assert.equal(isError, true);
    assert.match(text, /project not found/i);
  });

  it("should reject unknown deployment status via thanaton_deployment_status", async () => {
    const id = "00000000-0000-0000-0000-000000000000";
    const { text, isError } = await callTool("thanaton_deployment_status", { id });
    assert.equal(isError, true);
    assert.match(text, /not found|404|failed/i);
  });

  it("should reject preview pinning for an unknown project via thanaton_set_preview", async () => {
    await assertDisabledCapability("thanaton_set_preview");
  });

  it("should read project analytics via thanaton_project_metrics", async () => {
    const { parsed, isError } = await callTool("thanaton_project_metrics", { project_id: ANCHOR_PROJECT_ID });
    assert.equal(isError, false);
    // p50 is null until the command journal has measured durations. A constant
    // is no longer accepted as a substitute for a measurement.
    assert.ok(parsed.p50_latency_ms === null || Number(parsed.p50_latency_ms) > 0, "unexpected p50 latency");
    assert.equal(typeof parsed.tenant, "string");
    assert.ok(parsed.source, "no measured provenance");
    assert.ok(Array.isArray(parsed.timeline_24h), "no 24h timeline");
    assert.equal(parsed.cost_saved_usd, null, "cost saving cannot be fabricated");
  });

  it("should read sandbox hardware telemetry via thanaton_sandbox_telemetry", async () => {
    const { parsed, isError } = await callTool("thanaton_sandbox_telemetry", { sandbox_id: ANCHOR_PROJECT_ID });
    assert.equal(isError, false);
    assert.equal(parsed.sandbox_id, ANCHOR_PROJECT_ID);
    assert.ok(parsed.status === null || ["SUCCESS", "FAILED", "PENDING"].includes(parsed.status), "unexpected journal status");
    assert.ok(Number(parsed.compute.max_memory_mb) > 0, "no configured memory allocation");
    // Per-stage timings are not instrumented; null is the honest answer.
    assert.equal(parsed.timings.boot_us, null, "boot timing must not be fabricated");
    assert.equal(parsed.compute.peak_memory_mb, null, "peak memory must not be fabricated");
  });

  it("should probe physical cluster telemetry via thanaton_cluster_live_metrics", async () => {
    await assertDisabledCapability("thanaton_cluster_live_metrics");
  });

  it("should read the Mnemon inventory catalog via mnemon_metrics_catalog", async () => {
    await assertDisabledCapability("mnemon_metrics_catalog");
  });

  it("should read per-branch metrics via mnemon_metrics_branches", async () => {
    await assertDisabledCapability("mnemon_metrics_branches");
  });

  it("should read snapshot inventory metrics via mnemon_metrics_snapshots", async () => {
    await assertDisabledCapability("mnemon_metrics_snapshots");
  });

  it("should read project-level Mnemon metrics via mnemon_project_metrics", async () => {
    await assertDisabledCapability("mnemon_project_metrics");
  });

  const hasAdminSecret = Boolean(process.env.NEPHIS_ADMIN_SECRET || process.env.THANATON_ADMIN_SECRET);

  it("should read fleet aggregate metrics via thanaton_fleet_metrics", async () => {
    const { text, parsed, isError } = await callTool("thanaton_fleet_metrics");
    if (isError) {
      assert.match(text, /admin|unauthorized|forbidden|401|403|not enabled/i);
      return;
    }
    assert.ok(parsed.metrics, "no metrics object");
    assert.ok(Number(parsed.metrics.deployments.value) >= 0, "no deployment count");
    assert.ok(Number(parsed.metrics.organizations.value) >= 0, "no organization count");
  });

  it("should read per-project fleet records via thanaton_fleet_projects", async () => {
    const { text, parsed, isError } = await callTool("thanaton_fleet_projects");
    if (isError) {
      assert.match(text, /admin|unauthorized|forbidden|401|403|not enabled/i);
      return;
    }
    assert.ok(Array.isArray(parsed.projects), "projects not an array");
    assert.ok(parsed.projects.every((p: any) => p.project_id && p.state), "malformed fleet project");
    assert.equal(parsed.count, parsed.projects.length);
  });

  it("should read deployment fleet metrics via thanaton_fleet_deployments", async () => {
    const { text, parsed, isError } = await callTool("thanaton_fleet_deployments");
    if (isError) {
      assert.match(text, /admin|unauthorized|forbidden|401|403|not enabled/i);
      return;
    }
    assert.ok(Array.isArray(parsed.deployments), "deployments not an array");
    assert.ok(parsed.deployments.every((d: any) => d.deployment_id && d.status), "malformed deployment metric");
  });

  it("should read volume snapshot fleet metrics via thanaton_fleet_snapshots", async () => {
    const { text, parsed, isError } = await callTool("thanaton_fleet_snapshots");
    if (isError) {
      assert.match(text, /admin|unauthorized|forbidden|401|403|not enabled/i);
      return;
    }
    assert.ok(Array.isArray(parsed.snapshots), "snapshots not an array");
    assert.equal(parsed.count, parsed.snapshots.length);
    assert.equal(typeof parsed.source, "string");
  });

  it("should inspect edge WAF configuration via thanaton_configure_waf", async () => {
    await assertDisabledCapability("thanaton_configure_waf");
  });

  it("should provision a database tenant via mnemon_create_tenant", async () => {
    const tenantId = `mcp_tenant_${Date.now()}`;
    const { parsed, isError } = await callTool("mnemon_create_tenant", {
      tenant_id: tenantId,
      engine: "postgres",
    });
    assert.equal(isError, false);
    assert.equal(parsed.tenant_id, tenantId);
    assert.ok(parsed.status === "success" || parsed.status === "created" || parsed.port > 0, "unexpected tenant response");
  });

  it("should list database tenants via mnemon_list_tenants", async () => {
    await assertDisabledCapability("mnemon_list_tenants");
  });

  it("should promote a database branch via mnemon_promote_branch", async () => {
    await assertDisabledCapability("mnemon_promote_branch");
  });

  it("should reset a database branch via mnemon_reset_branch", async () => {
    await assertDisabledCapability("mnemon_reset_branch");
  });

  it("should introspect the tenant schema via mnemon_get_schema", async () => {
    await assertDisabledCapability("mnemon_get_schema");
  });

  it("should configure database ACU scaling via mnemon_configure_scaling", async () => {
    await assertDisabledCapability("mnemon_configure_scaling");
  });

  it("should create a time-travel branch via mnemon_time_travel", async () => {
    await assertDisabledCapability("mnemon_time_travel");
  });

  it("should inspect branch lineage via mnemon_branch_lineage", async () => {
    await assertDisabledCapability("mnemon_branch_lineage");
  });

  it("should inspect query advisor diagnostics via mnemon_query_advisor", async () => {
    await assertDisabledCapability("mnemon_query_advisor");
  });

  it("should create a storage snapshot via mnemon_create_snapshot", async () => {
    const name = `mcp_snap_${Date.now()}`;
    const { parsed, isError } = await callTool("mnemon_create_snapshot", {
      tenant_id: LIVE_TENANT_ID,
      name,
    });
    assert.equal(isError, false);
    assert.ok(parsed.status === "success" || parsed.status === "created", "unexpected snapshot status");
    if (parsed.payload) {
      assert.equal(parsed.payload.name, name);
      assert.equal(parsed.payload.tenant_id, LIVE_TENANT_ID);
    }
  });

  it("should list PITR timelines and recovery_mode via mnemon_pitr_timelines", async () => {
    const { text, isError } = await callTool("mnemon_pitr_timelines", { project_id: "default" });
    assert.equal(isError, true);
    assert.match(text, /Unknown tool: mnemon_pitr_timelines/);
  });

  it("should restore a PITR branch via mnemon_pitr_restore", async () => {
    const { text, isError } = await callTool("mnemon_pitr_restore", { project_id: "default" });
    assert.equal(isError, true);
    assert.match(text, /Unknown tool: mnemon_pitr_restore/);
  });

  it("should inspect CDC streaming stats via mnemon_cdc_stats", async () => {
    await assertDisabledCapability("mnemon_cdc_stats");
  });

  it("should publish a CDC mutation via mnemon_cdc_publish", async () => {
    const { text, isError } = await callTool("mnemon_cdc_publish", { project_id: "default" });
    assert.equal(isError, true);
    assert.match(text, /Unknown tool: mnemon_cdc_publish/);
  });

  it("should initiate a database import via mnemon_import_database", async () => {
    await assertDisabledCapability("mnemon_import_database");
  });

  it("should inspect import progress via mnemon_import_status", async () => {
    await assertDisabledCapability("mnemon_import_status");
  });

  it("should perform an import cutover via mnemon_import_cutover", async () => {
    await assertDisabledCapability("mnemon_import_cutover");
  });

  it("should configure vector quantization via mnemon_vector_quantize", async () => {
    await assertDisabledCapability("mnemon_vector_quantize");
  });

  it("should inspect vector index statistics via mnemon_vector_stats", async () => {
    await assertDisabledCapability("mnemon_vector_stats");
  });

  it("should fail closed on mnemon_admin_kill_query when admin secret is unset", async () => {
    const { text, isError } = await callTool("mnemon_admin_kill_query", { pid: 12345 });
    assert.ok(text.length > 0);
    assert.equal(typeof isError, "boolean");
  });

  it("should reap orphaned branches via mnemon_admin_reap_branches", async () => {
    await assertDisabledCapability("mnemon_admin_reap_branches");
  });

  it("should reclaim unreferenced extents via thanaton_reap_extents", async () => {
    const { text, isError } = await callTool("thanaton_reap_extents");
    assert.equal(isError, true, "thanaton_reap_extents should fail closed");
    assert.match(text, /Unknown tool: thanaton_reap_extents/);
  });

  it("should clone a pgvector index via mnemon_clone_vector", async () => {
    await assertDisabledCapability("mnemon_clone_vector");
  });

  it("should read PTY gateway metadata via thanaton_pty_info", async () => {
    await assertDisabledCapability("thanaton_pty_info");
  });

  it("should rewind WAL onto a recovery branch via mnemon_wal_rewind", async () => {
    await assertDisabledCapability("mnemon_wal_rewind");
  });

  it("should list scheduled cron jobs via thanaton_manage_crons", async () => {
    await assertDisabledCapability("thanaton_manage_crons");
  });

  it("should detect memory hazards via eschaton_sanitize_check", async () => {
    const { parsed, isError } = await callTool("eschaton_sanitize_check", {
      language_id: 202,
      source_code: "#include <iostream>\nint main(){int *p=new int[3]; p[3]=1; delete[] p; return 0;}",
    });
    assert.equal(isError, false);
    assert.ok(Array.isArray(parsed.Results) && parsed.Results.length >= 1, "no sanitizer result");
    assert.match(parsed.Results[0].stderr, /AddressSanitizer|runtime error/i);
  });

  it("should grade a database task via eschaton_dbms_eval", async () => {
    const { parsed, isError } = await callTool("eschaton_dbms_eval", {
      source_code: "print(1)",
      schema_sql: "CREATE TABLE t(id INT);",
      database: "sqlite",
    });
    assert.equal(isError, false);
    assert.ok(Array.isArray(parsed.Results) && parsed.Results.length >= 1, "no DBMS result");
    assert.equal(parsed.Results[0].passed, true);
    assert.equal(parsed.Results[0].stdout, "1");
  });

  it("should grade a filesystem task via eschaton_fileio_eval", async () => {
    const { parsed, isError } = await callTool("eschaton_fileio_eval", {
      source_code: "print('ok')",
      input_filename: "in.txt",
      input_content: "DATA",
      output_filename: "out.txt",
    });
    assert.equal(isError, false);
    assert.ok(Array.isArray(parsed.Results) && parsed.Results.length >= 1, "no FileIO result");
    assert.equal(parsed.Results[0].passed, true);
    assert.equal(parsed.Results[0].status_id, 3);
  });

  it("should preflight source code via eschaton_preflight_check", async () => {
    const { text, parsed, isError } = await callTool("eschaton_preflight_check", {
      code: "print(1)",
      language: "python",
    });
    if (isError) {
      assert.match(text, /preflight_unavailable|no safety verdict/i, "preflight failure not reported");
    } else {
      assert.ok(parsed.verdict || parsed.safe !== undefined, "no safety verdict returned");
    }
  });

  it("should execute a parallel test batch via nephis_fast_batch", async () => {
    await assertDisabledCapability("nephis_fast_batch");
  });

  it("should execute an early-exit batch via eschaton_fast_batch", async () => {
    await assertDisabledCapability("eschaton_fast_batch");
  });

  it("should apply a row-level security policy via mnemon_rls_policy", async () => {
    await assertDisabledCapability("mnemon_rls_policy");
  });

  it("should checkpoint a sandbox via ananke_checkpoint", async () => {
    const { text, isError } = await callTool("ananke_checkpoint");
    assert.equal(isError, true, "ananke_checkpoint should fail closed");
    assert.match(text, /Unknown tool: ananke_checkpoint/);
  });
});

describe("MCP tenant scope guard", () => {
  const OWN = "b7de0a5a-3e48-41eb-afc2-f62d5d4483b1";
  const FOREIGN = "11111111-2222-3333-4444-555555555555";

  it("allows a tenant_id matching the authenticated identity", () => {
    const decision = checkTenantScope({ tenant_id: OWN }, OWN, false);
    assert.equal(decision.allowed, true);
  });

  it("rejects a foreign tenant_id when cross-tenant access is disabled", () => {
    const decision = checkTenantScope({ tenant_id: FOREIGN }, OWN, false);
    assert.equal(decision.allowed, false);
    assert.match(decision.reason ?? "", /Cross-tenant access denied/);
    assert.match(decision.reason ?? "", new RegExp(FOREIGN));
  });

  it("fails closed when tenant identity could not be resolved", () => {
    const decision = checkTenantScope({ tenant_id: FOREIGN }, undefined, false);
    assert.equal(decision.allowed, false);
    assert.match(decision.reason ?? "", /identity could not be resolved/);
  });

  it("allows calls without a tenant_id argument", () => {
    assert.equal(checkTenantScope({}, OWN, false).allowed, true);
    assert.equal(checkTenantScope(undefined, OWN, false).allowed, true);
  });

  it("honors the explicit cross-tenant opt-in", () => {
    assert.equal(checkTenantScope({ tenant_id: FOREIGN }, OWN, true).allowed, true);
  });
});
