"""Shared observability, correlation ID, warning, and error-parsing helpers for Nephis Python SDKs."""

from __future__ import annotations

import json
import os
import re
import sys
import uuid
from typing import Any, Callable, Dict, List, Mapping, Optional

_SENSITIVE_HEADER_KEYS = frozenset({
    "authorization",
    "x-api-key",
    "x-admin-secret",
    "x-admin-key",
    "cookie",
    "set-cookie",
})

DebugHook = Callable[[Dict[str, Any]], None]


def generate_request_id(service: str = "nephis") -> str:
    """Generate a unique correlation ID prefixed with the service name."""
    prefix = (service or "nephis").strip().lower().replace(" ", "-")
    return f"{prefix}-{uuid.uuid4()}"


def is_debug_enabled() -> bool:
    """Return True when verbose/debug tracing is enabled via environment."""
    for var in ("NEPHIS_DEBUG", "NEPHIS_VERBOSE", "THANATON_DEBUG", "MNEMON_DEBUG", "ESCHATON_DEBUG"):
        val = os.environ.get(var, "").strip().lower()
        if val in ("1", "true", "yes", "on", "debug", "verbose"):
            return True
    return False


_SECRET_TEXT_PATTERNS = (
    (re.compile(r'(?i)(Bearer\s+)[^\s"\'&,;]+'), r"\1[REDACTED]"),
    (re.compile(r'(?i)((?:x-api-key|x-admin-secret|x-admin-key|authorization)\s*[:=]\s*)[^\s"\'&,;]+'), r"\1[REDACTED]"),
    (re.compile(r'(?i)([?&](?:api_key|token|access_token|admin_secret|secret)=)[^&#\s"\']+'), r"\1[REDACTED]"),
    (re.compile(r"\b(?:mrd_live|mrd_test|esk_live|esk_test|nph_live|nph_test|nph|nephis_b2b|thn_live|thn_test)_[A-Za-z0-9_\-]{8,}\b"), "[REDACTED]"),
)


def redact_secrets(text: Any) -> str:
    """Scrub API keys, bearer tokens, and admin secrets from error strings, URLs, and logs."""
    s = str(text or "")
    for pat, repl in _SECRET_TEXT_PATTERNS:
        s = pat.sub(repl, s)
    return s


def redact_headers(headers: Optional[Mapping[str, Any]]) -> Dict[str, str]:
    """Return a copy of headers with sensitive credentials redacted."""
    out: Dict[str, str] = {}
    if not headers:
        return out
    for k, v in headers.items():
        if str(k).lower() in _SENSITIVE_HEADER_KEYS:
            out[str(k)] = "[REDACTED]"
        else:
            out[str(k)] = redact_secrets(v)
    return out


def get_header_ci(headers: Any, name: str) -> str:
    """Case-insensitive header lookup for urllib/requests/dict header objects."""
    if not headers:
        return ""
    target = name.lower()
    if hasattr(headers, "get"):
        val = headers.get(name) or headers.get(target) or headers.get(name.title())
        if val:
            return str(val).strip()
    if hasattr(headers, "items"):
        for k, v in headers.items():
            if str(k).lower() == target and v is not None:
                return str(v).strip()
    return ""


def extract_warnings(headers: Any = None, body: Any = None) -> List[str]:
    """Extract non-fatal warnings from HTTP headers and JSON response bodies."""
    warnings: List[str] = []

    def _add(msg: Any) -> None:
        if msg is None:
            return
        text = str(msg).strip()
        if text and text not in warnings:
            warnings.append(text)

    if headers:
        if get_header_ci(headers, "X-Journal-Pending") == "1":
            _add("Event journal write pending; command provenance is spooled and not yet persisted.")
        raw_warn = get_header_ci(headers, "X-Nephis-Warnings") or get_header_ci(headers, "X-Warnings")
        if raw_warn:
            try:
                parsed_hdr = json.loads(raw_warn)
                if isinstance(parsed_hdr, list):
                    for item in parsed_hdr:
                        _add(item)
                else:
                    _add(parsed_hdr)
            except Exception:
                for part in raw_warn.split(";"):
                    _add(part)
        http_warning = get_header_ci(headers, "Warning")
        if http_warning:
            _add(http_warning)

    if isinstance(body, dict):
        for key in ("warnings", "_warnings"):
            val = body.get(key)
            if isinstance(val, list):
                for item in val:
                    _add(item)
            elif isinstance(val, str) and val.strip():
                _add(val)
        trace = body.get("_trace")
        if isinstance(trace, dict):
            for key in ("warnings", "_warnings"):
                val = trace.get(key)
                if isinstance(val, list):
                    for item in val:
                        _add(item)

    return warnings


