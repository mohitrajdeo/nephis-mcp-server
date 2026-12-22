import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ThanatonClient } from "../dist/index.js";

test("gradeLabBranch({ async: true }) sends ?mode=async and getGradeJob/waitForGradeJob poll to completion", async () => {
  const calls: Array<{ method: string; url: string; body: any }> = [];
  let polls = 0;

  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      calls.push({ method: req.method || "", url: req.url || "", body });

      if (req.method === "POST" && (req.url || "").includes("/grade?mode=async")) {
        res.writeHead(202, {
          "Content-Type": "application/json",
          Location: "/api/v1/labs/lab-1/branches/student-1/grade/job-ts-1",
        });
        res.end(
          JSON.stringify({
            job_id: "job-ts-1",
            lab_id: "lab-1",
            branch: "student-1",
            status: "queued",
            poll_url: "/api/v1/labs/lab-1/branches/student-1/grade/job-ts-1",
            stream_url: "/api/v1/labs/lab-1/branches/student-1/grade/job-ts-1/stream",
          })
        );
        return;
      }

      if (req.method === "GET" && req.url === "/api/v1/labs/lab-1/branches/student-1/grade/job-ts-1") {
        polls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        if (polls === 1) {
          res.end(JSON.stringify({ job_id: "job-ts-1", lab_id: "lab-1", branch: "student-1", status: "running" }));
        } else {
          res.end(
            JSON.stringify({
              job_id: "job-ts-1",
              lab_id: "lab-1",
              branch: "student-1",
              status: "completed",
              result: { lab_id: "lab-1", branch: "student-1", passed: true, score: 100, total_checks: 2, passed_checks: 2, results: [] },
            })
          );
        }
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address() as { port: number };
  try {
    const client = new ThanatonClient({
      apiKey: "nephis_live_ts_test",
      baseUrl: `http://127.0.0.1:${addr.port}`,
    });

    const queued = await client.gradeLabBranch("lab-1", "student-1", {
      command: "pytest -q",
      async: true,
    });
    assert.equal(queued.job_id, "job-ts-1");
    assert.equal(queued.status, "queued");
    assert.equal(calls[0].body.async, true);
    assert.equal(calls[0].body.mode, "async");

    const done = await client.waitForGradeJob("lab-1", "student-1", "job-ts-1", {
      pollIntervalMs: 50,
      timeoutMs: 5000,
    });
    assert.equal(done.status, "completed");
    assert.equal(done.result?.passed, true);
    assert.equal(polls, 2);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
