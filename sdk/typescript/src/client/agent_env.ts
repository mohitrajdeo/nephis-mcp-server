/**
 * Unified Agent Environment Manager (sandboxes + databases + checkpoints + speculation).
 */

import { ThanatonError } from "../errors.js";
import type { ThanatonClient } from "../client.js";
import {
  assertExecutionMode,
  assertIsolationMode,
  assertLabGrants,
} from "./validation.js";


export interface AgentEnvUpOptions {
  name?: string;
  base_env_id?: string;
  project_id?: string;
  parent_branch?: string;
  branch_name?: string;
  runtime?: string;
  template?: string;
  /** Selective engines (subset of the six); env vars are injected only for these. */
  databases?: Array<"postgres" | "mysql" | "sqlite" | "mongodb" | "redis" | "qdrant">;
  db_projects?: Record<string, string>;
  isolationMode?: import("../types.js").IsolationMode;
  isolation_mode?: import("../types.js").IsolationMode;
  executionMode?: import("../types.js").ExecutionMode;
  execution_mode?: import("../types.js").ExecutionMode;
  grants?: import("../types.js").LabGrant[];
}

export interface AgentEnvUpResult {
  env_id: string;
  name?: string;
  project_id?: string;
  branch_id?: string;
  branch_name?: string;
  preview_url: string;
  db_urls: Record<string, string>;
  pty_ticket: string;
  pty_ticket_error?: string;
  created_at?: string;
}

export interface AgentEnvCheckpointResult {
  checkpoint_id: string;
  env_id: string;
  app_branch: string;
  app_branch_id?: string;
  db_checkpoints: Record<string, any>;
  created_at: string;
}

export interface AgentEnvRollbackResult {
  env_id: string;
  checkpoint_id: string;
  status: string;
  partial_failure: boolean;
  app_restored: boolean;
  app_error?: string;
  db_results: Record<string, { restored: boolean; error?: string; db_url?: string }>;
}

export interface AgentEnvSpeculateCandidate {
  id?: string;
  name?: string;
  patch?: string;
  files?: Record<string, string>;
  command?: string;
  language?: string;
  language_id?: number;
  source_code?: string;
  suite?: string;
  test_cases?: any[];
}

export interface AgentEnvSpeculateOptions {
  base_env_id: string;
  verify_command?: string;
  eschaton_suite?: string;
  test_cases?: any[];
  keep_winner?: boolean;
  timeout_sec?: number;
  candidates: AgentEnvSpeculateCandidate[];
}

export interface AgentEnvSpeculateResult {
  base_env_id: string;
  winner_branch_id: string;
  winner_candidate_id: string;
  winner_env_id?: string;
  winner_preview_url?: string;
  winner_db_urls?: Record<string, string>;
  results: Array<{
    candidate_id: string;
    branch_id?: string;
    branch_name?: string;
    env_id?: string;
    preview_url?: string;
    db_urls?: Record<string, string>;
    passed: boolean;
    exit_code: number;
    stdout?: string;
    stderr?: string;
    eschaton_grade?: any;
    duration_ms: number;
    error?: string;
    torn_down: boolean;
    teardown_error?: string;
  }>;
}

const AGENT_ENV_DB_ENGINES = ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"];

function assertAgentEnvDatabases(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((d) => !AGENT_ENV_DB_ENGINES.includes(String(d).toLowerCase()))) {
    throw new ThanatonError(`databases must be a subset of ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"]; got ${JSON.stringify(value)}.`);
  }
}

export class AgentEnvManager {
  constructor(private readonly client: ThanatonClient) {}

  async up(options: AgentEnvUpOptions = {}): Promise<AgentEnvUpResult> {
    const isoMode = options.isolationMode ?? options.isolation_mode;
    const execMode = options.executionMode ?? options.execution_mode;
    assertIsolationMode(isoMode);
    assertExecutionMode(execMode);
    assertLabGrants(options.grants);
    assertAgentEnvDatabases(options.databases);
    const payload: Record<string, any> = { ...options };
    delete payload.isolationMode;
    delete payload.executionMode;
    if (isoMode !== undefined) payload.isolation_mode = isoMode;
    if (execMode !== undefined) payload.execution_mode = execMode;
    return this.client.request<AgentEnvUpResult>("POST", "/v1/agent-env/up", payload);
  }

  async get(envId: string): Promise<AgentEnvUpResult> {
    const id = String(envId || "").trim();
    if (!id) {
      throw new ThanatonError("envId is required");
    }
    return this.client.request<AgentEnvUpResult>(
      "GET",
      `/v1/agent-env/${encodeURIComponent(id)}`
    );
  }

  async delete(envId: string): Promise<{ status: string; env_id: string }> {
    const id = String(envId || "").trim();
    if (!id) throw new ThanatonError("envId is required");
    return this.client.request<{ status: string; env_id: string }>(
      "DELETE",
      `/v1/agent-env/${encodeURIComponent(id)}`
    );
  }

  async checkpoint(envId: string): Promise<AgentEnvCheckpointResult> {
    const id = String(envId || "").trim();
    if (!id) {
      throw new ThanatonError("envId is required");
    }
    return this.client.request<AgentEnvCheckpointResult>(
      "POST",
      `/v1/agent-env/${encodeURIComponent(id)}/checkpoint`,
      {}
    );
  }

  async rollback(envId: string, checkpointId: string): Promise<AgentEnvRollbackResult> {
    const id = String(envId || "").trim();
    const ckpt = String(checkpointId || "").trim();
    if (!id || !ckpt) {
      throw new ThanatonError("envId and checkpointId are required");
    }
    return this.client.request<AgentEnvRollbackResult>(
      "POST",
      `/v1/agent-env/${encodeURIComponent(id)}/rollback`,
      { checkpoint_id: ckpt }
    );
  }

  async speculate(options: AgentEnvSpeculateOptions): Promise<AgentEnvSpeculateResult> {
    if (!options || !String(options.base_env_id || "").trim()) {
      throw new ThanatonError("base_env_id is required");
    }
    if (!Array.isArray(options.candidates) || options.candidates.length === 0) {
      throw new ThanatonError("at least one candidate is required");
    }
    if (options.candidates.length > 16) {
      throw new ThanatonError("maximum 16 candidates per speculation run");
    }
    return this.client.request<AgentEnvSpeculateResult>("POST", "/v1/agent-env/speculate", options);
  }
}
