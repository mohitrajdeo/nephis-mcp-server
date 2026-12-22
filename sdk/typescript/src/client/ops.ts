/**
 * Health probes, billing, account, auth keys, GitHub, admin levers, and doctor helpers.
 */

import { ThanatonAPIError, ThanatonConnectionError, ThanatonError } from "../errors.js";
import type { ThanatonClient } from "../client.js";


export async function getWallet(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/api/v1/billing/wallet");
}

export async function listInvoices(client: ThanatonClient, orgSlug?: string): Promise<any> {
  const q = orgSlug ? `?org_slug=${encodeURIComponent(orgSlug)}` : "";
  const res = await client.request("GET", `/api/v1/billing/invoices${q}`);
  return res ?? [];
}

export async function dualProbe(client: ThanatonClient, _target: string = "all"): Promise<never> {
  throw new ThanatonError(
    "Capability '/api/v1/health/dual-probe' (dualProbe) is retired and not enabled on the current deployment. Use client.health() or client.readyz() instead."
  );
}

export async function health(client: ThanatonClient): Promise<import("../types.js").HealthStatus> {
  const probe = await client.probeRaw("/healthz", { withAuth: false });
  if (!probe.ok || !probe.data || typeof probe.data !== "object") {
    throw new ThanatonAPIError(probe.httpStatus || 0, probe.networkError || probe.rawBody || "Invalid /healthz response", {
      requestId: probe.requestId,
    });
  }
  return {
    ...probe.data,
    http_status: probe.httpStatus,
    ...(probe.requestId ? { request_id: probe.requestId } : {}),
  };
}

export async function readyz(client: ThanatonClient, options: { refresh?: boolean } = {}): Promise<import("../types.js").ReadyzStatus> {
  const path = options.refresh ? "/readyz?refresh=1" : "/readyz";
  const probe = await client.probeRaw(path, { withAuth: false });
  if (probe.httpStatus === 0) {
    throw new ThanatonConnectionError(client.baseUrl, probe.networkError || "connection failed");
  }
  if (probe.data && typeof probe.data === "object") {
    return {
      ...probe.data,
      ready: Boolean(probe.data.ready) && probe.httpStatus === 200,
      http_status: probe.httpStatus,
      ...(probe.requestId ? { request_id: probe.requestId } : {}),
    };
  }
  return {
    ready: false,
    http_status: probe.httpStatus,
    ...(probe.requestId ? { request_id: probe.requestId } : {}),
    raw_body: probe.rawBody,
  };
}

export async function livez(client: ThanatonClient): Promise<import("../types.js").LivezStatus> {
  const probe = await client.probeRaw("/livez", { withAuth: false });
  if (!probe.ok || !probe.data || typeof probe.data !== "object") {
    throw new ThanatonAPIError(probe.httpStatus || 0, probe.networkError || probe.rawBody || "Invalid /livez response", {
      requestId: probe.requestId,
    });
  }
  return {
    ...probe.data,
    http_status: probe.httpStatus,
    ...(probe.requestId ? { request_id: probe.requestId } : {}),
  };
}

export async function streamUrl(client: ThanatonClient, scope: "logs:stream" | "telemetry:stream" = "logs:stream"): Promise<string> {
  const { ticket } = await client.createStreamTicket(scope);
  const path = scope === "telemetry:stream" ? "/api/v1/telemetry/stream" : "/api/v1/logs/stream";
  return `${client.baseUrl}${path}?ticket=${encodeURIComponent(ticket)}`;
}

export async function whoami(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/api/v1/auth/whoami");
}

export async function userMetrics(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/v1/user/metrics");
}

export async function reliability(client: ThanatonClient, limit: number = 25): Promise<import("../types.js").ReliabilityReport> {
  const clamped = Math.max(1, Math.min(100, Math.floor(Number.isFinite(limit) ? limit : 25)));
  return client.request<import("../types.js").ReliabilityReport>("GET", `/v1/user/reliability?limit=${clamped}`);
}

