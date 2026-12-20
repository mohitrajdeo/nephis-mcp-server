/**
 * MCP Tool Annotations registry for all NEPHIS MCP Server tools
 * (Eschaton, Thanaton, Mnemon, Course Labs, and Platform tools).
 *
 * Sets accurate readOnlyHint, destructiveHint, idempotentHint, and openWorldHint
 * on every tool per the Model Context Protocol specification.
 *
 * Pure TypeScript module (zero external dependencies).
 */

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

const READ_ONLY_LOCAL: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const READ_ONLY_OPEN_WORLD: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const WRITE_NON_DESTRUCTIVE_IDEMPOTENT: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const EXEC_OPEN_WORLD: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

const DESTRUCTIVE_IDEMPOTENT: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const DESTRUCTIVE_NON_IDEMPOTENT: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

const EXPLICIT_ANNOTATIONS: Record<string, McpToolAnnotations> = {
  // ---- Platform: Identity, Billing, Observability & Auth ----
  command_events: READ_ONLY_LOCAL,
  nephis_whoami: READ_ONLY_LOCAL,
  nephis_get_wallet: READ_ONLY_LOCAL,
  nephis_list_invoices: READ_ONLY_LOCAL,
  nephis_user_metrics: READ_ONLY_LOCAL,
  nephis_reliability: READ_ONLY_LOCAL,
  nephis_health: READ_ONLY_LOCAL,
  nephis_readyz: READ_ONLY_LOCAL,
  nephis_account: READ_ONLY_LOCAL,
  nephis_account_usage: READ_ONLY_LOCAL,
  nephis_account_activity: READ_ONLY_LOCAL,
  nephis_api_key_usage: READ_ONLY_LOCAL,
  nephis_user_quotas: READ_ONLY_LOCAL,
  nephis_recent_logs: READ_ONLY_LOCAL,
  nephis_trace_request: READ_ONLY_LOCAL,
  nephis_endpoints: READ_ONLY_LOCAL,
  nephis_rate_card: READ_ONLY_LOCAL,
  nephis_doctor: READ_ONLY_LOCAL,
  nephis_report_client_log: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_list_api_keys: READ_ONLY_LOCAL,
  nephis_create_api_key: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_revoke_api_key: DESTRUCTIVE_IDEMPOTENT,
  nephis_issue_stream_ticket: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_github_list_repos: READ_ONLY_OPEN_WORLD,
  nephis_github_list_branches: READ_ONLY_OPEN_WORLD,
  nephis_admin_waf_pow: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  nephis_admin_rate_card: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  nephis_admin_maintenance_shield: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,

  // ---- Platform: Cohorts, Grading Queue, Agent Env & Mesh ----
  nephis_prewarm_cohort: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_get_cohort: READ_ONLY_LOCAL,
  nephis_cohort_fleet: READ_ONLY_LOCAL,
  nephis_cohort_slot_action: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_teardown_cohort: DESTRUCTIVE_IDEMPOTENT,
  nephis_submit_job: EXEC_OPEN_WORLD,
  nephis_get_job: READ_ONLY_LOCAL,
  nephis_jobs_leaderboard: READ_ONLY_LOCAL,
  nephis_runtime_profile: READ_ONLY_LOCAL,
  nephis_list_mesh_nodes: READ_ONLY_LOCAL,
  nephis_agent_env_up: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_agent_checkpoint: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_agent_rollback: DESTRUCTIVE_NON_IDEMPOTENT,
  nephis_agent_speculate: EXEC_OPEN_WORLD,
  nephis_autofreeze: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,

  // ---- Eschaton: Code Execution & Structured Diagnostics ----
  eschaton_preflight_check: READ_ONLY_LOCAL,
  eschaton_pacing_metrics: READ_ONLY_LOCAL,
  eschaton_execute_suite: EXEC_OPEN_WORLD,
  eschaton_execute_routed: EXEC_OPEN_WORLD,
  eschaton_complexity_profile: EXEC_OPEN_WORLD,
  eschaton_sanitize_check: EXEC_OPEN_WORLD,
  eschaton_dbms_eval: EXEC_OPEN_WORLD,
  eschaton_fileio_eval: EXEC_OPEN_WORLD,
  eschaton_special_judge: EXEC_OPEN_WORLD,
  eschaton_diagnostics_run: EXEC_OPEN_WORLD,
  eschaton_admin_workers: READ_ONLY_LOCAL,
  eschaton_fast_batch: EXEC_OPEN_WORLD,
  nephis_fast_batch: EXEC_OPEN_WORLD,

  // ---- Thanaton: Sandboxes, Projects, Labs & Wave 9 X-Ray / Isolation ----
  thanaton_list_projects: READ_ONLY_LOCAL,
  thanaton_list_deployments: READ_ONLY_LOCAL,
  thanaton_get_logs: READ_ONLY_LOCAL,
  thanaton_deployment_status: READ_ONLY_LOCAL,
  thanaton_inspect_environments: READ_ONLY_LOCAL,
  thanaton_diff_deployments: READ_ONLY_LOCAL,
  thanaton_project_metrics: READ_ONLY_LOCAL,
  thanaton_sandbox_telemetry: READ_ONLY_LOCAL,
  thanaton_cluster_live_metrics: READ_ONLY_LOCAL,
  thanaton_fleet_metrics: READ_ONLY_LOCAL,
  thanaton_fleet_projects: READ_ONLY_LOCAL,
  thanaton_fleet_deployments: READ_ONLY_LOCAL,
  thanaton_fleet_snapshots: READ_ONLY_LOCAL,
  thanaton_list_sandboxes: READ_ONLY_LOCAL,
  thanaton_slot_metrics: READ_ONLY_LOCAL,
  thanaton_get_volumes: READ_ONLY_LOCAL,
  thanaton_pty_info: READ_ONLY_LOCAL,
  thanaton_list_ports: READ_ONLY_LOCAL,
  thanaton_lab_xray: READ_ONLY_LOCAL,
  thanaton_lab_checkpoints: READ_ONLY_LOCAL,
  thanaton_sandbox_isolation: READ_ONLY_LOCAL,
  thanaton_lab_compare_probe: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  thanaton_spawn_sandbox: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  thanaton_exec_command: EXEC_OPEN_WORLD,
  thanaton_run_code: EXEC_OPEN_WORLD,
  thanaton_wake_sandbox: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_sleep_sandbox: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_destroy_sandbox: DESTRUCTIVE_IDEMPOTENT,
  thanaton_create_project: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  thanaton_stop_project: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_start_project: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_stop_project_branch: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_start_project_branch: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_deploy_code: EXEC_OPEN_WORLD,
  thanaton_manage_env: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_rollback: DESTRUCTIVE_NON_IDEMPOTENT,
  thanaton_promote: DESTRUCTIVE_NON_IDEMPOTENT,
  thanaton_set_preview: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_configure_waf: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_configure_scaling: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_attach_volume: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_inject_secrets: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_expose_port: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_close_port: DESTRUCTIVE_IDEMPOTENT,
  thanaton_speculate_race: EXEC_OPEN_WORLD,
  thanaton_manage_domains: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_manage_crons: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_manage_deploy_hooks: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_manage_routes: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_manage_log_drains: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  thanaton_reset_workspace: DESTRUCTIVE_IDEMPOTENT,
  thanaton_create_lab_branch: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  thanaton_reset_lab_branch: DESTRUCTIVE_IDEMPOTENT,
  thanaton_grade_lab_branch: EXEC_OPEN_WORLD,
  thanaton_freeze_lab_branch: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  nephis_quickstart_lab: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  nephis_verify_webhook_receipt: READ_ONLY_LOCAL,

  // ---- Mnemon: 6-Engine Branchable Databases & Wave 9 Warm Pool / Row Diff ----
  mnemon_list_tenants: READ_ONLY_LOCAL,
  mnemon_list_snapshots: READ_ONLY_LOCAL,
  mnemon_metrics_catalog: READ_ONLY_LOCAL,
  mnemon_metrics_branches: READ_ONLY_LOCAL,
  mnemon_metrics_snapshots: READ_ONLY_LOCAL,
  mnemon_project_metrics: READ_ONLY_LOCAL,
  mnemon_get_schema: READ_ONLY_LOCAL,
  mnemon_get_slow_queries: READ_ONLY_LOCAL,
  mnemon_branch_lineage: READ_ONLY_LOCAL,
  mnemon_diff_branch: READ_ONLY_LOCAL,
  mnemon_query_advisor: READ_ONLY_LOCAL,
  mnemon_cdc_stats: READ_ONLY_LOCAL,
  mnemon_import_status: READ_ONLY_LOCAL,
  mnemon_vector_stats: READ_ONLY_LOCAL,
  mnemon_vector_search: READ_ONLY_LOCAL,
  mnemon_mysql_tables: READ_ONLY_LOCAL,
  mnemon_sqlite_tables: READ_ONLY_LOCAL,
  mnemon_mongodb_collections: READ_ONLY_LOCAL,
  mnemon_qdrant_collections: READ_ONLY_LOCAL,
  mnemon_schema_pool_status: READ_ONLY_LOCAL,
  mnemon_db_warm_pool: READ_ONLY_LOCAL,
  mnemon_db_row_diff: READ_ONLY_LOCAL,
  mnemon_create_tenant: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_delete_tenant: DESTRUCTIVE_IDEMPOTENT,
  mnemon_create_branch: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_promote_branch: DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_reset_branch: DESTRUCTIVE_IDEMPOTENT,
  mnemon_execute_sql: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_mysql_query: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_sqlite_query: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_mongo_query: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_redis_command: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_vector_upsert: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_qdrant_query: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_project_mysql_query: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_project_sqlite_query: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_project_mongodb_query: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_project_redis_command: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_manage_extensions: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_reconcile_schema: READ_ONLY_LOCAL,
  mnemon_create_snapshot: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_restore_snapshot: DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_wal_rewind: DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_wal_flush: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_admin_kill_query: DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_admin_reap_branches: DESTRUCTIVE_IDEMPOTENT,
  mnemon_configure_scaling: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_configure_pooler: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_time_travel: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_import_database: EXEC_OPEN_WORLD,
  mnemon_import_cutover: DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_vector_quantize: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_clone_vector: WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT,
  mnemon_autofreeze_policy: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_rls_policy: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
  mnemon_warm_schema_pool: WRITE_NON_DESTRUCTIVE_IDEMPOTENT,
};

