import { randomUUID } from "node:crypto";

declare const process: any;

export interface DebugEvent {
  phase: "request" | "response" | "error";
  service: string;
  method: string;
  url: string;
  requestId: string;
  statusCode?: number;
  durationMs?: number;
  errorCode?: string;
  warnings?: string[];
  attempt?: number;
  headers?: Record<string, string>;
}

export type DebugHook = (event: DebugEvent) => void;

export function generateRequestId(service: string = "nephis"): string {
  const prefix = (service || "nephis").trim().toLowerCase().replace(/\s+/g, "-");
  return `${prefix}-${randomUUID()}`;
}

export function isDebugEnvEnabled(): boolean {
  if (typeof process === "undefined" || !process?.env) return false;
  for (const key of ["NEPHIS_DEBUG", "NEPHIS_VERBOSE", "THANATON_DEBUG", "MNEMON_DEBUG", "ESCHATON_DEBUG"]) {
    const val = String(process.env[key] || "").trim().toLowerCase();
    if (["1", "true", "yes", "on", "debug", "verbose"].includes(val)) {
      return true;
    }
  }
  return false;
}

export function redactSecrets(input: unknown): string {
  let s = String(input ?? "");
  s = s.replace(/(Bearer\s+)[^\s"'&,;]+/gi, "$1[REDACTED]");
  s = s.replace(/((?:x-api-key|x-admin-secret|x-admin-key|authorization)\s*[:=]\s*)[^\s"'&,;]+/gi, "$1[REDACTED]");
  s = s.replace(/([?&](?:api_key|token|access_token|admin_secret|secret)=)[^&#\s"']+/gi, "$1[REDACTED]");
  s = s.replace(/\b(?:mrd_live|mrd_test|esk_live|esk_test|nph_live|nph_test|nph|nephis_b2b|thn_live|thn_test)_[A-Za-z0-9_\-]{8,}\b/g, "[REDACTED]");
  return s;
}

export function getHeaderCI(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v) {
      return v;
    }
  }
  return undefined;
}

export function extractResponseWarnings(headers?: Headers | null, body?: any): string[] {
  const warnings: string[] = [];
  const add = (val: unknown) => {
    if (val === undefined || val === null) return;
    const text = String(val).trim();
    if (text && !warnings.includes(text)) {
      warnings.push(text);
    }
  };

  if (headers) {
    const jp = headers.get("x-journal-pending") || headers.get("X-Journal-Pending") || "";
    if (jp === "1") {
      add("Event journal write pending; command provenance is spooled and not yet persisted.");
    }
    const rawWarn =
      headers.get("x-nephis-warnings") ||
      headers.get("X-Nephis-Warnings") ||
      headers.get("x-warnings") ||
      headers.get("X-Warnings") ||
      "";
    if (rawWarn) {
      try {
        const parsed = JSON.parse(rawWarn);
        if (Array.isArray(parsed)) {
          for (const item of parsed) add(item);
        } else {
          add(parsed);
        }
      } catch {
        for (const part of rawWarn.split(";")) add(part);
      }
    }
    const httpWarn = headers.get("warning") || headers.get("Warning") || "";
    if (httpWarn) add(httpWarn);
  }

  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const key of ["warnings", "_warnings"]) {
      const val = body[key];
      if (Array.isArray(val)) {
        for (const item of val) add(item);
      } else if (typeof val === "string") {
        add(val);
      }
    }
    if (body._trace && typeof body._trace === "object") {
      for (const key of ["warnings", "_warnings"]) {
        const val = body._trace[key];
        if (Array.isArray(val)) {
          for (const item of val) add(item);
        }
      }
    }
  }

  return warnings;
}

export function attachResponseWarnings(parsed: any, warnings: string[]): void {
  if (!warnings.length || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return;
  }
  const existing: string[] = Array.isArray(parsed._warnings) ? [...parsed._warnings] : [];
  for (const w of warnings) {
    if (!existing.includes(w)) {
      existing.push(w);
    }
  }
  parsed._warnings = existing;
}

export interface ParsedErrorMeta {
  requestId: string;
  errorCode?: string;
  hint?: string;
  retryAfter?: number;
  remediation?: string;
  warnings: string[];
  service: string;
}

export function parseErrorMeta(
  headers: Headers | null | undefined,
  rawBody: string,
  sentRequestId: string,
  service: string
): ParsedErrorMeta {
  let reqId = headers?.get("x-request-id") || headers?.get("X-Request-ID") || "";
  const retryAfterRaw = headers?.get("retry-after") || headers?.get("Retry-After");
  const retryAfterNum = retryAfterRaw ? Number(retryAfterRaw) : undefined;
  let errorCode: string | undefined;
  let hint: string | undefined;
  let remediation: string | undefined;
  let parsed: any = null;

  try {
    parsed = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    parsed = null;
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const rawCode =
      parsed.error_code ||
      parsed.code ||
      (parsed.error && typeof parsed.error === "object" ? parsed.error.code || parsed.error.error_code : undefined);
    if (rawCode) errorCode = String(rawCode);
    if (!reqId && parsed.request_id) reqId = String(parsed.request_id);
    if (typeof parsed.hint === "string" && parsed.hint.trim()) {
      hint = parsed.hint.trim();
    }
    if (typeof parsed.remediation === "string" && parsed.remediation.trim()) {
      remediation = parsed.remediation.trim();
    } else if (hint) {
      remediation = hint;
    }
  }

  if (!reqId) reqId = sentRequestId;
  const warnings = extractResponseWarnings(headers, parsed);

  return {
    requestId: reqId,
    errorCode,
    hint,
    retryAfter: retryAfterNum !== undefined && Number.isFinite(retryAfterNum) ? retryAfterNum : undefined,
    remediation,
    warnings,
    service,
  };
}

export function emitDebugEvent(debugHook: DebugHook | undefined, event: DebugEvent): void {
  const safeUrl = redactSecrets(event.url);
  if (debugHook) {
    const out: DebugEvent = { ...event, url: safeUrl };
    if (out.headers) {
      const redacted: Record<string, string> = {};
      for (const [k, v] of Object.entries(out.headers)) {
        const lower = k.toLowerCase();
        redacted[k] = (
          lower === "authorization" ||
          lower === "x-api-key" ||
          lower === "x-admin-secret" ||
          lower === "x-admin-key" ||
          lower === "x-auth-token" ||
          lower === "cookie" ||
          lower === "set-cookie" ||
          lower === "proxy-authorization"
        )
          ? "[REDACTED]"
          : v;
      }
      out.headers = redacted;
    }
    debugHook(out);
    return;
  }
  if (isDebugEnvEnabled()) {
    const parts = [`[debug:${event.service}]`, event.phase, `${event.method} ${safeUrl}`];
    if (event.statusCode !== undefined) parts.push(`status=${event.statusCode}`);
    if (event.durationMs !== undefined) parts.push(`duration_ms=${event.durationMs}`);
    if (event.requestId) parts.push(`request_id=${event.requestId}`);
    if (event.errorCode) parts.push(`error_code=${event.errorCode}`);
    if (event.warnings && event.warnings.length > 0) parts.push(`warnings=${event.warnings.length}`);
    console.error(parts.join(" "));
  }
}

/**
 * Build a URL from baseUrl, path (which may already contain query params), and optional extra params,
 * deduplicating single-valued gateway scope params (tenant_id, project_id, branch, branch_id)
 * so HTTP Parameter Pollution (HPP -> 403) is never triggered.
 */
export function buildSafeUrl(
  baseUrl: string,
  path: string,
  extraParams?: Record<string, string | undefined>
): string {
  const qIdx = path.indexOf("?");
  const pathOnly = qIdx >= 0 ? path.slice(0, qIdx) : path;
  const rawQuery = qIdx >= 0 ? path.slice(qIdx + 1) : "";
  const sp = new URLSearchParams();
  const singleKeys = new Set(["tenant_id", "project_id", "branch", "branch_id"]);
  if (rawQuery) {
    const existing = new URLSearchParams(rawQuery);
    for (const [k, v] of existing.entries()) {
      if (singleKeys.has(k.toLowerCase())) {
        sp.set(k, v);
      } else {
        sp.append(k, v);
      }
    }
  }
  if (extraParams) {
    for (const [k, v] of Object.entries(extraParams)) {
      if (v === undefined || v === null) continue;
      if (singleKeys.has(k.toLowerCase())) {
        sp.set(k, String(v));
      } else {
        sp.append(k, String(v));
      }
    }
  }
  const qs = sp.toString();
  return `${baseUrl}${pathOnly}${qs ? `?${qs}` : ""}`;
}
