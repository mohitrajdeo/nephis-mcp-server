/**
 * Cohort prewarming, 6-field reservations, grading jobs, and mesh node helpers.
 */

import { ThanatonError } from "../errors.js";
import type { ThanatonClient } from "../client.js";


export async function createCohortReservation(client: ThanatonClient, 
  reservation: Record<string, any>,
  opts: { idempotencyKey?: string } = {}
): Promise<Record<string, any>> {
  if (!reservation || typeof reservation !== "object" || Array.isArray(reservation)) {
    throw new ThanatonError("createCohortReservation requires a reservation object");
  }
  const requiredFields = [
    "expected_students",
    "exam_start",
    "duration_min",
    "target_mesh_kind",
    "lead_time_min",
    "lab_id",
  ];
  const missing = requiredFields.filter(
    (f) =>
      reservation[f] === undefined ||
      reservation[f] === null ||
      (typeof reservation[f] === "string" && !reservation[f].trim())
  );
  if (missing.length > 0) {
    throw new ThanatonError(
      `createCohortReservation missing required fields: ${missing.join(", ")}. Required: ${requiredFields.join(", ")}.`
    );
  }
  const headers = opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : undefined;
  return client.request<Record<string, any>>("POST", "/v1/cohorts/reservations", reservation, headers);
}

export async function prewarmCohort(client: ThanatonClient, options: import("../types.js").PrewarmCohortOptions): Promise<import("../types.js").CohortRecord> {
  const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
  return client.request<import("../types.js").CohortRecord>(
    "POST",
    "/v1/cohorts/prewarm",
    {
      cohort_id: options.cohortId,
      name: options.name,
      count: options.count,
      template: options.template,
      runtime: options.runtime,
      db_engine: options.dbEngine,
      profile: options.profile,
      external_ids: options.externalIds,
      webhook_url: options.webhookUrl,
      webhook_secret: options.webhookSecret,
    },
    headers
  );
}

export async function getCohort(client: ThanatonClient, cohortId: string): Promise<import("../types.js").CohortRecord> {
  return client.request<import("../types.js").CohortRecord>("GET", `/v1/cohorts/${encodeURIComponent(cohortId)}`);
}

export async function getCohortFleet(client: ThanatonClient, cohortId: string): Promise<import("../types.js").CohortFleetResult> {
  return client.request<import("../types.js").CohortFleetResult>("GET", `/v1/cohorts/${encodeURIComponent(cohortId)}/fleet`);
}

export async function cohortSlotAction(client: ThanatonClient, cohortId: string, slotId: string, action: "restart" | "reset" | "kill"): Promise<any> {
  return client.request<any>(
    "POST",
    `/v1/cohorts/${encodeURIComponent(cohortId)}/slots/${encodeURIComponent(slotId)}/${action}`
  );
}

export async function teardownCohort(client: ThanatonClient, cohortId: string): Promise<import("../types.js").CohortTeardownResult> {
  return client.request<import("../types.js").CohortTeardownResult>(
    "POST",
    `/v1/cohorts/${encodeURIComponent(cohortId)}/teardown`
  );
}

export async function submitJob(client: ThanatonClient, options: import("../types.js").SubmitJobOptions): Promise<import("../types.js").SubmitJobResult> {
  const headers = options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
  return client.request<import("../types.js").SubmitJobResult>(
    "POST",
    "/v1/jobs/submit",
    {
      cohort_id: options.cohortId,
      external_id: options.externalId,
      kind: options.kind || "code",
      target_url: options.targetUrl,
      payload: options.payload,
      webhook_url: options.webhookUrl,
      webhook_secret: options.webhookSecret,
    },
    headers
  );
}

export async function getJob(client: ThanatonClient, jobId: string): Promise<import("../types.js").GradingJob> {
  return client.request<import("../types.js").GradingJob>("GET", `/v1/jobs/${encodeURIComponent(jobId)}`);
}

export async function getJobsLeaderboard(client: ThanatonClient, options: { cohortId?: string; limit?: number } = {}): Promise<import("../types.js").JobsLeaderboardResult> {
  const params = new URLSearchParams();
  if (options.cohortId) params.set("cohort_id", options.cohortId);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const qs = params.toString();
  return client.request<import("../types.js").JobsLeaderboardResult>("GET", `/v1/jobs/leaderboard${qs ? `?${qs}` : ""}`);
}

export async function getRuntimeProfile(client: ThanatonClient, adminSecret?: string): Promise<import("../types.js").RuntimeProfile> {
  const headers = adminSecret ? { "X-Admin-Secret": adminSecret } : undefined;
  return client.request<import("../types.js").RuntimeProfile>("GET", "/v1/admin/profile", undefined, headers);
}

export async function setRuntimeProfile(client: ThanatonClient, 
  profile: import("../types.js").RuntimeProfileMode,
  options: { cohortId?: string; adminSecret?: string } = {}
): Promise<import("../types.js").SetRuntimeProfileResult> {
  const headers = options.adminSecret ? { "X-Admin-Secret": options.adminSecret } : undefined;
  return client.request<import("../types.js").SetRuntimeProfileResult>(
    "POST",
    "/v1/admin/profile",
    { profile, cohort_id: options.cohortId },
    headers
  );
}

export async function listMeshNodes(client: ThanatonClient, options: { kind?: "thanaton" | "mnemon" | "eschaton"; adminSecret?: string } = {}): Promise<{ nodes: import("../types.js").MeshNode[] }> {
  const headers = options.adminSecret ? { "X-Admin-Secret": options.adminSecret } : undefined;
  const qs = options.kind ? `?kind=${encodeURIComponent(options.kind)}` : "";
  return client.request<{ nodes: import("../types.js").MeshNode[] }>("GET", `/v1/internal/nodes${qs}`, undefined, headers);
}
