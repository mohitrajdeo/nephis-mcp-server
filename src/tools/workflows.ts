/**
 * Composite workflow & offline verification tools for nephis-mcp-server:
 *   - nephis_quickstart_lab: creates a lab from a starter pack, provisions a student
 *     branch, and performs a real readiness/detail check in one MCP tool call.
 *   - nephis_verify_webhook_receipt: offline constant-time HMAC-SHA256 verification
 *     of NEPHIS webhook receipts (X-Nephis-Signature: sha256=<hex>).
 *
 * Pure TypeScript module using only Node.js stdlib (node:crypto).
 */

import crypto from "node:crypto";
import {
  validateBoundedInteger,
  validateIdempotencyKey,
  validateOptionalCommand,
  validateProjectIdentifier,
} from "../security-guards.js";
import {
  validateLabDatabases,
  validateLabProfile,
  validateStarterFiles,
} from "../course-labs.js";

export const WORKFLOW_TOOL_NAMES = [
  "nephis_quickstart_lab",
  "nephis_verify_webhook_receipt",
] as const;

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export interface QuickstartLabPlan {
  name: string;
  template: string;
  branchName: string;
  labProfile: string;
  databases?: unknown[];
  starterFiles?: Record<string, string>;
  autoStart?: boolean;
  initCommand?: string;
  idleFreezeSeconds?: number;
  ttlSeconds?: number;
  idempotencyKey?: string;
}

export function validateQuickstartLabArgs(
  args: Record<string, unknown>
): { plan?: QuickstartLabPlan; error?: string } {
  const rawName = args.name ?? args.lab_name;
  const nameCheck = validateProjectIdentifier(rawName, "name");
  if (nameCheck.error || !nameCheck.value) {
    return { error: nameCheck.error || "Error: 'name' is required." };
  }

  const rawPack = args.pack ?? args.starter_pack ?? args.template;
  const packCheck = validateProjectIdentifier(rawPack, "pack");
  if (packCheck.error || !packCheck.value) {
    return { error: packCheck.error || "Error: 'pack' (starter pack template) is required." };
  }

  const rawBranch = args.branch_name ?? args.student_branch ?? "student-1";
  const branchCheck = validateProjectIdentifier(rawBranch, "branch_name");
  if (branchCheck.error || !branchCheck.value) {
    return { error: branchCheck.error };
  }

  const profileCheck = validateLabProfile(args.lab_profile ?? "checkpoint_lean");
  if (profileCheck.error) {
    return { error: profileCheck.error };
  }

  const dbsCheck = validateLabDatabases(args.databases);
  if (dbsCheck.error) {
    return { error: dbsCheck.error };
  }

  const starterCheck = validateStarterFiles(args.starter_files, "starter_files");
  if (starterCheck.error) {
    return { error: starterCheck.error };
  }

  const initCmdCheck = validateOptionalCommand(args.init_command, "init_command");
  if (initCmdCheck.error) {
    return { error: initCmdCheck.error };
  }

  if (args.auto_start !== undefined && typeof args.auto_start !== "boolean") {
    return { error: "Error: 'auto_start' must be a boolean." };
  }

  const idleCheck = validateBoundedInteger(args.idle_freeze_seconds, "idle_freeze_seconds", 0, 86400);
  if (idleCheck.error) {
    return { error: idleCheck.error };
  }

  const ttlCheck = validateBoundedInteger(args.ttl_seconds, "ttl_seconds", 60, 2592000);
  if (ttlCheck.error) {
    return { error: ttlCheck.error };
  }

  const idemCheck = validateIdempotencyKey(args.idempotency_key);
  if (idemCheck.error) {
    return { error: idemCheck.error };
  }

  return {
    plan: {
      name: nameCheck.value,
      template: packCheck.value,
      branchName: branchCheck.value,
      labProfile: profileCheck.value ?? "checkpoint_lean",
      ...(dbsCheck.value !== undefined ? { databases: dbsCheck.value } : {}),
      ...(starterCheck.value !== undefined ? { starterFiles: starterCheck.value } : {}),
      ...(args.auto_start !== undefined ? { autoStart: args.auto_start as boolean } : {}),
      ...(initCmdCheck.value !== undefined ? { initCommand: initCmdCheck.value } : {}),
      ...(idleCheck.value !== undefined && idleCheck.value > 0 ? { idleFreezeSeconds: idleCheck.value } : {}),
      ...(ttlCheck.value !== undefined ? { ttlSeconds: ttlCheck.value } : {}),
      ...(idemCheck.value !== undefined ? { idempotencyKey: idemCheck.value } : {}),
    },
  };
}

export type GatewayCaller = (
  endpoint: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string }
) => Promise<any>;

