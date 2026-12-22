import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  NephisClient,
  ThanatonClient,
  MnemonClient,
  MnemonError,
  ThanatonError,
  ThanatonAPIError,
  ThanatonRateLimitError,
  ServiceUnavailableError,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const OPENAPI_PATH = path.join(REPO_ROOT, "nephis-gateway/static/openapi.json");
const THANATON_XRAY_GO = path.join(REPO_ROOT, "thanaton-control-plane/pkg/api/lab_xray_and_compare.go");
const THANATON_ISOLATION_GO = path.join(REPO_ROOT, "thanaton-control-plane/pkg/api/sandbox_isolation.go");
const MNEMON_WARM_POOL_GO = path.join(REPO_ROOT, "mnemon-control-plane/pkg/api/warm_pool_handlers.go");
const MNEMON_ROW_DIFF_GO = path.join(REPO_ROOT, "mnemon-control-plane/pkg/api/branch_row_diff_handlers.go");
const TS_TYPES_PATH = path.join(REPO_ROOT, "sdk/typescript/src/types.ts");

const TEST_API_KEY = "mrd_live_ts_secret_do_not_log_999";
const TEST_ADMIN_SECRET = "adm_ts_secret_do_not_log_999";

describe("Wave 9 TypeScript SDK Parity, Error Propagation & Contract Tests", () => {
  let server;
  let baseUrl = "";
  const recorded = [];
  let errorConfig = null;

  before(async () => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let parsedBody = null;
        if (rawBody) {
          try {
            parsedBody = JSON.parse(rawBody);
          } catch {
            parsedBody = rawBody;
          }
        }
        const reqId = String(req.headers["x-request-id"] || "srv-ts-generated-req-id");
        recorded.push({
          method: req.method,
          url: req.url,
          headers: { ...req.headers },
          body: parsedBody,
        });

        if (errorConfig) {
          const outHeaders = {
            "Content-Type": "application/json",
            "X-Request-ID": errorConfig.requestId || reqId,
          };
          if (errorConfig.retryAfter !== undefined) {
            outHeaders["Retry-After"] = String(errorConfig.retryAfter);
          }
          res.writeHead(errorConfig.status, outHeaders);
          res.end(JSON.stringify(errorConfig.body));
          return;
        }

        const pathOnly = String(req.url || "").split("?")[0];
        let payload = { ok: true };
        if (pathOnly.endsWith("/xray")) {
          payload = {
            lab_id: "lab-1",
            lab_name: "Auth Lab",
            lab_slug: "auth-lab",
            service_role: "api",
            project_id: "prj-1",
            branch: "student-a",
            branch_id: "br-1",
            status: "running",
            autofreeze_state: "awake",
            idle_ram_bytes: null,
            files_diff: { "app.ts": "export const ok = true;" },
            file_count: 1,
            files_diff_bytes: 23,
            db_binding: null,
            isolation_mode: "logical",
            execution_mode: "sandbox",
            lab_profile: "checkpoint_lean",
            last_reset_ms: null,
            parent_lineage: [],
            checkpoints_count: 2,
            observed_at: "2026-12-16T10:00:00Z",
          };
        } else if (pathOnly.endsWith("/compare-probe")) {
          payload = {
            lab_id: "lab-1",
            branch: "student-a",
            mode: parsedBody?.mode || "http",
            main: { branch: "main", branch_id: "br-main", reachable: true, status_code: 200, duration_ms: 4 },
            target: { branch: "student-a", branch_id: "br-1", reachable: true, status_code: 200, duration_ms: 5 },
            diff: { identical: true, status_delta: false, latency_delta_ms: 1, format: "json" },
            observed_at: "2026-12-16T10:00:00Z",
          };
        } else if (pathOnly.endsWith("/isolation")) {
          payload = {
            sandbox_id: "sbx-1",
            available: true,
            execution_mode: "sandbox",
            autofreeze_state: "awake",
            idle_ram_bytes: null,
            files_diff_bytes: 0,
            files_diff_count: 0,
            overlayfs: "enforced",
            pivot_root: "enforced",
            landlock_abi: "v3",
            seccomp_bpf: "enforced",
            netns: "enforced",
            cgroup_v2: {
              available: true,
              memory_current_bytes: 1024,
              memory_high_bytes: null,
              memory_max_bytes: 65536,
              pids_current: 2,
              pids_max: 64,
            },
            egress_blocked_count: 0,
            rings: [{ key: "cgroup_v2", ring_index: 1, label: "Cgroup v2", status: "enforced", value: "ok" }],
            observed_at: "2026-12-16T10:00:00Z",
          };
        } else if (pathOnly.endsWith("/checkpoints")) {
          payload = {
            lab_id: "lab-1",
            branch: "student-a",
            checkpoints: [
              {
                id: "cp-1-branch_created",
                sequence: 1,
                kind: "branch_created",
                timestamp: "2026-12-16T10:00:00Z",
                summary: "Created",
                file_count: 0,
              },
            ],
            count: 1,
            observed_at: "2026-12-16T10:00:00Z",
          };
        } else if (pathOnly.endsWith("/warm-pool")) {
          payload = {
            project_id: "mn_prj_1",
            parent_branch: "main",
            engine: "postgres",
            isolation_mode: "logical",
            ready: 3,
            leased: 1,
            warming: 0,
            total_capacity: 4,
            avg_acquire_ms: null,
            last_acquire_ms: null,
            slot_pressure: 0.25,
            pool_hits: 10,
            pool_misses: 1,
            drops_pending: 0,
            drops_done: 4,
            slots: [],
            engines: {},
            circuit_tripped: false,
          };
        } else if (pathOnly.endsWith("/row-diff")) {
          payload = {
            project_id: "mn_prj_1",
            engine: "postgres",
            parent_branch: "main",
            branch: "student-a",
            target: "users",
            limit: 50,
            truncated: false,
            key_column: "id",
            columns: ["id", "name"],
            summary: { inserted: 1, modified: 0, deleted: 0, unchanged: 2, total_compared: 3 },
            parent_duration_ms: 1.2,
            branch_duration_ms: 1.4,
            entries: [
              {
                key: "3",
                status: "inserted",
                left_row: null,
                right_row: { id: 3, name: "Ada" },
                changed_columns: ["id", "name"],
              },
            ],
            sqlgate: { allowed: true, circuit_tripped: false, mode: "read_only_bounded" },
          };
        } else if (pathOnly.startsWith("/v1/admin/traces/")) {
          payload = {
            request_id: pathOnly.split("/").pop(),
            status: "found",
            spans: [{ service: "nephis-gateway", status_code: 200, duration_ms: 4 }],
          };
        } else if (pathOnly === "/v1/admin/quotas/leases") {
          payload = {
            leases: [{ lease_id: "lease-1", tenant_id: "ten-1", resource: "sandboxes", active: 2, limit: 5 }],
            count: 1,
          };
        } else if (pathOnly === "/v1/webhooks/deliveries") {
          payload = {
            deliveries: [{ id: "del-1", lab_id: "lab-1", status_code: 200, attempts: 1 }],
            count: 1,
          };
        }

        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Request-ID": reqId,
        });
        res.end(JSON.stringify(payload));
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    recorded.length = 0;
    errorConfig = null;
  });

  function assertNoSecrets(serialized) {
    assert.ok(!serialized.includes(TEST_API_KEY), "API key must never be logged or leaked");
    assert.ok(!serialized.includes(TEST_ADMIN_SECRET), "Admin secret must never be logged or leaked");
  }

  it("executes all 9 Wave 9 methods on NephisClient/ThanatonClient and MnemonClient with X-Request-ID and secret hygiene", async () => {
    const debugEvents = [];
    const client = new NephisClient({
      baseUrl,
      apiKey: TEST_API_KEY,
      requestId: "req-wave9-ts-001",
      debugHook: (ev) => debugEvents.push(ev),
    });

    const xray = await client.getLabBranchXray("lab-1", "student-a", { serviceRole: "api" });
    assert.equal(xray.lab_id, "lab-1");
    assert.equal(client.lastRequestId, "req-wave9-ts-001");

    const probe = await client.compareLabProbe("lab-1", {
      branch: "student-a",
      mode: "http",
      method: "GET",
      path: "/health",
    });
    assert.equal(probe.diff.identical, true);

    const iso = await client.getSandboxIsolation("sbx-1");
    assert.equal(iso.sandbox_id, "sbx-1");
    assert.equal(iso.available, true);

    const cps = await client.getLabBranchCheckpoints("lab-1", "student-a", { serviceRole: "api" });
    assert.equal(cps.count, 1);

    const pool = await client.getWarmPool("mn_prj_1", { parentBranch: "main" });
    assert.equal(pool.project_id, "mn_prj_1");
    assert.equal(pool.avg_acquire_ms, null);

    const diff = await client.getBranchRowDiff("mn_prj_1", "student-a", { table: "users", limit: 50 });
    assert.equal(diff.summary.inserted, 1);

    const trace = await client.getAdminTrace("req-trace-42", TEST_ADMIN_SECRET);
    assert.equal(trace.request_id, "req-trace-42");

    const leases = await client.getQuotaLeases({ tenantId: "ten-1", adminSecret: TEST_ADMIN_SECRET });
    assert.equal(leases.count, 1);

    const deliveries = await client.getWebhookDeliveries({
      labId: "lab-1",
      status: "delivered",
      limit: 25,
      adminSecret: TEST_ADMIN_SECRET,
    });
    assert.equal(deliveries.count, 1);

    // MnemonClient direct parity
    const mnemon = new MnemonClient({
      apiUrl: baseUrl,
      apiKey: TEST_API_KEY,
      requestId: "req-mnemon-ts-001",
      debugHook: (ev) => debugEvents.push(ev),
    });
    const mPool = await mnemon.getWarmPool("mn_prj_1", { parentBranch: "main" });
    assert.equal(mPool.ready, 3);
    assert.equal(mnemon.lastRequestId, "req-mnemon-ts-001");

    const mDiff = await mnemon.getBranchRowDiff("mn_prj_1", "student-a", { table: "users", limit: 25 });
    assert.equal(mDiff.target, "users");

    assert.deepEqual(
      recorded.map((r) => [r.method, r.url]),
      [
        ["GET", "/api/v1/labs/lab-1/branches/student-a/xray?service_role=api"],
        ["POST", "/api/v1/labs/lab-1/compare-probe"],
        ["GET", "/api/v1/sandboxes/sbx-1/isolation"],
        ["GET", "/api/v1/labs/lab-1/branches/student-a/checkpoints?service_role=api"],
        ["GET", "/v1/projects/mn_prj_1/warm-pool?parent_branch=main"],
        ["POST", "/v1/projects/mn_prj_1/branches/student-a/row-diff"],
        ["GET", "/v1/admin/traces/req-trace-42"],
        ["GET", "/v1/admin/quotas/leases?tenant_id=ten-1"],
        ["GET", "/v1/webhooks/deliveries?lab_id=lab-1&status=delivered&limit=25"],
        ["GET", "/v1/projects/mn_prj_1/warm-pool?parent_branch=main"],
        ["POST", "/v1/projects/mn_prj_1/branches/student-a/row-diff"],
      ]
    );

    assertNoSecrets(JSON.stringify(debugEvents));
  });

  it("validates inputs and fails closed on missing admin secret before hitting the network", async () => {
    const saved = {
      NEPHIS_ADMIN_SECRET: process.env.NEPHIS_ADMIN_SECRET,
      THANATON_ADMIN_SECRET: process.env.THANATON_ADMIN_SECRET,
      X_ADMIN_SECRET: process.env.X_ADMIN_SECRET,
    };
    delete process.env.NEPHIS_ADMIN_SECRET;
    delete process.env.THANATON_ADMIN_SECRET;
    delete process.env.X_ADMIN_SECRET;

    try {
      const client = new ThanatonClient({ baseUrl, apiKey: TEST_API_KEY });
      await assert.rejects(() => client.getLabBranchXray("", "student-a"), ThanatonError);
      await assert.rejects(() => client.compareLabProbe("lab-1", { branch: "main" }), ThanatonError);
      await assert.rejects(
        () => client.compareLabProbe("lab-1", { branch: "student-a", mode: "grpc" }),
        ThanatonError
      );
      await assert.rejects(() => client.getSandboxIsolation("  "), ThanatonError);
      await assert.rejects(() => client.getLabBranchCheckpoints("lab-1", ""), ThanatonError);
      await assert.rejects(() => client.getWarmPool(""), ThanatonError);
      await assert.rejects(() => client.getBranchRowDiff("mn_prj_1", ""), ThanatonError);
      await assert.rejects(() => client.getAdminTrace("req-1"), ThanatonError);
      await assert.rejects(() => client.getQuotaLeases(), ThanatonError);
      await assert.rejects(() => client.getWebhookDeliveries(), ThanatonError);
      assert.equal(recorded.length, 0);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v !== undefined) process.env[k] = v;
      }
    }
  });

  it("propagates HTTP 503, 404, and 429 errors with X-Request-ID and zero silent fallbacks", async () => {
    const client = new NephisClient({ baseUrl, apiKey: TEST_API_KEY, requestId: "req-ts-err" });
    const mnemon = new MnemonClient({ apiUrl: baseUrl, apiKey: TEST_API_KEY, requestId: "req-mn-err" });

    errorConfig = {
      status: 503,
      requestId: "srv-ts-503",
      body: { available: false, error: "kernel isolation telemetry unavailable on non-Linux host" },
    };
    await assert.rejects(
      () => client.getSandboxIsolation("sbx-1"),
      (err) => {
        assert.ok(err instanceof ServiceUnavailableError);
        assert.equal(err.statusCode, 503);
        assert.equal(err.requestId, "srv-ts-503");
        assertNoSecrets(String(err.message));
        return true;
      }
    );

    errorConfig = {
      status: 404,
      requestId: "srv-ts-404",
      body: { error: "lab branch not found" },
    };
    await assert.rejects(
      () => client.getLabBranchXray("lab-missing", "student-z"),
      (err) => {
        assert.ok(err instanceof ThanatonAPIError);
        assert.equal(err.statusCode, 404);
        assert.equal(err.requestId, "srv-ts-404");
        assertNoSecrets(String(err.message));
        return true;
      }
    );

    errorConfig = {
      status: 429,
      requestId: "srv-ts-429",
      retryAfter: 11,
      body: { error: "rate limit exceeded" },
    };
    await assert.rejects(
      () => client.compareLabProbe("lab-1", { branch: "student-a", mode: "http", path: "/" }),
      (err) => {
        assert.ok(err instanceof ThanatonRateLimitError);
        assert.equal(err.statusCode, 429);
        assert.equal(err.retryAfter, 11);
        assert.equal(err.requestId, "srv-ts-429");
        assertNoSecrets(String(err.message));
        return true;
      }
    );

    // MnemonClient 503 / 404 / 429
    for (const [status, retryAfter] of [
      [503, undefined],
      [404, undefined],
      [429, 8],
    ]) {
      errorConfig = {
        status,
        requestId: `srv-mn-ts-${status}`,
        retryAfter,
        body: { error: `mnemon error ${status}` },
      };
      await assert.rejects(
        () => mnemon.getWarmPool("mn_prj_1"),
        (err) => {
          assert.ok(err instanceof MnemonError);
          assert.equal(err.statusCode, status);
          assert.equal(err.requestId, `srv-mn-ts-${status}`);
          if (retryAfter !== undefined) assert.equal(err.retryAfter, retryAfter);
          assertNoSecrets(String(err.message));
          return true;
        }
      );
    }
  });

  it("matches Go control-plane handler contracts and OpenAPI 3.1.0 spec", () => {
    const spec = JSON.parse(fs.readFileSync(OPENAPI_PATH, "utf8"));
    assert.equal(spec.openapi, "3.1.0");
    assert.ok(spec.paths["/v1/quotas"]);
    assert.ok(spec.paths["/api/v1/labs/{id}/webhooks/receipts"]);

    const goCombined = [
      fs.readFileSync(THANATON_XRAY_GO, "utf8"),
      fs.readFileSync(THANATON_ISOLATION_GO, "utf8"),
      fs.readFileSync(MNEMON_WARM_POOL_GO, "utf8"),
      fs.readFileSync(MNEMON_ROW_DIFF_GO, "utf8"),
    ].join("\n");

    const tsTypes = fs.readFileSync(TS_TYPES_PATH, "utf8");
    for (const structName of [
      "BranchXRayResponse",
      "CompareProbeResponse",
      "SandboxIsolationResponse",
      "WarmPoolStatusResponse",
      "RowDiffResponse",
    ]) {
      const goMatch = goCombined.match(new RegExp(`type\\s+${structName}\\s+struct\\s*\\{([\\s\\S]*?)\\n\\}`));
      assert.ok(goMatch, `Go struct ${structName} not found`);
      const goFields = [...goMatch[1].matchAll(/`json:"([a-z0-9_]+)(?:,omitempty)?"`/g)].map((m) => m[1]);

      const tsMatch = tsTypes.match(new RegExp(`export\\s+interface\\s+${structName}\\s*\\{([\\s\\S]*?)\\n\\}`));
      assert.ok(tsMatch, `TS interface ${structName} not found`);
      for (const field of goFields) {
        assert.ok(
          new RegExp(`\\b${field}\\??:`).test(tsMatch[1]),
          `TS interface ${structName} missing Go JSON field '${field}'`
        );
      }
    }
  });
});