def attach_warnings(parsed: Any, warnings: List[str]) -> Any:
    """Attach deduplicated non-fatal warnings onto dict responses without clobbering existing fields."""
    if not warnings or not isinstance(parsed, dict):
        return parsed
    existing = parsed.get("_warnings")
    merged: List[str] = list(existing) if isinstance(existing, list) else []
    for w in warnings:
        if w not in merged:
            merged.append(w)
    parsed["_warnings"] = merged
    return parsed


def remediation_for_status(status_code: Optional[int], body: str = "", service: str = "nephis") -> str:
    """Return an actionable remediation hint for an HTTP status code."""
    lower = str(body or "").lower()
    if status_code is None or status_code == 0:
        return "Check network connectivity and NEPHIS_BASE_URL / service URL configuration."
    if status_code == 400:
        if "execution_mode" in lower:
            return "Legacy MicroVM/vm execution modes are dropped; use execution_mode='sandbox'."
        if "isolation_mode" in lower:
            return "Use isolation_mode='logical' (all tiers) or 'process' (paid tiers)."
        return "Validation error. Verify request parameters (execution_mode='sandbox', isolation_mode='logical'|'process', grants=['fork_read'|'fork_grade']) and retry."
    if status_code == 401:
        if service == "eschaton":
            return "Invalid or missing API key. Check ESCHATON_API_KEY or NEPHIS_API_KEY and verify via `eschatonctl account`."
        if service == "mnemon":
            return "Invalid or missing API key. Check MNEMON_API_KEY or NEPHIS_API_KEY and verify via `mnemon whoami`."
        if service == "thanaton":
            return "Invalid or missing API key. Check NEPHIS_API_KEY / THANATON_API_KEY and verify via `thanaton whoami`."
        return "Invalid or missing API key. Check NEPHIS_API_KEY (or ~/.nephis/credentials.json) and verify via `nephisctl whoami`."
    if status_code == 402:
        return "Credits exhausted (402 payment_required). Inspect balance via `nephisctl balance` or GET /v1/account/usage and top up credits."
    if status_code == 403:
        return "Forbidden (403). Verify tenant permissions, grant scope (grading requires 'fork_grade', not 'fork_read'), admin secret, or tier limits (ISOLATION_MODE_FORBIDDEN: isolation_mode='process' on free tier returns HTTP 403; use 'logical' or upgrade)."
    if status_code == 404:
        return "Resource or endpoint not found. Verify project, lab, branch, or sandbox IDs and endpoint path."
    if status_code == 409:
        return "Resource conflict (e.g., branch or project slug already exists). Choose a unique name or delete/reuse the existing resource."
    if status_code == 410:
        return "Gone (410 PITR_DROPPED, 0 CR charged): PITR / point-in-time recovery is dropped from the offering. Use explicit Mnemon CoW branches or snapshots instead."
    if status_code == 429:
        return "Rate limit exceeded. Wait for Retry-After before retrying."
    if status_code == 501:
        return "Not implemented / FEATURE_DISABLED (501, 0 CR charged): this engine or capability is disabled on this deployment. Do not retry; switch to an enabled engine/mode such as Postgres or 'sandbox'."
    if status_code == 503:
        return "Service unavailable (503): upstream degraded, transient database recovery, capacity saturated, or telemetry_unavailable. Honor Retry-After or inspect GET /readyz / `nephisctl reliability`."
    if status_code == 504:
        return "Gateway timeout (504 GATEWAY_TIMEOUT): upstream query or execution timed out. Optimize query/workload or retry with an explicit Idempotency-Key."
    if status_code == 507:
        return "Insufficient storage (507 INSUFFICIENT_STORAGE): database storage quota or disk capacity reached. Free space, prune branches, or upgrade storage tier."
    if status_code >= 500:
        return "Upstream server error. Capture request_id and check `nephisctl reliability`."
    return "Verify request parameters and try again."


