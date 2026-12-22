/**
 * Profile & product-suite CLI / environment variable filtering for nephis-mcp-server.
 *
 * Supports:
 *   --profile=labs|coding-agent|full   (default: labs — <= 25 curated tools)
 *   --profile <profile>
 *   NEPHIS_MCP_PROFILE=labs|coding-agent|full
 *   --tools=all|eschaton|thanaton|mnemon|labs  (or comma-separated combinations)
 *   --tools <suite>
 *   NEPHIS_MCP_TOOLS=all|eschaton|thanaton|mnemon|labs
 *
 * Pure TypeScript module (zero external dependencies).
 */
export const ALLOWED_MCP_PROFILES = [
    "labs",
    "coding-agent",
    "deploy",
    "full",
];
export const DEFAULT_MCP_PROFILE = "labs";
const ALLOWED_PROFILE_SET = new Set(ALLOWED_MCP_PROFILES);
export const ALLOWED_TOOL_SUITES = [
    "all",
    "eschaton",
    "thanaton",
    "mnemon",
    "labs",
];
const ALLOWED_SUITE_SET = new Set(ALLOWED_TOOL_SUITES);
// Core platform tools that remain available when a buyer loads a single product
// suite so they can verify identity, health, quotas, and rate card.
export const CORE_PLATFORM_TOOLS = new Set([
    "nephis_whoami",
    "nephis_health",
    "nephis_readyz",
    "nephis_account",
    "nephis_doctor",
    "nephis_rate_card",
    "nephis_trace_request",
]);
// Lean default profile ("labs", 22 tools <= 25): high-leverage lab, DB, grading,
// code execution, and webhook verification tools for EdTech & AI tutoring workflows.
export const PROFILE_LABS_TOOLS = new Set([
    "nephis_whoami",
    "nephis_health",
    "nephis_readyz",
    "nephis_doctor",
    "nephis_trace_request",
    "nephis_quickstart_lab",
    "nephis_verify_webhook_receipt",
    "thanaton_create_lab_branch",
    "thanaton_reset_lab_branch",
    "thanaton_grade_lab_branch",
    "thanaton_freeze_lab_branch",
    "thanaton_lab_xray",
    "thanaton_lab_compare_probe",
    "thanaton_lab_checkpoints",
    "nephis_autofreeze",
    "eschaton_execute_suite",
    "eschaton_diagnostics_run",
    "mnemon_create_branch",
    "mnemon_execute_sql",
    "mnemon_db_row_diff",
    "mnemon_warm_schema_pool",
    "mnemon_schema_pool_status",
]);
// Lean coding-agent profile ("coding-agent", 21 tools <= 25): agent sandboxes,
// checkpoints/rollbacks, speculative execution, code diagnostics, and DB branching.
export const PROFILE_CODING_AGENT_TOOLS = new Set([
    "nephis_whoami",
    "nephis_health",
    "nephis_readyz",
    "nephis_doctor",
    "nephis_trace_request",
    "nephis_quickstart_lab",
    "nephis_verify_webhook_receipt",
    "nephis_agent_env_up",
    "nephis_agent_checkpoint",
    "nephis_agent_rollback",
    "nephis_agent_speculate",
    "thanaton_spawn_sandbox",
    "thanaton_exec_command",
    "thanaton_destroy_sandbox",
    "thanaton_sandbox_isolation",
    "eschaton_execute_suite",
    "eschaton_diagnostics_run",
    "mnemon_create_branch",
    "mnemon_execute_sql",
    "mnemon_db_row_diff",
    "mnemon_create_snapshot",
]);
// Lean deploy profile ("deploy", 22 tools <= 25): project lifecycle, deployments,
// logs, env vars, rollback/promote, DB provisioning/branching/snapshots, and reliability.
export const PROFILE_DEPLOY_TOOLS = new Set([
    "nephis_whoami",
    "nephis_health",
    "nephis_readyz",
    "nephis_reliability",
    "nephis_doctor",
    "nephis_trace_request",
    "thanaton_list_projects",
    "thanaton_create_project",
    "thanaton_deploy_code",
    "thanaton_list_deployments",
    "thanaton_deployment_status",
    "thanaton_get_logs",
    "thanaton_manage_env",
    "thanaton_stop_project",
    "thanaton_start_project",
    "thanaton_rollback",
    "thanaton_promote",
    "mnemon_create_tenant",
    "mnemon_create_branch",
    "mnemon_execute_sql",
    "mnemon_create_snapshot",
    "mnemon_wal_flush",
]);
export const LABS_SUITE_TOOLS = new Set([
    "nephis_quickstart_lab",
    "nephis_verify_webhook_receipt",
    "thanaton_create_lab_branch",
    "thanaton_reset_lab_branch",
    "thanaton_grade_lab_branch",
    "thanaton_freeze_lab_branch",
    "thanaton_lab_xray",
    "thanaton_lab_compare_probe",
    "thanaton_lab_checkpoints",
    "nephis_autofreeze",
    "mnemon_warm_schema_pool",
    "mnemon_schema_pool_status",
    "mnemon_db_warm_pool",
    "mnemon_db_row_diff",
]);
export const THANATON_EXTRA_TOOLS = new Set([
    "nephis_quickstart_lab",
    "nephis_verify_webhook_receipt",
    "nephis_agent_env_up",
    "nephis_agent_checkpoint",
    "nephis_agent_rollback",
    "nephis_agent_speculate",
    "nephis_autofreeze",
    "nephis_prewarm_cohort",
    "nephis_get_cohort",
    "nephis_cohort_fleet",
    "nephis_cohort_slot_action",
    "nephis_teardown_cohort",
]);
export const ESCHATON_EXTRA_TOOLS = new Set([
    "nephis_submit_job",
    "nephis_get_job",
    "nephis_jobs_leaderboard",
    "nephis_runtime_profile",
]);
export function parseToolSuiteFilter(argv = process.argv.slice(2), envToolsValue = process.env.NEPHIS_MCP_TOOLS, envProfileValue = process.env.NEPHIS_MCP_PROFILE) {
    let cliTools;
    let cliProfile;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith("--tools=")) {
            cliTools = arg.slice("--tools=".length).trim();
        }
        else if (arg === "--tools") {
            const next = argv[i + 1];
            if (!next || next.startsWith("--")) {
                return {
                    profile: null,
                    suites: ["labs"],
                    isAll: false,
                    source: "cli",
                    error: `Error: '--tools' requires a value (${ALLOWED_TOOL_SUITES.join("|")}).`,
                };
            }
            cliTools = next.trim();
            i += 1;
        }
        else if (arg.startsWith("--profile=")) {
            cliProfile = arg.slice("--profile=".length).trim();
        }
        else if (arg === "--profile") {
            const next = argv[i + 1];
            if (!next || next.startsWith("--")) {
                return {
                    profile: null,
                    suites: ["labs"],
                    isAll: false,
                    source: "cli",
                    error: `Error: '--profile' requires a value (${ALLOWED_MCP_PROFILES.join("|")}).`,
                };
            }
            cliProfile = next.trim();
            i += 1;
        }
    }
    // 1. CLI --profile takes precedence when specified
    if (cliProfile !== undefined) {
        return resolveProfileResult(cliProfile, "cli");
    }
    // 2. CLI --tools takes precedence over env vars
    if (cliTools !== undefined) {
        return resolveSuitesResult(cliTools, "cli");
    }
    // 3. Env NEPHIS_MCP_PROFILE
    if (envProfileValue !== undefined && envProfileValue.trim() !== "") {
        return resolveProfileResult(envProfileValue.trim(), "env");
    }
    // 4. Env NEPHIS_MCP_TOOLS
    if (envToolsValue !== undefined && envToolsValue.trim() !== "") {
        return resolveSuitesResult(envToolsValue.trim(), "env");
    }
    // 5. Lean curated default profile (<= 25 tools)
    return {
        profile: DEFAULT_MCP_PROFILE,
        suites: ["labs"],
        isAll: false,
        source: "default",
    };
}
function resolveProfileResult(rawProfile, source) {
    const normalized = rawProfile.trim().toLowerCase();
    if (!normalized || !ALLOWED_PROFILE_SET.has(normalized)) {
        return {
            profile: null,
            suites: ["labs"],
            isAll: false,
            source,
            error: `Error: unsupported MCP profile '${rawProfile}'. Allowed values: ${ALLOWED_MCP_PROFILES.join(", ")}.`,
        };
    }
    const profile = normalized;
    if (profile === "full") {
        return { profile: "full", suites: ["all"], isAll: true, source };
    }
    return {
        profile,
        suites: profile === "labs"
            ? ["labs"]
            : profile === "deploy"
                ? ["thanaton", "mnemon"]
                : ["thanaton", "mnemon", "eschaton"],
        isAll: false,
        source,
    };
}
function resolveSuitesResult(rawSuites, source) {
    const tokens = rawSuites
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    if (tokens.length === 0) {
        return {
            profile: null,
            suites: ["labs"],
            isAll: false,
            source,
            error: `Error: empty tool suite filter. Allowed values: ${ALLOWED_TOOL_SUITES.join(", ")}.`,
        };
    }
    const invalid = tokens.filter((t) => !ALLOWED_SUITE_SET.has(t));
    if (invalid.length > 0) {
        return {
            profile: null,
            suites: ["labs"],
            isAll: false,
            source,
            error: `Error: unsupported tool suite(s): ${invalid.join(", ")}. Allowed values: ${ALLOWED_TOOL_SUITES.join(", ")}.`,
        };
    }
    const unique = Array.from(new Set(tokens));
    if (unique.includes("all")) {
        return { profile: "full", suites: ["all"], isAll: true, source };
    }
    return { profile: null, suites: unique, isAll: false, source };
}
export function isToolInProfile(toolName, profile) {
    if (profile === "full")
        return true;
    if (profile === "labs")
        return PROFILE_LABS_TOOLS.has(toolName);
    if (profile === "coding-agent")
        return PROFILE_CODING_AGENT_TOOLS.has(toolName);
    if (profile === "deploy")
        return PROFILE_DEPLOY_TOOLS.has(toolName);
    return false;
}
export function isToolInActiveSuites(toolName, suites) {
    if (suites.includes("all"))
        return true;
    if (CORE_PLATFORM_TOOLS.has(toolName))
        return true;
    for (const suite of suites) {
        if (suite === "eschaton") {
            if (toolName.startsWith("eschaton_") || ESCHATON_EXTRA_TOOLS.has(toolName)) {
                return true;
            }
        }
        else if (suite === "thanaton") {
            if (toolName.startsWith("thanaton_") || THANATON_EXTRA_TOOLS.has(toolName)) {
                return true;
            }
        }
        else if (suite === "mnemon") {
            if (toolName.startsWith("mnemon_")) {
                return true;
            }
        }
        else if (suite === "labs") {
            if (LABS_SUITE_TOOLS.has(toolName)) {
                return true;
            }
        }
    }
    return false;
}
export function isToolInActiveFilter(toolName, filter) {
    if (filter.error)
        return false;
    if (filter.isAll)
        return true;
    if (filter.profile !== null) {
        return isToolInProfile(toolName, filter.profile);
    }
    return isToolInActiveSuites(toolName, filter.suites);
}
