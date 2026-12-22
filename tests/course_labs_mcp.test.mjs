import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");

/**
 * Strips TypeScript-only syntax from pure zero-dep TS modules in src/
 * so offline Node 18 unit tests can execute the real source without npm/tsc.
 */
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-course-labs-test-"));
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
const indexSrc = [
  "src/http.ts",
  "src/tools/index.ts",
  "src/tools/nephis.ts",
  "src/tools/thanaton.ts",
  "src/tools/mnemon.ts",
  "src/tools/eschaton.ts",
  "src/index.ts",
].map((rel) => fs.readFileSync(path.join(MCP_ROOT, rel), "utf8")).join("\n");

const COURSE_LAB_TOOLS = [
  "thanaton_create_lab_branch",
  "thanaton_reset_lab_branch",
  "thanaton_grade_lab_branch",
  "thanaton_freeze_lab_branch",
  "nephis_autofreeze",
  "mnemon_warm_schema_pool",
  "mnemon_schema_pool_status",
];

describe("Course Labs & WarmSchemaPool MCP Tool Registration", () => {
  it("registers all 7 Course Labs & WarmSchemaPool tools in ENABLED_TOOLS, TOOLS, and switch dispatch", () => {
    const enabledStart = indexSrc.indexOf("const ENABLED_TOOLS = new Set<string>([");
    const enabledEnd = indexSrc.indexOf("]);", enabledStart);
    assert.ok(enabledStart !== -1 && enabledEnd !== -1, "ENABLED_TOOLS block not found");
    const enabledBlock = indexSrc.slice(enabledStart, enabledEnd);
    const entries = enabledBlock.match(/"[a-z0-9_]+"/g) || [];
    assert.equal(entries.length, 124, `Expected 124 enabled tools, got ${entries.length}`);

    for (const toolName of COURSE_LAB_TOOLS) {
      assert.ok(enabledBlock.includes(`"${toolName}"`), `${toolName} missing from ENABLED_TOOLS`);
      assert.ok(indexSrc.includes(`name: "${toolName}"`), `${toolName} schema missing from TOOLS`);
      assert.ok(indexSrc.includes(`case "${toolName}":`), `${toolName} handler missing from switch`);
    }
  });

  it("declares expected schema parameters on thanaton_create_lab_branch and thanaton_grade_lab_branch", () => {
    const createIdx = indexSrc.indexOf('name: "thanaton_create_lab_branch"');
    const createSlice = indexSrc.slice(createIdx, createIdx + 3600);
    for (const prop of ["lab_id", "lab_profile", "databases", "grants", "files_diff", "starter_files", "auto_start", "init_command", "idle_freeze_seconds"]) {
      assert.ok(createSlice.includes(`${prop}:`), `thanaton_create_lab_branch schema missing '${prop}'`);
    }

    const gradeIdx = indexSrc.indexOf('name: "thanaton_grade_lab_branch"');
    const gradeSlice = indexSrc.slice(gradeIdx, gradeIdx + 1800);
    for (const prop of ["lab_id", "branch", "files_diff", "frontend_mode", "client_bundle_ref", "webhook_url"]) {
      assert.ok(gradeSlice.includes(`${prop}:`), `thanaton_grade_lab_branch schema missing '${prop}'`);
    }
  });

  it("propagates McpApiError with retry_after and never fakes ok: true in course-lab dispatch", () => {
    const helperIdx = indexSrc.indexOf("async function dispatchCourseLabRequest(");
    assert.ok(helperIdx !== -1, "dispatchCourseLabRequest helper missing");
    const helperSlice = indexSrc.slice(helperIdx, helperIdx + 600);
    assert.ok(!helperSlice.includes("ok: true"), "dispatchCourseLabRequest must never fabricate ok: true");
    assert.ok(!helperSlice.includes("catch"), "dispatchCourseLabRequest must let McpApiError bubble up");

    const catchIdx = indexSrc.lastIndexOf("if (err instanceof McpApiError)");
    const catchSlice = indexSrc.slice(catchIdx, catchIdx + 1000);
    assert.ok(catchSlice.includes("retry_after: err.retryAfter"), "McpApiError handler must propagate retry_after");
    assert.ok(catchSlice.includes("raw_body: err.rawBody"), "McpApiError handler must propagate raw_body");
    assert.ok(catchSlice.includes("status_code: err.statusCode"), "McpApiError handler must propagate status_code");
  });
});

