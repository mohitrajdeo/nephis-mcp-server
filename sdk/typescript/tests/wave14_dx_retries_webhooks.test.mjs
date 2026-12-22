import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SDK_ROOT = path.resolve(__dirname, "..");

/**
 * Reuse the offline TS-to-JS transpiler from redteam_idempotency_errors.test.mjs
 * so Node 18 `node --test` executes the real `src/` modules cleanly even when `dist/` is unbuilt.
 */
function loadStripTsHelper() {
  const src = fs.readFileSync(path.join(__dirname, "redteam_idempotency_errors.test.mjs"), "utf8");
  const start = src.indexOf("function stripTsToJs(raw) {");
  const end = src.indexOf("\nasync function loadTypeScriptSdk()");
  if (start === -1 || end === -1) {
    throw new Error("Could not locate stripTsToJs helper in redteam_idempotency_errors.test.mjs");
  }
  const fnBody = src.slice(start, end) + "\nreturn stripTsToJs;";
  return new Function(fnBody)();
}

async function loadSdkFromSrc() {
  const stripTsToJs = loadStripTsHelper();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-ts-wave14-"));
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

  for (const name of ["errors", "obs", "browserReact", "webhooks", "retry", "client"]) {
    const raw = fs.readFileSync(path.join(SDK_ROOT, "src", `${name}.ts`), "utf8");
    fs.writeFileSync(path.join(tmpDir, `${name}.js`), stripTsToJs(raw), "utf8");
  }
  const clientSubDir = path.join(SDK_ROOT, "src", "client");
  if (fs.existsSync(clientSubDir)) {
    fs.mkdirSync(path.join(tmpDir, "client"), { recursive: true });
    for (const file of fs.readdirSync(clientSubDir).filter((f) => f.endsWith(".ts"))) {
      const raw = fs.readFileSync(path.join(clientSubDir, file), "utf8");
      fs.writeFileSync(path.join(tmpDir, "client", file.replace(/\.ts$/, ".js")), stripTsToJs(raw), "utf8");
    }
  }
  fs.writeFileSync(path.join(tmpDir, "sandbox.js"), "export class Sandbox {}\n", "utf8");
  fs.writeFileSync(path.join(tmpDir, "mnemon.js"), "export class MnemonClient { constructor(opts) { this.opts = opts; } }\n", "utf8");
  fs.writeFileSync(path.join(tmpDir, "eschaton.js"), "export class EschatonClient { constructor(opts) { this.opts = opts; } }\n", "utf8");

  const webhooks = await import(pathToFileURL(path.join(tmpDir, "webhooks.js")).href);
  const retry = await import(pathToFileURL(path.join(tmpDir, "retry.js")).href);
  const clientMod = await import(pathToFileURL(path.join(tmpDir, "client.js")).href);
  return { tmpDir, webhooks, retry, clientMod };
}

