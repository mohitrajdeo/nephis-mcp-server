/**
 * Shared validation constants and branch payload builders for Thanaton / Nephis TS SDK.
 */

import { ThanatonError } from "../errors.js";
export const ISOLATION_MODES = ["logical", "process"];
export const LAB_PROFILES = ["browser_zero", "request_pooled", "checkpoint_lean", "dedicated"];
export const LAB_GRANTS = ["fork_read", "fork_grade"];
export const DATABASE_ENGINES = ["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"];

/** execution_mode is "sandbox" only; fail locally instead of sending an unsupported value. */
export function assertExecutionMode(value: unknown): void {
  if (value !== undefined && value !== "sandbox") {
    throw new ThanatonError(`execution_mode must be "sandbox"; got ${JSON.stringify(value)}.`);
  }
}

export function assertIsolationMode(value: unknown): void {
  if (value !== undefined && !ISOLATION_MODES.includes(value as string)) {
    throw new ThanatonError(`invalid isolation_mode; must be "logical" or "process"`);
  }
}

export function assertLabGrants(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((g) => !LAB_GRANTS.includes(g as string))) {
    throw new ThanatonError(`grants must be a subset of ["fork_read", "fork_grade"]; got ${JSON.stringify(value)}.`);
  }
}

export function assertDatabases(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((d) => !DATABASE_ENGINES.includes(String(d).toLowerCase()))) {
    throw new ThanatonError(`databases must be a subset of ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]; got ${JSON.stringify(value)}.`);
  }
}

export function assertLabProfile(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ThanatonError(`invalid lab_profile; must be one of ${JSON.stringify(LAB_PROFILES)}; got ${JSON.stringify(value)}.`);
  }
  const norm = value.trim().toLowerCase();
  if (!LAB_PROFILES.includes(norm)) {
    throw new ThanatonError(`invalid lab_profile; must be one of ${JSON.stringify(LAB_PROFILES)}; got ${JSON.stringify(value)}.`);
  }
  return norm;
}

export function buildBranchPayload(options: import("../types.js").CreateBranchOptions = {}): Record<string, any> {
  assertIsolationMode(options.isolationMode ?? (options as any).isolation_mode);
  assertExecutionMode(options.executionMode ?? (options as any).execution_mode);
  assertLabGrants(options.grants);
  assertDatabases(options.databases);
  const labProfile = assertLabProfile(options.labProfile ?? (options as any).lab_profile);
  const payload: Record<string, any> = {};
  const name = options.name ?? options.branch ?? options.branchName ?? options.branch_name;
  if (name !== undefined) payload.name = name;
  const explicitBranchName = options.branchName ?? options.branch_name;
  if (explicitBranchName !== undefined) payload.branch_name = explicitBranchName;
  const parent = options.parentBranch ?? (options as any).parent_branch;
  if (parent !== undefined) payload.parent_branch = parent;
  const isolationMode = options.isolationMode ?? (options as any).isolation_mode;
  if (isolationMode !== undefined) payload.isolation_mode = isolationMode;
  const executionMode = options.executionMode ?? (options as any).execution_mode;
  if (executionMode !== undefined) payload.execution_mode = executionMode;
  if (options.databases !== undefined) payload.databases = options.databases;
  if (options.grants !== undefined) payload.grants = options.grants;
  if (labProfile !== undefined) payload.lab_profile = labProfile;
  if ((options as any).targetLsn !== undefined) payload.target_lsn = (options as any).targetLsn;
  if ((options as any).target_lsn !== undefined) payload.target_lsn = (options as any).target_lsn;
  return payload;
}

/**
 * Manages the allocation, inspection, and destruction of Thanaton Sandboxes.
 */
