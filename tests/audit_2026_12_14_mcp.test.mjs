import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(MCP_ROOT, "..");

/**
 * Minimal zero-dependency TypeScript-to-ESM loader for pure helper modules
 * (tenant-scope.ts and security-guards.ts) so unit tests execute the actual
 * source code in offline Node 18 without tsc/tsx.
 */
async function loadPureTsModule(absPath) {
  const raw = fs.readFileSync(absPath, "utf8");
  const stripped = raw
    // Strip exported interfaces
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, "")
    // Strip generic type params on new Set<string>(...)
    .replace(/new\s+(Set|Map)<[^>]+>\(/g, "new $1(")
    // Strip variable type annotations: const/let name: Type = ...
    .replace(/^(\s*(?:export\s+)?(?:const|let)\s+\w+)\s*:\s*[^=;\n]+(?=\s*[=;])/gm, "$1")
    // Strip function return types (including inline object return types) before body '{'
    .replace(/\)\s*:\s*(?:\{[^}]*\}|[^{=\n]+)\s*\{/g, ") {")
    // Strip parameter type annotations inside function signatures (including Record<K, V> and unions)
    .replace(/(\b\w+)\??\s*:\s*(?:Record<[^<>]+>(?:\s*\|\s*undefined)?|string\s*\|\s*undefined|string|number|boolean|unknown|Response|MongoQueryBuildOptions)(?=\s*[,)=])/g, "$1")
    // Strip `as const` assertions
    .replace(/\s+as\s+const\b/g, "")
    // Strip non-null assertions (safe for our pure helper modules)
    .replace(/(\w)!\./g, "$1.");

  const tmpFile = path.join(
    os.tmpdir(),
    `nephis-audit-${path.basename(absPath, ".ts")}-${process.pid}-${Date.now()}.mjs`
  );
  fs.writeFileSync(tmpFile, stripped, "utf8");
  try {
    return await import(pathToFileURL(tmpFile).href);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

const tenantScope = await loadPureTsModule(path.join(MCP_ROOT, "src", "tenant-scope.ts"));
const guards = await loadPureTsModule(path.join(MCP_ROOT, "src", "security-guards.ts"));
const indexSrc = [
  "src/http.ts",
  "src/tools/index.ts",
  "src/tools/nephis.ts",
  "src/tools/thanaton.ts",
  "src/tools/mnemon.ts",
  "src/tools/eschaton.ts",
  "src/index.ts",
].map((rel) => fs.readFileSync(path.join(MCP_ROOT, rel), "utf8")).join("\n");
const gatewayMainGo = fs.readFileSync(path.join(REPO_ROOT, "nephis-gateway", "main.go"), "utf8");

describe("Runtime Unit Tests: tenant-scope.ts", () => {
  it("rejects non-string tenant_id values instead of bypassing scope", () => {
    for (const bad of [["victim"], { id: "victim" }, 12345, true]) {
      const res = tenantScope.checkTenantScope({ tenant_id: bad }, "tenant_a", false);
      assert.equal(res.allowed, false, `Expected non-string tenant_id ${JSON.stringify(bad)} to be rejected`);
      assert.match(res.reason, /expected a string/i);
    }
  });

  it("rejects raw and percent-encoded path traversal, whitespace, and control chars", () => {
    const payloads = [
      "../other",
      "tenant_a/../../victim",
      "tenant_a%2e%2e",
      "tenant_a%2Fvictim",
      "tenant_a%5cvictim",
      "tenant_a%00victim",
      "tenant_a\nvictim",
      "tenant_a victim",
      "tenant_a?x=1",
      "tenant_a#frag",
    ];
    for (const bad of payloads) {
      const scopeRes = tenantScope.checkTenantScope({ tenant_id: bad }, "tenant_a", true);
      assert.equal(scopeRes.allowed, false, `Expected '${bad}' to be rejected by checkTenantScope`);
      const idRes = tenantScope.validateTenantIdentifier(bad, "tenant_id");
      assert.ok(idRes.error, `Expected '${bad}' to be rejected by validateTenantIdentifier`);
    }
  });

  it("allows in-scope tenant, legacy, project, and branch IDs and blocks cross-tenant IDs", () => {
    for (const okId of ["t1", "t1-prod", "t1_dev", "mn_prj_t1_app", "br_t1_feat", "br_mn_prj_t1_feat"]) {
      assert.equal(tenantScope.checkTenantScope({ tenant_id: okId }, "t1", false).allowed, true, `Should allow ${okId}`);
    }
    assert.equal(tenantScope.checkTenantScope({ tenant_id: "t2" }, "t1", false).allowed, false);
    assert.equal(tenantScope.checkTenantScope({ tenant_id: "t1" }, undefined, false).allowed, false);
  });
});

describe("Runtime Unit Tests: security-guards.ts", () => {
  it("validateBaseUrl & validateHttpUrl enforce http/https and reject credentials or bad schemes", () => {
    assert.equal(
      guards.validateBaseUrl("https://gateway.example.com///", "https://fallback.test"),
      "https://gateway.example.com"
    );
    assert.equal(
      guards.validateBaseUrl("http://127.0.0.1:8080", "https://fallback.test", "127.0.0.1:8080"),
      "https://fallback.test"
    );
    assert.throws(() => guards.validateBaseUrl("file:///etc/passwd", "https://fallback.test"), /unsupported scheme/);
    assert.throws(() => guards.validateBaseUrl("https://user:pass@example.com", "https://fallback.test"), /credentials/);

    assert.ok(guards.validateHttpUrl("javascript:alert(1)", "webhook_url").error);
    assert.ok(guards.validateHttpUrl("https://u:p@hook.example.com", "webhook_url").error);
    assert.equal(guards.validateHttpUrl("https://hook.example.com/cb", "webhook_url").value, "https://hook.example.com/cb");
  });

  it("validateIdempotencyKey enforces length <=256 and rejects control characters", () => {
    assert.equal(guards.validateIdempotencyKey("idem-123").value, "idem-123");
    assert.ok(guards.validateIdempotencyKey("a".repeat(257)).error);
    assert.ok(guards.validateIdempotencyKey("bad\r\nheader").error);
    assert.ok(guards.validateIdempotencyKey("bad\x00key").error);
    assert.ok(guards.validateIdempotencyKey(42).error);
  });

  it("sanitizeOutboundHeaders strips spoofable internal headers case-insensitively", () => {
    const clean = guards.sanitizeOutboundHeaders({
      "x-tenant-id": "victim",
      "X-User-Tier": "enterprise",
      "X-Internal-Gateway": "1",
      "x-internal-gateway-secret": "leak",
      "x-nephis-admin-claim": "true",
      "X-Metered-By": "spoof",
      "X-Custom-Header": "keep",
    });
    assert.deepEqual(clean, { "X-Custom-Header": "keep" });
    assert.equal(guards.hasIdempotencyHeader({ "idempotency-key": "k1" }), true);
    assert.equal(guards.hasIdempotencyHeader({ "X-Idempotency-Key": "k2" }), true);
    assert.equal(guards.hasIdempotencyHeader({ "Content-Type": "application/json" }), false);
  });

  it("isGatewayPostRetrySafe only allows POST routes with server-side idempotency", () => {
    assert.equal(guards.isGatewayPostRetrySafe("/v1/cohorts/prewarm"), true);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/jobs/submit"), true);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/agent-env/up"), true);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/agent-env/env_1/checkpoint"), true);

    assert.equal(guards.isGatewayPostRetrySafe("/v1/auth/keys"), false);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/auth/stream-ticket"), false);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/telemetry/client-logs"), false);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/admin/profile"), false);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/cohorts/c1/teardown"), false);
    assert.equal(guards.isGatewayPostRetrySafe("/v1/cohorts/c1/slots/s1/reset"), false);
  });

  it("readResponseTextBounded enforces byte cap, cancels stream on overflow, and propagates real stream errors", async () => {
    // 1. Normal response
    const okRes = new Response(JSON.stringify({ ok: true }));
    const okOut = await guards.readResponseTextBounded(okRes, 1024);
    assert.equal(okOut.truncated, false);
    assert.equal(okOut.text, '{"ok":true}');

    // 2. Oversized stream cancels reader
    let cancelled = false;
    const bigStream = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(64).fill(65)); // 'A' * 64
      },
      cancel() {
        cancelled = true;
      },
    });
    const bigRes = new Response(bigStream);
    const bigOut = await guards.readResponseTextBounded(bigRes, 100);
    assert.equal(bigOut.truncated, true);
    assert.equal(bigOut.totalBytes, 100);
    assert.equal(cancelled, true);

    // 3. Mid-stream error MUST propagate (Zero-Fake Mandate)
    const errStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"partial":'));
        controller.error(new Error("ECONNRESET mid-body"));
      },
    });
    const errRes = new Response(errStream, { status: 200 });
    await assert.rejects(
      () => guards.readResponseTextBounded(errRes, 1024),
      /ECONNRESET mid-body/
    );
  });

  it("buildMongoShellQuery blocks JS/mongosh injection and supports all 6 schema actions", () => {
    // Injection via collection name is safely escaped inside db.getCollection(JSON.stringify(...))
    const escaped = guards.buildMongoShellQuery({
      collection: 'users").drop(); db.getCollection("x',
      action: "find",
      filter: { active: true },
      projection: { email: 1 },
    });
    assert.ok(escaped.query);
    assert.match(escaped.query, /^db\.getCollection\("users\\"\)\.drop\(\); db\.getCollection\(\\"x"\)\.find\(/);
    assert.match(escaped.query, /\{"email":1\}/);

    // Rejects invalid action & invalid collection
    assert.ok(guards.buildMongoShellQuery({ collection: "users", action: "drop" }).error);
    assert.ok(guards.buildMongoShellQuery({ collection: "$cmd", action: "find" }).error);
    assert.ok(guards.buildMongoShellQuery({ collection: "users", action: "insertMany", documents: "not-array" }).error);
    assert.ok(guards.buildMongoShellQuery({ collection: "users", action: "aggregate", pipeline: {} }).error);

    // Supports all 6 actions cleanly
    assert.equal(
      guards.buildMongoShellQuery({ collection: "items", action: "findOne", filter: { id: 1 } }).query,
      'db.getCollection("items").findOne({"id":1})'
    );
    assert.equal(
      guards.buildMongoShellQuery({ collection: "items", action: "insertMany", documents: [{ a: 1 }] }).query,
      'db.getCollection("items").insertMany([{"a":1}])'
    );
    assert.equal(
      guards.buildMongoShellQuery({ collection: "items", action: "aggregate", pipeline: [{ $limit: 5 }] }).query,
      'db.getCollection("items").aggregate([{"$limit":5}]).toArray()'
    );
    assert.equal(
      guards.buildMongoShellQuery({ collection: "items", action: "count", filter: { ok: true } }).query,
      'db.getCollection("items").countDocuments({"ok":true})'
    );
  });

  it("validateRlsExpression blocks SQLi and buildRlsPolicySql emits valid Postgres DDL per command", () => {
    assert.ok(guards.validateRlsExpression("true); DROP TABLE users; --").error);
    assert.ok(guards.validateRlsExpression("tenant_id = 'a' /* comment */").error);
    assert.ok(guards.validateRlsExpression("tenant_id = $$x$$").error);
    assert.ok(guards.validateRlsExpression("(tenant_id = 'a'").error);
    assert.ok(guards.validateRlsExpression("tenant_id = 'unterminated").error);

    const valid = guards.validateRlsExpression("tenant_id = current_setting('app.current_tenant', true)");
    assert.ok(valid.value);

    const selectSql = guards.buildRlsPolicySql("orders", "p_sel", "SELECT", valid.value);
    assert.match(selectSql, /FOR SELECT USING \(/);
    assert.doesNotMatch(selectSql, /WITH CHECK/);

    const deleteSql = guards.buildRlsPolicySql("orders", "p_del", "DELETE", valid.value);
    assert.match(deleteSql, /FOR DELETE USING \(/);
    assert.doesNotMatch(deleteSql, /WITH CHECK/);

    const insertSql = guards.buildRlsPolicySql("orders", "p_ins", "INSERT", valid.value);
    assert.match(insertSql, /FOR INSERT WITH CHECK \(/);
    assert.doesNotMatch(insertSql, /USING \(/);

    const updateSql = guards.buildRlsPolicySql("orders", "p_upd", "UPDATE", valid.value);
    assert.match(updateSql, /FOR UPDATE USING \(.*\) WITH CHECK \(/);
  });

  it("validateQdrantPath rejects traversal, relative paths, and control characters", () => {
    assert.equal(guards.validateQdrantPath("/collections/kb_docs/points/search").value, "/collections/kb_docs/points/search");
    for (const bad of ["collections/x", "/collections/../admin", "//evil.com/x", "/a\\b", "/a%2e%2e/b", "/a b"]) {
      assert.ok(guards.validateQdrantPath(bad).error, `Expected Qdrant path '${bad}' to be rejected`);
    }
  });
});

describe("Source & Gateway Contract Audits: mcp-server/src/index.ts", () => {
  it("routes all 20 gateway-native nephis_* tools through callGatewayApi (never callThanatonApi)", () => {
    const gatewayTools = [
      "nephis_agent_env_up",
      "nephis_agent_checkpoint",
      "nephis_agent_rollback",
      "nephis_agent_speculate",
      "nephis_prewarm_cohort",
      "nephis_get_cohort",
      "nephis_cohort_fleet",
      "nephis_cohort_slot_action",
      "nephis_teardown_cohort",
      "nephis_submit_job",
      "nephis_get_job",
      "nephis_jobs_leaderboard",
      "nephis_runtime_profile",
      "nephis_list_mesh_nodes",
      "nephis_list_api_keys",
      "nephis_create_api_key",
      "nephis_revoke_api_key",
      "nephis_issue_stream_ticket",
      "nephis_github_list_repos",
      "nephis_github_list_branches",
    ];
    for (const tool of gatewayTools) {
      const start = indexSrc.indexOf(`case "${tool}":`);
      assert.ok(start !== -1, `Handler for ${tool} not found`);
      const nextCase = indexSrc.indexOf("\n      case ", start + 1);
      const block = indexSrc.slice(start, nextCase > start ? nextCase : start + 1200);
      assert.match(block, /callGatewayApi\(/, `${tool} must call callGatewayApi`);
      assert.doesNotMatch(block, /callThanatonApi\(/, `${tool} must not call callThanatonApi`);
    }
  });

  it("honors NEPHIS_GATEWAY_URL in resolveGatewayUrl()", () => {
    const fnStart = indexSrc.indexOf("function resolveGatewayUrl()");
    const fnSlice = indexSrc.slice(fnStart, fnStart + 400);
    assert.match(fnSlice, /process\.env\.NEPHIS_GATEWAY_URL/);
  });

  it("propagates McpApiError through isHttpApiError and never swallows 2xx stream errors in parseApiResponse", () => {
    const isErrStart = indexSrc.indexOf("function isHttpApiError(");
    const isErrSlice = indexSrc.slice(isErrStart, isErrStart + 350);
    assert.match(isErrSlice, /!\(err instanceof McpApiError\)/);

    const parseStart = indexSrc.indexOf("async function parseApiResponse(");
    const parseSlice = indexSrc.slice(parseStart, parseStart + 2200);
    assert.doesNotMatch(parseSlice, /res\.text\(\)\.catch\(/);
    assert.match(parseSlice, /readResponseTextBounded\(/);
    assert.match(parseSlice, /rawBodyTruncated/);
  });

  it("restricts fallback routes to 404/405 and auto-provision ignores to 409 only", () => {
    for (const tool of ["thanaton_list_sandboxes", "mnemon_create_snapshot", "mnemon_list_snapshots"]) {
      const start = indexSrc.indexOf(`case "${tool}":`);
      const nextCase = indexSrc.indexOf("\n      case ", start + 1);
      const block = indexSrc.slice(start, nextCase);
      assert.match(block, /statusCode !== 404 && .*statusCode !== 405/, `${tool} must only fallback on 404/405`);
    }

    for (const tool of ["mnemon_redis_command", "mnemon_mongo_query", "mnemon_vector_search", "mnemon_vector_upsert", "mnemon_sqlite_query"]) {
      const start = indexSrc.indexOf(`case "${tool}":`);
      const nextCase = indexSrc.indexOf("\n      case ", start + 1);
      const block = indexSrc.slice(start, nextCase);
      assert.doesNotMatch(block, /\}\s*catch\s*\{\s*\}/, `${tool} must not have bare catch {} on auto-provision`);
      assert.match(block, /statusCode === 409/, `${tool} must only ignore 409 on auto-provision`);
    }
  });

  it("aligns nephis_issue_stream_ticket with gateway scopes including cdc:stream and forwards admin headers", () => {
    assert.match(indexSrc, /enum:\s*\["\*",\s*"logs:stream",\s*"telemetry:stream",\s*"cdc:stream"\]/);
    assert.match(gatewayMainGo, /\/v1\/auth\/stream-ticket/);
    const start = indexSrc.indexOf('case "nephis_issue_stream_ticket":');
    const nextCase = indexSrc.indexOf("\n      case ", start + 1);
    const block = indexSrc.slice(start, nextCase);
    assert.match(block, /"cdc:stream"/);
    assert.match(block, /X-Admin-Secret/);
    assert.match(block, /X-Admin-Key/);
  });

  it("fixes eschaton_execute_routed recommended_backend and removes stale thanaton_microvm text", () => {
    const start = indexSrc.indexOf('case "eschaton_execute_routed":');
    const nextCase = indexSrc.indexOf("\n      case ", start + 1);
    const block = indexSrc.slice(start, nextCase);
    assert.match(block, /preflight\?\.recommended_backend/);
    assert.doesNotMatch(block, /thanaton_microvm/);
  });

  it("preserves ENABLED_TOOLS count (120 total / 4 admin fleet tools)", () => {
    const enabledStart = indexSrc.indexOf("const ENABLED_TOOLS = new Set<string>([");
    const enabledEnd = indexSrc.indexOf("]);", enabledStart);
    const entries = indexSrc.slice(enabledStart, enabledEnd).match(/"[a-z0-9_]+"/g) || [];
    assert.equal(entries.length, 120, `Expected 120 enabled tools, got ${entries.length}`);

    const adminStart = indexSrc.indexOf("const ADMIN_FLEET_TOOLS = new Set<string>([");
    const adminEnd = indexSrc.indexOf("]);", adminStart);
    const adminEntries = indexSrc.slice(adminStart, adminEnd).match(/"[a-z0-9_]+"/g) || [];
    assert.equal(adminEntries.length, 4, `Expected 4 admin fleet tools, got ${adminEntries.length}`);
  });

  it("uses atomic PID+random temp file in saveCredentials and clears timer in ensureTenantIdentity", () => {
    const saveStart = indexSrc.indexOf("function saveCredentials(");
    const saveSlice = indexSrc.slice(saveStart, saveStart + 650);
    assert.doesNotMatch(saveSlice, /"credentials\.tmp"/);
    assert.match(saveSlice, /process\.pid/);
    assert.match(saveSlice, /randomBytes/);

    const ensureStart = indexSrc.indexOf("async function ensureTenantIdentity()");
    const ensureSlice = indexSrc.slice(ensureStart, ensureStart + 900);
    assert.match(ensureSlice, /clearTimeout\(timer\)/);
  });
});
