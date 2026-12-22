import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = process.env.TS_SDK_DIST_DIR || path.resolve(__dirname, "..", "dist");
const sdk = await import(pathToFileURL(path.join(distDir, "index.js")).href);

const {
  NephisClient,
  ThanatonClient,
  EschatonClient,
  MnemonClient,
  ThanatonError,
  AuthenticationError,
  ThanatonRateLimitError,
  InsufficientCreditsError,
  MnemonError,
} = sdk;

describe("TypeScript SDK Observability, Request-ID & Error Parity Audit", () => {
  let server;
  let baseUrl;
  const receivedHeaders = [];

  before(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      const reqId = String(req.headers["x-request-id"] || "");
      receivedHeaders.push({
        method: req.method,
        path: url.pathname,
        requestId: reqId,
        authorization: req.headers["authorization"],
      });

      if (url.pathname === "/v1/health" || url.pathname === "/healthz") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Request-ID": reqId || "srv-health-1",
          "X-Nephis-Warnings": "cache warming in progress",
        });
        res.end(JSON.stringify({ status: "ok", warnings: ["minor drift detected"] }));
        return;
      }

      if (url.pathname === "/api/v1/projects" || url.pathname === "/v1/projects" || url.pathname === "/db/api/v1/projects" || url.pathname === "/v1/tenants") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Request-ID": reqId || "srv-proj-1",
          "X-Journal-Pending": "1",
        });
        res.end(JSON.stringify({ projects: [{ id: "proj-1", name: "demo" }] }));
        return;
      }

      if (url.pathname === "/v1/execute") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Request-ID": reqId || "srv-exec-1",
          "X-Nephis-Warnings": "sandbox cold start",
        });
        res.end(JSON.stringify({ verdict: "Accepted", stdout: "42\n" }));
        return;
      }

      if (url.pathname === "/v1/auth-fail") {
        res.writeHead(401, {
          "Content-Type": "application/json",
          "X-Request-ID": reqId || "srv-err-401",
        });
        res.end(JSON.stringify({
          error: "invalid api key",
          error_code: "AUTH_INVALID_KEY",
          remediation: "Rotate NEPHIS_API_KEY and retry.",
        }));
        return;
      }

      if (url.pathname === "/v1/rate-limit") {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "X-Request-ID": reqId || "srv-err-429",
          "Retry-After": "12",
        });
        res.end(JSON.stringify({
          error: "too many requests",
          error_code: "RATE_LIMITED",
        }));
        return;
      }

      if (url.pathname === "/v1/billing-fail") {
        res.writeHead(402, {
          "Content-Type": "application/json",
          "X-Request-ID": reqId || "srv-err-402",
        });
        res.end(JSON.stringify({
          error: "insufficient credits",
          error_code: "INSUFFICIENT_CREDITS",
        }));
        return;
      }

      res.writeHead(404, {
        "Content-Type": "application/json",
        "X-Request-ID": reqId || "srv-err-404",
      });
      res.end(JSON.stringify({ error: "not found", error_code: "NOT_FOUND" }));
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("NephisClient & ThanatonClient send X-Request-ID, invoke debugHook, and surface warnings", async () => {
    const events = [];
    const client = new NephisClient({
      apiKey: "nep_test_secret_1234567890",
      baseUrl,
      requestId: "caller-req-nephis-01",
      debugHook: (ev) => events.push(ev),
    });

    const health = await client.health();
    assert.equal(health.status, "ok");
    assert.equal(client.lastRequestId, "caller-req-nephis-01");
    assert.ok(client.lastWarnings.includes("cache warming in progress"));
    assert.ok(client.lastWarnings.includes("minor drift detected"));

    const reqEvent = events.find((e) => e.phase === "request");
    const resEvent = events.find((e) => e.phase === "response");
    assert.ok(reqEvent, "Expected debugHook request event");
    assert.ok(resEvent, "Expected debugHook response event");
    assert.equal(reqEvent.requestId, "caller-req-nephis-01");
    assert.ok(!JSON.stringify(reqEvent.headers || {}).includes("nep_test_secret_1234567890"), "API key must be redacted in debugHook");

    const thanaton = new ThanatonClient({
      apiKey: "nep_test_secret_1234567890",
      baseUrl,
      requestId: "caller-req-thanaton-01",
    });
    await thanaton.listProjects();
    assert.equal(thanaton.lastRequestId, "caller-req-thanaton-01");
    assert.ok(thanaton.lastWarnings.some((w) => w.includes("Event journal write pending")));
  });

  it("EschatonClient sends X-Request-ID, honors caller requestId/debugHook, and surfaces warnings", async () => {
    const events = [];
    const eschaton = new EschatonClient({
      apiKey: "nep_test_eschaton_key",
      baseUrl,
      requestId: "caller-req-eschaton-01",
      debugHook: (ev) => events.push(ev),
    });

    const out = await eschaton.execute({ language_id: 204, source_code: "print(42)" });
    assert.equal(out.verdict, "Accepted");
    assert.equal(eschaton.lastRequestId, "caller-req-eschaton-01");
    assert.ok(eschaton.lastWarnings.includes("sandbox cold start"));
    assert.ok(events.some((e) => e.phase === "response" && e.service === "eschaton"));
  });

  it("MnemonClient sends X-Request-ID, honors caller requestId/debugHook, and surfaces warnings", async () => {
    const events = [];
    const mnemon = new MnemonClient({
      apiKey: "nep_test_mnemon_key",
      baseUrl,
      requestId: "caller-req-mnemon-01",
      debugHook: (ev) => events.push(ev),
    });

    await mnemon.listDatabases();
    assert.equal(mnemon.lastRequestId, "caller-req-mnemon-01");
    assert.ok(mnemon.lastWarnings.some((w) => w.includes("Event journal write pending")));
    assert.ok(events.some((e) => e.phase === "response" && e.service === "mnemon"));
  });

  it("exposes status_code, error_code, request_id, service, and remediation on all raised errors", async () => {
    const client = new NephisClient({
      apiKey: "nep_test_key",
      baseUrl,
      requestId: "err-trace-01",
    });

    await assert.rejects(
      () => client.request("GET", "/v1/auth-fail"),
      (err) => {
        assert.ok(err instanceof AuthenticationError);
        assert.equal(err.statusCode, 401);
        assert.equal(err.status_code, 401);
        assert.equal(err.errorCode, "AUTH_INVALID_KEY");
        assert.equal(err.error_code, "AUTH_INVALID_KEY");
        assert.equal(err.requestId, "err-trace-01");
        assert.equal(err.request_id, "err-trace-01");
        assert.ok(err.service === "nephis" || err.service === "thanaton");
        assert.equal(err.remediation, "Rotate NEPHIS_API_KEY and retry.");
        return true;
      }
    );

    await assert.rejects(
      () => client.request("GET", "/v1/rate-limit"),
      (err) => {
        assert.ok(err instanceof ThanatonRateLimitError);
        assert.equal(err.status_code, 429);
        assert.equal(err.error_code, "RATE_LIMITED");
        assert.equal(err.request_id, "err-trace-01");
        assert.ok(err.service === "nephis" || err.service === "thanaton");
        assert.equal(err.retryAfter, 12);
        assert.ok(err.remediation && err.remediation.length > 0);
        return true;
      }
    );

    await assert.rejects(
      () => client.request("GET", "/v1/billing-fail"),
      (err) => {
        assert.ok(err instanceof InsufficientCreditsError);
        assert.equal(err.status_code, 402);
        assert.equal(err.error_code, "INSUFFICIENT_CREDITS");
        assert.ok(err.service === "nephis" || err.service === "thanaton");
        assert.ok(err.remediation && err.remediation.length > 0);
        return true;
      }
    );

    const mnemon = new MnemonClient({ apiKey: "nep_test_key", baseUrl, requestId: "mnemon-err-404" });
    await assert.rejects(
      () => mnemon.deleteDatabase("missing-proj"),
      (err) => {
        assert.ok(err instanceof MnemonError);
        assert.equal(err.status_code, 404);
        assert.equal(err.error_code, "NOT_FOUND");
        assert.equal(err.request_id, "mnemon-err-404");
        assert.equal(err.service, "mnemon");
        assert.ok(err.remediation && err.remediation.length > 0);
        return true;
      }
    );
  });
});