export async function getAccount(client: ThanatonClient): Promise<import("../types.js").AccountInfo> {
  return client.request<import("../types.js").AccountInfo>("GET", "/v1/account");
}

export async function getAccountUsage(client: ThanatonClient): Promise<import("../types.js").AccountUsage> {
  return client.request<import("../types.js").AccountUsage>("GET", "/v1/account/usage");
}

export async function getAccountActivity(client: ThanatonClient, options: {
  api_key_id?: string;
  key_prefix?: string;
  service?: string;
  status?: string;
  since?: string;
  limit?: number;
  cursor?: string;
} = {}): Promise<import("../types.js").AccountActivityResponse> {
  const params = new URLSearchParams();
  if (options.api_key_id) params.set("api_key_id", options.api_key_id);
  if (options.key_prefix) params.set("key_prefix", options.key_prefix);
  if (options.service) params.set("service", options.service);
  if (options.status) params.set("status", options.status);
  if (options.since) params.set("since", options.since);
  if (options.limit !== undefined) params.set("limit", String(Math.max(1, Math.min(200, Math.floor(options.limit)))));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return client.request<import("../types.js").AccountActivityResponse>("GET", `/v1/account/activity${qs ? `?${qs}` : ""}`);
}

export async function getApiKeyUsage(client: ThanatonClient, options: {
  api_key_id?: string;
  key_prefix?: string;
  since?: string;
} = {}): Promise<import("../types.js").APIKeyUsageResponse> {
  const params = new URLSearchParams();
  if (options.api_key_id) params.set("api_key_id", options.api_key_id);
  if (options.key_prefix) params.set("key_prefix", options.key_prefix);
  if (options.since) params.set("since", options.since);
  const qs = params.toString();
  return client.request<import("../types.js").APIKeyUsageResponse>("GET", `/v1/account/api-keys/usage${qs ? `?${qs}` : ""}`);
}

export async function getUserQuotas(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/api/v1/user/quotas");
}

export async function getRecentLogs(client: ThanatonClient, project?: string, limit?: number): Promise<any> {
  const params = new URLSearchParams();
  if (project) params.set("project", project);
  if (limit !== undefined) params.set("limit", String(limit));
  const qs = params.toString();
  return client.request("GET", `/api/v1/logs/recent${qs ? `?${qs}` : ""}`);
}

export async function getEndpoints(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/v1/endpoints");
}

export async function getRateCard(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/v1/billing/rate-card");
}

export async function getPacingMetrics(client: ThanatonClient): Promise<import("../types.js").PacingMetricsResponse> {
  return client.request("GET", "/v1/metrics/pacing");
}

export async function getAdminWafPow(client: ThanatonClient, adminSecret?: string): Promise<any> {
  return client.request("GET", "/v1/internal/admin/waf/pow-difficulty", undefined, client.resolveAdminHeaders(adminSecret));
}

export async function setAdminWafPow(client: ThanatonClient, options: import("../types.js").AdminWafPowOptions, adminSecret?: string): Promise<any> {
  const payload: Record<string, any> = {};
  if (options.difficulty !== undefined) {
    const d = Math.floor(Number(options.difficulty));
    if (!Number.isFinite(d) || d < 0 || d > 8) {
      throw new Error("difficulty must be an integer between 0 and 8");
    }
    payload.difficulty = d;
    payload.pow_difficulty = d;
  }
  if (options.enabled !== undefined) payload.enabled = Boolean(options.enabled);
  if (Object.keys(payload).length === 0) {
    throw new Error("Provide difficulty (0-8) and/or enabled");
  }
  return client.request("POST", "/v1/internal/admin/waf/pow-difficulty", payload, client.resolveAdminHeaders(adminSecret));
}

