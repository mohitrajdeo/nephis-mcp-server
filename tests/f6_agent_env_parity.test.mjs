import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("F6 MCP server validates env_id, base_env_id, sandbox_id, and db_projects scope", () => {
  const indexSrc = [
  "mcp-server/src/http.ts",
  "mcp-server/src/tools/index.ts",
  "mcp-server/src/tools/nephis.ts",
  "mcp-server/src/tools/thanaton.ts",
  "mcp-server/src/tools/mnemon.ts",
  "mcp-server/src/tools/eschaton.ts",
  "mcp-server/src/index.ts",
].map((rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8")).join("\n");
  assert.ok(
    indexSrc.includes('validateProjectIdentifier(args?.env_id, "env_id")'),
    "nephis_agent_checkpoint/rollback must validate env_id"
  );
  assert.ok(
    indexSrc.includes('validateProjectIdentifier(args?.checkpoint_id, "checkpoint_id")'),
    "nephis_agent_rollback must validate checkpoint_id"
  );
  assert.ok(
    indexSrc.includes('validateProjectIdentifier(args?.base_env_id, "base_env_id")'),
    "nephis_agent_speculate must validate base_env_id"
  );
  assert.ok(
    indexSrc.includes('validateProjectIdentifier(args?.sandbox_id, "sandbox_id")'),
    "thanaton sandbox lifecycle tools must validate sandbox_id"
  );
  assert.ok(
    indexSrc.includes("db_projects.${eng}"),
    "nephis_agent_env_up must validate db_projects values and tenant scope"
  );
});

test("F6 TypeScript SDK AgentEnvManager has get() and 6-DB parity", () => {
  const tsClient = fs.readFileSync(path.join(repoRoot, "sdk/typescript/src/client.ts"), "utf-8");
  assert.ok(tsClient.includes("async get(envId: string): Promise<AgentEnvUpResult>"));
  assert.ok(tsClient.includes("assertAgentEnvDatabases(options.databases)"));
  assert.ok(tsClient.includes("language_id?: number"));
});

test("F6 Portal mcp.html documents stateful agent sandbox tools", () => {
  const mcpHtml = fs.readFileSync(path.join(repoRoot, "new-portal-v2/nephis/mcp.html"), "utf-8");
  for (const name of [
    "nephis_agent_env_up",
    "nephis_agent_checkpoint",
    "nephis_agent_rollback",
    "nephis_agent_speculate",
    "thanaton_spawn_sandbox",
  ]) {
    assert.ok(mcpHtml.includes(name), `mcp.html missing ${name}`);
  }
});

test("F6 Gateway agent_env.go uses mgr.Get, X-Request-ID propagation, and safe base64 patch", () => {
  const agentEnvGo = fs.readFileSync(path.join(repoRoot, "nephis-gateway/agent_env.go"), "utf-8");
  assert.ok(agentEnvGo.includes("ensureRequestID(w, r)"), "handleAgentEnvRouter must call ensureRequestID");
  assert.ok(agentEnvGo.includes("agentEnvRequestIDFromContext(ctx)"), "doAgentEnvNodeJSON must propagate X-Request-ID");
  assert.ok(!agentEnvGo.includes("<<'EOF'"), "raw heredoc EOF patch injection must be removed");
  assert.ok(agentEnvGo.includes("base64.StdEncoding.EncodeToString([]byte(c.Patch))"), "patch must be base64-encoded");
  assert.ok(!agentEnvGo.includes("mgr.envs[envID]"), "direct mgr.envs[envID] lookup bypasses ClusterStore; use mgr.Get");
});
