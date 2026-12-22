/**
 * Wave 3 Post-Wave-2 MCP Parity, Security & Error-Propagation Test Suite
 *
 * Verifies all 4 Wave 3 objectives offline using esbuild transpilation + loopback HTTP:
 *   1. Eschaton: 201/200, 402 zero-credit lockout, 429/503 + Retry-After, real worker metadata
 *   2. Thanaton & Course Labs: starter_files, auto_start, init_command, idle_freeze_seconds (0/omitted -> tier default), overspill node_id affinity
 *   3. Mnemon: X-Mnemon-Overspill-Peer + peer connection string, autofreeze tiers (30s/60s/180s), WAL flush archived_segments/errors
 *   4. Security & Secret-Scrubbing: SSRF host blocking, header spoofing/CRLF, tenant-scope bypasses, Peer-Stream/RPC/Redis/libpq secret redaction, tool-filter fail-closed
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const MCP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexSrc = [
  "src/http.ts",
  "src/tools/index.ts",
  "src/tools/nephis.ts",
  "src/tools/thanaton.ts",
  "src/tools/mnemon.ts",
  "src/tools/eschaton.ts",
  "src/index.ts",
].map((rel) => fs.readFileSync(path.join(MCP_ROOT, rel), "utf8")).join("\n");

async function loadModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-w3-parity-"));
  const files = [
    ["src/security-guards.ts", "security-guards.mjs"],
    ["src/tenant-scope.ts", "tenant-scope.mjs"],
    ["src/course-labs.ts", "course-labs.mjs"],
    ["src/tools/secret-scrubber.ts", "secret-scrubber.mjs"],
    ["src/tools/tool-filter.ts", "tool-filter.mjs"],
    ["src/tools/annotations.ts", "annotations.mjs"],
    ["src/tools/eschaton.ts", "eschaton.mjs"],
    ["src/tools/mnemon.ts", "mnemon.mjs"],
    ["src/tools/workflows.ts", "workflows.mjs"],
  ];

  for (const [relSrc, outName] of files) {
    let raw = fs.readFileSync(path.join(MCP_ROOT, relSrc), "utf8");
    raw = raw
      .replace(/from "\.\.?\/security-guards\.js"/g, 'from "./security-guards.mjs"')
      .replace(/from "\.\.?\/course-labs\.js"/g, 'from "./course-labs.mjs"')
      .replace(/from "\.\/secret-scrubber\.js"/g, 'from "./secret-scrubber.mjs"')
      .replace(/from "\.\/course-labs\.js"/g, 'from "./course-labs.mjs"')
      .replace(/from "\.\/annotations\.js"/g, 'from "./annotations.mjs"');

    const transformed = ts.transpileModule(raw, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        esModuleInterop: true,
      },
      fileName: relSrc,
    });
    fs.writeFileSync(path.join(tmpDir, outName), transformed.outputText, "utf8");
  }

  const load = (name) => import(pathToFileURL(path.join(tmpDir, name)).href);
  return {
    guards: await load("security-guards.mjs"),
    tenantScope: await load("tenant-scope.mjs"),
    courseLabs: await load("course-labs.mjs"),
    scrubber: await load("secret-scrubber.mjs"),
    filter: await load("tool-filter.mjs"),
    annotations: await load("annotations.mjs"),
    eschaton: await load("eschaton.mjs"),
    mnemon: await load("mnemon.mjs"),
    workflows: await load("workflows.mjs"),
  };
}

const {
  guards,
  tenantScope,
  courseLabs,
  scrubber,
  filter,
  annotations,
  eschaton,
  mnemon,
  workflows,
} = await loadModules();

describe("Wave 3 Objective 1: Eschaton Post-Wave-2 Parity", () => {
  it("registers eschaton_admin_workers in ENABLED_TOOLS, ADMIN_FLEET_TOOLS, annotations, and switch dispatch", () => {
    assert.ok(indexSrc.includes('"eschaton_admin_workers"'), "eschaton_admin_workers missing from index.ts");
    assert.ok(indexSrc.includes('case "eschaton_admin_workers":'), "eschaton_admin_workers switch case missing");
    assert.equal(annotations.getToolAnnotations("eschaton_admin_workers").readOnlyHint, true);
    assert.equal(filter.isToolInActiveSuites("eschaton_admin_workers", ["eschaton"]), true);
  });

  it("builds eschaton_admin_workers requests with optional region/tier filters", () => {
    const built = eschaton.buildEschatonAdminWorkersRequest({ region: "ap-south-1", tier: "pro" }, "adm_sec", "rpc_tok");
    assert.equal(built.error, undefined);
    assert.equal(built.request.method, "GET");
    assert.equal(built.request.endpoint, "/v1/admin/judge/workers");
    assert.equal(built.request.regionFilter, "ap-south-1");
    assert.equal(built.request.tierFilter, "pro");
  });

  it("formats real worker metadata (region, tier, dial_rtt_ms, draining) with zero fake defaults", () => {
    const out = eschaton.formatEschatonWorkersOutput({
      total_workers: 2,
      workers: [
        {
          rpc_addr: "10.0.1.5:50051",
          type: "cpu",
          region: "ap-south-1",
          tier: "pro",
          effective_tier: "pro",
          dial_rtt_ms: 14.2,
          ema_rtt_ms: 15.8,
          effective_rtt_ms: 15.8,
          rtt_probe_samples: 12,
          admin_drained: false,
          is_alive: true,
          in_flight: 3,
          capacity: 16,
        },
        {
          rpc_addr: "10.0.2.9:50051",
          region: "us-east-1",
          tier: "free",
          dial_rtt_ms: null,
          admin_drained: true,
          is_alive: false,
          in_flight: 0,
          capacity: 8,
        },
      ],
    });

    assert.ok(!out.isError);
    assert.equal(out.structuredContent.total_workers, 2);
    assert.equal(out.structuredContent.draining_workers, 1);
    assert.equal(out.structuredContent.workers[0].region, "ap-south-1");
    assert.equal(out.structuredContent.workers[0].tier, "pro");
    assert.equal(out.structuredContent.workers[0].dial_rtt_ms, 14.2);
    assert.equal(out.structuredContent.workers[0].draining, false);
    // Missing dial_rtt_ms must remain null and render "—", never fabricated
    assert.equal(out.structuredContent.workers[1].dial_rtt_ms, null);
    assert.equal(out.structuredContent.workers[1].draining, true);
    const text = out.content[0].text;
    assert.ok(text.includes("ap-south-1"));
    assert.ok(text.toLowerCase().includes("drain"));
    assert.ok(text.includes("—"));
  });

  it("surfaces 402 zero-credit lockout, 429/503 Retry-After remediation, and never swallows McpApiError in eschaton_preflight_check", () => {
    assert.ok(indexSrc.includes("zero-credit") || indexSrc.includes("Insufficient credits"), "402 zero-credit remediation missing");
    assert.ok(indexSrc.includes("NODE_DRAINING"), "NODE_DRAINING 503 remediation missing");
    assert.ok(indexSrc.includes("billing_unavailable"), "billing_unavailable 503 remediation missing");

    const preflightIdx = indexSrc.indexOf('case "eschaton_preflight_check":');
    const preflightSlice = indexSrc.slice(preflightIdx, preflightIdx + 1200);
    assert.ok(preflightSlice.includes("instanceof McpApiError) throw"), "eschaton_preflight_check must rethrow McpApiError");
  });
});

describe("Wave 3 Objective 2: Thanaton & Course Labs Post-Wave-2 Parity", () => {
  it("supports starter_files, auto_start, init_command, sends name+branch_name, and omits idle_freeze_seconds when 0 or omitted", () => {
    const built = courseLabs.buildCreateLabBranchRequest({
      lab_id: "lab-w3",
      branch_name: "student-w3",
      starter_files: { "src/main.py": "print('hello')" },
      auto_start: true,
      init_command: "python3 src/main.py",
      idle_freeze_seconds: 0,
    });
    assert.equal(built.error, undefined);
    const body = built.request.body;
    assert.equal(body.branch_name, "student-w3");
    assert.equal(body.name, "student-w3");
    assert.deepEqual(body.starter_files, { "src/main.py": "print('hello')" });
    assert.equal(body.auto_start, true);
    assert.equal(body.init_command, "python3 src/main.py");
    assert.equal("idle_freeze_seconds" in body, false, "idle_freeze_seconds=0 must be omitted so backend resolves 30s/60s/180s by org tier");

    // Reject path traversal in starter_files
    const badStarter = courseLabs.buildCreateLabBranchRequest({
      lab_id: "lab-w3",
      branch_name: "student-w3",
      starter_files: { "../etc/passwd": "nope" },
    });
    assert.ok(badStarter.error, "starter_files path traversal must be rejected");

    // Reject control chars in init_command
    const badCmd = courseLabs.buildCreateLabBranchRequest({
      lab_id: "lab-w3",
      branch_name: "student-w3",
      init_command: "echo hi\x00evil",
    });
    assert.ok(badCmd.error, "init_command with NUL byte must be rejected");
  });

  it("forwards starter_files/auto_start/init_command and surfaces overspill node_id affinity in nephis_quickstart_lab over loopback HTTP", async () => {
    const received = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
        if (req.url === "/v1/labs" && req.method === "POST") {
          res.writeHead(201, {
            "Content-Type": "application/json",
            "X-Thanaton-Node-ID": "node-b-overspill",
            "X-Thanaton-Overspill-Target": "node-b-overspill",
            "X-Thanaton-Overspill-Reason": "local_ram_pressure",
          });
          res.end(JSON.stringify({ id: "lab-overspill-1", node_id: "node-b-overspill", overspill_target: "node-b-overspill", overspill_reason: "local_ram_pressure" }));
          return;
        }
        if (req.url === "/v1/labs/lab-overspill-1/branches" && req.method === "POST") {
          res.writeHead(201, {
            "Content-Type": "application/json",
            "X-Thanaton-Node-ID": "node-b-overspill",
          });
          res.end(JSON.stringify({ id: "br-1", branch_name: "student-a", node_id: "node-b-overspill", status: "ready" }));
          return;
        }
        if (req.url === "/v1/labs/lab-overspill-1" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "healthy", node_id: "node-b-overspill" }));
          return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const result = await workflows.executeQuickstartLab(
        {
          name: "w3-overspill-lab",
          pack: "python-fastapi",
          branch_name: "student-a",
          starter_files: { "app.py": "print(1)" },
          auto_start: true,
          init_command: "python3 app.py",
          idle_freeze_seconds: 0,
        },
        async (apiPath, options = {}) => {
          const r = await fetch(`${baseUrl}${apiPath}`, {
            method: options.method || "GET",
            headers: { "Content-Type": "application/json", ...(options.headers || {}) },
            body: typeof options.body === "string" ? options.body : options.body ? JSON.stringify(options.body) : undefined,
          });
          const data = await r.json();
          const nodeId = r.headers.get("x-thanaton-node-id");
          const overspillTarget = r.headers.get("x-thanaton-overspill-target");
          const overspillReason = r.headers.get("x-thanaton-overspill-reason");
          if (nodeId && !data.node_id) data.node_id = nodeId;
          if (overspillTarget && !data.overspill_target) data.overspill_target = overspillTarget;
          if (overspillReason && !data.overspill_reason) data.overspill_reason = overspillReason;
          return data;
        }
      );

      assert.ok(!result.isError);
      assert.equal(received[0].body.auto_start, true);
      assert.equal(received[0].body.init_command, "python3 app.py");
      assert.deepEqual(received[0].body.starter_files, { "app.py": "print(1)" });
      assert.equal("idle_freeze_seconds" in received[0].body, false);
      assert.equal(result.result.node_id, "node-b-overspill");
      assert.equal(result.result.overspill_target, "node-b-overspill");
      assert.equal(result.result.overspill_reason, "local_ram_pressure");
    } finally {
      server.close();
    }
  });

  it("extracts X-Thanaton-Node-ID / X-Thanaton-Overspill-* headers in src/index.ts parseApiResponse", () => {
    assert.ok(indexSrc.includes('"x-thanaton-node-id"'), "parseApiResponse missing x-thanaton-node-id");
    assert.ok(indexSrc.includes('"x-thanaton-overspill-target"'), "parseApiResponse missing x-thanaton-overspill-target");
    assert.ok(indexSrc.includes('"x-thanaton-overspill-reason"'), "parseApiResponse missing x-thanaton-overspill-reason");
  });
});

describe("Wave 3 Objective 3: Mnemon Post-Wave-2 Parity", () => {
  it("registers mnemon_wal_flush (db_wal_flush alias) and mnemon_autofreeze_policy with annotations", () => {
    assert.ok(indexSrc.includes('"mnemon_wal_flush"'));
    assert.ok(indexSrc.includes('"mnemon_autofreeze_policy"'));
    assert.ok(indexSrc.includes('case "mnemon_wal_flush":'));
    assert.ok(indexSrc.includes('case "mnemon_autofreeze_policy":'));
    assert.ok(annotations.getToolAnnotations("mnemon_wal_flush"));
    assert.equal(filter.isToolInActiveSuites("mnemon_wal_flush", ["mnemon"]), true);
    assert.equal(filter.isToolInActiveSuites("mnemon_autofreeze_policy", ["mnemon"]), true);
  });

  it("builds WAL flush request and surfaces archived_segments, archive_errors, and isError on partial_error", () => {
    const built = mnemon.buildDbWalFlushRequest({
      node_id: "mnemon-node-1",
      reason: "spot_reclaim",
      checkpoint: true,
      archive_wal: true,
    });
    assert.equal(built.error, undefined);
    assert.equal(built.request.method, "POST");
    assert.equal(built.request.endpoint, "/v1/internal/wal/flush");
    assert.equal(built.request.body.archive_wal, true);

    const okOut = mnemon.formatDbWalFlushOutput({
      status: "flushed",
      node_id: "mnemon-node-1",
      checkpointed: 4,
      failed: 0,
      archived_segments: 7,
      archive_failed: 0,
      fs_synced: true,
      errors: [],
      archive_errors: [],
    });
    assert.ok(!okOut.isError);
    assert.equal(okOut.structuredContent.archived_segments, 7);
    assert.ok(okOut.content[0].text.includes("7"));

    const partialErrOut = mnemon.formatDbWalFlushOutput({
      status: "partial_error",
      node_id: "mnemon-node-1",
      checkpointed: 2,
      failed: 1,
      archived_segments: 3,
      archive_failed: 2,
      fs_synced: false,
      errors: ["tenant_a: pg_checkpoint failed"],
      archive_errors: ["000000010000000000000004: s3 upload timeout"],
    });
    assert.equal(partialErrOut.isError, true, "partial_error WAL flush must set isError=true");
    assert.equal(partialErrOut.structuredContent.archive_failed, 2);
    assert.ok(partialErrOut.structuredContent.archive_errors.some((e) => String(e).includes("s3 upload timeout")));
  });

  it("enforces 30s/60s/180s autofreeze tier map and builds GET/POST project & admin stats requests", () => {
    assert.deepEqual(mnemon.MNEMON_AUTOFREEZE_TIER_SECONDS, {
      free: 30,
      paid: 60,
      enterprise: 180,
    });

    const getReq = mnemon.buildAutofreezePolicyRequest({ action: "get", project_id: "proj-1" });
    assert.equal(getReq.error, undefined);
    assert.equal(getReq.request.method, "GET");
    assert.equal(getReq.request.endpoint, "/v1/projects/proj-1/autofreeze");

    const setReq = mnemon.buildAutofreezePolicyRequest({
      action: "set",
      project_id: "proj-1",
      auto_freeze_enabled: true,
      tier: "enterprise",
    });
    assert.equal(setReq.error, undefined);
    assert.equal(setReq.request.method, "POST");
    assert.equal(setReq.request.endpoint, "/v1/projects/proj-1/autofreeze");
    assert.equal(setReq.request.body.idle_timeout_seconds, 180);

    const statsReq = mnemon.buildAutofreezePolicyRequest({ action: "stats" });
    assert.equal(statsReq.error, undefined);
    assert.equal(statsReq.request.method, "GET");
    assert.equal(statsReq.request.endpoint, "/v1/admin/autofreeze/stats");
  });

  it("extracts X-Mnemon-Overspill-Peer in parseApiResponse and rethrows McpApiError in mnemon_list_tenants", () => {
    assert.ok(indexSrc.includes('"x-mnemon-overspill-peer"'), "parseApiResponse missing x-mnemon-overspill-peer");
    const listIdx = indexSrc.indexOf('case "mnemon_list_tenants":');
    const listSlice = indexSrc.slice(listIdx, listIdx + 1200);
    assert.ok(listSlice.includes("instanceof McpApiError) throw"), "mnemon_list_tenants must rethrow McpApiError");
  });
});

describe("Wave 3 Objective 4: Security, Tenant-Scope, Tool-Filter & Secret-Scrubbing Audit", () => {
  it("blocks SSRF private/loopback/IMDS/CGNAT/IPv6-ULA/IPv4-mapped hosts in validateHttpUrl", () => {
    const blocked = [
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:8080/admin",
      "http://localhost/internal",
      "http://10.0.0.5/secret",
      "http://172.16.0.1/metrics",
      "http://192.168.1.10/api",
      "http://100.64.0.1/cgnat",
      "http://[::1]:8080/health",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://[::ffff:a9fe:a9fe]/latest/meta-data/",
      "http://[fc00::1]/ula",
      "http://[fe80::1]/link-local",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://printer.local/hook",
    ];
    for (const url of blocked) {
      const res = guards.validateHttpUrl(url, "webhook_url");
      assert.ok(res.error, `SSRF URL should be blocked: ${url}`);
    }

    const okPublic = guards.validateHttpUrl("https://hooks.example.com/nephis", "webhook_url");
    assert.equal(okPublic.error, undefined);
    assert.equal(okPublic.value, "https://hooks.example.com/nephis");

    const okAllowPrivate = guards.validateHttpUrl("http://127.0.0.1:8080/hook", "webhook_url", true);
    assert.equal(okAllowPrivate.error, undefined);
  });

  it("strips spoofable internal/overspill/peer-stream headers and rejects CRLF injection", () => {
    const clean = guards.sanitizeOutboundHeaders({
      "X-Request-ID": "req_123",
      "X-Peer-Stream-Secret": "supersecret",
      "X-Nephis-Admin-Claim-V2": "forged",
      "X-Internal-Secret": "forged",
      "X-Thanaton-Overspill-Target": "node-evil",
      "X-Mnemon-Overspill-Peer": "peer-evil",
      "X-Custom-Safe": "ok",
      "X-Injected": "val\r\nX-Admin-Secret: pwned",
    });
    assert.equal(clean["X-Request-ID"], "req_123");
    assert.equal(clean["X-Custom-Safe"], "ok");
    assert.equal(clean["X-Peer-Stream-Secret"], undefined);
    assert.equal(clean["X-Nephis-Admin-Claim-V2"], undefined);
    assert.equal(clean["X-Internal-Secret"], undefined);
    assert.equal(clean["X-Thanaton-Overspill-Target"], undefined);
    assert.equal(clean["X-Mnemon-Overspill-Peer"], undefined);
    assert.equal(clean["X-Injected"], undefined);
  });

  it("blocks tenant-scope bypasses: parent_tenant, double-encoding, length cap, and whitespace auth tenant", () => {
    assert.equal(
      tenantScope.checkTenantScope({ tenant_id: "t1" }, "   ", false).allowed,
      false,
      "whitespace-only authenticatedTenantId must fail closed"
    );
    assert.equal(
      tenantScope.checkTenantScope({ parent_tenant: "tenant-b" }, "tenant-a", false).allowed,
      false,
      "cross-tenant parent_tenant must be blocked"
    );
    assert.equal(
      tenantScope.checkTenantScope({ source_tenant_id: "tenant-b" }, "tenant-a", false).allowed,
      false,
      "cross-tenant source_tenant_id must be blocked"
    );
    assert.equal(
      tenantScope.checkTenantScope({ tenant_id: "tenant-a%252f..%252fb" }, "tenant-a", false).allowed,
      false,
      "double-encoded %25 tenant_id must be blocked"
    );
    assert.equal(
      tenantScope.checkTenantScope({ tenant_id: "a".repeat(129) }, "tenant-a", false).allowed,
      false,
      ">128 char tenant_id must be blocked"
    );
    assert.equal(
      tenantScope.checkTenantScope({ tenant_id: "tenant-a" }, "tenant-a", false).allowed,
      true
    );
  });

  it("scrubs Peer-Stream, RPC-Token, empty-user Redis URLs, libpq DSN passwords, query tokens, and env assignments", () => {
    const raw = [
      "X-Peer-Stream-Secret: peer_secret_123456",
      "X-RPC-Token: rpc_tok_987654",
      "X-Nephis-Admin-Claim-V2: claim_abc_999",
      "redis://:redis_pass_xyz@10.0.0.1:6379/0",
      "host=pg.internal port=5432 user=mnemon password=pg_secret_val dbname=prod",
      "https://api.example.com/cb?token=tok_query_123&ok=1",
      "PEER_STREAM_SECRET=env_secret_777",
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
    ].join("\n");

    const scrubbed = scrubber.scrubSecretsInString(raw);
    for (const leaked of [
      "peer_secret_123456",
      "rpc_tok_987654",
      "claim_abc_999",
      "redis_pass_xyz",
      "pg_secret_val",
      "tok_query_123",
      "env_secret_777",
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
    ]) {
      assert.ok(!scrubbed.includes(leaked), `Secret leaked after scrubbing: ${leaked}`);
    }
  });

  it("fails closed in isToolInActiveFilter when ToolSuiteFilterResult contains an error", () => {
    const badFilter = filter.parseToolSuiteFilter(["--profile=nonexistent"], undefined, undefined);
    assert.ok(badFilter.error);
    assert.equal(filter.isToolInActiveFilter("nephis_whoami", badFilter), false);
    assert.equal(filter.isToolInActiveFilter("thanaton_create_lab_branch", badFilter), false);
  });
});