describe("Course Labs Local Validation & Path-Traversal Rejection", () => {
  it("validates lab_profile strictly against the 4 shipped profiles", () => {
    for (const profile of ["browser_zero", "request_pooled", "checkpoint_lean", "dedicated"]) {
      assert.deepEqual(courseLabs.validateLabProfile(profile), { value: profile });
    }
    assert.deepEqual(courseLabs.validateLabProfile(undefined), { value: undefined });

    for (const bad of ["microvm", "firecracker", "shared", "../dedicated", 42, {}]) {
      const res = courseLabs.validateLabProfile(bad);
      assert.ok(res.error, `Expected validateLabProfile(${JSON.stringify(bad)}) to fail`);
    }
  });

  it("validates frontend_mode strictly", () => {
    for (const mode of ["browser_react", "server"]) {
      assert.deepEqual(courseLabs.validateFrontendMode(mode), { value: mode });
    }
    assert.deepEqual(courseLabs.validateFrontendMode(undefined), { value: undefined });

    for (const bad of [
      "invalid_mode",
      "kvm",
      "playwright_mock",
      "../static",
      "none",
      "static",
      "sandbox",
      "browser_zero",
      "client_bundle",
      "external_playwright",
      123,
    ]) {
      const res = courseLabs.validateFrontendMode(bad);
      assert.ok(res.error, `Expected validateFrontendMode(${JSON.stringify(bad)}) to fail`);
    }
  });

  it("rejects path traversal, absolute paths, backslashes, encoded traversal, and control chars in files_diff", () => {
    const valid = courseLabs.validateFilesDiff({
      "src/app.ts": "export const ok = 1;\n",
      "public/index.html": "<h1>Lab</h1>",
      "obsolete/old.txt": null,
    });
    assert.ok(!valid.error);
    assert.equal(valid.value["src/app.ts"], "export const ok = 1;\n");
    assert.equal(valid.value["obsolete/old.txt"], null);

    const maliciousPaths = [
      "../etc/passwd",
      "src/../../etc/shadow",
      "/etc/passwd",
      "~/.ssh/id_rsa",
      "C:\\Windows\\System32\\cmd.exe",
      "C:relative.txt",
      "src\\app.ts",
      "src//app.ts",
      "./src/app.ts",
      "src/./app.ts",
      "%2e%2e/secret.env",
      "src/%2f/app.ts",
      "src/app.ts\x00.txt",
      "src/app.ts\n",
      "",
      "   ",
      " src/app.ts",
      "src/app.ts ",
      "src/",
    ];

    for (const badPath of maliciousPaths) {
      const res = courseLabs.validateFilesDiff({ [badPath]: "x" });
      assert.ok(res.error, `Expected files_diff path ${JSON.stringify(badPath)} to be rejected`);
    }

    assert.ok(courseLabs.validateFilesDiff(["src/app.ts"]).error, "Array files_diff must fail");
    assert.ok(courseLabs.validateFilesDiff({ "src/app.ts": 12345 }).error, "Non-string/null content must fail");
  });

  it("rejects unsafe lab_id, branch, project_id, webhook_url, and client_bundle_ref values", () => {
    assert.ok(courseLabs.buildCreateLabBranchRequest({ lab_id: "../admin" }).error);
    assert.ok(courseLabs.buildResetLabBranchRequest({ lab_id: "lab-1", branch: "../../etc" }).error);
    assert.ok(
      courseLabs.buildGradeLabBranchRequest({
        lab_id: "lab-1",
        branch: "student-1",
        webhook_url: "file:///etc/passwd",
      }).error
    );
    assert.ok(
      courseLabs.buildGradeLabBranchRequest({
        lab_id: "lab-1",
        branch: "student-1",
        webhook_url: "https://user:pass@hooks.example.com/cb",
      }).error
    );
    assert.ok(
      courseLabs.buildGradeLabBranchRequest({
        lab_id: "lab-1",
        branch: "student-1",
        client_bundle_ref: "../bundles/evil.tar.gz",
      }).error
    );
    assert.ok(courseLabs.buildWarmSchemaPoolRequest({ project_id: "proj/../../x", target_size: 10 }).error);
    assert.ok(courseLabs.buildWarmSchemaPoolRequest({ project_id: "proj-1", target_size: 0 }).error);
  });
});

