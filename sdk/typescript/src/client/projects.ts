/**
 * Project, branch, deployment, fleet, domain, cron, WAF, scaling, and log helpers.
 */

import type { ThanatonClient } from "../client.js";
import { buildSafeUrl, generateRequestId, parseErrorMeta } from "../obs.js";
import { ThanatonAPIError } from "../errors.js";
import { assertExecutionMode, buildBranchPayload } from "./validation.js";


export async function listProjects(client: ThanatonClient): Promise<import("../types.js").ProjectMetadata[]> {
  const res = await client.request<{ projects?: import("../types.js").ProjectMetadata[] }>("GET", "/api/v1/projects");
  return Array.isArray(res.projects) ? res.projects : (Array.isArray(res) ? res : []);
}

export async function createProject(client: ThanatonClient, options: import("../types.js").CreateProjectOptions): Promise<import("../types.js").ProjectMetadata> {
  const execMode = options.executionMode ?? (options as any).execution_mode;
  assertExecutionMode(execMode);
  return client.request<import("../types.js").ProjectMetadata>("POST", "/api/v1/projects", {
    name: options.name,
    slug: options.slug || "",
    runtime: options.runtime || "nodejs",
    execution_mode: execMode || "sandbox",
    app_port: options.appPort || 3000,
  });
}

export async function stopProject(client: ThanatonClient, projectId: string): Promise<{ status: string; state: string; project_id: string }> {
  return client.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/stop`);
}

export async function startProject(client: ThanatonClient, projectId: string): Promise<{ status: string; state: string; project_id: string }> {
  return client.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/start`);
}

