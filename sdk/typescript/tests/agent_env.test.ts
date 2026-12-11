import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ThanatonClient } from "../dist/index.js";

test("AgentEnvManager up, checkpoint, rollback, speculate roundtrip", async () => {
  const calls: Array<{ method: string; url: string; body: any }> = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      calls.push({
        method: req.method || "",
        url: req.url || "",
        body: raw ? JSON.parse(raw) : {},
      });
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/agent-env/up") {
        res.end(JSON.stringify({
          env_id: "env-ts-1",
          preview_url: "https://env-ts-1.thanaton.local",
          db_urls: { postgres: "postgres://db/ts1" },
          pty_ticket: "pty-ts-1",
        }));
      } else if (req.url === "/v1/agent-env/env-ts-1/checkpoint") {
        res.end(JSON.stringify({ checkpoint_id: "ckpt-ts-1", env_id: "env-ts-1" }));
      } else if (req.url === "/v1/agent-env/env-ts-1/rollback") {
        res.end(JSON.stringify({ env_id: "env-ts-1", checkpoint_id: "ckpt-ts-1", status: "rolled_back" }));
      } else if (req.url === "/v1/agent-env/speculate") {
        res.end(JSON.stringify({ base_env_id: "env-ts-1", winner_branch_id: "dbr-win", winner_candidate_id: "c1", results: [] }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "not found" }));
      }
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address() as { port: number };
  try {
    const client = new ThanatonClient({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      apiKey: "mrd_live_testkey123456",
    });

    const upRes = await client.agentEnv.up({ name: "ts-test", databases: ["postgres"] });
    assert.equal(upRes.env_id, "env-ts-1");
    assert.equal(upRes.pty_ticket, "pty-ts-1");

    const ckptRes = await client.agentEnv.checkpoint("env-ts-1");
    assert.equal(ckptRes.checkpoint_id, "ckpt-ts-1");

    const rbRes = await client.agentEnv.rollback("env-ts-1", "ckpt-ts-1");
    assert.equal(rbRes.status, "rolled_back");

    const spRes = await client.agentEnv.speculate({
      base_env_id: "env-ts-1",
      verify_command: "npm test",
      candidates: [{ id: "c1", command: "git apply p1" }],
    });
    assert.equal(spRes.winner_branch_id, "dbr-win");

    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [
        "POST /v1/agent-env/up",
        "POST /v1/agent-env/env-ts-1/checkpoint",
        "POST /v1/agent-env/env-ts-1/rollback",
        "POST /v1/agent-env/speculate",
      ]
    );
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