export async function executeQuickstartLab(
  args: Record<string, unknown>,
  callGateway: GatewayCaller
): Promise<{ result?: Record<string, unknown>; error?: string }> {
  const checked = validateQuickstartLabArgs(args);
  if (checked.error || !checked.plan) {
    return { error: checked.error };
  }
  const plan = checked.plan;
  const baseIdem = plan.idempotencyKey || `quickstart:${plan.name}:${plan.template}:${plan.branchName}`;

  // Step 1: Create lab from starter pack
  const createBody: Record<string, unknown> = {
    name: plan.name,
    template: plan.template,
    lab_profile: plan.labProfile,
  };
  if (plan.databases !== undefined) {
    createBody.databases = plan.databases;
  }
  if (plan.starterFiles !== undefined) {
    createBody.starter_files = plan.starterFiles;
  }
  if (plan.autoStart !== undefined) {
    createBody.auto_start = plan.autoStart;
  }
  if (plan.initCommand !== undefined) {
    createBody.init_command = plan.initCommand;
  }
  if (plan.idleFreezeSeconds !== undefined) {
    createBody.idle_freeze_seconds = plan.idleFreezeSeconds;
  }

  const labResp = await callGateway("/v1/labs", {
    method: "POST",
    headers: { "Idempotency-Key": `${baseIdem}:lab` },
    body: JSON.stringify(createBody),
  });

  const labId = String(
    labResp?.id ?? labResp?.lab_id ?? labResp?.lab?.id ?? ""
  ).trim();
  if (!labId) {
    return {
      error: "Error: POST /v1/labs succeeded without returning a lab 'id' or 'lab_id'.",
    };
  }

  // Step 2: Provision student branch on the created lab
  const branchBody: Record<string, unknown> = {
    branch_name: plan.branchName,
    name: plan.branchName,
    lab_profile: plan.labProfile,
  };
  if (plan.starterFiles !== undefined) {
    branchBody.starter_files = plan.starterFiles;
  }
  if (plan.autoStart !== undefined) {
    branchBody.auto_start = plan.autoStart;
  }
  if (plan.initCommand !== undefined) {
    branchBody.init_command = plan.initCommand;
  }
  if (plan.idleFreezeSeconds !== undefined) {
    branchBody.idle_freeze_seconds = plan.idleFreezeSeconds;
  }
  if (plan.ttlSeconds !== undefined) {
    branchBody.ttl_seconds = plan.ttlSeconds;
  }

  const branchResp = await callGateway(`/v1/labs/${encodeURIComponent(labId)}/branches`, {
    method: "POST",
    headers: { "Idempotency-Key": `${baseIdem}:branch` },
    body: JSON.stringify(branchBody),
  });

  // Step 3: Verify lab readiness/metadata via GET /v1/labs/{id}
  const readinessResp = await callGateway(`/v1/labs/${encodeURIComponent(labId)}`, {
    method: "GET",
  });

  const nodeId =
    branchResp?.node_id ??
    branchResp?._trace?.node_id ??
    labResp?.node_id ??
    labResp?._trace?.node_id ??
    null;
  const overspillTarget =
    branchResp?.overspill_target ??
    branchResp?._trace?.overspill_target ??
    labResp?.overspill_target ??
    labResp?._trace?.overspill_target ??
    null;
  const overspillReason =
    branchResp?.overspill_reason ??
    branchResp?._trace?.overspill_reason ??
    labResp?.overspill_reason ??
    labResp?._trace?.overspill_reason ??
    null;

  return {
    result: {
      lab_id: labId,
      pack: plan.template,
      lab_profile: plan.labProfile,
      branch_name: plan.branchName,
      ...(nodeId ? { node_id: nodeId } : {}),
      ...(overspillTarget ? { overspill_target: overspillTarget } : {}),
      ...(overspillReason ? { overspill_reason: overspillReason } : {}),
      lab: labResp,
      branch: branchResp,
      readiness: readinessResp,
      steps_completed: [
        "POST /v1/labs",
        `POST /v1/labs/${labId}/branches`,
        `GET /v1/labs/${labId}`,
      ],
    },
  };
}

export interface WebhookVerificationResult {
  valid: boolean;
  algorithm: "hmac-sha256";
  reason?: string;
}

export function verifyWebhookReceiptOffline(
  args: Record<string, unknown>
): { result?: WebhookVerificationResult; error?: string } {
  const secret = args.secret;
  if (typeof secret !== "string" || secret.length === 0) {
    return { error: "Error: 'secret' must be a non-empty string." };
  }

  const signature = args.signature ?? args.signature_header ?? args["x-nephis-signature"];
  if (typeof signature !== "string" || !signature.trim()) {
    return {
      result: {
        valid: false,
        algorithm: "hmac-sha256",
        reason: "missing_signature",
      },
    };
  }
  if (CONTROL_CHAR_RE.test(signature)) {
    return {
      result: {
        valid: false,
        algorithm: "hmac-sha256",
        reason: "malformed_signature",
      },
    };
  }

  if (args.payload === undefined || args.payload === null) {
    return { error: "Error: 'payload' is required (raw JSON string or object)." };
  }

  const rawPayload =
    typeof args.payload === "string"
      ? args.payload
      : JSON.stringify(args.payload);

  const trimmedSig = signature.trim();
  const presentedHex = trimmedSig.startsWith("sha256=")
    ? trimmedSig.slice("sha256=".length)
    : trimmedSig;

  if (!/^[0-9a-fA-F]{64}$/.test(presentedHex)) {
    return {
      result: {
        valid: false,
        algorithm: "hmac-sha256",
        reason: "malformed_signature",
      },
    };
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(rawPayload, "utf8")
    .digest("hex");

  const a = Buffer.from(expectedHex, "hex");
  const b = Buffer.from(presentedHex.toLowerCase(), "hex");
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);

  return {
    result: valid
      ? { valid: true, algorithm: "hmac-sha256" }
      : { valid: false, algorithm: "hmac-sha256", reason: "signature_mismatch" },
  };
}
