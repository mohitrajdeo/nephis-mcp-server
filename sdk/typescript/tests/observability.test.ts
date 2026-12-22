import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import {
  ThanatonClient,
  MnemonClient,
  EschatonClient,
  AuthenticationError,
  InsufficientCreditsError,
  ThanatonRateLimitError,
  ServiceUnavailableError,
  MnemonError,
} from "../dist/index.js";

function startMockServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => handler(req, res, body));
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as any;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

describe("TypeScript SDK Observability, Error Contract & Doctor", () => {
  it("should expose typed health, readyz, livez, reliability(limit), usage, endpoints, client-logs, and doctor HEALTHY", async () => {
    const recorded: string[] = [];
    const srv = await startMockServer((req, res, body) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      recorded.push(`${req.method} ${u.pathname}${u.search}`);
      res.setHeader("Content-Type", "application/json");
      res.setHeader("X-Request-ID", "tr-ts-1");
      if (u.pathname === "/healthz") return res.end(JSON.stringify({ status: "ok", score: 100 }));
      if (u.pathname === "/readyz") return res.end(JSON.stringify({ ready: true, upstreams: { thanaton: "ok" } }));
      if (u.pathname === "/livez") return res.end(JSON.stringify({ alive: true }));
      if (u.pathname === "/v1/account") return res.end(JSON.stringify({ active: true, is_credits_expired: false, tier: "pro" }));
      if (u.pathname === "/v1/account/usage") return res.end(JSON.stringify({ balance_credits: 500, daily_limit_cr: 1000, daily_usage_cr: 10 }));
      if (u.pathname === "/v1/user/reliability") {
        res.setHeader("X-Journal-Pending", "1");
        return res.end(JSON.stringify({ overall_system_verdict: "UP", active_system_alerts: [], system_status: [] }));
      }
      if (u.pathname === "/v1/endpoints") return res.end(JSON.stringify({ endpoints: ["/healthz"] }));
      if (u.pathname === "/v1/telemetry/client-logs") return res.end(JSON.stringify({ accepted: true, echo: JSON.parse(body) }));
      if (u.pathname === "/v1/execute/preflight") return res.end(JSON.stringify({ allowed: true, verdict: "allowed", recommended_backend: "eschaton", suite: JSON.parse(body).suite }));
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });

    try {
      const client = new ThanatonClient({ baseUrl: srv.url, apiKey: "mrd_live_test" });
      const h = await client.diagnostics.health();
      assert.equal(h.status, "ok");
      assert.equal(h.request_id, "tr-ts-1");

      const r = await client.diagnostics.readyz({ refresh: true });
      assert.equal(r.ready, true);
      assert.ok(recorded.includes("GET /readyz?refresh=1"));

      const l = await client.diagnostics.livez();
      assert.equal(l.alive, true);

      const rel: any = await client.reliability(500);
      assert.ok(recorded.includes("GET /v1/user/reliability?limit=100"));
      assert.ok(Array.isArray(rel._warnings));

      const logRes = await client.reportClientLog({ level: "INFO", message: "hello" });
      assert.equal(logRes.accepted, true);

      const doc = await client.doctor({ includeEndpoints: true });
      assert.equal(doc.overall_verdict, "HEALTHY");
      assert.equal(doc.checks.length, 7);
      assert.ok(!recorded.some((p) => p.includes("/admin/")));

      const eschaton = new EschatonClient({ baseUrl: srv.url, apiKey: "esk_live_test" });
      const pf = await eschaton.preflightCheck("print(1)", 204, "Apex");
      assert.equal(pf.suite, "Apex");
    } finally {
      await srv.close();
    }
  });

  it("should surface typed error subclasses with requestId, retryAfter, and remediation", async () => {
    const srv = await startMockServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      res.setHeader("X-Request-ID", "tr-err-99");
      if (u.pathname === "/v1/account") {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: "bad key", error_code: "INVALID_KEY" }));
      }
      if (u.pathname === "/v1/account/usage") {
        res.statusCode = 402;
        return res.end(JSON.stringify({ error: "no credits" }));
      }
      if (u.pathname === "/v1/endpoints") {
        res.statusCode = 429;
        res.setHeader("Retry-After", "7");
        return res.end(JSON.stringify({ error: "too fast" }));
      }
      if (u.pathname === "/api/v1/user/quotas") {
        res.statusCode = 503;
        return res.end(JSON.stringify({ error: "upstream down" }));
      }
      if (u.pathname === "/v1/tenants/freeze") {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: "unauthorized" }));
      }
      if (u.pathname.startsWith("/storage/v1/")) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: "not found" }));
      }
      res.statusCode = 500;
      res.end("{}");
    });

    try {
      const client = new ThanatonClient({ baseUrl: srv.url, apiKey: "mrd_live_test" });
      await assert.rejects(() => client.getAccount(), (err: any) => err instanceof AuthenticationError && err.requestId === "tr-err-99" && err.errorCode === "INVALID_KEY");
      await assert.rejects(() => client.getAccountUsage(), (err: any) => err instanceof InsufficientCreditsError && err.statusCode === 402);
      await assert.rejects(() => client.getEndpoints(), (err: any) => err instanceof ThanatonRateLimitError && err.retryAfterSeconds === 7 && err.requestId === "tr-err-99");
      await assert.rejects(() => client.getUserQuotas(), (err: any) => err instanceof ServiceUnavailableError && err.statusCode === 503);

      const mnemon = new MnemonClient({ apiUrl: srv.url, apiKey: "mrd_live_test" });
      await assert.rejects(() => mnemon.freeze("t1"), (err: any) => err instanceof MnemonError && err.statusCode === 401 && err.requestId === "tr-err-99");
      const delMissing = await mnemon.storageDelete("t1", "main", "missing.txt");
      assert.equal(delMissing, false);
    } finally {
      await srv.close();
    }
  });

  it("should report FAIL on 503 readyz and DEGRADED on missing API key in doctor()", async () => {
    const srv = await startMockServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      res.setHeader("X-Request-ID", "tr-doc-503");
      if (u.pathname === "/healthz") return res.end(JSON.stringify({ status: "degraded" }));
      if (u.pathname === "/readyz") {
        res.statusCode = 503;
        return res.end(JSON.stringify({ ready: false, upstreams: { "event-journal": "unreachable" } }));
      }
      if (u.pathname === "/v1/execute/preflight") return res.end(JSON.stringify({ allowed: true, verdict: "allowed", recommended_backend: "eschaton" }));
      res.statusCode = 404;
      res.end("{}");
    });

    try {
      const clientNoKey = new ThanatonClient({ baseUrl: srv.url });
      clientNoKey.apiKey = "";
      const doc = await clientNoKey.doctor();
      assert.equal(doc.overall_verdict, "FAIL");
      const readyzCheck = doc.checks.find((c) => c.name === "gateway_readyz")!;
      assert.equal(readyzCheck.status, "FAIL");
      assert.equal(readyzCheck.http_status, 503);
      assert.equal(readyzCheck.request_id, "tr-doc-503");
      const authCheck = doc.checks.find((c) => c.name === "auth_and_account")!;
      assert.equal(authCheck.status, "SKIP");
    } finally {
      await srv.close();
    }
  });
});
