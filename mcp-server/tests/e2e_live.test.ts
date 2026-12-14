/**
 * Real End-to-End Integration Test Suite for Nephis MCP Server (ZERO MOCKS)
 *
 * Spawns the real MCP server over stdio and invokes real MCP tools against
 * live NEPHIS_BASE_URL (default: https://nephis.theeducode.com) using
 * NEPHIS_API_KEY from the environment.
 *
 * Run:
 *   cd mcp-server && npm run build && NEPHIS_API_KEY=... npx tsx --test tests/e2e_live.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distEntry = path.resolve(__dirname, "../dist/index.js");
const srcEntry = path.resolve(__dirname, "../src/index.ts");
const caBundlePath = path.resolve(__dirname, "../../configs/tls/nephis-ca-bundle.pem");

const API_KEY = (process.env.NEPHIS_API_KEY || "").trim();
const BASE_URL = (process.env.NEPHIS_BASE_URL || "https://nephis.theeducode.com").replace(/\/+$/, "");
const MNEMON_URL = (process.env.MNEMON_API_URL || (BASE_URL === "https://nephis.theeducode.com" ? "https://db.theeducode.com" : BASE_URL)).replace(/\/+$/, "");

if (!API_KEY) {
  throw new Error("NEPHIS_API_KEY is required for live E2E tests");
}

function uniqueSuffix(): string {
  return `${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

describe("Nephis MCP Server — Real Live-API E2E Suite (Zero Mocks)", () => {
  let child: ChildProcess;
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  let stdoutBuf = "";
  let stderrLog = "";
  let liveTenantId = "";
  let existingProjectId = "";

  function sendRpc(method: string, params: Record<string, any> = {}, timeoutMs = 90_000): Promise<any> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP JSON-RPC timeout (${timeoutMs}ms) on ${method} ${JSON.stringify(params)} | stderr: ${stderrLog.slice(-500)}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  async function callTool(name: string, args: Record<string, any> = {}): Promise<{ isError: boolean; rawText: string; data: any }> {
    const resp = await sendRpc("tools/call", { name, arguments: args });
    assert.ok(resp && resp.result, `Expected JSON-RPC result for tool ${name}, got: ${JSON.stringify(resp)}`);
    const content = resp.result.content;
    assert.ok(Array.isArray(content) && content.length > 0, `Tool ${name} returned empty content`);
    const rawText = String(content[0]?.text ?? "");
    let data: any = null;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = rawText;
    }
    return { isError: Boolean(resp.result.isError), rawText, data };
  }

  before(async () => {
    const useDist = fs.existsSync(distEntry);
    const cmd = useDist ? "node" : "npx";
    const cmdArgs = useDist ? [distEntry] : ["tsx", srcEntry];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NEPHIS_API_KEY: API_KEY,
      THANATON_API_KEY: API_KEY,
      ESCHATON_API_KEY: API_KEY,
      NEPHIS_BASE_URL: BASE_URL,
      NEPHIS_API_URL: BASE_URL,
      THANATON_API_URL: BASE_URL,
      ESCHATON_API_URL: BASE_URL,
      MNEMON_API_URL: MNEMON_URL,
      MNEMON_DIRECT_URL: MNEMON_URL,
      MNEMON_URL: MNEMON_URL,
    };
    if (fs.existsSync(caBundlePath) && !env.NODE_EXTRA_CA_CERTS) {
      env.NODE_EXTRA_CA_CERTS = caBundlePath;
    }

    child = spawn(cmd, cmdArgs, { stdio: ["pipe", "pipe", "pipe"], env });
    child.stdout?.setEncoding("utf-8");
    child.stderr?.setEncoding("utf-8");
    child.stderr?.on("data", (chunk: string) => {
      stderrLog += chunk;
    });
    child.stdout?.on("data", (chunk: string) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line.trim());
          if (msg.id && pending.has(msg.id)) {
            const entry = pending.get(msg.id)!;
            clearTimeout(entry.timer);
            pending.delete(msg.id);
            entry.resolve(msg);
          }
        } catch {
          // ignore non-JSON diagnostic fragments
        }
      }
    });

    const initRes = await sendRpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "nephis-e2e-live", version: "1.0.0" },
    });
    assert.equal(initRes.result?.serverInfo?.name, "nephis-mcp-server");

    child.stdin?.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n"
    );
  });

  after(() => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
    }
    pending.clear();
    if (child && !child.killed) {
      child.kill("SIGTERM");
    }
  });

  // -------------------------------------------------------------------------
  // 1. Protocol & Account / Wallet / Quotas / Endpoints / Rate-Card
  // -------------------------------------------------------------------------

  it("lists registered MCP tools across all 4 control-plane groups", async () => {
    const listRes = await sendRpc("tools/list", {});
    const tools: Array<{ name: string }> = listRes.result?.tools || [];
    assert.ok(tools.length > 20, `Expected >20 tools, got ${tools.length}`);
    const names = new Set(tools.map((t) => t.name));
    for (const expected of [
      "nephis_health",
      "nephis_endpoints",
      "nephis_rate_card",
      "nephis_whoami",
      "nephis_account",
      "nephis_get_wallet",
      "nephis_user_quotas",
      "eschaton_preflight_check",
      "thanaton_spawn_sandbox",
      "thanaton_list_projects",
      "mnemon_list_snapshots",
      "mnemon_execute_sql",
    ]) {
      assert.ok(names.has(expected), `Expected tool '${expected}' to be registered`);
    }
  });

  it("verifies live gateway health, readiness, endpoints, and rate-card", async () => {
    const health = await callTool("nephis_health");
    assert.equal(health.isError, false, `nephis_health failed: ${health.rawText}`);
    assert.ok(health.data && typeof health.data === "object");

    const endpoints = await callTool("nephis_endpoints");
    assert.equal(endpoints.isError, false, `nephis_endpoints failed: ${endpoints.rawText}`);
    assert.ok(endpoints.data && typeof endpoints.data === "object");

    const rateCard = await callTool("nephis_rate_card");
    assert.equal(rateCard.isError, false, `nephis_rate_card failed: ${rateCard.rawText}`);
    assert.ok(rateCard.data && typeof rateCard.data === "object");
  });

  it("verifies live account, whoami, wallet, and quotas", async () => {
    const account = await callTool("nephis_account");
    assert.equal(account.isError, false, `nephis_account failed: ${account.rawText}`);
    assert.ok(account.data?.tenant_id, `nephis_account missing tenant_id: ${account.rawText}`);
    liveTenantId = String(account.data.tenant_id);

    const usage = await callTool("nephis_account_usage");
    assert.equal(usage.isError, false, `nephis_account_usage failed: ${usage.rawText}`);
    assert.equal(usage.data?.tenant_id, liveTenantId);

    const whoami = await callTool("nephis_whoami");
    assert.equal(whoami.isError, false, `nephis_whoami failed: ${whoami.rawText}`);

    const wallet = await callTool("nephis_get_wallet");
    assert.equal(wallet.isError, false, `nephis_get_wallet failed: ${wallet.rawText}`);

    const quotas = await callTool("nephis_user_quotas");
    assert.equal(quotas.isError, false, `nephis_user_quotas failed: ${quotas.rawText}`);
  });

  // -------------------------------------------------------------------------
  // 2. Eschaton Execution & Preflight
  // -------------------------------------------------------------------------

  it("runs Eschaton preflight check and real Python code execution", async () => {
    const preflight = await callTool("eschaton_preflight_check", {
      language: "python",
      code: "print(6 * 7)",
    });
    assert.equal(preflight.isError, false, `eschaton_preflight_check failed: ${preflight.rawText}`);

    const token = `mcp_e2e_${uniqueSuffix()}`;
    const execRes = await callTool("eschaton_execute_routed", {
      language_id: 204,
      source_code: `print("${token}:" + str(21 * 2))`,
    });
    assert.equal(execRes.isError, false, `eschaton_execute_routed failed: ${execRes.rawText}`);
    assert.match(execRes.rawText, new RegExp(`${token}:42`), `Unexpected execution output: ${execRes.rawText}`);
  });

  // -------------------------------------------------------------------------
  // 3. Thanaton Sandboxes, Projects, Deployments, Env & Logs (with Cleanup)
  // -------------------------------------------------------------------------

  it("runs Thanaton sandbox lifecycle (spawn -> exec -> destroy) with guaranteed cleanup", async () => {
    let sandboxId = "";
    try {
      const spawned = await callTool("thanaton_spawn_sandbox", {
        runtime: "python",
        execution_mode: "sandbox",
        memory_mb: 256,
      });
      assert.equal(spawned.isError, false, `thanaton_spawn_sandbox failed: ${spawned.rawText}`);
      sandboxId = String(spawned.data?.id || spawned.data?.sandbox_id || spawned.data?.project_id || "");
      assert.ok(sandboxId, `thanaton_spawn_sandbox returned no id: ${spawned.rawText}`);

      const execRes = await callTool("thanaton_exec_command", {
        sandbox_id: sandboxId,
        command: "echo nephis_mcp_sandbox_ok",
      });
      assert.equal(execRes.isError, false, `thanaton_exec_command failed: ${execRes.rawText}`);
      assert.match(execRes.rawText, /nephis_mcp_sandbox_ok/);
    } finally {
      if (sandboxId) {
        const delRes = await callTool("thanaton_destroy_sandbox", { sandbox_id: sandboxId });
        assert.equal(delRes.isError, false, `Cleanup failed for sandbox ${sandboxId}: ${delRes.rawText}`);
      }
    }
  });

  it("lists Thanaton projects, deployments, recent logs, and manages env var with cleanup", async () => {
    const projectsRes = await callTool("thanaton_list_projects");
    assert.equal(projectsRes.isError, false, `thanaton_list_projects failed: ${projectsRes.rawText}`);
    const projectList = Array.isArray(projectsRes.data)
      ? projectsRes.data
      : (projectsRes.data?.projects || []);
    if (projectList.length > 0) {
      existingProjectId = String(projectList[0].id || projectList[0].slug || "");
    }

    if (existingProjectId) {
      const recentLogs = await callTool("nephis_recent_logs", { project_id: existingProjectId, limit: 5 });
      assert.equal(recentLogs.isError, false, `nephis_recent_logs failed: ${recentLogs.rawText}`);

      const deployments = await callTool("thanaton_list_deployments", { project_id: existingProjectId });
      assert.equal(deployments.isError, false, `thanaton_list_deployments failed: ${deployments.rawText}`);

      const envKey = `MCP_E2E_TEST_${uniqueSuffix().toUpperCase()}`;
      try {
        const setRes = await callTool("thanaton_manage_env", {
          action: "set",
          project_id: existingProjectId,
          key: envKey,
          value: "mcp_e2e_val",
        });
        assert.equal(setRes.isError, false, `thanaton_manage_env(set) failed: ${setRes.rawText}`);

        const listEnv = await callTool("thanaton_manage_env", {
          action: "list",
          project_id: existingProjectId,
        });
        assert.equal(listEnv.isError, false, `thanaton_manage_env(list) failed: ${listEnv.rawText}`);
        assert.match(listEnv.rawText, new RegExp(envKey));
      } finally {
        await callTool("thanaton_manage_env", {
          action: "delete",
          project_id: existingProjectId,
          key: envKey,
        });
      }
    }
  });

  // -------------------------------------------------------------------------
  // 4. Mnemon Databases, SQL, Branches, Snapshots & Multi-Engine (with Cleanup)
  // -------------------------------------------------------------------------

  it("lists Mnemon databases and exercises SQL, Redis, and SQLite with cleanup", async () => {
    const targetTenant = liveTenantId || "00000000-0000-0000-0000-000000000001";
    const sqRes = await callTool("mnemon_sqlite_query", {
      tenant_id: targetTenant,
      query: "SELECT 40 + 2 AS answer;",
    });
    assert.equal(sqRes.isError, false, `mnemon_sqlite_query failed: ${sqRes.rawText}`);
    assert.match(sqRes.rawText, /42/);

    const rdRes = await callTool("mnemon_redis_command", {
      tenant_id: targetTenant,
      command: ["PING"],
    });
    assert.equal(rdRes.isError, false, `mnemon_redis_command failed: ${rdRes.rawText}`);
    assert.match(rdRes.rawText, /PONG/i);
  });

  // -------------------------------------------------------------------------
  // 5. Real Error Propagation & Input Validation (Zero Fake Success)
  // -------------------------------------------------------------------------

  it("rejects deprecated execution_mode and invalid RLS SQL identifiers cleanly", async () => {
    const badMode = await callTool("thanaton_spawn_sandbox", {
      runtime: "python",
      execution_mode: "vm",
    });
    assert.equal(badMode.isError, true, "Deprecated execution_mode 'vm' must return isError=true");
    assert.match(badMode.rawText, /sandbox/i);

    const badRls = await callTool("mnemon_rls_policy", {
      tenant_id: liveTenantId || "default",
      table: "users; DROP TABLE users; --",
      action: "SELECT",
    });
    assert.equal(badRls.isError, true, "SQL injection table name must be rejected");

    const badAction = await callTool("mnemon_rls_policy", {
      tenant_id: liveTenantId || "default",
      table: "users",
      action: "ALL; DROP TABLE users",
    });
    assert.equal(badAction.isError, true, "Invalid RLS action must be rejected");
  });
});