function formatHumanTitle(toolName: string): string {
  return toolName
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function getToolAnnotations(toolName: string): McpToolAnnotations {
  const explicit = EXPLICIT_ANNOTATIONS[toolName];
  if (explicit) {
    return {
      title: formatHumanTitle(toolName),
      ...explicit,
    };
  }
  // Conservative fallback for any future/unlisted tool:
  const lower = toolName.toLowerCase();
  if (/(?:^|_)(?:list|get|status|metrics|inspect|whoami|health|readyz|trace|logs|events|xray|checkpoints|isolation|warm_pool|row_diff|tables|collections|lineage|schema|catalog|profile|leaderboard|endpoints|rate_card|doctor)(?:_|$)/.test(lower)) {
    return { title: formatHumanTitle(toolName), ...READ_ONLY_LOCAL };
  }
  if (/(?:^|_)(?:delete|destroy|revoke|teardown|reset|rollback|promote|kill|reap|rewind|restore)(?:_|$)/.test(lower)) {
    return { title: formatHumanTitle(toolName), ...DESTRUCTIVE_NON_IDEMPOTENT };
  }
  return { title: formatHumanTitle(toolName), ...WRITE_NON_DESTRUCTIVE_NON_IDEMPOTENT };
}

export function attachToolAnnotations<T extends { name: string; annotations?: McpToolAnnotations }>(
  tools: T[]
): Array<T & { annotations: McpToolAnnotations }> {
  return tools.map((tool) => ({
    ...tool,
    annotations: tool.annotations ?? getToolAnnotations(tool.name),
  }));
}
