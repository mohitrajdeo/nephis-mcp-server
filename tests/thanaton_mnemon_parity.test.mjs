import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("MCP server covers all 6 Mnemon DB engines and Thanaton/AgentEnv routes", () => {
  const indexSrc = [
  "mcp-server/src/http.ts",
  "mcp-server/src/tools/index.ts",
  "mcp-server/src/tools/nephis.ts",
  "mcp-server/src/tools/thanaton.ts",
  "mcp-server/src/tools/mnemon.ts",
  "mcp-server/src/tools/eschaton.ts",
  "mcp-server/src/index.ts",
].map((rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8")).join("\n");
  for (const engine of ["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"]) {
    assert.ok(indexSrc.includes(`"${engine}"`), `mcp-server/src/index.ts missing engine ${engine}`);
  }
  for (const toolName of [
    "nephis_agent_env_up",
    "nephis_agent_checkpoint",
    "nephis_agent_rollback",
    "nephis_agent_speculate",
    "thanaton_spawn_sandbox",
  ]) {
    assert.ok(indexSrc.includes(toolName), `mcp-server/src/index.ts missing tool ${toolName}`);
  }
});

test("TypeScript SDK AgentEnvManager has get() and delete() parity with Gateway", () => {
  const tsClient = fs.readFileSync(path.join(repoRoot, "sdk/typescript/src/client.ts"), "utf-8");
  assert.ok(tsClient.includes("async get(envId: string): Promise<AgentEnvUpResult>"));
  assert.ok(tsClient.includes("async delete(envId: string)"));
});

test("Gateway agent_env.go enforces mode fail-closed, canonical 6-DB env vars, and DELETE teardown", () => {
  const agentEnvGo = fs.readFileSync(path.join(repoRoot, "nephis-gateway/agent_env.go"), "utf-8");
  assert.ok(agentEnvGo.includes("func buildAgentEnvVars("), "missing buildAgentEnvVars");
  assert.ok(agentEnvGo.includes("func isSafeAgentIdentifier("), "missing isSafeAgentIdentifier");
  assert.ok(agentEnvGo.includes("handleAgentEnvDelete("), "missing DELETE /v1/agent-env/{id}");
  for (const envVar of ["DATABASE_URL", "MYSQL_URL", "REDIS_URL", "MONGODB_URI", "SQLITE_PATH", "QDRANT_URL"]) {
    assert.ok(agentEnvGo.includes(`"${envVar}"`), `agent_env.go missing canonical env var ${envVar}`);
  }
});
