import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");

function stripTsToJs(raw) {
  return raw
    .replace(/export\s+type\s+\w+\s*=\s*[^;]+;/g, "")
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, "")
    .replace(/\s+as\s+const\b/g, "")
    .replace(/\s+as\s+(?:Record<[^<>]+>|(?:LabProfile|FrontendMode|GraderMode|string|number|boolean|unknown|any)\b)/g, "")
    .replace(/new\s+(Set|Map)<[^>]+>\(/g, "new $1(")
    .replace(/^(\s*(?:export\s+)?(?:const|let)\s+\w+)\s*:\s*[^=;\n]+(?=\s*[=;])/gm, "$1")
    .replace(/\)\s*:\s*(?:\{[^}]*\}|[^{=\n]+)\s*\{/g, ") {")
    .replace(
      /(\b\w+)\??\s*:\s*(?:Record<[^<>]+>(?:\s*\|\s*undefined)?|string\s*\|\s*undefined|string|number|boolean|unknown|Response|MongoQueryBuildOptions|CourseLabHttpRequest)(?=\s*[,)=])/g,
      "$1"
    )
    .replace(/(\w)!\./g, "$1.");
}

async function loadCourseLabsModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-mcp-redteam-"));
  const secSrc = fs.readFileSync(path.join(MCP_ROOT, "src", "security-guards.ts"), "utf8");
  const labSrc = fs.readFileSync(path.join(MCP_ROOT, "src", "course-labs.ts"), "utf8");

  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
  fs.writeFileSync(path.join(tmpDir, "security-guards.js"), stripTsToJs(secSrc), "utf8");
  fs.writeFileSync(path.join(tmpDir, "course-labs.js"), stripTsToJs(labSrc), "utf8");

  try {
    const guards = await import(pathToFileURL(path.join(tmpDir, "security-guards.js")).href);
    const courseLabs = await import(pathToFileURL(path.join(tmpDir, "course-labs.js")).href);
    return { guards, courseLabs };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const { guards, courseLabs } = await loadCourseLabsModules();

const MALICIOUS_FILES_DIFF_PATHS = [
  "../secret.py",
  "src/../../etc/passwd",
  "/etc/passwd",
  "app.py\x00.txt",
  "src\r\n/evil.py",
  "..\\windows\\win.ini",
  "%2e%2e/secret.py",
  "%2fetc%2fpasswd",
  "~/ssh/id_rsa",
  "C:\\Windows\\System32\\cmd.exe",
  "__proto__/pollute.js",
  "src/__proto__/x.js",
  "constructor/payload.js",
  "a/prototype/b.js",
  ".git/config",
  "node_modules/evil/index.js",
  ".grader/rubric.py",
  "grader/solution.py",
  " leading-space.py",
  "",
];

describe("MCP Course Labs Red-Team Validation (src/course-labs.ts)", () => {
  it("rejects invalid lab_profile on create and autofreeze", () => {
    for (const bad of ["microvm", "firecracker", "shared", "../dedicated", 42, {}, []]) {
      const cRes = courseLabs.buildCreateLabBranchRequest({ lab_id: "lab-1", lab_profile: bad });
      assert.ok(cRes.error && !cRes.request, `create must reject lab_profile=${JSON.stringify(bad)}`);

      const aRes = courseLabs.buildAutofreezeRequest({ lab_id: "lab-1", branch: "b1", lab_profile: bad });
      assert.ok(aRes.error && !aRes.request, `autofreeze must reject lab_profile=${JSON.stringify(bad)}`);
    }
  });

  it("rejects invalid grader_mode and frontend_mode on grade", () => {
    for (const badGrader of ["shell", "eval", "docker", "   ", 123, {}]) {
      const res = courseLabs.buildGradeLabBranchRequest({
        lab_id: "lab-1",
        branch: "b1",
        grader_mode: badGrader,
      });
      assert.ok(res.error && !res.request, `grade must reject grader_mode=${JSON.stringify(badGrader)}`);
    }

    for (const badFrontend of ["iframe", "nextjs", "vm", 99, []]) {
      const res = courseLabs.buildGradeLabBranchRequest({
        lab_id: "lab-1",
        branch: "b1",
        frontend_mode: badFrontend,
      });
      assert.ok(res.error && !res.request, `grade must reject frontend_mode=${JSON.stringify(badFrontend)}`);
    }

    // Valid grader_mode & frontend_mode pass
    const ok = courseLabs.buildGradeLabBranchRequest({
      lab_id: "lab-1",
      branch: "b1",
      grader_mode: "external_diff",
      frontend_mode: "browser_react",
    });
    assert.ok(!ok.error && ok.request);
    assert.equal(ok.request.body.grader_mode, "external_diff");
    assert.equal(ok.request.body.frontend_mode, "browser_react");
  });

  it("rejects empty, whitespace, and traversal lab_id / branch / project_id across all 7 course-lab tools", () => {
    const badIds = ["", "   ", "../escape", "lab/../../admin", "id\x00null", "id%2e%2e", null, undefined];

    for (const bad of badIds) {
      assert.ok(courseLabs.buildCreateLabBranchRequest({ lab_id: bad }).error);
      assert.ok(courseLabs.buildResetLabBranchRequest({ lab_id: bad, branch: "b1" }).error);
      assert.ok(courseLabs.buildResetLabBranchRequest({ lab_id: "lab-1", branch: bad }).error);
      assert.ok(courseLabs.buildGradeLabBranchRequest({ lab_id: bad, branch: "b1" }).error);
      assert.ok(courseLabs.buildGradeLabBranchRequest({ lab_id: "lab-1", branch: bad }).error);
      assert.ok(courseLabs.buildFreezeLabBranchRequest({ lab_id: bad, branch: "b1" }).error);
      assert.ok(courseLabs.buildFreezeLabBranchRequest({ lab_id: "lab-1", branch: bad }).error);
      assert.ok(courseLabs.buildAutofreezeRequest({ lab_id: "lab-1", branch: bad }).error);
      assert.ok(courseLabs.buildWarmSchemaPoolRequest({ project_id: bad }).error);
      assert.ok(courseLabs.buildSchemaPoolStatusRequest({ project_id: bad }).error);
    }
  });

  it("rejects files_diff path traversal, prototype pollution, and oversized payloads across all diff-accepting tools", () => {
    const builders = [
      (diff) => courseLabs.buildCreateLabBranchRequest({ lab_id: "lab-1", files_diff: diff }),
      (diff) => courseLabs.buildResetLabBranchRequest({ lab_id: "lab-1", branch: "b1", files_diff: diff }),
      (diff) => courseLabs.buildGradeLabBranchRequest({ lab_id: "lab-1", branch: "b1", files_diff: diff }),
      (diff) => courseLabs.buildFreezeLabBranchRequest({ lab_id: "lab-1", branch: "b1", files_diff: diff }),
      (diff) => courseLabs.buildAutofreezeRequest({ lab_id: "lab-1", branch: "b1", files_diff: diff }),
    ];

    for (const badPath of MALICIOUS_FILES_DIFF_PATHS) {
      const diffObj = Object.create(null);
      diffObj[badPath] = "evil";
      for (const build of builders) {
        const res = build(diffObj);
        assert.ok(res.error && !res.request, `Must reject files_diff path ${JSON.stringify(badPath)}`);
      }
    }

    // JSON-parsed __proto__ own property
    const protoPayload = JSON.parse('{"__proto__": "polluted"}');
    for (const build of builders) {
      const res = build(protoPayload);
      assert.ok(res.error && !res.request, "Must reject JSON-parsed __proto__ key");
    }

    // Oversized > 10 MiB payload
    const oversized = { "src/big.txt": "X".repeat(10 * 1024 * 1024 + 1) };
    assert.ok(courseLabs.buildGradeLabBranchRequest({ lab_id: "lab-1", branch: "b1", files_diff: oversized }).error);

    // > 500 entries
    const tooMany = {};
    for (let i = 0; i < 501; i++) tooMany[`src/f_${i}.py`] = "pass";
    assert.ok(courseLabs.buildGradeLabBranchRequest({ lab_id: "lab-1", branch: "b1", files_diff: tooMany }).error);
  });

  it("propagates valid Idempotency-Key and rejects control-char or oversized Idempotency-Key", () => {
    const ok = courseLabs.buildGradeLabBranchRequest({
      lab_id: "lab-1",
      branch: "b1",
      idempotency_key: "mcp-idem-grade-001",
    });
    assert.ok(!ok.error && ok.request);
    assert.equal(ok.request.headers["Idempotency-Key"], "mcp-idem-grade-001");

    for (const badKey of ["bad\r\nX-Injected: 1", "bad\x00key", "k".repeat(257), 12345]) {
      const bad = courseLabs.buildCreateLabBranchRequest({ lab_id: "lab-1", idempotency_key: badKey });
      assert.ok(bad.error && !bad.request, `Must reject idempotency_key=${JSON.stringify(badKey)}`);
    }
  });
});

describe("MCP Course Labs Real Loopback Upstream 4xx/5xx Error Surfacing", () => {
  let server;
  let baseUrl;
  let nextResp = { status: 200, headers: { "Content-Type": "application/json" }, body: '{"ok":true}' };

  before(async () => {
    server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(nextResp.status, nextResp.headers);
        res.end(nextResp.body);
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    nextResp = { status: 200, headers: { "Content-Type": "application/json" }, body: '{"ok":true}' };
  });

  async function dispatchToLoopback(built) {
    assert.ok(!built.error && built.request, `Unexpected builder error: ${built.error}`);
    const req = built.request;
    const headers = guards.sanitizeOutboundHeaders({
      "Content-Type": "application/json",
      ...req.headers,
    });
    const res = await fetch(`${baseUrl}${req.endpoint}`, {
      method: req.method,
      headers,
      body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
    });
    const { text } = await guards.readResponseTextBounded(res, guards.MAX_ERROR_BODY_BYTES);
    if (!res.ok) {
      const retryAfterHeader = res.headers.get("retry-after");
      const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : undefined;
      return {
        isError: true,
        status_code: res.status,
        retry_after: Number.isFinite(retryAfter) ? retryAfter : undefined,
        raw_body: text,
      };
    }
    try {
      return { isError: false, status_code: res.status, data: JSON.parse(text) };
    } catch {
      return { isError: true, status_code: res.status, error_code: "INVALID_JSON", raw_body: text };
    }
  }

  it("surfaces real upstream 401, 403, 429 Retry-After, 500, 501 FEATURE_DISABLED, and malformed JSON without synthetic ok: true", async () => {
    const cases = [
      { status: 401, headers: { "Content-Type": "application/json" }, body: '{"error_code":"UNAUTHORIZED"}' },
      { status: 403, headers: { "Content-Type": "application/json" }, body: '{"error_code":"FORBIDDEN"}' },
      { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "33" }, body: '{"error_code":"RATE_LIMITED"}' },
      { status: 500, headers: { "Content-Type": "application/json" }, body: '{"error_code":"INTERNAL_ERROR"}' },
      { status: 501, headers: { "Content-Type": "application/json" }, body: '{"error_code":"FEATURE_DISABLED"}' },
    ];

    for (const c of cases) {
      nextResp = c;
      const built = courseLabs.buildGradeLabBranchRequest({
        lab_id: "lab-redteam",
        branch: "student-1",
        grader_mode: "pytest",
        idempotency_key: `idem-${c.status}`,
      });
      const out = await dispatchToLoopback(built);
      assert.equal(out.isError, true, `HTTP ${c.status} must surface isError=true`);
      assert.equal(out.status_code, c.status);
      assert.equal(out.data?.ok, undefined, "Must never return synthetic ok: true on error");
      if (c.status === 429) {
        assert.equal(out.retry_after, 33);
      }
      if (c.status === 501) {
        assert.ok(out.raw_body.includes("FEATURE_DISABLED"));
      }
    }

    // Malformed JSON on 200 OK must also surface error
    nextResp = { status: 200, headers: { "Content-Type": "application/json" }, body: "{not-json" };
    const builtBadJson = courseLabs.buildSchemaPoolStatusRequest({ project_id: "proj-1" });
    const badJsonOut = await dispatchToLoopback(builtBadJson);
    assert.equal(badJsonOut.isError, true);
    assert.equal(badJsonOut.error_code, "INVALID_JSON");
  });
});
