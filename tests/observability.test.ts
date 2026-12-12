import test from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import { spawn } from "node:child_process";
import * as path from "node:path";

interface MockScenario {
  healthStatus?: number;
  healthBody?: any;
  readyzStatus?: number;
  readyzBody?: any;
  accountStatus?: number;
  accountBody?: any;
  usageStatus?: number;
  usageBody?: any;
  reliabilityStatus?: number;
  reliabilityBody?: any;
  preflightStatus?: number;
  preflightBody?: any;
  eventsStatus?: number;
  eventsBody?: any;
  eventsHeaders?: Record<string, string>;
  clientLogsBody?: any;
  endpointsBody?: any;
  adminCalls?: string[];
  recordedPaths?: string[];
}

function startMockGateway(scenario: MockScenario): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = urlObj.pathname;
      scenario.recordedPaths?.push(`${req.method} ${pathname}${urlObj.search}`);
      if (pathname.includes("/admin/") || pathname.includes("/fleet/")) {
        scenario.adminCalls?.push(pathname);
      }

      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("X-Request-ID", "tr-mock-req-123");

        if (pathname === "/api/v1/auth/whoami") {
          const auth = req.headers.authorization || "";
          if (!auth) {
            res.statusCode = 401;
            res.end(JSON.stringify({ error: "unauthorized" }));
            return;
          }
          res.statusCode = 200;
          res.end(JSON.stringify({ tenant_id: "t-mock", email: "dev@example.com" }));
          return;
        }
        if (pathname === "/healthz") {
          res.statusCode = scenario.healthStatus ?? 200;
          res.end(JSON.stringify(scenario.healthBody ?? { status: "ok", score: 100 }));
          return;
        }
        if (pathname === "/readyz") {
          res.statusCode = scenario.readyzStatus ?? 200;
          res.end(JSON.stringify(scenario.readyzBody ?? { ready: true, upstreams: { thanaton: "ok", mnemon: "ok", "event-journal": "ok" } }));
          return;
        }
        if (pathname === "/v1/account") {
          res.statusCode = scenario.accountStatus ?? 200;
          res.end(JSON.stringify(scenario.accountBody ?? { active: true, is_credits_expired: false, tier: "pro" }));
          return;
        }
        if (pathname === "/v1/account/usage") {
          res.statusCode = scenario.usageStatus ?? 200;
          res.end(JSON.stringify(scenario.usageBody ?? { balance_credits: 500, daily_limit_cr: 1000, daily_usage_cr: 50 }));
          return;
        }
        if (pathname === "/v1/user/reliability") {
          res.statusCode = scenario.reliabilityStatus ?? 200;
          res.end(JSON.stringify(scenario.reliabilityBody ?? { overall_system_verdict: "UP", active_system_alerts: [], system_status: [] }));
          return;
        }
        if (pathname === "/v1/execute/preflight") {
          res.statusCode = scenario.preflightStatus ?? 200;
          res.end(JSON.stringify(scenario.preflightBody ?? { allowed: true, verdict: "allowed", recommended_backend: "eschaton" }));
          return;
        }
        if (pathname === "/v1/events") {
          if (scenario.eventsHeaders) {
            for (const [k, v] of Object.entries(scenario.eventsHeaders)) {
              res.setHeader(k, v);
            }
          }
          res.statusCode = scenario.eventsStatus ?? 200;
          if (res.statusCode === 429) {
            res.setHeader("Retry-After", "3");
            res.end(JSON.stringify({ error: "rate limit exceeded", error_code: "RATE_LIMITED" }));
            return;
          }
          res.end(JSON.stringify(scenario.eventsBody ?? { events: [{ id: "ev-1" }] }));
          return;
        }
        if (pathname === "/v1/telemetry/client-logs") {
          res.statusCode = 200;
          res.end(JSON.stringify(scenario.clientLogsBody ?? { accepted: true }));
          return;
        }
        if (pathname === "/v1/endpoints") {
          res.statusCode = 200;
          res.end(JSON.stringify(scenario.endpointsBody ?? { endpoints: ["/healthz", "/readyz"] }));
          return;
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ error: "not found" }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as any;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function runMcpSession(env: Record<string, string>, requests: any[]): Promise<any[]> {
  const serverEntry = path.resolve("src/index.ts");
  const child = spawn("npx", ["tsx", serverEntry], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    shell: process.platform === "win32",
  });

  const responses: any[] = [];
  let buf = "";

  const waitForCount = (count: number, timeoutMs = 15000) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${count} MCP responses; got ${responses.length}`)), timeoutMs);
      const check = () => {
        if (responses.length >= count) {
          clearTimeout(timer);
          resolve();
        }
      };
      child.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            responses.push(JSON.parse(trimmed));
          } catch {}
        }
        check();
      });
      child.on("exit", (code) => {
        if (responses.length < count) {
          clearTimeout(timer);
          reject(new Error(`MCP process exited early (${code})`));
        }
      });
    });

  const waitPromise = waitForCount(requests.length);
  for (const req of requests) {
    child.stdin.write(JSON.stringify(req) + "\n");
  }
  await waitPromise;
  child.kill();
  return responses;
}

test("MCP observability tools, routing isolation, X-Journal-Pending, 429 Retry-After, and nephis_doctor", async () => {
  const scenario: MockScenario = {
    adminCalls: [],
    recordedPaths: [],
    eventsHeaders: { "X-Journal-Pending": "1" },
  };
  const gw = await startMockGateway(scenario);
  try {
    const resps = await runMcpSession(
      {
        NEPHIS_BASE_URL: gw.url,
        THANATON_API_URL: "http://127.0.0.1:1", // unreachable Thanaton host: gateway tools MUST NOT use it
        NEPHIS_API_KEY: "mrd_live_test_key",
        NEPHIS_ADMIN_SECRET: "",
        THANATON_ADMIN_SECRET: "",
      },
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nephis_reliability", arguments: { limit: 999 } } },
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "command_events", arguments: { limit: 5 } } },
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nephis_health", arguments: {} } },
        { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nephis_account_usage", arguments: {} } },
        { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "nephis_endpoints", arguments: {} } },
        { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "nephis_report_client_log", arguments: { level: "ERROR", message: "test log" } } },
        { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "nephis_doctor", arguments: { include_endpoints: true } } },
      ]
    );

    const listResp = resps.find((r) => r.id === 2);
    const toolNames: string[] = listResp.result.tools.map((t: any) => t.name);
    for (const expected of ["command_events", "nephis_health", "nephis_readyz", "nephis_account", "nephis_account_usage", "nephis_endpoints", "nephis_report_client_log", "nephis_doctor"]) {
      assert.ok(toolNames.includes(expected), `missing ${expected} in tools/list`);
    }
    assert.ok(!toolNames.includes("thanaton_fleet_metrics"), "admin fleet tool should be hidden when no admin secret is set");

    const relResp = resps.find((r) => r.id === 3);
    assert.ok(!relResp.result.isError);
    assert.ok(scenario.recordedPaths?.some((p) => p === "GET /v1/user/reliability?limit=100"), "limit should be clamped to 100 and routed to gateway");

    const evResp = resps.find((r) => r.id === 4);
    const evParsed = JSON.parse(evResp.result.content[0].text);
    assert.ok(Array.isArray(evParsed._trace._warnings), "X-Journal-Pending: 1 should populate _trace._warnings");

    const docResp = resps.find((r) => r.id === 9);
    const docParsed = JSON.parse(docResp.result.content[0].text);
    assert.equal(docParsed.overall_verdict, "HEALTHY");
    assert.equal(docParsed.checks.length, 7);
    assert.equal(scenario.adminCalls?.length, 0, "doctor must never call admin routes");
  } finally {
    await gw.close();
  }
});

test("MCP structured error on 429 with Retry-After and nephis_doctor FAIL on 503 readyz", async () => {
  const scenario: MockScenario = {
    eventsStatus: 429,
    healthBody: { status: "degraded" },
    readyzStatus: 503,
    readyzBody: { ready: false, upstreams: { "event-journal": "unreachable" } },
    usageBody: { balance_credits: 0, daily_limit_cr: 100, daily_usage_cr: 0 },
  };
  const gw = await startMockGateway(scenario);
  try {
    const resps = await runMcpSession(
      {
        NEPHIS_BASE_URL: gw.url,
        NEPHIS_API_KEY: "mrd_live_test_key",
      },
      [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "command_events", arguments: {} } },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nephis_doctor", arguments: { refresh: true } } },
      ]
    );

    const errResp = resps.find((r) => r.id === 2);
    assert.equal(errResp.result.isError, true);
    const errJson = JSON.parse(errResp.result.content[0].text);
    assert.equal(errJson.status_code, 429);
    assert.equal(errJson.request_id, "tr-mock-req-123");
    assert.equal(errJson.retry_after, "3");
    assert.equal(errJson.service, "Nephis Gateway");
    assert.ok(errJson.remediation);

    const docResp = resps.find((r) => r.id === 3);
    const docJson = JSON.parse(docResp.result.content[0].text);
    assert.equal(docJson.overall_verdict, "FAIL");
    const readyzCheck = docJson.checks.find((c: any) => c.name === "gateway_readyz");
    assert.equal(readyzCheck.status, "FAIL");
    assert.equal(readyzCheck.http_status, 503);
    assert.equal(readyzCheck.request_id, "tr-mock-req-123");
    const creditsCheck = docJson.checks.find((c: any) => c.name === "credits_and_usage");
    assert.equal(creditsCheck.status, "FAIL");
  } finally {
    await gw.close();
  }
});
