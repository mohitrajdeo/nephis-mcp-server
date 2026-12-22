#!/usr/bin/env node
/**
 * Thanaton Model Context Protocol (MCP) Server
 * Copy-deployment sandboxes and execution fabric for AI coding agents (design-partner preview). No latency is published by this server.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, } from "@modelcontextprotocol/sdk/types.js";
import { checkTenantScope, validateTenantIdentifier } from "./tenant-scope.js";
import { scrubSecretsDeep } from "./tools/secret-scrubber.js";
import { createToolDispatchContext, enrichToolResultWithTrace, ensureTenantIdentity, generateRequestId, getAdminSecret, getAuthenticatedTenantId, MCP_SERVER_VERSION, McpApiError, startTenantIdentityResolution, toolTraceStorage, } from "./http.js";
import { ACTIVE_TOOL_FILTER, disabledToolResponse, dispatchToolCall, ENABLED_TOOLS, getVisibleTools, isToolInActiveFilter, TOOL_ALIASES, TOOLS, } from "./tools/index.js";
// Initialize MCP Server
const server = new Server({
    name: "nephis-mcp-server",
    version: MCP_SERVER_VERSION,
}, {
    capabilities: {
        tools: {},
    },
});
const dispatchCtx = createToolDispatchContext();
// Register list tools handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
    const hasAdmin = Boolean(getAdminSecret());
    return {
        tools: getVisibleTools(hasAdmin, ACTIVE_TOOL_FILTER),
    };
});
// Register call tool handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolCtx = {
        toolRequestId: generateRequestId("mcp"),
        startedAt: Date.now(),
        lastRequestId: "",
        warnings: [],
    };
    return toolTraceStorage.run(toolCtx, async () => {
        const { name: requestedName, arguments: args } = request.params;
        const name = TOOL_ALIASES[requestedName] ?? requestedName;
        if (!TOOLS.some((t) => t.name === name) && !(requestedName in TOOL_ALIASES)) {
            return {
                content: [{ type: "text", text: `Unknown tool: ${requestedName}` }],
                isError: true,
            };
        }
        if (!ENABLED_TOOLS.has(name)) {
            return disabledToolResponse(requestedName);
        }
        if (!isToolInActiveFilter(name, ACTIVE_TOOL_FILTER)) {
            const activeLabel = ACTIVE_TOOL_FILTER.profile
                ? `profile=${ACTIVE_TOOL_FILTER.profile}`
                : `suites=${ACTIVE_TOOL_FILTER.suites.join(",")}`;
            return {
                content: [{
                        type: "text",
                        text: `Tool '${requestedName}' is not loaded in the active filter (${activeLabel}). Restart with --profile=full, --tools=all, NEPHIS_MCP_PROFILE=full, or NEPHIS_MCP_TOOLS=all to enable it.`,
                    }],
                isError: true,
            };
        }
        const rawArgs = (args || {});
        const allowCrossTenant = process.env.NEPHIS_ALLOW_CROSS_TENANT === "1";
        // mnemon_create_tenant provisions a brand-new tenant_id, so there is no
        // pre-existing scope to match; still validate the identifier syntax so
        // path-traversal, non-string, and control-character inputs are rejected.
        if (name === "mnemon_create_tenant") {
            const idCheck = validateTenantIdentifier(rawArgs.tenant_id, "tenant_id");
            if (idCheck.error) {
                return {
                    content: [{ type: "text", text: idCheck.error }],
                    isError: true,
                };
            }
        }
        else {
            await ensureTenantIdentity();
            const authenticatedTenantId = getAuthenticatedTenantId();
            const scopedArgs = {
                ...rawArgs,
                tenant_id: rawArgs.tenant_id ?? ((name.startsWith("mnemon_") || name === "nephis_agent_env_up") ? rawArgs.project_id : undefined),
            };
            const scope = checkTenantScope(scopedArgs, authenticatedTenantId, allowCrossTenant);
            if (!scope.allowed) {
                return {
                    content: [{ type: "text", text: scope.reason ?? "Tenant scope check failed." }],
                    isError: true,
                };
            }
            // If a mnemon_* tool receives BOTH tenant_id and project_id, validate project_id too
            // so an in-scope tenant_id cannot mask an out-of-scope or traversal project_id.
            if (name.startsWith("mnemon_") &&
                rawArgs.tenant_id !== undefined &&
                rawArgs.project_id !== undefined &&
                rawArgs.project_id !== rawArgs.tenant_id) {
                const projectScope = checkTenantScope({ tenant_id: rawArgs.project_id }, authenticatedTenantId, allowCrossTenant);
                if (!projectScope.allowed) {
                    return {
                        content: [{ type: "text", text: projectScope.reason ?? "Project scope check failed." }],
                        isError: true,
                    };
                }
            }
        }
        try {
            const rawResult = await dispatchToolCall(name, args, dispatchCtx);
            return enrichToolResultWithTrace(rawResult, toolCtx);
        }
        catch (err) {
            const durationMs = Date.now() - toolCtx.startedAt;
            if (err instanceof McpApiError) {
                const mergedWarnings = Array.from(new Set([...(err.warnings || []), ...toolCtx.warnings]));
                const errPayload = {
                    error: err.message,
                    status_code: err.statusCode,
                    request_id: err.requestId || toolCtx.lastRequestId || toolCtx.toolRequestId,
                    duration_ms: err.durationMs ?? durationMs,
                    service: err.service,
                    ...(err.retryAfter ? { retry_after: err.retryAfter } : {}),
                    ...(err.errorCode ? { error_code: err.errorCode } : {}),
                    ...(err.hint ? { hint: err.hint } : {}),
                    ...(mergedWarnings.length > 0 ? { warnings: mergedWarnings } : {}),
                    raw_body: err.rawBody,
                    ...(err.rawBodyTruncated ? { raw_body_truncated: true, raw_body_bytes: err.rawBodyBytes } : {}),
                    remediation: err.remediation,
                };
                const scrubbedErr = scrubSecretsDeep(errPayload);
                return {
                    content: [{ type: "text", text: JSON.stringify(scrubbedErr, null, 2) }],
                    structuredContent: scrubbedErr,
                    isError: true,
                };
            }
            const errPayload = {
                error: `Error executing ${name}: ${err?.message || String(err)}`,
                tool: name,
                request_id: toolCtx.lastRequestId || toolCtx.toolRequestId,
                duration_ms: durationMs,
                ...(toolCtx.warnings.length > 0 ? { warnings: [...toolCtx.warnings] } : {}),
                remediation: "Check network connectivity, gateway URL, and request parameters, then inspect logs or trace with the request_id.",
            };
            const scrubbedErr = scrubSecretsDeep(errPayload);
            return {
                content: [{ type: "text", text: JSON.stringify(scrubbedErr, null, 2) }],
                structuredContent: scrubbedErr,
                isError: true,
            };
        }
    });
});
// Run the MCP Server over standard I/O transport
async function main() {
    if (process.argv.includes("--version") || process.argv.includes("-v")) {
        process.stdout.write(`nephis-mcp-server ${MCP_SERVER_VERSION}
`);
        return;
    }
    if (process.argv.includes("--help") || process.argv.includes("-h")) {
        process.stdout.write(`nephis-mcp-server ${MCP_SERVER_VERSION} (stdio MCP server)
` +
            `
Usage:
` +
            `  nephis-mcp-server [options]
` +
            `
Options:
` +
            `  --profile=<name>  Curated MCP profile: labs (default, <=25 tools) | coding-agent | deploy | full
` +
            `  --tools=<suites>  Filter loaded product suites: all | eschaton | thanaton | mnemon | labs (comma-separated)
` +
            `  -v, --version     Print server version and exit
` +
            `  -h, --help        Print this help text and exit
` +
            `
Environment Variables:
` +
            `  NEPHIS_API_KEY        Required API key (or ~/.nephis/credentials.json)
` +
            `  NEPHIS_GATEWAY_URL    Gateway base URL (default: https://nephis.theeducode.com)
` +
            `  NEPHIS_MCP_PROFILE    Curated MCP profile (default: labs; options: labs, coding-agent, deploy, full)
` +
            `  NEPHIS_MCP_TOOLS      Product suite filter (overridden by --profile / --tools)
` +
            `  THANATON_API_URL      Thanaton compute API URL
` +
            `  MNEMON_API_URL        Mnemon database API URL (default: https://db.theeducode.com)
` +
            `  ESCHATON_API_URL      Eschaton execution API URL
` +
            `  NEPHIS_ADMIN_SECRET   Optional operator secret to enable admin fleet tools (opt-in --profile=full)
` +
            `
Platform Mode Contracts:
` +
            `  isolation_mode        'logical' (default, all tiers) | 'process' (paid tiers only; free tier -> 402/403)
` +
            `  execution_mode        'sandbox' only (legacy MicroVM 'vm'/'microvm' is dropped -> 400)
` +
            `  database_grants.scope 'fork_read' (clone + run) | 'fork_grade' (clone + run + /grade)
` +
            `  lab_profile           'browser_zero' | 'request_pooled' | 'checkpoint_lean' | 'dedicated'
` +
            `
Common Tool Workflows:
` +
            `  Auth / Health:  nephis_account, nephis_health, nephis_readyz
` +
            `  Compute:        thanaton_list_projects, thanaton_create_project, thanaton_deploy_code, thanaton_get_logs
` +
            `  Sandboxes:      thanaton_spawn_sandbox, thanaton_list_sandboxes, thanaton_destroy_sandbox
` +
            `  Databases:      mnemon_list_tenants, mnemon_create_branch, mnemon_execute_sql, mnemon_diff_branch
` +
            `  Execution:      eschaton_preflight_check, eschaton_execute_routed, eschaton_dbms_eval
` +
            `  Course Labs:    thanaton_create_lab_branch, thanaton_reset_lab_branch, thanaton_grade_lab_branch, thanaton_freeze_lab_branch, nephis_autofreeze, mnemon_warm_schema_pool, mnemon_schema_pool_status
` +
            `
Error Contract:
` +
            `  API errors return structured JSON with status_code, request_id, error_code, raw_body, and remediation
` +
            `  (400 validation, 401 auth, 402 credits/tier, 403 forbidden/tier/scope, 404 not found, 409 conflict, 429 rate limit, 5xx upstream).
` +
            `
Run without flags to serve MCP JSON-RPC over stdio.
`);
        return;
    }
    if (ACTIVE_TOOL_FILTER.error) {
        console.error(`[NEPHIS MCP] ${ACTIVE_TOOL_FILTER.error}`);
        process.exit(1);
    }
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error(`[NEPHIS MCP] Server started on stdio transport (profile=${ACTIVE_TOOL_FILTER.profile ?? "custom"}, suites=${ACTIVE_TOOL_FILTER.suites.join(",")}).`);
    // Resolve tenant identity in the background so stdio initialize/tools/list never block on upstream latency.
    // Store the underlying promise (no race wrapper): tools/call awaits it via
    // ensureTenantIdentity(), and a slow whoami still lands whenever it finishes.
    startTenantIdentityResolution();
    const shutdown = async () => {
        try {
            await server.close();
        }
        catch { }
        process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
}
main().catch((err) => {
    console.error("[NEPHIS MCP] Fatal error:", err);
    process.exit(1);
});