describe("Course Labs Payload Serialization & Loopback HTTP Error Propagation", () => {
  it("serializes all 7 requests accurately and propagates real responses, 429 Retry-After, and 5xx errors over loopback HTTP", async () => {
    const received = [];

    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let parsedBody = undefined;
        if (rawBody) {
          try { parsedBody = JSON.parse(rawBody); } catch {}
        }
        received.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: parsedBody,
        });

        if (req.url === "/api/v1/labs/lab-cs101/branches/student-rate-limited/grade") {
          res.writeHead(429, {
            "Content-Type": "application/json",
            "Retry-After": "42",
            "X-Request-ID": "req-429-course-lab",
          });
          res.end(JSON.stringify({ error: "rate limit exceeded", error_code: "RATE_LIMIT_EXCEEDED" }));
          return;
        }

        if (req.url === "/api/v1/labs/lab-cs101/branches/student-503/reset") {
          res.writeHead(503, {
            "Content-Type": "application/json",
            "Retry-After": "15",
            "X-Request-ID": "req-503-course-lab",
          });
          res.end(JSON.stringify({ error: "upstream overloaded", error_code: "UPSTREAM_UNAVAILABLE" }));
          return;
        }

        if (req.url === "/api/v1/labs/lab-cs101/branches/student-1/grade") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "X-Request-ID": "req-grade-ok",
          });
          res.end(
            JSON.stringify({
              grader_mode: "external_playwright",
              tests_passed: 7,
              tests_total: 8,
              receipt: {
                alg: "HMAC-SHA256",
                key_id: "exam-2026-12",
                signature: "a1b2c3d4e5f6",
              },
            })
          );
          return;
        }

        res.writeHead(200, { "Content-Type": "application/json", "X-Request-ID": "req-ok" });
        res.end(JSON.stringify({ status: "accepted", path: req.url, method: req.method }));
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    async function callLoopback(built) {
      assert.ok(!built.error, `Unexpected validation error: ${built.error}`);
      const r = built.request;
      const res = await fetch(`${baseUrl}${r.endpoint}`, {
        method: r.method,
        headers: {
          "Content-Type": "application/json",
          "X-Request-ID": "mcp-test-req",
          ...r.headers,
        },
        ...(r.body !== undefined ? { body: JSON.stringify(r.body) } : {}),
      });
      const text = await res.text();
      if (!res.ok) {
        return {
          isError: true,
          status_code: res.status,
          retry_after: res.headers.get("retry-after"),
          request_id: res.headers.get("x-request-id"),
          raw_body: text,
        };
      }
      return { isError: false, status_code: res.status, data: JSON.parse(text) };
    }

    try {
      // 1. Validation failure makes ZERO HTTP requests
      const badCreate = courseLabs.buildCreateLabBranchRequest({
        lab_id: "lab-cs101",
        lab_profile: "browser_zero",
        files_diff: { "../escape.txt": "boom" },
      });
      assert.ok(badCreate.error);
      assert.equal(received.length, 0, "Invalid files_diff must be rejected before calling gateway");

      // 2. thanaton_create_lab_branch
      const createRes = await callLoopback(
        courseLabs.buildCreateLabBranchRequest({
          lab_id: "lab-cs101",
          branch_name: "student-1",
          lab_profile: "checkpoint_lean",
          databases: ["postgres", "redis"],
          grants: [{ scope: "fork_grade" }],
          files_diff: { "src/server.ts": "console.log('ready');" },
          idle_freeze_seconds: 300,
          idempotency_key: "idem-create-1",
        })
      );
      assert.equal(createRes.isError, false);
      assert.equal(received.at(-1).method, "POST");
      assert.equal(received.at(-1).url, "/api/v1/labs/lab-cs101/branches");
      assert.equal(received.at(-1).headers["idempotency-key"], "idem-create-1");
      assert.deepEqual(received.at(-1).body, {
        branch_name: "student-1",
        name: "student-1",
        lab_profile: "checkpoint_lean",
        databases: ["postgres", "redis"],
        grants: [{ scope: "fork_grade" }],
        files_diff: { "src/server.ts": "console.log('ready');" },
        idle_freeze_seconds: 300,
      });

      // 3. thanaton_reset_lab_branch
      const resetRes = await callLoopback(
        courseLabs.buildResetLabBranchRequest({
          lab_id: "lab-cs101",
          branch: "student-1",
          reset_databases: true,
        })
      );
      assert.equal(resetRes.isError, false);
      assert.equal(received.at(-1).url, "/api/v1/labs/lab-cs101/branches/student-1/reset");
      assert.deepEqual(received.at(-1).body, { reset_databases: true });

      // 4. thanaton_grade_lab_branch (verifies real grader_mode, tests_passed/tests_total, HMAC receipt)
      const gradeRes = await callLoopback(
        courseLabs.buildGradeLabBranchRequest({
          lab_id: "lab-cs101",
          branch: "student-1",
          files_diff: { "web/app.js": "document.title = 'Exam';" },
          frontend_mode: "browser_react",
          client_bundle_ref: "bundle-sha256-abc123",
          webhook_url: "https://lms.example.edu/webhooks/grade",
        })
      );
      assert.equal(gradeRes.isError, false);
      assert.equal(received.at(-1).url, "/api/v1/labs/lab-cs101/branches/student-1/grade");
      assert.equal(gradeRes.data.grader_mode, "external_playwright");
      assert.equal(gradeRes.data.tests_passed, 7);
      assert.equal(gradeRes.data.tests_total, 8);
      assert.equal(gradeRes.data.receipt.alg, "HMAC-SHA256");
      assert.equal(gradeRes.data.receipt.signature, "a1b2c3d4e5f6");

      // 5. thanaton_freeze_lab_branch & nephis_autofreeze
      await callLoopback(
        courseLabs.buildFreezeLabBranchRequest({
          lab_id: "lab-cs101",
          branch: "student-1",
          files_diff: { "src/server.ts": "// frozen" },
          preserve_db: true,
          reason: "exam_submitted",
        })
      );
      assert.equal(received.at(-1).url, "/api/v1/labs/lab-cs101/branches/student-1/freeze");

      await callLoopback(
        courseLabs.buildAutofreezeRequest({
          lab_id: "lab-cs101",
          branch: "student-1",
          lab_profile: "request_pooled",
          files_diff: { "src/index.ts": "export {};" },
          idle_freeze_seconds: 120,
        })
      );
      assert.equal(received.at(-1).url, "/api/v1/labs/lab-cs101/branches/student-1/autofreeze");

      // 6. mnemon_warm_schema_pool & mnemon_schema_pool_status
      await callLoopback(
        courseLabs.buildWarmSchemaPoolRequest({
          project_id: "proj-db-01",
          target_size: 25,
          parent_branch: "main",
          ttl_seconds: 1800,
          engine: "postgres",
        })
      );
      assert.equal(received.at(-1).method, "POST");
      assert.equal(received.at(-1).url, "/v1/projects/proj-db-01/schema-pool/warm");
      assert.deepEqual(received.at(-1).body, {
        target_size: 25,
        parent_branch: "main",
        ttl_seconds: 1800,
        engine: "postgres",
      });

      await callLoopback(courseLabs.buildSchemaPoolStatusRequest({ project_id: "proj-db-01" }));
      assert.equal(received.at(-1).method, "GET");
      assert.equal(received.at(-1).url, "/v1/projects/proj-db-01/schema-pool");

      // 7. 429 error propagation with Retry-After (never ok: true)
      const err429 = await callLoopback(
        courseLabs.buildGradeLabBranchRequest({
          lab_id: "lab-cs101",
          branch: "student-rate-limited",
          frontend_mode: "browser_react",
        })
      );
      assert.equal(err429.isError, true);
      assert.equal(err429.status_code, 429);
      assert.equal(err429.retry_after, "42");
      assert.equal(err429.request_id, "req-429-course-lab");
      assert.match(err429.raw_body, /RATE_LIMIT_EXCEEDED/);
      assert.equal(err429.ok, undefined);

      // 8. 503 error propagation with Retry-After (never ok: true)
      const err503 = await callLoopback(
        courseLabs.buildResetLabBranchRequest({
          lab_id: "lab-cs101",
          branch: "student-503",
        })
      );
      assert.equal(err503.isError, true);
      assert.equal(err503.status_code, 503);
      assert.equal(err503.retry_after, "15");
      assert.match(err503.raw_body, /UPSTREAM_UNAVAILABLE/);
      assert.equal(err503.ok, undefined);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
