import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  ThanatonClient,
  MnemonClient,
  MnemonError,
  AuthenticationError,
  InsufficientCreditsError,
  ThanatonAPIError,
  databaseEnvVarName,
  buildDatabaseEnv,
  buildBrowserReactIframeHtml,
} from "../dist/index.js";

type CapturedCall = { method: string; url: string; headers: http.IncomingHttpHeaders; body: any };
type HandlerResponse = { status?: number; headers?: Record<string, string>; body: any } | Record<string, any>;

async function withCaptureServer(
  handler: (call: CapturedCall) => HandlerResponse,
  fn: (base: string, calls: CapturedCall[]) => Promise<void>
) {
  const calls: CapturedCall[] = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const call: CapturedCall = {
        method: req.method || "",
        url: req.url || "",
        headers: req.headers,
        body: raw ? JSON.parse(raw) : {},
      };
      calls.push(call);
      const out = handler(call);
      const status = typeof (out as any)?.status === "number" && "body" in (out as any) ? (out as any).status : 200;
      const body = typeof (out as any)?.status === "number" && "body" in (out as any) ? (out as any).body : out;
      const extraHeaders = typeof (out as any)?.headers === "object" && "body" in (out as any) ? (out as any).headers : {};
      res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${addr.port}`, calls);
  } finally {
    (srv as any).closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

test("branch creation routes send isolation_mode to /api/v1, /v1 and labs endpoints", async () => {
  await withCaptureServer(
    () => ({ branch: "feat", isolation_mode: "logical" }),
    async (base, calls) => {
      const client = new ThanatonClient({ baseUrl: base, apiKey: "mrd_live_testkey123456" });

      await client.createProjectBranch("prj_1", { name: "feat", isolationMode: "process", executionMode: "sandbox", databases: ["postgres", "redis"] });
      await client.createProjectBranchV1("prj_1", { name: "feat", parentBranch: "main", isolationMode: "logical" });
      await client.createLabBranch("lab_1", { name: "feat", isolationMode: "logical", grants: ["fork_read", "fork_grade"], databases: ["mongodb"] });
      await client.gradeLabBranch("lab_1", "feat", { command: "pytest -q" });

      assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [
        "POST /api/v1/projects/prj_1/branches",
        "POST /v1/db/v1/projects/prj_1/branches",
        "POST /api/v1/labs/lab_1/branches",
        "POST /api/v1/labs/lab_1/branches/feat/grade",
      ]);
      assert.equal(calls[0].body.isolation_mode, "process");
      assert.equal(calls[0].body.execution_mode, "sandbox");
      assert.deepEqual(calls[0].body.databases, ["postgres", "redis"]);
      assert.equal(calls[1].body.isolation_mode, "logical");
      assert.equal(calls[2].body.isolation_mode, "logical");
      assert.deepEqual(calls[2].body.grants, ["fork_read", "fork_grade"]);
      assert.equal(calls[3].body.command, "pytest -q");
    }
  );
});

test("invalid isolation_mode, grants and execution_mode fail before any request", async () => {
  await withCaptureServer(
    () => ({}),
    async (base, calls) => {
      const client = new ThanatonClient({ baseUrl: base, apiKey: "mrd_live_testkey123456" });
      await assert.rejects(() => client.createLabBranch("lab_1", { name: "x", isolationMode: "bogus" as any }), /invalid isolation_mode/);
      await assert.rejects(() => client.createLabBranch("lab_1", { name: "x", grants: ["bogus"] as any }), /fork_read/);
      await assert.rejects(() => client.createProject({ name: "p", executionMode: "vm" as any }), /execution_mode must be "sandbox"/);
      await assert.rejects(() => client.createProject({ name: "p", execution_mode: "vm" } as any), /execution_mode must be "sandbox"/);
      await assert.rejects(() => client.deployCode({ slug: "p", code: "print(1)", executionMode: "vm" as any }), /execution_mode must be "sandbox"/);
      await assert.rejects(() => client.sandboxes.create({ executionMode: "vm" as any }), /execution_mode must be "sandbox"/);
      await assert.rejects(() => client.sandboxes.create({ execution_mode: "vm" } as any), /execution_mode must be "sandbox"/);
      await assert.rejects(() => client.agentEnv.up({ isolationMode: "microvm" as any }), /invalid isolation_mode/);
      await assert.rejects(() => client.agentEnv.up({ executionMode: "vm" as any }), /execution_mode must be "sandbox"/);
      assert.equal(calls.length, 0);
    }
  );
});

test("sandbox creation defaults to silicon runtime with execution_mode sandbox", async () => {
  await withCaptureServer(
    () => ({ id: "sbx_1", tenant_id: "t1", runtime: "silicon", has_db: false, state: "running", created_at: "", last_active_at: "", boot_duration_ms: 0 }),
    async (base, calls) => {
      const client = new ThanatonClient({ baseUrl: base, apiKey: "mrd_live_testkey123456" });
      await client.sandboxes.create({});
      assert.equal(calls[0].body.runtime, "silicon");
      assert.equal(calls[0].body.execution_mode, "sandbox");
    }
  );
});

test("AgentEnvManager.up normalizes camelCase isolationMode and executionMode to snake_case", async () => {
  await withCaptureServer(
    () => ({ env_id: "env_1", branch: "feat", isolation_mode: "logical", execution_mode: "sandbox" }),
    async (base, calls) => {
      const client = new ThanatonClient({ baseUrl: base, apiKey: "mrd_live_testkey123456" });
      await client.agentEnv.up({
        isolationMode: "logical",
        executionMode: "sandbox",
        grants: ["fork_read", "fork_grade"],
        databases: ["postgres"],
      });
      assert.equal(calls[0].method, "POST");
      assert.equal(calls[0].url, "/v1/agent-env/up");
      assert.equal(calls[0].body.isolation_mode, "logical");
      assert.equal(calls[0].body.execution_mode, "sandbox");
      assert.equal(calls[0].body.isolationMode, undefined);
      assert.equal(calls[0].body.executionMode, undefined);
    }
  );
});

test("MnemonClient.createProjectBranch posts to /v1/projects/{id}/branches", async () => {
  await withCaptureServer(
    () => ({ branch: "feat", isolation_mode: "process" }),
    async (base, calls) => {
      const mnemon = new MnemonClient({ apiUrl: base, apiKey: "mrd_live_testkey123456" });
      await mnemon.createProjectBranch("mn_prj_1", { name: "feat", isolationMode: "process", databases: ["qdrant"] });
      assert.equal(calls[0].method, "POST");
      assert.equal(calls[0].url, "/v1/projects/mn_prj_1/branches");
      assert.equal(calls[0].body.isolation_mode, "process");
      assert.deepEqual(calls[0].body.databases, ["qdrant"]);
    }
  );
});

test("tier isolation 402/403 and fork_read grading 403 surface raw backend errors with actionable remediation", async () => {
  await withCaptureServer(
    (call) => {
      if (call.url.endsWith("/branches") && call.body.isolation_mode === "process") {
        return {
          status: 402,
          headers: { "X-Request-Id": "req_tier_402" },
          body: {
            error: 'UPGRADE_REQUIRED: physical CoW branching (isolation_mode="process") requires a paid tier; free tier is restricted to isolation_mode="logical"',
            error_code: "UPGRADE_REQUIRED",
          },
        };
      }
      if (call.url.endsWith("/grade")) {
        return {
          status: 403,
          headers: { "X-Request-Id": "req_grade_403" },
          body: { error: "forbidden: fork_read grant cannot grade; fork_grade required" },
        };
      }
      return {
        status: 409,
        headers: { "X-Request-Id": "req_conflict_409" },
        body: { error: "branch already exists" },
      };
    },
    async (base) => {
      const client = new ThanatonClient({ baseUrl: base, apiKey: "mrd_live_testkey123456" });
      await assert.rejects(
        () => client.createLabBranch("lab_1", { name: "feat", isolationMode: "process" }),
        (err: any) => {
          assert.ok(err instanceof InsufficientCreditsError);
          assert.equal(err.statusCode, 402);
          assert.equal(err.requestId, "req_tier_402");
          assert.match(err.rawBody, /UPGRADE_REQUIRED/);
          assert.match(err.remediation, /isolation_mode='process'/);
          return true;
        }
      );

      await assert.rejects(
        () => client.gradeLabBranch("lab_1", "feat", { command: "pytest -q" }),
        (err: any) => {
          assert.ok(err instanceof AuthenticationError);
          assert.equal(err.statusCode, 403);
          assert.equal(err.requestId, "req_grade_403");
          assert.match(err.rawBody, /fork_read/);
          assert.match(err.remediation, /fork_grade/);
          return true;
        }
      );

      await assert.rejects(
        () => client.createProject({ name: "dup" }),
        (err: any) => {
          assert.ok(err instanceof ThanatonAPIError);
          assert.equal(err.statusCode, 409);
          assert.match(err.remediation, /conflict/i);
          return true;
        }
      );

      const mnemon = new MnemonClient({ apiUrl: base, apiKey: "mrd_live_testkey123456" });
      await assert.rejects(
        () => mnemon.createProjectBranch("mn_prj_1", { name: "feat", isolationMode: "process" }),
        (err: any) => {
          assert.ok(err instanceof MnemonError);
          assert.equal(err.statusCode, 402);
          assert.equal(err.requestId, "req_tier_402");
          assert.match(err.responseBody || "", /UPGRADE_REQUIRED/);
          assert.match(err.remediation, /isolation_mode='process'/);
          return true;
        }
      );
    }
  );
});

test("six-DB selective env mapping uses only selected engines and server values", () => {
  assert.equal(databaseEnvVarName("postgres"), "DATABASE_URL");
  assert.equal(databaseEnvVarName("mysql"), "MYSQL_URL");
  assert.equal(databaseEnvVarName("mongodb"), "MONGO_URL");
  assert.equal(databaseEnvVarName("redis"), "REDIS_URL");
  assert.equal(databaseEnvVarName("sqlite"), "SQLITE_PATH");
  assert.equal(databaseEnvVarName("qdrant"), "QDRANT_URL");
  assert.throws(() => databaseEnvVarName("oracle"), /Unsupported database engine/);

  const bindings = [
    { engine: "postgres", env_var_name: "DATABASE_URL", endpoint_url: "postgres://db/pg" },
    { engine: "mysql", env_var_name: "MYSQL_URL", endpoint_url: "mysql://db/my" },
    { engine: "redis", env_var_name: "REDIS_URL", endpoint_url: "redis://db/rd" },
  ];
  assert.deepEqual(buildDatabaseEnv(bindings, ["mysql"]), { MYSQL_URL: "mysql://db/my" });
  assert.deepEqual(buildDatabaseEnv(bindings), {
    DATABASE_URL: "postgres://db/pg",
    MYSQL_URL: "mysql://db/my",
    REDIS_URL: "redis://db/rd",
  });
  assert.throws(() => buildDatabaseEnv(bindings, ["sqlite"]), /refusing to invent/);
});

test("Red-Team [D7-07]: buildBrowserReactIframeHtml escapes </style >, blocks // fetch rewrite, and supports self-hosted/SRI React ESM", () => {
  const html = buildBrowserReactIframeHtml("export default function App() { return null; }", {
    apiBaseUrl: "https://api.example.com",
    css: "body { color: red; } </style ><script>alert(1)</script><style>",
    reactEsmUrl: "/vendor/react-18/react.esm.js",
    reactDomClientEsmUrl: "/vendor/react-18/react-dom-client.esm.js",
    reactEsmIntegrity: "sha384-abc123==",
    reactDomClientEsmIntegrity: "sha384-def456==",
  });

  // Must escape </style > (and any </style... variant) so CSS cannot break out of <style>
  assert.ok(!html.includes("</style >"), "Unescaped </style > breakout found in iframe HTML");
  assert.ok(html.includes("<\\/style >"), "Expected escaped <\\/style > in iframe HTML");

  // Fetch rewrite guard must NOT rewrite protocol-relative //evil.example/api
  assert.ok(
    html.includes("input.startsWith('/') && !input.startsWith('//')"),
    "Expected fetch rewrite to guard against protocol-relative // URLs"
  );

  // Self-hosted + SRI modulepreload links and importmap must be emitted
  assert.ok(html.includes("/vendor/react-18/react.esm.js"));
  assert.ok(html.includes("/vendor/react-18/react-dom-client.esm.js"));
  assert.ok(html.includes('rel="modulepreload"'));
  assert.ok(html.includes('integrity="sha384-abc123=="'));
  assert.ok(html.includes('integrity="sha384-def456=="'));
  assert.ok(!html.includes("esm.sh"));

  // Reject unsafe non-HTTPS / protocol-relative ESM URLs and invalid SRI hashes
  assert.throws(
    () => buildBrowserReactIframeHtml("export default () => null;", { reactEsmUrl: "//evil.example/react.js" }),
    /Invalid reactEsmUrl/
  );
  assert.throws(
    () => buildBrowserReactIframeHtml("export default () => null;", { reactEsmUrl: "javascript:alert(1)" }),
    /Invalid reactEsmUrl/
  );
  assert.throws(
    () => buildBrowserReactIframeHtml("export default () => null;", { reactEsmIntegrity: "md5-bad" }),
    /Invalid reactEsmIntegrity/
  );
});
