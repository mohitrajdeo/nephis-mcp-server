import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  ThanatonClient,
  EschatonClient,
  EschatonError,
  ThanatonError,
  ThanatonRateLimitError,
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
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

test("createLabBranch defaults lab_profile to checkpoint_lean, supports resetLabBranch and gradeLabBranch files_diff", async () => {
  await withCaptureServer(
    (call) => ({ ok: true, path: call.url, lab_profile: call.body?.lab_profile }),
    async (base, calls) => {
      const client = new ThanatonClient({ baseUrl: base, apiKey: "mrd_live_ts_test_01" });

      await client.createLabBranch("lab_1", { name: "student-1" });
      await client.createLabBranch("lab_1", { name: "student-2", labProfile: "browser_zero", isolationMode: "logical" });
      await client.resetLabBranch("lab_1", "student-1", { hard: true, snapshotId: "snap_01" });
      await client.gradeLabBranch("lab_1", "student-1", {
        command: "pytest -q",
        filesDiff: { "app.py": "print('fixed')\n" },
      });

      assert.deepEqual(
        calls.map((c) => c.url),
        [
          "/api/v1/labs/lab_1/branches",
          "/api/v1/labs/lab_1/branches",
          "/api/v1/labs/lab_1/branches/student-1/reset",
          "/api/v1/labs/lab_1/branches/student-1/grade",
        ]
      );
      assert.equal(calls[0].body.lab_profile, "checkpoint_lean");
      assert.equal(calls[1].body.lab_profile, "browser_zero");
      assert.deepEqual(calls[2].body, { hard: true, snapshot_id: "snap_01" });
      assert.deepEqual(calls[3].body, {
        command: "pytest -q",
        files_diff: { "app.py": "print('fixed')\n" },
      });
    }
  );
});

test("invalid labProfile, executionMode, or filesDiff fail locally before request", async () => {
  const client = new ThanatonClient({ baseUrl: "http://127.0.0.1:9", apiKey: "mrd_live_ts_test_02" });
  await assert.rejects(
    () => client.createLabBranch("lab_1", { labProfile: "firecracker" as any }),
    /invalid lab_profile/
  );
  await assert.rejects(
    () => client.createLabBranch("lab_1", { executionMode: "vm" as any }),
    /execution_mode must be "sandbox"/
  );
  await assert.rejects(
    () => client.gradeLabBranch("lab_1", "s1", { filesDiff: ["bad"] as any }),
    /files_diff.*must be an object/i
  );
});

test("ThanatonError and EschatonError normalize status_code, error_code, request_id, and retry_after", async () => {
  const tErr = new ThanatonError("boom", {
    statusCode: 429,
    errorCode: "MAX_CONCURRENT_BRANCHES_EXCEEDED",
    requestId: "req_ts_1",
    retryAfter: 4,
  });
  assert.equal(tErr.status_code, 429);
  assert.equal(tErr.error_code, "MAX_CONCURRENT_BRANCHES_EXCEEDED");
  assert.equal(tErr.request_id, "req_ts_1");
  assert.equal(tErr.retry_after, 4);
  assert.match(tErr.remediation, /max_concurrent_branches/);

  const eErr = new EschatonError("boom", 429, "{}", {
    errorCode: "RATE_LIMIT_EXCEEDED",
    requestId: "req_ts_2",
    retryAfter: 2,
  });
  assert.equal(eErr.status_code, 429);
  assert.equal(eErr.error_code, "RATE_LIMIT_EXCEEDED");
  assert.equal(eErr.request_id, "req_ts_2");
  assert.equal(eErr.retry_after, 2);

  await withCaptureServer(
    () => ({
      status: 429,
      headers: { "Retry-After": "3", "X-Request-ID": "req_ts_429" },
      body: { error: "max_concurrent_branches limit exceeded", error_code: "MAX_CONCURRENT_BRANCHES_EXCEEDED" },
    }),
    async (base) => {
      const client = new ThanatonClient({ baseUrl: base, apiKey: "mrd_live_ts_429" });
      await assert.rejects(
        () => client.createLabBranch("lab_1", { name: "s1" }),
        (err: any) => {
          assert.ok(err instanceof ThanatonRateLimitError);
          assert.equal(err.status_code, 429);
          assert.equal(err.request_id, "req_ts_429");
          assert.equal(err.retry_after, 3);
          return true;
        }
      );

      const ec = new EschatonClient({ baseUrl: base, apiKey: "esk_live_ts_429" });
      await assert.rejects(
        () => ec.executeSuite({ sourceCode: "print(1)", languageId: 204 }),
        (err: any) => {
          assert.ok(err instanceof EschatonError);
          assert.equal(err.status_code, 429);
          assert.equal(err.request_id, "req_ts_429");
          assert.equal(err.retry_after, 3);
          return true;
        }
      );
    }
  );
});
