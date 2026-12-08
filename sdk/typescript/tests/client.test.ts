import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ThanatonClient, EschatonClient } from "../dist/index.js";

// TLS verification stays enabled. The private-CA trust bundle is supplied by
// tests/run-with-ca.mjs via NODE_EXTRA_CA_CERTS before Node starts.

const API_KEY = process.env.NEPHIS_API_KEY || process.env.THANATON_API_KEY || process.env.ESCHATON_API_KEY;
if (!API_KEY) {
  throw new Error("NEPHIS_API_KEY or THANATON_API_KEY environment variable is required to run integration tests.");
}
const THANATON_URL = process.env.NEPHIS_BASE_URL || process.env.THANATON_API_URL || "https://nephis.theeducode.com";
const ESCHATON_URL = process.env.NEPHIS_API_URL || "https://nephis.theeducode.com";
let ANCHOR_PROJECT_ID = process.env.NEPHIS_ANCHOR_PROJECT || "";

describe("Thanaton TypeScript SDK - Real Production Integration Tests", () => {
  const client = new ThanatonClient({ baseUrl: THANATON_URL, apiKey: API_KEY });

  it("should initialize client with default and custom options", () => {
    assert.equal(client.baseUrl, THANATON_URL);
    assert.equal(client.apiKey, API_KEY);
  });

  it("should list projects from Thanaton live control plane", async () => {
    const projects = await client.listProjects();
    assert.ok(Array.isArray(projects));
    assert.ok(projects.length > 0);
    if (!ANCHOR_PROJECT_ID) {
      ANCHOR_PROJECT_ID = projects[0].id;
    }
    const anchor = projects.find((p: any) => p.id === ANCHOR_PROJECT_ID);
    assert.ok(anchor, `Anchor project ${ANCHOR_PROJECT_ID} must exist`);
  });

  it("should retrieve billing wallet and real credits balance", async () => {
    const wallet = await client.getWallet();
    assert.equal(wallet.tier, "enterprise");
    assert.ok(wallet.credits_balance > 0);
    assert.equal(wallet.allow_custom_domains, true);
  });

  it("should manage SaaS project domains and crons", async () => {
    const testDomain = "test-live-verify-ts.theeducode.com";
    const domainRes = await client.addDomain(ANCHOR_PROJECT_ID, testDomain);
    assert.equal(domainRes.status, "success");
    await client.deleteDomain(ANCHOR_PROJECT_ID, testDomain);

    const cronRes = await client.addCron(ANCHOR_PROJECT_ID, "0 * * * *", "/api/ping");
    assert.equal(cronRes.status, "success");
    if (cronRes.id) {
      await client.deleteCron(ANCHOR_PROJECT_ID, cronRes.id);
    }
  });

  it("should execute code against Eschaton multi-suite engine", async () => {
    const res = await client.executeSuite({
      sourceCode: "print('Hello from Live Eschaton TS SDK')",
      languageId: 204,
      suite: "Apex",
    });

    assert.ok(res.Results && res.Results.length >= 1);
    assert.equal(res.Results[0].passed, true);
    assert.ok(res.Results[0].stdout.includes("Hello from Live Eschaton TS SDK"));
  });

  it("should profile algorithmic complexity via Valgrind lackey", async () => {
    const res = await client.complexityProfile({
      sourceCode: "int main() { return 0; }",
      languageId: 202,
      stdin: "100",
    });

    assert.ok(res.Results && res.Results.length >= 1);
    assert.equal(res.Results[0].passed, true);
    const instr = res.Results[0].instructions_executed || res.Results[0].time;
    assert.ok(Number(instr) > 1000);
  });

  it("should run memory safety checks via AddressSanitizer (ASan)", async () => {
    const res = await client.sanitizeCheck({
      sourceCode: "int main() { return 0; }",
      languageId: 202,
    });

    assert.ok(res.Results && res.Results.length >= 1);
    assert.ok(res.Results[0].passed === true || res.Results[0].stderr?.includes("ASan"));
  });

  it("should evaluate SQL queries with ephemeral schema in DBMS suite", async () => {
    const res = await client.dbmsEval({
      sourceCode: "SELECT * FROM users WHERE id = 1;",
      schemaSql: "CREATE TABLE users(id INT, name TEXT); INSERT INTO users VALUES (1, 'Alice');",
      database: "sqlite",
    });

    assert.ok(res.Results && res.Results.length >= 1);
    assert.equal(res.Results[0].passed, true);
    assert.ok(res.Results[0].stdout.includes("Alice"));
  });

  it("should evaluate FileIO sandboxed execution with custom files", async () => {
    const res = await client.fileioEval({
      sourceCode: "with open('in.txt') as f:\n    val = f.read().strip()\nwith open('out.txt', 'w') as f:\n    f.write(f'MATCHED_{val}')",
      inputFilename: "in.txt",
      inputContent: "TS_DATA_2026",
      outputFilename: "out.txt",
      expectedOutput: "MATCHED_TS_DATA_2026",
      languageId: 204,
    });

    assert.ok(res.Results && res.Results.length >= 1);
    assert.equal(res.Results[0].passed, true);
  });

  it("should evaluate custom checker binary in SpecialJudge suite", async () => {
    const res = await client.specialJudge({
      sourceCode: "#include <iostream>\nint main(){ std::cout << 3.14159; return 0; }",
      checkerCode: "#include <iostream>\nint main(){ return 0; }",
      languageId: 202,
      checkerLanguageId: 202,
    });

    assert.ok(res.Results && res.Results.length >= 1);
    assert.equal(res.Results[0].passed, true);
  });

  it("should fail closed on retired createCheckpoint capability gate", () => {
    assert.throws(
      () => (client as any).createCheckpoint,
      /not enabled on the current deployment/
    );
  });

  it("should execute code using standalone EschatonClient", async () => {
    const eschaton = new EschatonClient({ baseUrl: ESCHATON_URL, apiKey: API_KEY });
    const res = await eschaton.execute({
      sourceCode: "print('from standalone eschaton client')",
      languageId: 204,
    });

    assert.ok(res.Results && res.Results.length >= 1);
    assert.equal(res.Results[0].passed, true);
    assert.ok(res.Results[0].stdout.includes("from standalone eschaton client"));
  });

  it("should fail closed with 503 on unconfigured /v1/sandboxes/run", async () => {
    await assert.rejects(
      () => client.request("POST", "/v1/sandboxes/run", { command: "echo test" }),
      (err: any) => err.name === "ThanatonCapacityError" || err.statusCode === 503
    );
  });

  it("should fail closed with 503 on unconfigured L4 port forwarding", async () => {
    await assert.rejects(
      () => client.request("POST", `/v1/sandboxes/${ANCHOR_PROJECT_ID}/ports`, { guest_port: 5432 }),
      (err: any) => err.name === "ThanatonCapacityError" || err.statusCode === 503
    );
  });

  it("should execute batchExecute against live /v1/execute endpoint", async () => {
    const res = await client.batchExecute({
      sourceCode: "print(2 + 2)",
      languageId: 204,
      tests: [{ id: 1, stdin: "", expected_output: "4" }],
    });
    assert.ok(res && Array.isArray((res as any).Results));
    assert.equal((res as any).Results[0].passed, true);
  });

  it("should execute live PostgreSQL 16 SQL and zero-copy reflink branch in Mnemon", async () => {
    const { MnemonClient } = await import("../dist/mnemon.js");
    const mnemon = new MnemonClient({ apiUrl: "https://nephis.theeducode.com/v1/db", apiKey: API_KEY });
    const dbs: any[] = await mnemon.listDatabases();
    let tenantId = dbs.find((d: any) => (!d.engine || d.engine === "postgres") && d.status === "running")?.tenant_id;
    if (!tenantId) {
      tenantId = `ts_eval_${Date.now()}`;
      await mnemon.createDatabase(tenantId, { memoryMb: 256, vcpus: 1 });
    }

    const sqlData = await mnemon.executeSql(tenantId, "SELECT 99 as value;");
    assert.equal(sqlData.row_count, 1);
    assert.deepEqual(sqlData.rows, [{ value: 99 }]);

    const branchName = `ts_br_${Date.now()}`;
    const brData: any = await mnemon.branchDatabase(tenantId, branchName, "main");
    assert.ok(brData.branch_id || brData.tenant_id);
  });

  it("should fail closed with 501 on unsupported dynamic volume attachment", async () => {
    await assert.rejects(
      () => client.request("POST", "/api/v1/sandboxes/volumes", {
        sandbox_id: ANCHOR_PROJECT_ID,
        mount_path: "/data/ts_live_test",
        size_gb: 5,
      }),
      (err: any) => err.statusCode === 501
    );
  });

  it("should inject runtime secrets into live microVM", async () => {
    const secRes: any = await client.request("POST", "/api/v1/sandboxes/secrets/inject", {
      sandbox_id: ANCHOR_PROJECT_ID,
      secrets: { TS_SDK_SECRET: "live_verified_2026" },
    });
    assert.ok(secRes.file_path || /injected/i.test(secRes.status || "") || secRes.message);
  });

  it("should list databases via MnemonClient", async () => {
    const { MnemonClient } = await import("../dist/mnemon.js");
    const mnemon = new MnemonClient({ apiUrl: "https://nephis.theeducode.com/v1/db", apiKey: API_KEY });
    const dbs = await mnemon.listDatabases();
    assert.ok(Array.isArray(dbs));
  });

  it("should inspect and configure autoscaling parameters via client.getScaling", async () => {
    const scaling = await client.getScaling(ANCHOR_PROJECT_ID);
    assert.ok(scaling);
    assert.ok(typeof scaling === "object");
  });

  it("should list deployments for project via client.listDeployments", async () => {
    const res = await client.listDeployments(ANCHOR_PROJECT_ID);
    assert.ok(res);
  });

  it("should inspect dual-slot environments via client.inspectEnvironments", async () => {
    const envs = await client.inspectEnvironments(ANCHOR_PROJECT_ID);
    assert.ok(envs);
  });

  it("should compare deployments and DB schema via client.diffDeployments", async () => {
    const diff = await client.diffDeployments(ANCHOR_PROJECT_ID);
    assert.ok(diff);
  });

  it("should create, list, and delete deploy hooks via client", async () => {
    const hook = await client.createDeployHook(ANCHOR_PROJECT_ID, "ts_test_hook", "main");
    assert.ok(hook);
    const hooks = await client.listDeployHooks(ANCHOR_PROJECT_ID);
    assert.ok(hooks);
    const hookId = hook.id || hook.hook_id || (Array.isArray(hooks) && hooks[0]?.id) || (hooks.hooks && hooks.hooks[0]?.id);
    if (hookId) {
      await client.deleteDeployHook(ANCHOR_PROJECT_ID, hookId);
    }
  });

  it("should add, list, and delete custom edge routes via client", async () => {
    const route = await client.addRoute(ANCHOR_PROJECT_ID, {
      source: "/ts-api-test",
      destination: "https://httpbin.org/get",
      type: "rewrite",
    });
    assert.ok(route);
    const routes = await client.listRoutes(ANCHOR_PROJECT_ID);
    assert.ok(routes);
    const routeId = route.id || route.route_id || (Array.isArray(routes) && routes[0]?.id) || (routes.routes && routes.routes[0]?.id);
    if (routeId) {
      await client.deleteRoute(ANCHOR_PROJECT_ID, routeId);
    }
  });

  it("should add, list, and delete log drains via client", async () => {
    const drain = await client.addLogDrain(ANCHOR_PROJECT_ID, "https://example.com/ts-drain", "webhook");
    assert.ok(drain);
    const drains = await client.listLogDrains(ANCHOR_PROJECT_ID);
    assert.ok(drains);
    const drainId = drain.id || drain.drain_id || (Array.isArray(drains) && drains[0]?.id) || (drains.drains && drains.drains[0]?.id);
    if (drainId) {
      await client.deleteLogDrain(ANCHOR_PROJECT_ID, drainId);
    }
  });

  it("should list billing invoices via client.listInvoices", async () => {
    const invoices = await client.listInvoices();
    assert.ok(invoices);
  });

  it("should perform physical health probe via client.dualProbe", async () => {
    const probe = await client.dualProbe("all");
    assert.ok(probe);
    assert.ok(["HEALTHY", "HEALTHY_HTTP", "DEGRADED"].includes(probe.status), `Unexpected status: ${probe.status}`);
  });

  it("should list extensions via MnemonClient", async () => {
    const { MnemonClient } = await import("../dist/mnemon.js");
    const mnemon = new MnemonClient({ apiUrl: "https://nephis.theeducode.com/v1/db", apiKey: API_KEY });
    const dbs: any[] = await mnemon.listDatabases();
    let tenantId = dbs.find((d: any) => (!d.engine || d.engine === "postgres") && d.status === "running")?.tenant_id;
    if (!tenantId) {
      tenantId = `ts_mn_${Date.now()}`;
      await mnemon.createDatabase(tenantId, { memoryMb: 256, vcpus: 1 });
    }

    const ext = await mnemon.listExtensions(tenantId);
    assert.ok(ext);
  });

  it("should fail closed on disabled Mnemon capabilities (schemaDiff, autoFreezePolicy)", async () => {
    const { MnemonClient } = await import("../dist/mnemon.js");
    const mnemon = new MnemonClient({ apiUrl: "https://nephis.theeducode.com/v1/db", apiKey: API_KEY });

    assert.throws(() => (mnemon as any).schemaDiff, /not enabled on the current deployment/);
    assert.throws(() => (mnemon as any).autoFreezePolicy, /not enabled on the current deployment/);
  });

  it("should throw a formatted error on HTTP 404", async () => {
    await assert.rejects(
      async () => {
        await client.request("GET", "/api/v1/non_existent_endpoint_for_test_404");
      },
      (err: any) => err.message.includes("404") || err.name.includes("APIError") || err.name.includes("ConnectionError")
    );
  });
});
