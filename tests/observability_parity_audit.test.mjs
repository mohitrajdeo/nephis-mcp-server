import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");

async function loadPureTsModule(absPath) {
  const raw = fs.readFileSync(absPath, "utf8");
  const stripped = raw
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, "")
    .replace(/new\s+(Set|Map)<[^>]+>\(/g, "new $1(")
    .replace(/^(\s*(?:export\s+)?(?:const|let)\s+\w+)\s*:\s*[^=;\n]+(?=\s*[=;])/gm, "$1")
    .replace(/\)\s*:\s*(?:\{[^}]*\}|[^{=\n]+)\s*\{/g, ") {")
    .replace(/(\b\w+)\??\s*:\s*(?:Record<[^<>]+>(?:\s*\|\s*undefined)?|string\s*\|\s*undefined|string|number|boolean|unknown|Response|MongoQueryBuildOptions)(?=\s*[,)=])/g, "$1")
    .replace(/(\w)!\./g, "$1.");

  const tmpFile = path.join(
    os.tmpdir(),
    `nephis-obs-audit-${path.basename(absPath, ".ts")}-${process.pid}-${Date.now()}.mjs`
  );
  fs.writeFileSync(tmpFile, stripped, "utf8");
  try {
    return await import(pathToFileURL(tmpFile).href);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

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

describe("MCP Server Observability, Trace Tools & Security Guards Audit", () => {
  it("validateRequestId enforces strict allowlist and rejects traversal/control chars", () => {
    assert.deepEqual(guards.validateRequestId("mcp-550e8400-e29b-41d4-a716-446655440000"), {
      value: "mcp-550e8400-e29b-41d4-a716-446655440000",
    });
    assert.deepEqual(guards.validateRequestId("req:trace_1.2"), { value: "req:trace_1.2" });

    for (const bad of ["", "   ", "../admin", "req?foo=bar", "req&x=1", "req\nid", 12345, "a".repeat(129)]) {
      const res = guards.validateRequestId(bad);
      assert.ok(res.error, `Expected validateRequestId(${JSON.stringify(bad)}) to fail`);
    }
  });

  it("validateProjectIdentifier and validateBoundedInteger enforce safe bounds", () => {
    assert.deepEqual(guards.validateProjectIdentifier("proj_alpha-01"), { value: "proj_alpha-01" });
    assert.ok(guards.validateProjectIdentifier("../etc/passwd").error);
    assert.ok(guards.validateProjectIdentifier("proj with space").error);

    assert.deepEqual(guards.validateBoundedInteger(undefined, "limit", 1, 500), { value: undefined });
    assert.deepEqual(guards.validateBoundedInteger("50", "limit", 1, 500), { value: 50 });
    assert.ok(guards.validateBoundedInteger(0, "limit", 1, 500).error);
    assert.ok(guards.validateBoundedInteger(501, "limit", 1, 500).error);
    assert.ok(guards.validateBoundedInteger("12.5", "limit", 1, 500).error);
  });

  it("extractResponseWarnings merges header, journal-pending, and body warnings without duplicates", () => {
    const warnings = guards.extractResponseWarnings(
      {
        "X-Nephis-Warnings": "cache miss; slow upstream",
        "X-Journal-Pending": "1",
      },
      { warnings: ["slow upstream", { message: "quota at 90%" }] }
    );
    assert.deepEqual(warnings, [
      "cache miss",
      "slow upstream",
      "Event journal write pending; command provenance is spooled and not yet persisted.",
      "quota at 90%",
    ]);
  });

  it("sanitizeOutboundHeaders strips spoofable internal headers while preserving X-Request-ID and X-Admin-Secret", () => {
    const clean = guards.sanitizeOutboundHeaders({
      "X-Request-ID": "mcp-abc-123",
      "X-Admin-Secret": "adm-secret",
      "X-Tenant-ID": "spoofed-tenant",
      "X-Internal-Gateway-Secret": "spoofed",
    });
    assert.equal(clean["X-Request-ID"], "mcp-abc-123");
    assert.equal(clean["X-Admin-Secret"], "adm-secret");
    assert.equal(clean["X-Tenant-ID"], undefined);
    assert.equal(clean["X-Internal-Gateway-Secret"], undefined);
  });

  it("index.ts sends X-Request-ID on all 5 outbound HTTP helpers", () => {
    for (const fnName of [
      "callGatewayApi",
      "callThanatonApi",
      "callMnemonApi",
      "callEschatonApi",
      "probeGatewayRaw",
    ]) {
      const idx = indexSrc.indexOf(`async function ${fnName}(`);
      assert.ok(idx !== -1, `${fnName} not found`);
      const slice = indexSrc.slice(idx, idx + 2200);
      assert.match(slice, /ensureOutboundRequestId\(headers\)/, `${fnName} must set X-Request-ID via ensureOutboundRequestId`);
    }
  });

  it("index.ts registers nephis_trace_request and hardens nephis_recent_logs", () => {
    assert.match(indexSrc, /"nephis_trace_request"/);
    assert.match(indexSrc, /GET \/v1\/admin\/observability\/trace\?request_id=/);
    const traceCaseIdx = indexSrc.indexOf('case "nephis_trace_request":');
    assert.ok(traceCaseIdx !== -1, "case nephis_trace_request missing");
    const traceCase = indexSrc.slice(traceCaseIdx, traceCaseIdx + 900);
    assert.match(traceCase, /validateRequestId\(/);
    assert.match(traceCase, /\/v1\/admin\/observability\/trace\?/);
    assert.match(traceCase, /X-Admin-Secret/);

    const logsCaseIdx = indexSrc.indexOf('case "nephis_recent_logs":');
    assert.ok(logsCaseIdx !== -1, "case nephis_recent_logs missing");
    const logsCase = indexSrc.slice(logsCaseIdx, logsCaseIdx + 1250);
    assert.match(logsCase, /validateProjectIdentifier\(/);
    assert.match(logsCase, /validateBoundedInteger\(a\.limit,\s*"limit",\s*1,\s*500\)/);
    assert.match(logsCase, /\/api\/v1\/logs\/recent\?/);
  });

  it("index.ts attaches request_id, duration_ms, and warnings to tool results and structured errors", () => {
    assert.match(indexSrc, /function enrichToolResultWithTrace\(/);
    assert.match(indexSrc, /parsed\.request_id = requestId/);
    assert.match(indexSrc, /parsed\.duration_ms = durationMs/);
    assert.match(indexSrc, /parsed\.warnings = \[\.\.\.ctx\.warnings\]/);

    const catchIdx = indexSrc.lastIndexOf("if (err instanceof McpApiError)");
    const tail = indexSrc.slice(catchIdx, catchIdx + 1400);
    assert.match(tail, /request_id:/);
    assert.match(tail, /duration_ms:/);
    assert.match(tail, /warnings:/);
  });
});