export async function getAdminRateCard(client: ThanatonClient, adminSecret?: string): Promise<any> {
  return client.request("GET", "/v1/internal/admin/finops/rate-card", undefined, client.resolveAdminHeaders(adminSecret));
}

export async function setAdminRateCard(client: ThanatonClient, rates: Record<string, any>, adminSecret?: string): Promise<any> {
  if (!rates || typeof rates !== "object" || Array.isArray(rates) || Object.keys(rates).length === 0) {
    throw new Error("rates must be a non-empty object mapping operation names to credit prices");
  }
  return client.request("POST", "/v1/internal/admin/finops/rate-card", { ...rates, rates }, client.resolveAdminHeaders(adminSecret));
}

export async function getMaintenanceShield(client: ThanatonClient, adminSecret?: string): Promise<any> {
  return client.request("GET", "/v1/internal/admin/maintenance/shield", undefined, client.resolveAdminHeaders(adminSecret));
}

export async function setMaintenanceShield(client: ThanatonClient, options: import("../types.js").MaintenanceShieldOptions, adminSecret?: string): Promise<any> {
  const active = Boolean(options.enabled);
  const payload: Record<string, any> = {
    active,
    read_only_shield_active: active,
    enabled: active,
  };
  if (options.message !== undefined) {
    payload.reason = String(options.message);
    payload.message = String(options.message);
  }
  const ips = options.allowlist_ips ?? options.allowlistIps;
  if (Array.isArray(ips)) payload.allowlist_ips = ips.map((ip) => String(ip).trim()).filter(Boolean);
  return client.request("POST", "/v1/internal/admin/maintenance/shield", payload, client.resolveAdminHeaders(adminSecret));
}

export async function getAdminTrace(client: ThanatonClient, 
  requestId: string,
  adminSecret?: string
): Promise<import("../types.js").AdminTraceResponse> {
  if (!requestId || !String(requestId).trim()) {
    throw new ThanatonError("getAdminTrace requires a non-empty requestId");
  }
  return client.request<import("../types.js").AdminTraceResponse>(
    "GET",
    `/v1/admin/traces/${encodeURIComponent(String(requestId).trim())}`,
    undefined,
    client.resolveAdminHeaders(adminSecret)
  );
}

export async function getQuotaLeases(client: ThanatonClient, 
  options?: string | { tenantId?: string; adminSecret?: string }
): Promise<import("../types.js").QuotaLeasesResponse> {
  const adminSecret = typeof options === "string" ? options : options?.adminSecret;
  const tenantId = typeof options === "object" && options ? options.tenantId : undefined;
  const qs = tenantId ? `?tenant_id=${encodeURIComponent(tenantId)}` : "";
  return client.request<import("../types.js").QuotaLeasesResponse>(
    "GET",
    `/v1/admin/quotas/leases${qs}`,
    undefined,
    client.resolveAdminHeaders(adminSecret)
  );
}

export async function getWebhookDeliveries(client: ThanatonClient, 
  options?: string | { labId?: string; status?: string; limit?: number; adminSecret?: string }
): Promise<import("../types.js").WebhookDeliveriesResponse> {
  const adminSecret = typeof options === "string" ? options : options?.adminSecret;
  const params = new URLSearchParams();
  if (typeof options === "object" && options) {
    if (options.labId) params.set("lab_id", options.labId);
    if (options.status) params.set("status", options.status);
    if (options.limit !== undefined) params.set("limit", String(Math.floor(Number(options.limit))));
  }
  const qs = params.toString() ? `?${params.toString()}` : "";
  return client.request<import("../types.js").WebhookDeliveriesResponse>(
    "GET",
    `/v1/webhooks/deliveries${qs}`,
    undefined,
    client.resolveAdminHeaders(adminSecret)
  );
}

export async function reportClientLog(client: ThanatonClient, payload: import("../types.js").ClientLogPayload): Promise<any> {
  return client.request("POST", "/v1/telemetry/client-logs", payload);
}

