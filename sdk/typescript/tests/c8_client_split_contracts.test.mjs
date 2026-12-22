import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SDK_ROOT = path.resolve(__dirname, "..");

function loadStripTsHelper() {
  const src = fs.readFileSync(path.join(__dirname, "redteam_idempotency_errors.test.mjs"), "utf8");
  const start = src.indexOf("function stripTsToJs(raw) {");
  const end = src.indexOf("\nasync function loadTypeScriptSdk()");
  return new Function(src.slice(start, end) + "\nreturn stripTsToJs;")();
}

describe("Wave C8 TypeScript SDK client split & B3 contract preservation", () => {
  let tmpDir;
  let clientMod;
  let errorsMod;
  let server;
  let baseUrl;
  const recorded = [];

  before(async () => {
    const stripTsToJs = loadStripTsHelper();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-ts-c8-"));
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

    for (const name of ["errors", "obs", "browserReact", "webhooks", "retry", "client"]) {
      const raw = fs.readFileSync(path.join(SDK_ROOT, "src", `${name}.ts`), "utf8");
      fs.writeFileSync(path.join(tmpDir, `${name}.js`), stripTsToJs(raw), "utf8");
    }
    const clientSubDir = path.join(SDK_ROOT, "src", "client");
    fs.mkdirSync(path.join(tmpDir, "client"), { recursive: true });
    for (const file of fs.readdirSync(clientSubDir).filter((f) => f.endsWith(".ts"))) {
      const raw = fs.readFileSync(path.join(clientSubDir, file), "utf8");
      fs.writeFileSync(path.join(tmpDir, "client", file.replace(/\.ts$/, ".js")), stripTsToJs(raw), "utf8");
    }
    fs.writeFileSync(path.join(tmpDir, "sandbox.js"), "export class Sandbox {}\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "mnemon.js"), "export class MnemonClient { constructor() {} }\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "eschaton.js"), "export class EschatonClient { constructor() {} }\n", "utf8");

    errorsMod = await import(pathToFileURL(path.join(tmpDir, "errors.js")).href);
    clientMod = await import(pathToFileURL(path.join(tmpDir, "client.js")).href);

    server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
        recorded.push({ method: req.method, url: req.url, body });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, path: req.url }));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("re-exports all public manager classes from client.ts", () => {
    for (const clsName of [
      "ThanatonClient",
      "SandboxManager",
      "CDCManager",
      "WebhookManager",
      "FinOpsManager",
      "DiagnosticsManager",
      "ChaosManager",
      "PoolManager",
      "StoragePipeManager",
      "RootfsManager",
      "DNSManager",
      "AgentEnvManager",
    ]) {
      assert.equal(typeof clientMod[clsName], "function", `client.ts missing export ${clsName}`);
    }
  });

  it("preserves B3 /v1/db/v1/projects/{id}/branches, 6-field cohort reservation, and sandbox-only execution_mode", async () => {
    const client = new clientMod.ThanatonClient({ baseUrl, apiKey: "mrd_live_testkey123456" });

    // execution_mode: "sandbox" only
    await assert.rejects(
      () => client.createLab({ name: "bad", executionMode: "microvm" }),
      errorsMod.ThanatonError
    );

    // 6-field cohort reservation fail-fast
    await assert.rejects(
      () => client.createCohortReservation({ expected_students: 20 }),
      errorsMod.ThanatonError
    );

    // Real loopback calls
    await client.createProjectBranchV1("proj-7", { name: "b-main" });
    await client.createCohortReservation({
      expected_students: 40,
      exam_start: "2026-12-22T09:00:00Z",
      duration_min: 120,
      target_mesh_kind: "thanaton",
      lead_time_min: 15,
      lab_id: "lab-77",
    });

    assert.equal(recorded[0].url, "/v1/db/v1/projects/proj-7/branches");
    assert.equal(recorded[1].url, "/v1/cohorts/reservations");
    assert.equal(recorded[1].body.lab_id, "lab-77");
  });

  it("preserves 403 ISOLATION_MODE_FORBIDDEN and 410 PITR_DROPPED error remediations", () => {
    const err403 = new errorsMod.ThanatonAPIError(403, "forbidden");
    const err410 = new errorsMod.ThanatonAPIError(410, "gone");
    assert.match(err403.remediation, /ISOLATION_MODE_FORBIDDEN/);
    assert.match(err410.remediation, /PITR_DROPPED/);
  });
});