export async function stopProjectBranch(client: ThanatonClient, projectId: string, branchId: string): Promise<{ status: string; state: string; project_id: string; branch_id: string }> {
  return client.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/stop`);
}

export async function startProjectBranch(client: ThanatonClient, projectId: string, branchId: string): Promise<{ status: string; state: string; project_id: string; branch_id: string }> {
  return client.request("POST", `/api/v1/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/start`);
}

export async function createProjectBranch(client: ThanatonClient, projectId: string, options: import("../types.js").CreateBranchOptions = {}): Promise<import("../types.js").BranchCreateResult> {
  return client.request<import("../types.js").BranchCreateResult>(
    "POST",
    `/api/v1/projects/${encodeURIComponent(projectId)}/branches`,
    buildBranchPayload(options)
  );
}

export async function createProjectBranchV1(client: ThanatonClient, projectId: string, options: import("../types.js").CreateBranchOptions = {}): Promise<import("../types.js").BranchCreateResult> {
  return client.request<import("../types.js").BranchCreateResult>(
    "POST",
    `/v1/db/v1/projects/${encodeURIComponent(projectId)}/branches`,
    buildBranchPayload(options)
  );
}

export async function promoteBranch2PC(client: ThanatonClient, branchId: string, projectId: string = "default"): Promise<import("../types.js").TwoPhasePromoteResult> {
  return client.request<import("../types.js").TwoPhasePromoteResult>("POST", "/api/v1/projects/promote", {
    branch_id: branchId,
    project_id: projectId,
  });
}

export async function getEnvironments(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request<any>("GET", `/api/v1/projects/environments?project_id=${encodeURIComponent(projectId)}`);
}

export async function getDiff(client: ThanatonClient, projectId: string, fromTag?: string, toTag?: string): Promise<any> {
  let url = `/api/v1/projects/diff?project_id=${encodeURIComponent(projectId)}`;
  if (fromTag) url += `&from=${encodeURIComponent(fromTag)}`;
  if (toTag) url += `&to=${encodeURIComponent(toTag)}`;
  return client.request<any>("GET", url);
}

export async function promote(client: ThanatonClient, projectId: string, options?: { atomic?: boolean; skipHealthGate?: boolean }): Promise<any> {
  const isAtomic = options?.atomic !== false;
  if (isAtomic) {
    return client.promoteAtomic(projectId, options?.skipHealthGate);
  }
  return client.request<any>("POST", "/api/v1/projects/promote", { project_id: projectId });
}

export async function rollback(client: ThanatonClient, projectId: string, deploymentId?: string, options?: { atomic?: boolean }): Promise<any> {
  const isAtomic = options?.atomic !== false;
  if (isAtomic) {
    return client.rollbackAtomic(projectId, deploymentId);
  }
  return client.request<any>("POST", "/api/v1/projects/rollback", { project_id: projectId, deployment_id: deploymentId || "" });
}

export async function promoteAtomic(client: ThanatonClient, projectId: string, skipHealthGate: boolean = false): Promise<any> {
  return client.request<any>("POST", "/api/v1/projects/promote-atomic", {
    project_id: projectId,
    skip_health_gate: skipHealthGate,
  });
}

export async function rollbackAtomic(client: ThanatonClient, projectId: string, targetDeploymentId?: string): Promise<any> {
  return client.request<any>("POST", "/api/v1/projects/rollback-atomic", {
    project_id: projectId,
    target_deployment_id: targetDeploymentId || "",
  });
}

export async function listDeployments(client: ThanatonClient, projectId: string): Promise<import("../types.js").DeploymentsListResult> {
  return client.request<import("../types.js").DeploymentsListResult>("GET", `/api/v1/projects/deployments?project_id=${encodeURIComponent(projectId)}`);
}

export async function getDeploymentStatus(client: ThanatonClient, deploymentId: string): Promise<import("../types.js").DeploymentStatusResult> {
  return client.request<import("../types.js").DeploymentStatusResult>("GET", `/api/v1/deployments/status?id=${encodeURIComponent(deploymentId)}`);
}

export async function setPreview(client: ThanatonClient, projectId: string, deploymentId: string): Promise<any> {
  return client.request<any>("POST", "/api/v1/projects/set-preview", {
    project_id: projectId,
    deployment_id: deploymentId,
  });
}

export async function getProjectMetrics(client: ThanatonClient, projectId: string): Promise<import("../types.js").ProjectMetricsResult> {
  return client.request<import("../types.js").ProjectMetricsResult>("GET", `/api/v1/analytics/overview?project_id=${encodeURIComponent(projectId)}`);
}

export async function getSandboxTelemetry(client: ThanatonClient, sandboxId?: string): Promise<import("../types.js").SandboxTelemetryResult> {
  const query = sandboxId ? `?sandbox_id=${encodeURIComponent(sandboxId)}` : "";
  return client.request<import("../types.js").SandboxTelemetryResult>("GET", `/api/v1/user/sandboxes/telemetry${query}`);
}

export async function getClusterMetrics(client: ThanatonClient, adminSecret?: string): Promise<import("../types.js").ClusterMetricsResult> {
  return client.request<import("../types.js").ClusterMetricsResult>("GET", "/api/v1/admin/metrics/live", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
}

export async function getMnemonMetricsCatalog(client: ThanatonClient): Promise<any> {
  return client.request<any>("GET", "/v1/metrics/catalog");
}

export async function getEvents(client: ThanatonClient, target?: string, limit = 50): Promise<any> {
  const params = new URLSearchParams({ limit: String(Math.max(1, Math.min(limit, 200))) });
  if (target) params.set("target", target);
  return client.request<any>("GET", `/v1/events?${params.toString()}`);
}

export async function getMnemonBranchMetrics(client: ThanatonClient): Promise<any> {
  return client.request<any>("GET", "/v1/metrics/branches");
}

export async function getMnemonSnapshotMetrics(client: ThanatonClient): Promise<any> {
  return client.request<any>("GET", "/v1/metrics/snapshots");
}

export async function getMnemonProjectMetrics(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request<any>("GET", `/v1/projects/${encodeURIComponent(projectId)}/metrics/overview`);
}

export async function getThanatonFleetMetrics(client: ThanatonClient, adminSecret?: string): Promise<any> {
  return client.request<any>("GET", "/api/v1/metrics/fleet/overview", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
}

export async function getThanatonFleetProjects(client: ThanatonClient, adminSecret?: string): Promise<any> {
  return client.request<any>("GET", "/api/v1/metrics/fleet/projects", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
}

export async function getThanatonFleetDeployments(client: ThanatonClient, adminSecret?: string): Promise<any> {
  return client.request<any>("GET", "/api/v1/metrics/fleet/deployments", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
}

export async function getThanatonFleetSnapshots(client: ThanatonClient, adminSecret?: string): Promise<any> {
  return client.request<any>("GET", "/api/v1/metrics/fleet/snapshots", undefined, adminSecret ? { "X-Admin-Secret": adminSecret } : undefined);
}

export async function inspectEnvironments(client: ThanatonClient, projectId: string): Promise<any> {
  return client.getEnvironments(projectId);
}

export async function diffDeployments(client: ThanatonClient, projectId: string, fromTag?: string, toTag?: string): Promise<any> {
  return client.getDiff(projectId, fromTag, toTag);
}

export async function addDomain(client: ThanatonClient, projectId: string, domain: string): Promise<any> {
  return client.request("POST", "/api/v1/projects/domains", { project_id: projectId, domain });
}

export async function listDomains(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request("GET", `/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}`);
}

export async function deleteDomain(client: ThanatonClient, projectId: string, domain: string): Promise<any> {
  return client.request("DELETE", `/api/v1/projects/domains?project_id=${encodeURIComponent(projectId)}&domain=${encodeURIComponent(domain)}`);
}

export async function addCron(client: ThanatonClient, projectId: string, schedule: string, targetPath: string, options: Record<string, any> = {}): Promise<any> {
  return client.request("POST", "/api/v1/projects/crons", { project_id: projectId, schedule, path: targetPath, ...options });
}

export async function listCrons(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request("GET", `/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}`);
}

export async function deleteCron(client: ThanatonClient, projectId: string, cronId: string): Promise<any> {
  return client.request("DELETE", `/api/v1/projects/crons?project_id=${encodeURIComponent(projectId)}&cron_id=${encodeURIComponent(cronId)}`);
}

export async function createDeployHook(client: ThanatonClient, projectId: string, name: string = "default_hook", branch: string = "main"): Promise<any> {
  return client.request("POST", "/api/v1/projects/deploy-hooks", { project_id: projectId, name, branch });
}

export async function listDeployHooks(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request("GET", `/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}`);
}

export async function deleteDeployHook(client: ThanatonClient, projectId: string, hookId: string): Promise<any> {
  return client.request("DELETE", `/api/v1/projects/deploy-hooks?project_id=${encodeURIComponent(projectId)}&hook_id=${encodeURIComponent(hookId)}`);
}

export async function addLogDrain(client: ThanatonClient, projectId: string, url: string, provider: string = "webhook", name: string = "default-drain", batchSize: number = 100): Promise<any> {
  return client.request("POST", "/api/v1/projects/log-drains", {
    project_id: projectId,
    name,
    provider,
    url,
    batch_size: batchSize,
  });
}

export async function listLogDrains(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request("GET", `/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}`);
}

export async function deleteLogDrain(client: ThanatonClient, projectId: string, drainId: string): Promise<any> {
  return client.request("DELETE", `/api/v1/projects/log-drains?project_id=${encodeURIComponent(projectId)}&drain_id=${encodeURIComponent(drainId)}`);
}

export async function configureWaf(client: ThanatonClient, projectId: string, config: { attackMode?: boolean; attack_mode?: boolean; rateLimitRps?: number; rate_limit_rps?: number; blockedIps?: string[]; blocked_ips?: string[]; blocklist?: string[] } = {}): Promise<any> {
  return client.request("POST", "/api/v1/projects/waf", {
    project_id: projectId,
    attack_mode: config.attackMode ?? config.attack_mode ?? false,
    rate_limit_rps: config.rateLimitRps ?? config.rate_limit_rps ?? 1000,
    blocked_ips: config.blockedIps ?? config.blocked_ips ?? config.blocklist ?? [],
  });
}

export async function getWaf(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request("GET", `/api/v1/projects/waf?project_id=${encodeURIComponent(projectId)}`);
}

export async function configureScaling(client: ThanatonClient, projectId: string, config: { alwaysOn?: boolean; always_on?: boolean; idleTimeoutSeconds?: number; idle_timeout_seconds?: number; memoryMb?: number; memory_mb?: number; vcpuCount?: number; vcpu_count?: number } = {}): Promise<any> {
  return client.request("POST", "/api/v1/projects/scaling", {
    project_id: projectId,
    always_on: config.alwaysOn ?? config.always_on ?? false,
    idle_timeout_seconds: config.idleTimeoutSeconds ?? config.idle_timeout_seconds,
    memory_mb: config.memoryMb ?? config.memory_mb,
    vcpu_count: config.vcpuCount ?? config.vcpu_count,
  });
}

export async function getScaling(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request("GET", `/api/v1/projects/scaling?project_id=${encodeURIComponent(projectId)}`);
}

export async function addRoute(client: ThanatonClient, projectId: string, route: { source: string; destination: string; type?: string }): Promise<any> {
  return client.request("POST", "/api/v1/projects/routes", { project_id: projectId, ...route });
}

export async function listRoutes(client: ThanatonClient, projectId: string): Promise<any> {
  return client.request("GET", `/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}`);
}

export async function deleteRoute(client: ThanatonClient, projectId: string, routeId: string): Promise<any> {
  return client.request("DELETE", `/api/v1/projects/routes?project_id=${encodeURIComponent(projectId)}&route_id=${encodeURIComponent(routeId)}`);
}

export async function getSlotLiveMetrics(client: ThanatonClient, slug: string): Promise<import("../types.js").SlotLiveMetricsResult> {
  return client.request<import("../types.js").SlotLiveMetricsResult>("GET", `/api/v1/projects/${encodeURIComponent(slug)}/metrics`);
}

export async function resetProjectWorkspace(client: ThanatonClient, slug: string): Promise<{ status: string; project_id: string; project_slug: string }> {
  return client.request<{ status: string; project_id: string; project_slug: string }>(
    "POST",
    `/api/v1/projects/${encodeURIComponent(slug)}/reset-workspace`
  );
}

export async function getLogs(client: ThanatonClient, 
  projectSlug: string,
  options: { stream?: boolean; branch?: string; onEvent?: (ev: any) => void; signal?: AbortSignal; maxEvents?: number } = {}
): Promise<any> {
  if (!options.stream) {
    const qs = options.branch ? `?branch=${encodeURIComponent(options.branch)}` : "";
    return client.request("GET", `/api/v1/projects/${encodeURIComponent(projectSlug)}/logs${qs}`);
  }
  const events = await client.streamProjectLogs(projectSlug, options.onEvent, {
    branch: options.branch,
    signal: options.signal,
    maxEvents: options.maxEvents,
  });
  return { stream: true, events };
}

export async function streamProjectLogs(client: ThanatonClient, 
  projectSlug: string,
  onEvent?: (ev: any) => void,
  options: { branch?: string; signal?: AbortSignal; maxEvents?: number } = {}
): Promise<any[]> {
  const query: Record<string, string> = { stream: "1" };
  if (options.branch) query.branch = options.branch;
  const url = buildSafeUrl(client.baseUrl, `/api/v1/projects/${encodeURIComponent(projectSlug)}/logs`, query);
  const headers: Record<string, string> = {
    Accept: "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Request-ID": client.defaultRequestId || generateRequestId(client.service),
  };
  if (client.apiKey) {
    headers["Authorization"] = `Bearer ${client.apiKey}`;
    headers["X-API-Key"] = client.apiKey;
  }
  const res = await fetch(url, { method: "GET", headers, signal: options.signal });
  if (!res.ok) {
    const errText = await res.text();
    const meta = parseErrorMeta(res.headers, errText, headers["X-Request-ID"], client.service);
    throw new ThanatonAPIError(res.status, errText, meta);
  }
  const events: any[] = [];
  let currentEvent = "message";
  let dataLines: string[] = [];
  let reachedMax = false;
  const emit = () => {
    if (dataLines.length > 0) {
      const ev = { event: currentEvent, data: dataLines.join("\n") };
      events.push(ev);
      if (onEvent) onEvent(ev);
      currentEvent = "message";
      dataLines = [];
      if (options.maxEvents && events.length >= options.maxEvents) {
        reachedMax = true;
      }
    }
  };
  const processLine = (line: string) => {
    if (line.startsWith(":")) return; // SSE keepalive comment
    if (line.startsWith("event:")) {
      currentEvent = line.slice(6).trim() || "message";
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    } else if (line === "") {
      emit();
    }
  };
  if (res.body && typeof (res.body as any).getReader === "function") {
    const reader = (res.body as any).getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (!reachedMax) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split(/\r?\n/);
        buf = parts.pop() || "";
        for (const part of parts) {
          processLine(part);
          if (reachedMax) break;
        }
      }
    } finally {
      if (reachedMax) {
        try { await reader.cancel(); } catch { /* ignore */ }
      }
    }
    if (buf) processLine(buf);
    emit();
    return events;
  }
  const raw = await res.text();
  for (const line of raw.split(/\r?\n/)) {
    processLine(line);
    if (reachedMax) break;
  }
  emit();
  return events;
}

export async function manageEnv(client: ThanatonClient, projectId: string, action: "list" | "set" | "delete" = "list", options: { key?: string; value?: string; environment?: string } = {}): Promise<any> {
  if (action === "list") {
    return client.request("GET", `/api/v1/projects/env?project_id=${encodeURIComponent(projectId)}`);
  }
  if (action === "set") {
    return client.request("POST", "/api/v1/projects/env", { project_id: projectId, key: options.key, value: options.value, environment: options.environment || "all" });
  }
  return client.request("DELETE", `/api/v1/projects/env?project_id=${encodeURIComponent(projectId)}&key=${encodeURIComponent(options.key || "")}`);
}