export async function doctor(client: ThanatonClient, options: { refresh?: boolean; includeEndpoints?: boolean } = {}): Promise<import("../types.js").DoctorReport> {
  const checks: import("../types.js").DoctorCheck[] = [];
  const hasKey = Boolean(client.apiKey && client.apiKey.trim());
  const nowIso = () => new Date().toISOString();

  let urlValid = false;
  try {
    const u = new URL(client.baseUrl);
    urlValid = u.protocol === "http:" || u.protocol === "https:";
  } catch {
    urlValid = false;
  }
  if (!urlValid) {
    checks.push({
      name: "config",
      status: "FAIL",
      http_status: null,
      latency_ms: 0,
      request_id: null,
      observed_at: nowIso(),
      detail: { base_url: client.baseUrl, has_api_key: hasKey },
      raw_error: `Invalid gateway base URL: ${client.baseUrl}`,
      remediation: "Set NEPHIS_BASE_URL to a valid http(s) URL.",
    });
  } else if (!hasKey) {
    checks.push({
      name: "config",
      status: "WARN",
      http_status: null,
      latency_ms: 0,
      request_id: null,
      observed_at: nowIso(),
      detail: { base_url: client.baseUrl, has_api_key: false },
      raw_error: "No API key resolved from options, environment, or ~/.nephis/credentials.json",
      remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
    });
  } else {
    checks.push({
      name: "config",
      status: "PASS",
      http_status: null,
      latency_ms: 0,
      request_id: null,
      observed_at: nowIso(),
      detail: { base_url: client.baseUrl, has_api_key: true },
      raw_error: null,
      remediation: null,
    });
  }

  const healthProbe = await client.probeRaw("/healthz", { withAuth: false });
  const hStatus = String(healthProbe.data?.status || "").toLowerCase();
  const hOk = healthProbe.ok && healthProbe.data && (hStatus === "ok" || hStatus === "healthy");
  const hDegraded = healthProbe.ok && healthProbe.data && hStatus === "degraded";
  checks.push({
    name: "gateway_healthz",
    status: hOk ? "PASS" : hDegraded ? "WARN" : "FAIL",
    http_status: healthProbe.httpStatus || null,
    latency_ms: healthProbe.latencyMs,
    request_id: healthProbe.requestId || null,
    observed_at: nowIso(),
    detail: healthProbe.data || null,
    raw_error: hOk ? null : (healthProbe.networkError || healthProbe.rawBody || `Unexpected health status: ${hStatus || "invalid JSON"}`),
    remediation: hOk ? null : "Inspect degraded upstream(s) and request_id.",
  });

  const readyzProbe = await client.probeRaw(options.refresh ? "/readyz?refresh=1" : "/readyz", { withAuth: false });
  const rOk = readyzProbe.httpStatus === 200 && readyzProbe.data?.ready === true;
  checks.push({
    name: "gateway_readyz",
    status: rOk ? "PASS" : "FAIL",
    http_status: readyzProbe.httpStatus || null,
    latency_ms: readyzProbe.latencyMs,
    request_id: readyzProbe.requestId || null,
    observed_at: nowIso(),
    detail: readyzProbe.data || null,
    raw_error: rOk ? null : (readyzProbe.networkError || readyzProbe.rawBody || `Readiness failed with HTTP ${readyzProbe.httpStatus}`),
    remediation: rOk ? null : "Mutations may return 503 until failing upstream/event-journal recovers.",
  });

  if (!hasKey) {
    checks.push({
      name: "auth_and_account",
      status: "SKIP",
      http_status: null,
      latency_ms: 0,
      request_id: null,
      observed_at: nowIso(),
      detail: { reason: "SKIP_NO_KEY" },
      raw_error: null,
      remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
    });
    checks.push({
      name: "credits_and_usage",
      status: "SKIP",
      http_status: null,
      latency_ms: 0,
      request_id: null,
      observed_at: nowIso(),
      detail: { reason: "SKIP_NO_KEY" },
      raw_error: null,
      remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
    });
    checks.push({
      name: "reliability",
      status: "SKIP",
      http_status: null,
      latency_ms: 0,
      request_id: null,
      observed_at: nowIso(),
      detail: { reason: "SKIP_NO_KEY" },
      raw_error: null,
      remediation: "Set NEPHIS_API_KEY or run nephisctl login <key>",
    });
  } else {
    const acctProbe = await client.probeRaw("/v1/account", { withAuth: true });
    const acctOk = acctProbe.httpStatus === 200 && acctProbe.data?.active === true && acctProbe.data?.is_credits_expired !== true;
    checks.push({
      name: "auth_and_account",
      status: acctOk ? "PASS" : "FAIL",
      http_status: acctProbe.httpStatus || null,
      latency_ms: acctProbe.latencyMs,
      request_id: acctProbe.requestId || null,
      observed_at: nowIso(),
      detail: acctProbe.data || null,
      raw_error: acctOk ? null : (acctProbe.networkError || acctProbe.rawBody || `Account check failed (HTTP ${acctProbe.httpStatus})`),
      remediation: acctOk ? null : "Verify/rotate API key or renew expired credits.",
    });

    const usageProbe = await client.probeRaw("/v1/account/usage", { withAuth: true });
    if (usageProbe.httpStatus !== 200 || !usageProbe.data) {
      checks.push({
        name: "credits_and_usage",
        status: "FAIL",
        http_status: usageProbe.httpStatus || null,
        latency_ms: usageProbe.latencyMs,
        request_id: usageProbe.requestId || null,
        observed_at: nowIso(),
        detail: usageProbe.data || null,
        raw_error: usageProbe.networkError || usageProbe.rawBody || `HTTP ${usageProbe.httpStatus}`,
        remediation: "Verify API key and inspect /v1/account/usage.",
      });
    } else {
      const bal = Number(usageProbe.data.balance_credits ?? 0);
      const dailyLimit = Number(usageProbe.data.daily_limit_cr ?? 0);
      const dailyUsage = Number(usageProbe.data.daily_usage_cr ?? 0);
      const exhausted = bal <= 0 || (dailyLimit > 0 && dailyUsage >= dailyLimit);
      const lowOrNear = !exhausted && (bal < 50 || (dailyLimit > 0 && dailyUsage / dailyLimit > 0.9));
      checks.push({
        name: "credits_and_usage",
        status: exhausted ? "FAIL" : lowOrNear ? "WARN" : "PASS",
        http_status: usageProbe.httpStatus,
        latency_ms: usageProbe.latencyMs,
        request_id: usageProbe.requestId || null,
        observed_at: nowIso(),
        detail: usageProbe.data,
        raw_error: exhausted ? `Credits exhausted or daily quota reached (balance_credits=${bal})` : null,
        remediation: exhausted || lowOrNear ? "Top up credits or wait for 00:00 UTC daily quota reset." : null,
      });
    }

    const relProbe = await client.probeRaw("/v1/user/reliability?limit=10", { withAuth: true });
    if (relProbe.httpStatus !== 200 || !relProbe.data) {
      checks.push({
        name: "reliability",
        status: "FAIL",
        http_status: relProbe.httpStatus || null,
        latency_ms: relProbe.latencyMs,
        request_id: relProbe.requestId || null,
        observed_at: nowIso(),
        detail: relProbe.data || null,
        raw_error: relProbe.networkError || relProbe.rawBody || `HTTP ${relProbe.httpStatus}`,
        remediation: "Check /v1/user/reliability and trace request_id.",
      });
    } else {
      const verdict = String(relProbe.data.overall_system_verdict || "").toUpperCase();
      const alerts = Array.isArray(relProbe.data.active_system_alerts) ? relProbe.data.active_system_alerts : [];
      const relStatus = verdict === "UP" && alerts.length === 0
        ? "PASS"
        : (verdict === "DOWN" || verdict === "UNCONFIGURED")
          ? "FAIL"
          : "WARN";
      checks.push({
        name: "reliability",
        status: relStatus,
        http_status: relProbe.httpStatus,
        latency_ms: relProbe.latencyMs,
        request_id: relProbe.requestId || null,
        observed_at: nowIso(),
        detail: {
          overall_system_verdict: verdict,
          active_system_alerts: alerts,
          tenant_request_summary: relProbe.data.tenant_request_summary || null,
        },
        raw_error: relStatus === "PASS" ? null : `System verdict=${verdict}, active_alerts=${alerts.length}`,
        remediation: relStatus === "PASS" ? null : "Check active_system_alerts and trace failing request_ids.",
      });
    }
  }

  const preflightProbe = await client.probeRaw("/v1/execute/preflight", {
    method: "POST",
    body: { source_code: "print(1)", language_id: 204 },
    withAuth: hasKey,
  });
  const preflightOk =
    preflightProbe.httpStatus === 200 &&
    preflightProbe.data?.allowed === true &&
    preflightProbe.data?.verdict === "allowed" &&
    preflightProbe.data?.recommended_backend === "eschaton";
  checks.push({
    name: "preflight_engine",
    status: preflightOk ? "PASS" : "FAIL",
    http_status: preflightProbe.httpStatus || null,
    latency_ms: preflightProbe.latencyMs,
    request_id: preflightProbe.requestId || null,
    observed_at: nowIso(),
    detail: preflightProbe.data || null,
    raw_error: preflightOk ? null : (preflightProbe.networkError || preflightProbe.rawBody || `Unexpected preflight response (HTTP ${preflightProbe.httpStatus})`),
    remediation: preflightOk ? null : "Verify Eschaton preflight / gateway routing.",
  });

  const hasFail = checks.some((c) => c.status === "FAIL");
  const hasWarnOrSkip = checks.some((c) => c.status === "WARN" || c.status === "SKIP");
  const overall_verdict: "HEALTHY" | "DEGRADED" | "FAIL" = hasFail ? "FAIL" : hasWarnOrSkip ? "DEGRADED" : "HEALTHY";

  const report: import("../types.js").DoctorReport = {
    overall_verdict,
    base_url: client.baseUrl,
    observed_at: nowIso(),
    checks,
  };
  if (options.includeEndpoints) {
    const epProbe = await client.probeRaw("/v1/endpoints", { withAuth: false });
    report.endpoints = epProbe.ok ? epProbe.data : { error: epProbe.rawBody || epProbe.networkError, http_status: epProbe.httpStatus };
  }
  return report;
}

export async function listApiKeys(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/v1/auth/keys");
}

export async function createApiKey(client: ThanatonClient, 
  name: string,
  options: { environment?: string; rate_limit_rps?: number } = {}
): Promise<any> {
  return client.request("POST", "/v1/auth/keys", { name, ...options });
}

export async function revokeApiKey(client: ThanatonClient, keyId: string): Promise<any> {
  return client.request("DELETE", `/v1/auth/keys/${encodeURIComponent(keyId)}`);
}

export async function refreshSession(client: ThanatonClient): Promise<any> {
  return client.request("POST", "/v1/auth/session/refresh");
}

export async function createStreamTicket(client: ThanatonClient, scope: "*" | "logs:stream" | "telemetry:stream" = "*"): Promise<{ ticket: string; expires_in?: number }> {
  return client.request("POST", "/v1/auth/stream-ticket", { scope });
}

export async function listGitHubRepos(client: ThanatonClient): Promise<any> {
  return client.request("GET", "/v1/github/repos");
}

export async function listGitHubBranches(client: ThanatonClient, owner: string, repo: string): Promise<any> {
  return client.request(
    "GET",
    `/v1/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`
  );
}
