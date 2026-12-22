/**
 * NEPHIS MCP Tool Registry, Profile Filtering & Domain Dispatch
 */
import { attachToolAnnotations } from "./annotations.js";
import { isToolInActiveFilter, parseToolSuiteFilter, } from "./tool-filter.js";
import { ESCHATON_TOOLS, handleEschatonTool } from "./eschaton.js";
import { handleMnemonTool, MNEMON_TOOL_ALIASES, MNEMON_TOOLS, } from "./mnemon.js";
import { handleNephisTool, NEPHIS_TOOLS } from "./nephis.js";
import { handleThanatonTool, THANATON_TOOL_ALIASES, THANATON_TOOLS, } from "./thanaton.js";
export { ESCHATON_TOOLS, handleEschatonTool } from "./eschaton.js";
export { MNEMON_TOOLS, MNEMON_TOOL_ALIASES, handleMnemonTool } from "./mnemon.js";
export { NEPHIS_TOOLS, handleNephisTool, runNephisDoctor } from "./nephis.js";
export { THANATON_TOOLS, THANATON_TOOL_ALIASES, handleThanatonTool } from "./thanaton.js";
export { attachToolAnnotations } from "./annotations.js";
export { isToolInActiveFilter, parseToolSuiteFilter } from "./tool-filter.js";
export const ACTIVE_TOOL_FILTER = parseToolSuiteFilter();
export const ENABLED_TOOLS = new Set([
    // Identity, billing & observability
    "command_events",
    "nephis_whoami",
    "nephis_get_wallet",
    "nephis_list_invoices",
    "nephis_user_metrics",
    "nephis_reliability",
    "nephis_health",
    "nephis_readyz",
    "nephis_account",
    "nephis_account_usage",
    "nephis_account_activity",
    "nephis_api_key_usage",
    "nephis_user_quotas",
    "nephis_recent_logs",
    "nephis_trace_request",
    "nephis_endpoints",
    "nephis_rate_card",
    "nephis_report_client_log",
    "nephis_doctor",
    // Eschaton execution suites
    "eschaton_execute_suite",
    "eschaton_fast_batch",
    "eschaton_preflight_check",
    "eschaton_complexity_profile",
    "eschaton_sanitize_check",
    "eschaton_dbms_eval",
    "eschaton_fileio_eval",
    "eschaton_special_judge",
    // Sandbox / project records and telemetry
    "thanaton_exec_command",
    "thanaton_spawn_sandbox",
    "thanaton_list_projects",
    "thanaton_list_deployments",
    "thanaton_get_logs",
    "thanaton_deployment_status",
    "thanaton_inspect_environments",
    "thanaton_project_metrics",
    "thanaton_sandbox_telemetry",
    "thanaton_fleet_metrics",
    "thanaton_fleet_projects",
    "thanaton_fleet_deployments",
    "thanaton_fleet_snapshots",
    "thanaton_deploy_code",
    "thanaton_slot_metrics",
    "thanaton_reset_workspace",
    // Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Node Mesh
    "nephis_prewarm_cohort",
    "nephis_get_cohort",
    "nephis_cohort_fleet",
    "nephis_cohort_slot_action",
    "nephis_teardown_cohort",
    "nephis_submit_job",
    "nephis_get_job",
    "nephis_jobs_leaderboard",
    "nephis_runtime_profile",
    "nephis_list_mesh_nodes",
    // Speculative Parallel Agent Sandbox (Code + 6-DB + Grader)
    "nephis_agent_env_up",
    "nephis_agent_checkpoint",
    "nephis_agent_rollback",
    "nephis_agent_speculate",
    // Mnemon engines — all six publicly verified on 2026-11-29
    "mnemon_create_branch",
    "mnemon_mongo_query",
    "mnemon_execute_sql",
    "mnemon_mysql_query",
    "mnemon_redis_command",
    "mnemon_sqlite_query",
    "mnemon_vector_search",
    "mnemon_vector_upsert",
    "mnemon_create_tenant",
    "mnemon_delete_tenant",
    "mnemon_manage_extensions",
    "mnemon_reconcile_schema",
    "mnemon_create_snapshot",
    "mnemon_list_snapshots",
    "mnemon_restore_snapshot",
    "mnemon_admin_kill_query",
    // Phase 3: Sandbox lifecycle & project management
    "thanaton_list_sandboxes",
    "thanaton_wake_sandbox",
    "thanaton_sleep_sandbox",
    "thanaton_destroy_sandbox",
    "thanaton_create_project",
    "thanaton_stop_project",
    "thanaton_start_project",
    "thanaton_stop_project_branch",
    "thanaton_start_project_branch",
    "thanaton_manage_env",
    "thanaton_rollback",
    "thanaton_promote",
    // Eschaton routed execution & pacing telemetry
    "eschaton_execute_routed",
    "eschaton_pacing_metrics",
    // Gateway-wired admin levers (require X-Admin-Secret)
    "nephis_admin_waf_pow",
    "nephis_admin_rate_card",
    "nephis_admin_maintenance_shield",
    // Self-Service Auth, API Keys, Stream Tickets & GitHub OAuth
    "nephis_list_api_keys",
    "nephis_create_api_key",
    "nephis_revoke_api_key",
    "nephis_issue_stream_ticket",
    "nephis_github_list_repos",
    "nephis_github_list_branches",
    // Mnemon 6-DB Project Studio Endpoints
    "mnemon_mysql_tables",
    "mnemon_sqlite_tables",
    "mnemon_mongodb_collections",
    "mnemon_qdrant_collections",
    "mnemon_qdrant_query",
    "mnemon_project_mysql_query",
    "mnemon_project_sqlite_query",
    "mnemon_project_mongodb_query",
    "mnemon_project_redis_command",
    // Course Labs, Practical Exam Grading, Diff-Backed Autofreeze & Mnemon Warm Schema Pool
    "thanaton_create_lab_branch",
    "thanaton_reset_lab_branch",
    "thanaton_grade_lab_branch",
    "thanaton_freeze_lab_branch",
    "nephis_autofreeze",
    "nephis_quickstart_lab",
    "nephis_verify_webhook_receipt",
    "mnemon_warm_schema_pool",
    "mnemon_schema_pool_status",
    // Wave 9 & 10 + Wave 3 Parity: 3-Product High-Signal Diagnostics, Worker Metadata, Lab X-Ray/Compare/Checkpoints, Kernel Isolation, Warm Pool, Row Diff, Autofreeze & WAL Flush
    "eschaton_diagnostics_run",
    "eschaton_admin_workers",
    "thanaton_lab_xray",
    "thanaton_lab_compare_probe",
    "thanaton_sandbox_isolation",
    "thanaton_lab_checkpoints",
    "mnemon_db_warm_pool",
    "mnemon_db_row_diff",
    "mnemon_autofreeze_policy",
    "mnemon_wal_flush",
]);
// Legacy names and short Wave 9 aliases still dispatch, while canonical names appear in tools/list.
// Credits and invoices belong to the whole Nephis project, not to Thanaton.
export const TOOL_ALIASES = {
    thanaton_get_wallet: "nephis_get_wallet",
    thanaton_list_invoices: "nephis_list_invoices",
    eschaton_diagnostics: "eschaton_diagnostics_run",
    ...THANATON_TOOL_ALIASES,
    ...MNEMON_TOOL_ALIASES,
};
export const disabledToolResponse = (name) => ({
    content: [{
            type: "text",
            text: `Capability '${name}' is not enabled on the current deployment. It is not available for use and must not be relied on in a purchase decision.`,
        }],
    isError: true,
});
// Define the available tools
export const ADMIN_FLEET_TOOLS = new Set([
    "thanaton_fleet_metrics",
    "thanaton_fleet_projects",
    "thanaton_fleet_deployments",
    "thanaton_fleet_snapshots",
    "eschaton_admin_workers",
    "mnemon_wal_flush",
]);
export const TOOLS = [
    ...NEPHIS_TOOLS,
    ...THANATON_TOOLS,
    ...MNEMON_TOOLS,
    ...ESCHATON_TOOLS,
];
export function getVisibleTools(hasAdmin, activeFilter = ACTIVE_TOOL_FILTER) {
    const visible = TOOLS.filter((tool) => {
        if (!ENABLED_TOOLS.has(tool.name))
            return false;
        if (ADMIN_FLEET_TOOLS.has(tool.name) && !hasAdmin)
            return false;
        if (!isToolInActiveFilter(tool.name, activeFilter))
            return false;
        return true;
    });
    return attachToolAnnotations(visible);
}
export async function dispatchToolCall(name, args, ctx) {
    if (name === "command_events" || name.startsWith("nephis_")) {
        const res = await handleNephisTool(name, args, ctx);
        if (res !== null)
            return res;
    }
    else if (name.startsWith("thanaton_")) {
        const res = await handleThanatonTool(name, args, ctx);
        if (res !== null)
            return res;
    }
    else if (name.startsWith("mnemon_")) {
        const res = await handleMnemonTool(name, args, ctx);
        if (res !== null)
            return res;
    }
    else if (name.startsWith("eschaton_")) {
        const res = await handleEschatonTool(name, args, ctx);
        if (res !== null)
            return res;
    }
    return {
        content: [{ type: "text", text: `Unknown tool: ${name}` }],
        isError: true,
    };
}