def extract_error_fields(
    status_code: Optional[int],
    raw_body: str,
    headers: Any = None,
    sent_request_id: str = "",
    service: str = "nephis",
) -> Dict[str, Any]:
    """Parse structured error metadata from an HTTP error response."""
    req_id = get_header_ci(headers, "X-Request-ID")
    retry_raw = get_header_ci(headers, "Retry-After")
    retry_after = int(retry_raw) if retry_raw.isdigit() else None
    err_code = ""
    err_msg = raw_body or ""
    hint = ""
    remediation = ""
    parsed: Any = None

    if raw_body and raw_body.strip():
        try:
            parsed = json.loads(raw_body)
        except Exception:
            parsed = None

    if isinstance(parsed, dict):
        raw_code = parsed.get("error_code") or parsed.get("code")
        if not raw_code and isinstance(parsed.get("error"), dict):
            raw_code = parsed["error"].get("code") or parsed["error"].get("error_code")
        if raw_code:
            err_code = str(raw_code)
        if not req_id and parsed.get("request_id"):
            req_id = str(parsed["request_id"])
        if isinstance(parsed.get("hint"), str) and parsed["hint"].strip():
            hint = parsed["hint"].strip()
        if isinstance(parsed.get("remediation"), str) and parsed["remediation"].strip():
            remediation = parsed["remediation"].strip()
        elif hint:
            remediation = hint
        if isinstance(parsed.get("message"), str) and parsed["message"]:
            err_msg = parsed["message"]
        elif isinstance(parsed.get("error"), str) and parsed["error"]:
            err_msg = parsed["error"]
        elif isinstance(parsed.get("error"), dict) and isinstance(parsed["error"].get("message"), str):
            err_msg = parsed["error"]["message"]

    if not req_id and sent_request_id:
        req_id = sent_request_id

    if not remediation:
        remediation = remediation_for_status(status_code, raw_body, service=service)
        if status_code == 429 and retry_after is not None:
            remediation = f"Rate limit exceeded. Wait Retry-After={retry_after}s before retrying."

    warnings = extract_warnings(headers=headers, body=parsed)

    return {
        "message": redact_secrets(err_msg),
        "status_code": status_code,
        "error_code": err_code,
        "hint": redact_secrets(hint) if hint else "",
        "request_id": req_id,
        "retry_after": retry_after,
        "service": service,
        "remediation": redact_secrets(remediation),
        "warnings": [redact_secrets(w) for w in warnings],
    }


def emit_debug_event(debug_hook: Optional[DebugHook], event: Dict[str, Any]) -> None:
    """Invoke a caller-provided debug hook and/or emit a concise stderr line when debug mode is active."""
    safe_event = dict(event)
    if "url" in safe_event and safe_event["url"] is not None:
        safe_event["url"] = redact_secrets(safe_event["url"])
    if isinstance(safe_event.get("headers"), Mapping):
        safe_event["headers"] = redact_headers(safe_event["headers"])
    if debug_hook is not None:
        debug_hook(safe_event)
    elif is_debug_enabled():
        phase = safe_event.get("phase", "event")
        service = safe_event.get("service", "nephis")
        method = safe_event.get("method", "")
        url = safe_event.get("url", "")
        req_id = event.get("request_id", "")
        status = event.get("status_code")
        dur = event.get("duration_ms")
        err_code = event.get("error_code", "")
        warnings = event.get("warnings") or []
        parts = [f"[debug:{service}]", phase]
        if method and url:
            parts.append(f"{method} {url}")
        if status is not None:
            parts.append(f"status={status}")
        if dur is not None:
            parts.append(f"duration_ms={dur}")
        if req_id:
            parts.append(f"request_id={req_id}")
        if err_code:
            parts.append(f"error_code={err_code}")
        if warnings:
            parts.append(f"warnings={len(warnings)}")
        print(" ".join(parts), file=sys.stderr)


def apply_cli_global_flags(argv: Optional[List[str]] = None) -> tuple[List[str], Dict[str, bool]]:
    """Strip global --verbose/--debug flags (respecting --) and propagate env vars.

    Leaves --json in place for subcommands that define it, while also recording it.
    """
    remaining: List[str] = []
    flags = {"verbose": False, "debug": False, "json": False}
    passthrough = False
    for arg in list(argv if argv is not None else sys.argv[1:]):
        if passthrough:
            remaining.append(arg)
            continue
        if arg == "--":
            passthrough = True
            remaining.append(arg)
            continue
        if arg == "--verbose":
            flags["verbose"] = True
            os.environ["NEPHIS_VERBOSE"] = "1"
            continue
        if arg == "--debug":
            flags["debug"] = True
            flags["verbose"] = True
            os.environ["NEPHIS_DEBUG"] = "1"
            os.environ["NEPHIS_VERBOSE"] = "1"
            continue
        if arg == "--json":
            flags["json"] = True
            remaining.append(arg)
            continue
        remaining.append(arg)
    return remaining, flags