describe("Wave 14-07 TypeScript SDK: Retries, Idempotency, HMAC Webhooks & Facade", () => {
  let sdk;
  let server;
  let baseUrl;
  let scriptedResponses = [];
  let recordedRequests = [];

  before(async () => {
    sdk = await loadSdkFromSrc();
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        recordedRequests.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        const next = scriptedResponses.shift() || { status: 200, headers: {}, body: { ok: true } };
        const raw = JSON.stringify(next.body);
        res.writeHead(next.status, { "Content-Type": "application/json", ...(next.headers || {}) });
        res.end(raw);
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (sdk?.tmpDir) {
      fs.rmSync(sdk.tmpDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    scriptedResponses = [];
    recordedRequests = [];
  });

  it("retries 429 honoring Retry-After and 503 with exponential backoff", async () => {
    const sleeps = [];
    scriptedResponses.push(
      { status: 429, headers: { "Retry-After": "1.2" }, body: { error: "rate limited" } },
      { status: 503, headers: {}, body: { error: "unavailable" } },
      { status: 200, headers: {}, body: { recovered: true } }
    );
    const client = new sdk.clientMod.ThanatonClient({
      baseUrl,
      apiKey: "nep_ts_test_key",
      retry: {
        maxRetries: 3,
        baseDelayMs: 100,
        maxDelayMs: 5000,
        maxRetryAfterMs: 5000,
        jitter: 0,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    });
    const res = await client.request("GET", "/v1/user/metrics");
    assert.equal(res.recovered, true);
    assert.equal(recordedRequests.length, 3);
    assert.equal(sleeps[0], 1200);
    assert.equal(sleeps[1], 200);
  });

  it("retries POST/PATCH only when Idempotency-Key header is present", async () => {
    const sleeps = [];
    const client = new sdk.clientMod.ThanatonClient({
      baseUrl,
      apiKey: "nep_ts_test_key",
      retry: {
        maxRetries: 2,
        baseDelayMs: 50,
        jitter: 0,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
    });

    // 1. PATCH without Idempotency-Key must NOT retry on 503
    scriptedResponses.push(
      { status: 503, body: { error: "busy" } },
      { status: 200, body: { ok: true } }
    );
    await assert.rejects(() => client.request("PATCH", "/v1/projects/p1", { name: "x" }));
    assert.equal(recordedRequests.length, 1);
    assert.equal(sleeps.length, 0);

    // 2. PATCH WITH Idempotency-Key MUST retry on 503 and succeed
    recordedRequests = [];
    scriptedResponses = [
      { status: 503, body: { error: "busy" } },
      { status: 200, body: { patched: true } },
    ];
    const patched = await client.request("PATCH", "/v1/projects/p1", { name: "x" }, { "Idempotency-Key": "ts-patch-1" });
    assert.equal(patched.patched, true);
    assert.equal(recordedRequests.length, 2);
    assert.equal(recordedRequests[0].headers["idempotency-key"], "ts-patch-1");
    assert.equal(recordedRequests[1].headers["idempotency-key"], "ts-patch-1");

    // 3. POST with explicit empty Idempotency-Key must NOT retry on 503
    recordedRequests = [];
    sleeps.length = 0;
    scriptedResponses = [
      { status: 503, body: { error: "busy" } },
      { status: 200, body: { ok: true } },
    ];
    await assert.rejects(() => client.request("POST", "/v1/projects", { name: "x" }, { "Idempotency-Key": "" }));
    assert.equal(recordedRequests.length, 1);
    assert.equal(sleeps.length, 0);
  });

  it("verifies HMAC-SHA256 webhook signatures (legacy sha256=, timestamped v1=, tampered, expired replay)", () => {
    const { verifyWebhookSignature, signWebhookPayload } = sdk.webhooks;
    const secret = "whsec_ts_12345";
    const body = '{"event":"lab.branch.graded","score":100}';
    const now = 1700001000;

    // Legacy sha256=<hex>
    const legacySig = signWebhookPayload(body, secret, { version: "sha256" });
    assert.ok(legacySig.startsWith("sha256="));
    assert.equal(verifyWebhookSignature(body, legacySig, secret), true);
    assert.equal(verifyWebhookSignature(body + "!", legacySig, secret), false);
    assert.equal(verifyWebhookSignature(body, legacySig, "wrong-secret"), false);

    // Combined t=<ts>,v1=<hex>
    const v1Combined = signWebhookPayload(body, secret, { timestamp: 1700000950, version: "v1" });
    assert.equal(verifyWebhookSignature(body, v1Combined, secret, { toleranceSeconds: 300, now }), true);

    // Separate v1=<hex> + timestampHeader
    const v1Only = v1Combined.split(",")[1];
    assert.equal(
      verifyWebhookSignature(body, v1Only, secret, { timestampHeader: "1700000950", toleranceSeconds: 300, now }),
      true
    );
    assert.equal(verifyWebhookSignature(body, v1Only, secret, { toleranceSeconds: 300, now }), false);

    // Expired replay beyond tolerance
    const expiredSig = signWebhookPayload(body, secret, { timestamp: 1700000000, version: "v1" });
    assert.equal(verifyWebhookSignature(body, expiredSig, secret, { toleranceSeconds: 300, now }), false);
  });

  it("exposes unified NephisClient facade (labs, db, grade, cohorts, webhooks.verify) and removes microvm from SandboxRuntime", () => {
    const client = new sdk.clientMod.ThanatonClient({ baseUrl, apiKey: "nep_unified_ts" });
    assert.equal(typeof client.labs.createBranch, "function");
    assert.equal(typeof client.labs.grade, "function");
    assert.equal(typeof client.grade.submit, "function");
    assert.equal(typeof client.cohorts.prewarm, "function");
    assert.ok(client.db);
    assert.equal(typeof client.webhooks.verify, "function");

    const sig = client.webhooks.sign('{"ok":true}', "sec-ts", { timestamp: 1700000000 });
    assert.equal(client.webhooks.verify('{"ok":true}', sig, "sec-ts", { now: 1700000005 }), true);

    const typesSrc = fs.readFileSync(path.join(SDK_ROOT, "src", "types.ts"), "utf8");
    const rtLine = typesSrc.split("\n").find((l) => l.includes("export type SandboxRuntime"));
    assert.ok(rtLine, "SandboxRuntime line must exist");
    assert.ok(!rtLine.includes("microvm"), `SandboxRuntime must not include microvm: ${rtLine}`);
  });
});
