/**
 * Offline Contract & Security Tests for 2026-12-14 Audit Fixes (Node stdlib only).
 *
 * Run:
 *   node --test mcp-server/tests/audit_e2e_contracts.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);

describe("Audit 2026-12-14 Offline Contract & Security Verification", () => {
  it("mcp-server/src/index.ts defines literal CANONICAL_MNEMON_URL and honors NEPHIS_BASE_URL override", () => {
    const src = [
  "mcp-server/src/http.ts",
  "mcp-server/src/tools/index.ts",
  "mcp-server/src/tools/nephis.ts",
  "mcp-server/src/tools/thanaton.ts",
  "mcp-server/src/tools/mnemon.ts",
  "mcp-server/src/tools/eschaton.ts",
  "mcp-server/src/index.ts",
].map((rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8")).join("\n");
    assert.match(src, /const CANONICAL_MNEMON_URL = "https:\/\/db\.theeducode\.com";/);
    assert.match(src, /_customGatewayOverride/);
    assert.match(src, /routedEndpoint = `\/v1\/db\$\{endpoint\}`/);
  });

  it("mcp-server/src/index.ts validates SQL identifiers and action allowlist in mnemon_rls_policy", () => {
    const src = [
  "mcp-server/src/http.ts",
  "mcp-server/src/tools/index.ts",
  "mcp-server/src/tools/nephis.ts",
  "mcp-server/src/tools/thanaton.ts",
  "mcp-server/src/tools/mnemon.ts",
  "mcp-server/src/tools/eschaton.ts",
  "mcp-server/src/index.ts",
].map((rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8")).join("\n");
    const idx = src.indexOf('case "mnemon_rls_policy":');
    assert.ok(idx > 0, "mnemon_rls_policy case not found");
    const block = src.slice(idx, idx + 1400);
    assert.match(block, /\^\[a-zA-Z_\]\[a-zA-Z0-9_\]\*\$/);
    assert.match(block, /\["ALL", "SELECT", "INSERT", "UPDATE", "DELETE"\]/);
  });

  it("all CI integrations use canonical https://mnemon.theeducode.com (never /api) and ttl_seconds", () => {
    const files = [
      "integrations/universal-sh/mnemon-ci.sh",
      "integrations/gitlab/.gitlab-ci-mnemon.yml",
      "integrations/bitbucket/pipe.yml",
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.doesNotMatch(content, /mnemon\.theeducode\.com\/api/, `${rel} still references /api`);
      assert.match(content, /ttl_seconds/, `${rel} must send ttl_seconds`);
      assert.doesNotMatch(content, /"ttl_minutes"|ttl_minutes:\$ttl_minutes/, `${rel} must not send ttl_minutes`);
    }
  });

  it("mnemon-branch-action/cleanup.js sends JSON body { branch_id } with Content-Type: application/json", async () => {
    const { cleanup } = require(path.join(REPO_ROOT, "integrations/github-actions/mnemon-branch-action/cleanup.js"));
    let received = null;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        received = { method: req.method, url: req.url, contentType: req.headers["content-type"], body };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "deleted" }));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;

    const prevEnv = { ...process.env };
    try {
      process.env.STATE_MNEMON_BRANCH_ID = "ci_pr_test_99";
      process.env.STATE_MNEMON_API_KEY = "nephis_test_key";
      process.env.STATE_MNEMON_HOST = `http://127.0.0.1:${port}`;
      await cleanup();
      assert.ok(received, "cleanup did not issue HTTP request");
      assert.equal(received.method, "DELETE");
      assert.match(received.url, /^\/v1\/tenants\/branch\/ephemeral\?branch_id=ci_pr_test_99$/);
      assert.equal(received.contentType, "application/json");
      assert.deepEqual(JSON.parse(received.body), { branch_id: "ci_pr_test_99" });
    } finally {
      Object.assign(process.env, prevEnv);
      delete process.env.STATE_MNEMON_BRANCH_ID;
      delete process.env.STATE_MNEMON_API_KEY;
      delete process.env.STATE_MNEMON_HOST;
      server.close();
    }
  });

  it("integrations/test_integrations_e2e_live.mjs fails explicitly when NEPHIS_API_KEY is unset", async () => {
    const { spawnSync } = await import("node:child_process");
    const env = { ...process.env };
    delete env.NEPHIS_API_KEY;
    delete env.NODE_TEST_CONTEXT;
    const res = spawnSync(
      process.execPath,
      ["--test", path.join(REPO_ROOT, "integrations/test_integrations_e2e_live.mjs")],
      { env, encoding: "utf8" }
    );
    assert.notEqual(res.status, 0, "Expected non-zero exit when NEPHIS_API_KEY is unset");
    assert.match(res.stdout + res.stderr, /NEPHIS_API_KEY is required for live E2E tests/);
  });
});