def format_cli_error(exc: Exception, service: str = "nephis", as_json: bool = False) -> str:
    """Format an SDK or HTTP exception uniformly for CLI stderr output."""
    status_code = getattr(exc, "status_code", getattr(exc, "status", getattr(exc, "code", None)))
    error_code = getattr(exc, "error_code", "") or ""
    request_id = getattr(exc, "request_id", "") or ""
    svc = getattr(exc, "service", "") or service or "nephis"
    remediation = getattr(exc, "remediation", "") or (
        remediation_for_status(status_code, str(exc), service=svc) if status_code is not None else ""
    )
    warnings = getattr(exc, "warnings", None) or []

    safe_err = redact_secrets(str(exc))
    safe_rem = redact_secrets(remediation) if remediation else ""
    if as_json:
        payload: Dict[str, Any] = {
            "error": safe_err,
            "status_code": status_code,
            "error_code": error_code or None,
            "request_id": request_id or None,
            "service": svc,
            "remediation": safe_rem or None,
        }
        if warnings:
            payload["warnings"] = [redact_secrets(w) for w in warnings]
        return json.dumps(payload, indent=2, sort_keys=True)

    lines = [f"ERROR: {safe_err}"]
    if request_id:
        lines.append(f"  request_id: {request_id}")
    if error_code:
        lines.append(f"  error_code: {error_code}")
    if remediation:
        lines.append(f"  remediation: {remediation}")
    for w in warnings:
        lines.append(f"  warning: {w}")
    return "\n".join(lines)


def render_logs_text(data: Dict[str, Any]) -> str:
    """Render GET /api/v1/logs/recent payload into concise human-readable lines."""
    logs = data.get("logs") or data.get("entries") or data.get("items") or []
    lines: List[str] = []
    if not isinstance(logs, list) or not logs:
        req_id = data.get("request_id") or ""
        suffix = f" (request_id={req_id})" if req_id else ""
        lines.append(f"No recent logs returned{suffix}.")
    else:
        for entry in logs:
            if isinstance(entry, dict):
                ts = entry.get("timestamp") or entry.get("created_at") or entry.get("ts") or "-"
                lvl = str(entry.get("level") or entry.get("severity") or "INFO").upper()
                msg = entry.get("message") or entry.get("msg") or json.dumps(entry, sort_keys=True, default=str)
                rid = entry.get("request_id") or ""
                rid_part = f" [request_id={rid}]" if rid else ""
                lines.append(f"{ts} [{lvl}]{rid_part} {msg}")
            else:
                lines.append(str(entry))
    for w in data.get("_warnings") or []:
        lines.append(f"[warn] {w}")
    return "\n".join(lines)


def build_safe_url(
    base_url: str,
    path: str,
    params: Optional[Mapping[str, Any]] = None,
) -> str:
    """Build a URL while deduplicating single-valued gateway scope query params
    (tenant_id, project_id, branch, branch_id) so HPP (HTTP 403) is never triggered.
    """
    from urllib.parse import parse_qsl, urlencode

    q_idx = path.find("?")
    path_only = path[:q_idx] if q_idx >= 0 else path
    raw_query = path[q_idx + 1:] if q_idx >= 0 else ""
    single_keys = {"tenant_id", "project_id", "branch", "branch_id"}
    items: List[tuple[str, str]] = []

    def _add(k: str, v: str) -> None:
        lk = k.lower()
        if lk in single_keys:
            items[:] = [(ek, ev) for ek, ev in items if ek.lower() != lk]
        items.append((k, v))

    if raw_query:
        for k, v in parse_qsl(raw_query, keep_blank_values=True):
            _add(k, v)
    if params:
        for k, v in params.items():
            if v is None:
                continue
            _add(str(k), str(v))
    qs = urlencode(items)
    return f"{base_url.rstrip('/')}{path_only}" + (f"?{qs}" if qs else "")
