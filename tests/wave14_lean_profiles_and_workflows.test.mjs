import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-wave14-mcp-"));
  fs.mkdirSync(path.join(tmpDir, "tools"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

  const relFiles = [
    "security-guards.ts",
    "course-labs.ts",
    "tools/tool-filter.ts",
    "tools/workflows.ts",
    "tools/annotations.ts",
  ];

  for (const rel of relFiles) {
    const abs = path.join(MCP_ROOT, "src", rel);
    const jsOut = path.join(tmpDir, rel.replace(/\.ts$/, ".js"));
    fs.writeFileSync(jsOut, transpileTs(fs.readFileSync(abs, "utf8"), rel), "utf8");
  }

  try {
    const [filter, workflows, annotations] = await Promise.all([
      import(pathToFileURL(path.join(tmpDir, "tools/tool-filter.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/workflows.js")).href),
      import(pathToFileURL(path.join(tmpDir, "tools/annotations.js")).href),
    ]);
    return { filter, workflows, annotations };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const { filter, workflows, annotations } = await loadModules();
const indexSrc = [
  "src/http.ts",
  "src/tools/index.ts",
  "src/tools/nephis.ts",
  "src/tools/thanaton.ts",
  "src/tools/mnemon.ts",
  "src/tools/eschaton.ts",
  "src/index.ts",
].map((rel) => fs.readFileSync(path.join(MCP_ROOT, rel), "utf8")).join("\n");
const annotationsSrc = fs.readFileSync(path.join(MCP_ROOT, "src", "tools", "annotations.ts"), "utf8");

function getEnabledToolNames() {
  const start = indexSrc.indexOf("const ENABLED_TOOLS = new Set<string>([");
  const end = indexSrc.indexOf("]);", start);
  assert.ok(start !== -1 && end !== -1, "ENABLED_TOOLS block not found");
  return (indexSrc.slice(start, end).match(/"([a-z0-9_]+)"/g) || []).map((s) => s.slice(1, -1));
}

describe("Wave 14: Lean MCP Default Profiles, Dropped Tool Removal & Composite Workflows", () => {
  it("defaults to lean 'labs' profile with <= 25 enabled tools and supports coding-agent / full opt-in", () => {
    const enabledNames = getEnabledToolNames();
    const enabledSet = new Set(enabledNames);

    const defFilter = filter.parseToolSuiteFilter([], undefined, undefined);
    assert.equal(defFilter.error, undefined);
    assert.equal(defFilter.profile, "labs");
    assert.equal(defFilter.isAll, false);
    assert.equal(defFilter.source, "default");

    const defaultVisible = enabledNames.filter((t) => filter.isToolInActiveFilter(t, defFilter));
    assert.ok(defaultVisible.length > 0 && defaultVisible.length <= 25, `Default profile must have <= 25 tools, got ${defaultVisible.length}`);
    assert.ok(defaultVisible.includes("nephis_quickstart_lab"));
    assert.ok(defaultVisible.includes("nephis_verify_webhook_receipt"));
    assert.ok(defaultVisible.includes("thanaton_create_lab_branch"));
    assert.ok(defaultVisible.includes("thanaton_grade_lab_branch"));
    assert.ok(defaultVisible.includes("mnemon_create_branch"));

    // Verify every tool in PROFILE_LABS_TOOLS and PROFILE_CODING_AGENT_TOOLS is in ENABLED_TOOLS
    for (const tool of filter.PROFILE_LABS_TOOLS) {
      assert.ok(enabledSet.has(tool), `PROFILE_LABS_TOOLS contains non-enabled tool: ${tool}`);
    }
    for (const tool of filter.PROFILE_CODING_AGENT_TOOLS) {
      assert.ok(enabledSet.has(tool), `PROFILE_CODING_AGENT_TOOLS contains non-enabled tool: ${tool}`);
    }

    const codingFilter = filter.parseToolSuiteFilter(["--profile=coding-agent"], undefined, undefined);
    assert.equal(codingFilter.error, undefined);
    assert.equal(codingFilter.profile, "coding-agent");
    const codingVisible = enabledNames.filter((t) => filter.isToolInActiveFilter(t, codingFilter));
    assert.ok(codingVisible.length > 0 && codingVisible.length <= 25, `coding-agent profile must have <= 25 tools, got ${codingVisible.length}`);
    assert.ok(codingVisible.includes("nephis_agent_env_up"));
    assert.ok(codingVisible.includes("thanaton_spawn_sandbox"));

    const fullByProfile = filter.parseToolSuiteFilter(["--profile=full"], undefined, undefined);
    assert.equal(fullByProfile.isAll, true);
    assert.equal(enabledNames.filter((t) => filter.isToolInActiveFilter(t, fullByProfile)).length, enabledNames.length);

    const fullByTools = filter.parseToolSuiteFilter(["--tools=all"], undefined, undefined);
    assert.equal(fullByTools.isAll, true);

    const envProfile = filter.parseToolSuiteFilter([], undefined, "coding-agent");
    assert.equal(envProfile.profile, "coding-agent");
    assert.equal(envProfile.source, "env");

    const invalidProfile = filter.parseToolSuiteFilter(["--profile=nonexistent"], undefined, undefined);
    assert.ok(invalidProfile.error);
    assert.match(invalidProfile.error, /unsupported MCP profile/i);
  });

  it("completely removes dropped tools (mnemon_pitr_timelines, mnemon_pitr_restore, mnemon_cdc_publish, thanaton_dual_probe)", () => {
    const dropped = [
      "mnemon_pitr_timelines",
      "mnemon_pitr_restore",
      "mnemon_cdc_publish",
      "thanaton_dual_probe",
    ];
    for (const name of dropped) {
      assert.ok(!indexSrc.includes(`"${name}"`), `Dropped tool ${name} still referenced in src/index.ts`);
      assert.ok(!annotationsSrc.includes(`${name}:`), `Dropped tool ${name} still referenced in src/tools/annotations.ts`);
    }

    assert.equal(annotations.getToolAnnotations("nephis_quickstart_lab").idempotentHint, true);
    assert.equal(annotations.getToolAnnotations("nephis_verify_webhook_receipt").readOnlyHint, true);
  });

  it("executes nephis_quickstart_lab over loopback HTTP (create lab -> create student branch -> readiness check) and fails closed on 503", async () => {
    const requests = [];
    let failStep = null;

    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        requests.push({
          method: req.method,
          url: req.url,
          idem: req.headers["idempotency-key"],
          body: body ? JSON.parse(body) : null,
        });

        if (failStep === req.url) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "service_unavailable" }));
          return;
        }
        if (req.method === "POST" && req.url === "/v1/labs") {
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "lab_qs_01", name: "bootcamp-crud", status: "active" }));
          return;
        }
        if (req.method === "POST" && req.url === "/v1/labs/lab_qs_01/branches") {
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ branch_name: "student-1", status: "ready" }));
          return;
        }
        if (req.method === "GET" && req.url === "/v1/labs/lab_qs_01") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: "lab_qs_01", status: "ready", branch_count: 1 }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const callGateway = async (endpoint, opts = {}) => {
      const resp = await fetch(`${baseUrl}${endpoint}`, {
        method: opts.method || "GET",
        headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
        body: opts.body,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}: ${text}`);
      }
      return JSON.parse(text);
    };

    try {
      const ok = await workflows.executeQuickstartLab(
        {
          name: "bootcamp-crud",
          pack: "express-postgres-crud",
          branch_name: "student-1",
          lab_profile: "checkpoint_lean",
          databases: ["postgres"],
          ttl_seconds: 3600,
        },
        callGateway
      );
      assert.equal(ok.error, undefined);
      assert.equal(ok.result.lab_id, "lab_qs_01");
      assert.equal(ok.result.branch.branch_name, "student-1");
      assert.equal(ok.result.readiness.status, "ready");
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        ["POST /v1/labs", "POST /v1/labs/lab_qs_01/branches", "GET /v1/labs/lab_qs_01"]
      );
      assert.ok(requests[0].idem && requests[0].idem.endsWith(":lab"));
      assert.ok(requests[1].idem && requests[1].idem.endsWith(":branch"));

      // Fail closed on HTTP 503 during branch provisioning
      failStep = "/v1/labs/lab_qs_01/branches";
      await assert.rejects(
        () =>
          workflows.executeQuickstartLab(
            { name: "bootcamp-crud", pack: "express-postgres-crud" },
            callGateway
          ),
        /HTTP 503/
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("verifies HMAC-SHA256 webhook receipts offline via nephis_verify_webhook_receipt without leaking secret", () => {
    const secret = "whsec_nephis_super_secret";
    const payload = JSON.stringify({ event: "lab.graded", lab_id: "lab_1", score: 100 });
    const hex = crypto.createHmac("sha256", secret).update(payload, "utf8").digest("hex");

    const okPrefixed = workflows.verifyWebhookReceiptOffline({
      payload,
      signature: `sha256=${hex}`,
      secret,
    });
    assert.equal(okPrefixed.error, undefined);
    assert.equal(okPrefixed.result.valid, true);
    assert.ok(!JSON.stringify(okPrefixed).includes(secret), "Must never echo secret");

    const okRawHex = workflows.verifyWebhookReceiptOffline({
      payload,
      signature: hex,
      secret,
    });
    assert.equal(okRawHex.result.valid, true);

    const tampered = workflows.verifyWebhookReceiptOffline({
      payload: `${payload} `,
      signature: `sha256=${hex}`,
      secret,
    });
    assert.equal(tampered.result.valid, false);
    assert.equal(tampered.result.reason, "signature_mismatch");

    const malformed = workflows.verifyWebhookReceiptOffline({
      payload,
      signature: "sha256=not-hex",
      secret,
    });
    assert.equal(malformed.result.valid, false);
    assert.equal(malformed.result.reason, "malformed_signature");

    const missingSecret = workflows.verifyWebhookReceiptOffline({
      payload,
      signature: `sha256=${hex}`,
      secret: "",
    });
    assert.ok(missingSecret.error);
  });
});
