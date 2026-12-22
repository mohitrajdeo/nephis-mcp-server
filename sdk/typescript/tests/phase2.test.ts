import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ThanatonClient, ThanatonAPIError } from "../dist/index.js";

const API_KEY = process.env.NEPHIS_API_KEY || process.env.THANATON_API_KEY || process.env.ESCHATON_API_KEY;
if (!API_KEY) {
  throw new Error("NEPHIS_API_KEY or THANATON_API_KEY environment variable is required.");
}
const BASE_URL = process.env.NEPHIS_BASE_URL || process.env.THANATON_API_URL || "https://nephis.theeducode.com";
const ADMIN_SECRET = process.env.NEPHIS_ADMIN_SECRET || "";

describe("Nephis TypeScript SDK - Phase 2 Live Integration Tests", () => {
  const client = new ThanatonClient({ baseUrl: BASE_URL, apiKey: API_KEY, timeoutMs: 60000 });

  it("should submit a bounded grading job, poll until completion, and read real leaderboard", async () => {
    const idem = `ts-job-${Date.now()}`;
    const sub = await client.submitJob({
      cohortId: "ts_sdk_test",
      externalId: "ts_sdk_probe",
      kind: "code",
      idempotencyKey: idem,
      payload: {
        source_code: "print(6 * 7)",
        language_id: 204,
      },
    });
    assert.ok(sub.job_id.startsWith("job_"));
    assert.equal(sub.status, "QUEUED");

    // Idempotency check
    const subDup = await client.submitJob({
      cohortId: "ts_sdk_test",
      externalId: "ts_sdk_probe",
      kind: "code",
      idempotencyKey: idem,
      payload: { source_code: "print(6 * 7)", language_id: 204 },
    });
    assert.equal(subDup.job_id, sub.job_id);

    // Poll until terminal state
    let job = await client.getJob(sub.job_id);
    const deadline = Date.now() + 25000;
    while ((job.status === "QUEUED" || job.status === "RUNNING") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      job = await client.getJob(sub.job_id);
    }
    assert.ok(job.status === "PASSED" || job.status === "FAILED", `Expected terminal state, got ${job.status}`);
    assert.equal(job.status, "PASSED", `Job failed: stderr=${job.stderr} error=${job.error}`);
    assert.ok((job.stdout || "").includes("42"));

    const lb = await client.getJobsLeaderboard({ cohortId: "ts_sdk_test", limit: 10 });
    assert.equal(lb.cohort_id, "ts_sdk_test");
    assert.ok(lb.total >= 1);
    assert.ok(lb.leaderboard.some((j) => j.job_id === sub.job_id));
  });

  it("should prewarm a cohort, inspect fleet metrics, reset a slot, and tear down cleanly", async () => {
    const cohort = await client.prewarmCohort({
      name: `ts-sdk-cohort-${Date.now()}`,
      count: 2,
      template: "python",
      runtime: "python",
      profile: "warm_pool",
      externalIds: ["ts_student_1", "ts_student_2"],
      idempotencyKey: `ts-coh-${Date.now()}`,
    });
    assert.ok(cohort.cohort_id.startsWith("coh_"));
    assert.equal(cohort.count, 2);
    assert.equal(cohort.slots.length, 2);

    try {
      let fetched = await client.getCohort(cohort.cohort_id);
      const deadline = Date.now() + 30000;
      while (fetched.state === "PROVISIONING" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 300));
        fetched = await client.getCohort(cohort.cohort_id);
      }
      assert.equal(fetched.cohort_id, cohort.cohort_id);
      assert.ok(fetched.state === "READY" || fetched.state === "DEGRADED", `Unexpected cohort state: ${fetched.state}`);

      const fleet = await client.getCohortFleet(cohort.cohort_id);
      assert.equal(fleet.cohort_id, cohort.cohort_id);
      assert.equal(fleet.slots.length, 2);

      const readySlot = fleet.slots.find((s) => s.slug && s.state === "READY");
      assert.ok(readySlot, `Expected at least one READY slot, got: ${JSON.stringify(fleet.slots)}`);
      assert.ok(readySlot.live_metrics && typeof readySlot.live_metrics.state === "string");

      const directMetrics = await client.getSlotLiveMetrics(readySlot.slug);
      assert.ok(directMetrics && typeof directMetrics.state === "string");

      const resetRes = await client.cohortSlotAction(cohort.cohort_id, readySlot.slot_id, "reset");
      assert.ok(resetRes);
    } finally {
      const td = await client.teardownCohort(cohort.cohort_id);
      assert.equal(td.cohort_id, cohort.cohort_id);
      assert.equal(td.state, "TORN_DOWN");
    }
  });

  it("should enforce admin auth on runtime profile and node mesh endpoints", async () => {
    if (ADMIN_SECRET) {
      const prof = await client.getRuntimeProfile(ADMIN_SECRET);
      assert.ok(prof && typeof prof.idle_sleep_sec === "number");
      const nodes = await client.listMeshNodes({ adminSecret: ADMIN_SECRET });
      assert.ok(Array.isArray(nodes.nodes));
    } else {
      await assert.rejects(
        () => client.listMeshNodes(),
        (err: any) => err instanceof ThanatonAPIError && (err.statusCode === 401 || err.statusCode === 403)
      );
    }
  });
});
