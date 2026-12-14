"""Shared HTTP/formatting/observability helpers for all Nephis CLI launchers & extensions.

Every request goes to a real provider endpoint with an X-Request-ID correlation header.
Failures carry the real HTTP status, request_id, error_code, remediation, and response
body; nothing here substitutes a success-shaped fallback.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

DEFAULT_BASE_URL = "https://nephis.theeducode.com"
USER_AGENT = "nephis-sdk-cli/1.0"

_SENSITIVE_HEADERS = frozenset({
    "authorization",
    "x-api-key",
    "x-admin-secret",
    "x-admin-key",
    "cookie",
    "set-cookie",
})

_RUNTIME_FLAGS = {
    "verbose": False,
    "debug": False,
    "json": False,
}


def env_value(*names, default=""):
    """Return the first non-empty environment value among names."""
    for name in names:
        value = os.environ.get(name)
        if value and value.strip():
            return value.strip()
    return default


def _env_truthy(*names):
    for name in names:
        val = os.environ.get(name, "").strip().lower()
        if val in ("1", "true", "yes", "on", "debug", "verbose"):
            return True
    return False


def configure_cli_runtime(verbose=False, debug=False, as_json=False):
    """Apply global CLI observability/output flags for this process."""
    if verbose:
        _RUNTIME_FLAGS["verbose"] = True
        os.environ["NEPHIS_VERBOSE"] = "1"
    if debug:
        _RUNTIME_FLAGS["debug"] = True
        _RUNTIME_FLAGS["verbose"] = True
        os.environ["NEPHIS_DEBUG"] = "1"
        os.environ["NEPHIS_VERBOSE"] = "1"
    if as_json:
        _RUNTIME_FLAGS["json"] = True
        os.environ["NEPHIS_JSON"] = "1"


def reset_cli_runtime():
    """Reset in-process runtime flag state (useful in tests)."""
    _RUNTIME_FLAGS["verbose"] = False
    _RUNTIME_FLAGS["debug"] = False
    _RUNTIME_FLAGS["json"] = False


def is_debug_enabled():
    return _RUNTIME_FLAGS["debug"] or _env_truthy("NEPHIS_DEBUG", "THANATON_DEBUG", "MNEMON_DEBUG", "ESCHATON_DEBUG")


def is_verbose_enabled():
    return _RUNTIME_FLAGS["verbose"] or is_debug_enabled() or _env_truthy("NEPHIS_VERBOSE")


def is_json_enabled(explicit=None):
    if explicit is not None:
        return bool(explicit)
    return _RUNTIME_FLAGS["json"] or _env_truthy("NEPHIS_JSON")


def extract_global_flags(argv, *, keep_json=True):
    """Extract global --verbose, --debug, and --json flags from anywhere in argv.

    Respects `--` passthrough boundaries (flags after `--` are left untouched).
    Applies NEPHIS_VERBOSE / NEPHIS_DEBUG / NEPHIS_JSON env vars when seen.
    Returns (remaining_argv, {"verbose": bool, "debug": bool, "json": bool}).
    """
    remaining = []
    flags = {"verbose": False, "debug": False, "json": False}
    passthrough = False
    for arg in list(argv or []):
        if passthrough:
            remaining.append(arg)
            continue
        if arg == "--":
            passthrough = True
            remaining.append(arg)
            continue
        if arg == "--verbose":
            flags["verbose"] = True
            continue
        if arg == "--debug":
            flags["debug"] = True
            flags["verbose"] = True
            continue
        if arg == "--json":
            flags["json"] = True
            if keep_json:
                remaining.append(arg)
            continue
        remaining.append(arg)
    if flags["verbose"] or flags["debug"] or flags["json"]:
        configure_cli_runtime(
            verbose=flags["verbose"],
            debug=flags["debug"],
            as_json=flags["json"],
        )
    return remaining, flags


def generate_request_id(prefix="cli"):
    return f"{prefix}-{uuid.uuid4()}"


def base_url():
    return env_value(
        "NEPHIS_BASE_URL", "THANATON_URL", "THANATON_BASE_URL", default=DEFAULT_BASE_URL
    ).rstrip("/")


def admin_base_url():
    """Admin-only routes may target the control plane directly when configured."""
    return env_value("THANATON_ADMIN_URL", default=base_url()).rstrip("/")


def api_key():
    return env_value("NEPHIS_API_KEY", "THANATON_API_KEY")


def admin_secret():
    return env_value("THANATON_ADMIN_SECRET", "NEPHIS_ADMIN_SECRET")


def _get_header_ci(headers, name):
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


def _redact_headers(headers):
    out = {}
    for k, v in (headers or {}).items():
        if str(k).lower() in _SENSITIVE_HEADERS:
            out[str(k)] = "[REDACTED]"
        else:
            out[str(k)] = str(v)
    return out


def _extract_warnings(headers=None, body=None):
    warnings = []

    def _add(item):
        if item is None:
            return
        text = str(item).strip()
        if text and text not in warnings:
            warnings.append(text)

    if headers:
        if _get_header_ci(headers, "X-Journal-Pending") == "1":
            _add("Event journal write pending; command provenance is spooled and not yet persisted.")
        raw_warn = _get_header_ci(headers, "X-Nephis-Warnings") or _get_header_ci(headers, "X-Warnings")
        if raw_warn:
            try:
                parsed = json.loads(raw_warn)
                if isinstance(parsed, list):
                    for item in parsed:
                        _add(item)
                else:
                    _add(parsed)
            except Exception:
                for part in raw_warn.split(";"):
                    _add(part)
        http_warn = _get_header_ci(headers, "Warning")
        if http_warn:
            _add(http_warn)

    if isinstance(body, dict):
        for key in ("warnings", "_warnings"):
            val = body.get(key)
            if isinstance(val, list):
                for item in val:
                    _add(item)
            elif isinstance(val, str) and val.strip():
                _add(val)

    return warnings


def build_headers(key=None, secret=None, extra=None, request_id=None):
    headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
    key = api_key() if key is None else key
    if key:
        headers["Authorization"] = "Bearer " + key
        headers["X-API-Key"] = key
    secret = admin_secret() if secret is None else secret
    if secret:
        headers["X-Admin-Secret"] = secret
    if extra:
        headers.update({k: v for k, v in extra.items() if v is not None})
    if request_id:
        headers["X-Request-ID"] = request_id
    elif not _get_header_ci(headers, "X-Request-ID"):
        headers["X-Request-ID"] = generate_request_id("cli")
    return headers


class RequestFailed(Exception):
    """A real transport/HTTP failure. status is 0 for transport errors."""

    def __init__(
        self,
        method,
        url,
        status,
        body,
        *,
        request_id="",
        error_code="",
        remediation="",
        service="nephis",
        duration_ms=None,
        warnings=None,
    ):
        self.method = method
        self.url = url
        self.status = status
        self.status_code = status
        self.body = body
        self.request_id = request_id or ""
        self.error_code = error_code or ""
        self.service = service or "nephis"
        self.remediation = remediation or remediation_hint(status, body)
        self.duration_ms = duration_ms
        self.warnings = list(warnings) if warnings else []
        trace = f", request_id={self.request_id}" if self.request_id else ""
        super().__init__(f"{method} {url} failed (HTTP {status}{trace}): {body}")


def remediation_hint(status, body=""):
    """Return an actionable hint for an HTTP status code without masking the raw error."""
    lower_body = str(body or "").lower()
    if status == 0:
        return (
            "Check network connectivity and NEPHIS_BASE_URL / THANATON_URL / "
            "THANATON_ADMIN_URL."
        )
    if status == 400:
        if "execution_mode" in lower_body:
            return (
                "Legacy MicroVM/vm execution modes are dropped; use "
                "execution_mode='sandbox'."
            )
        if "isolation_mode" in lower_body:
            return "Use --isolation-mode logical (all tiers) or process (paid tiers)."
        return "Check required flags, JSON syntax, and allowed enum values (--help)."
    if status == 401:
        return (
            "Set a valid NEPHIS_API_KEY (or THANATON_API_KEY), and "
            "THANATON_ADMIN_SECRET / NEPHIS_ADMIN_SECRET for admin grant routes."
        )
    if status == 402:
        if "isolation_mode" in lower_body or "process" in lower_body or "upgrade" in lower_body:
            return (
                "Physical CoW isolation (--isolation-mode process) requires a paid tier. "
                "Use --isolation-mode logical on the free tier or upgrade your plan."
            )
        return (
            "Insufficient credits or plan quota reached. Check balance via "
            "'thanaton whoami' or GET /v1/auth/me."
        )
    if status == 403:
        if "isolation_mode" in lower_body or "process" in lower_body:
            return (
                "isolation_mode='process' is restricted to paid tiers. "
                "Re-run with --isolation-mode logical or upgrade your plan."
            )
        if "grade" in lower_body or "fork_read" in lower_body or "scope" in lower_body:
            return (
                "Grading requires a fork_grade grant (fork_read cannot call /grade) "
                "and grantees cannot grade the author's main branch."
            )
        return (
            "Permission denied. Verify tenant ownership, database grant scope, "
            "or X-Admin-Secret credentials."
        )
    if status == 404:
        return "Resource not found (or not visible to your tenant). Verify the ID and branch name."
    if status == 409:
        return "Resource already exists or has dependent child branches. Choose a new name or delete children first."
    if status == 429:
        return "Rate limit exceeded. Back off briefly and retry."
    if status in (500, 502, 503, 504):
        return "Backend/upstream service error. Retry shortly or check provider /health."
    return ""


def _parse_error_metadata(status, body_text, headers=None, sent_request_id=""):
    req_id = _get_header_ci(headers, "X-Request-ID")
    error_code = ""
    remediation = ""
    parsed = None
    if body_text and body_text.strip():
        try:
            parsed = json.loads(body_text)
        except Exception:
            parsed = None
    if isinstance(parsed, dict):
        code_val = parsed.get("error_code") or parsed.get("code")
        if not code_val and isinstance(parsed.get("error"), dict):
            code_val = parsed["error"].get("code") or parsed["error"].get("error_code")
        if code_val:
            error_code = str(code_val)
        if not req_id and parsed.get("request_id"):
            req_id = str(parsed["request_id"])
        if isinstance(parsed.get("remediation"), str) and parsed["remediation"].strip():
            remediation = parsed["remediation"].strip()
        elif isinstance(parsed.get("hint"), str) and parsed["hint"].strip():
            remediation = parsed["hint"].strip()
    if not req_id:
        req_id = sent_request_id
    if not remediation:
        remediation = remediation_hint(status, body_text)
    warnings = _extract_warnings(headers=headers, body=parsed)
    return req_id, error_code, remediation, warnings


def request(method, path, body=None, headers=None, base=None, timeout=None, request_id=None, service="nephis"):
    """Perform one JSON request with X-Request-ID and return the decoded provider response.

    Raises RequestFailed on transport errors and non-2xx responses.
    """
    method = method.upper()
    url = (base or base_url()) + path
    payload = None
    request_headers = build_headers(extra=headers, request_id=request_id)
    sent_req_id = _get_header_ci(request_headers, "X-Request-ID")
    if body is not None:
        payload = json.dumps(body).encode("utf-8")
        request_headers["Content-Type"] = "application/json"
    if method == "POST" and not _get_header_ci(request_headers, "Idempotency-Key"):
        request_headers["Idempotency-Key"] = str(uuid.uuid4())
    if timeout is None:
        raw_timeout = os.environ.get("NEPHIS_TIMEOUT", "60").strip()
        try:
            timeout = float(raw_timeout)
        except ValueError as exc:
            raise RequestFailed(
                method, url, 0, f"invalid NEPHIS_TIMEOUT {raw_timeout!r}",
                request_id=sent_req_id, error_code="INVALID_CONFIG", service=service,
            ) from exc
    if not (timeout > 0) or timeout == float("inf"):
        raise RequestFailed(
            method, url, 0, f"timeout must be a positive finite number, got {timeout!r}",
            request_id=sent_req_id, error_code="INVALID_CONFIG", service=service,
        )
    req = urllib.request.Request(url, data=payload, headers=request_headers, method=method)
    started = time.monotonic()
    if is_verbose_enabled():
        print(f"[debug] -> {method} {url} request_id={sent_req_id}", file=sys.stderr)
        if is_debug_enabled():
            print(f"[debug]    headers={json.dumps(_redact_headers(request_headers), sort_keys=True)}", file=sys.stderr)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            duration_ms = int((time.monotonic() - started) * 1000)
            resp_req_id = _get_header_ci(response.headers, "X-Request-ID") or sent_req_id
            raw = response.read()
            status = response.status
            resp_headers = response.headers
    except urllib.error.HTTPError as exc:
        duration_ms = int((time.monotonic() - started) * 1000)
        raw = exc.read()
        body_text = raw.decode("utf-8", "replace")
        req_id, error_code, remediation, warnings = _parse_error_metadata(
            exc.code, body_text, headers=exc.headers, sent_request_id=sent_req_id
        )
        if is_verbose_enabled():
            print(
                f"[debug] <- HTTP {exc.code} ({duration_ms}ms) request_id={req_id}"
                + (f" error_code={error_code}" if error_code else ""),
                file=sys.stderr,
            )
        raise RequestFailed(
            method,
            url,
            exc.code,
            body_text,
            request_id=req_id,
            error_code=error_code,
            remediation=remediation,
            service=service,
            duration_ms=duration_ms,
            warnings=warnings,
        ) from exc
    except urllib.error.URLError as exc:
        duration_ms = int((time.monotonic() - started) * 1000)
        is_to = "timed out" in str(exc.reason).lower()
        err_code = "REQUEST_TIMEOUT" if is_to else "NETWORK_ERROR"
        if is_verbose_enabled():
            print(f"[debug] <- transport error ({duration_ms}ms) request_id={sent_req_id}: {exc.reason}", file=sys.stderr)
        raise RequestFailed(
            method,
            url,
            0,
            f"transport error: {exc.reason}",
            request_id=sent_req_id,
            error_code=err_code,
            service=service,
            duration_ms=duration_ms,
        ) from exc
    except (TimeoutError, OSError) as exc:
        duration_ms = int((time.monotonic() - started) * 1000)
        err_code = "REQUEST_TIMEOUT" if isinstance(exc, TimeoutError) else "NETWORK_ERROR"
        if is_verbose_enabled():
            print(f"[debug] <- transport error ({duration_ms}ms) request_id={sent_req_id}: {exc}", file=sys.stderr)
        raise RequestFailed(
            method,
            url,
            0,
            f"transport error: {exc}",
            request_id=sent_req_id,
            error_code=err_code,
            service=service,
            duration_ms=duration_ms,
        ) from exc

    text = raw.decode("utf-8", "replace")
    if not text.strip():
        result = {"http_status": status}
    else:
        try:
            result = json.loads(text)
        except json.JSONDecodeError:
            result = {"http_status": status, "body": text}

    warnings = _extract_warnings(headers=resp_headers, body=result)
    if is_verbose_enabled():
        print(
            f"[debug] <- HTTP {status} ({duration_ms}ms) request_id={resp_req_id}"
            + (f" warnings={len(warnings)}" if warnings else ""),
            file=sys.stderr,
        )
    if warnings:
        if isinstance(result, dict):
            existing = result.get("_warnings")
            merged = list(existing) if isinstance(existing, list) else []
            for w in warnings:
                if w not in merged:
                    merged.append(w)
            result["_warnings"] = merged
        if not is_json_enabled():
            for w in warnings:
                print(f"[warn] {w}", file=sys.stderr)
    return result


def format_http_error(exc, as_json=None):
    """Format a RequestFailed verbatim alongside request_id, error_code, and remediation."""
    hint = getattr(exc, "remediation", "") or remediation_hint(exc.status, exc.body)
    req_id = getattr(exc, "request_id", "") or ""
    error_code = getattr(exc, "error_code", "") or ""
    service = getattr(exc, "service", "") or "nephis"
    warnings = getattr(exc, "warnings", None) or []

    if is_json_enabled(as_json):
        payload = {
            "error": str(exc),
            "method": exc.method,
            "url": exc.url,
            "status_code": exc.status,
            "error_code": error_code or None,
            "request_id": req_id or None,
            "service": service,
            "remediation": hint or None,
            "body": exc.body,
        }
        if warnings:
            payload["warnings"] = warnings
        return json.dumps(payload, indent=2, sort_keys=True)

    lines = [
        f"[!] {exc.method} {exc.url}",
        f"    HTTP {exc.status}: {exc.body}",
    ]
    if req_id:
        lines.append(f"    Request-ID: {req_id}")
    if error_code:
        lines.append(f"    Error-Code: {error_code}")
    if hint:
        lines.append(f"    Hint: {hint}")
    for w in warnings:
        lines.append(f"    Warning: {w}")
    return "\n".join(lines)


def format_sdk_error(exc, service="", as_json=None):
    """Format any Nephis/Thanaton/Eschaton/Mnemon SDK exception uniformly for stderr."""
    status_code = getattr(exc, "status_code", getattr(exc, "status", None))
    error_code = getattr(exc, "error_code", "") or ""
    request_id = getattr(exc, "request_id", "") or ""
    svc = getattr(exc, "service", "") or service or "nephis"
    remediation = getattr(exc, "remediation", "") or (remediation_hint(status_code or 0, str(exc)) if status_code is not None else "")
    warnings = getattr(exc, "warnings", None) or []

    if is_json_enabled(as_json):
        payload = {
            "error": str(exc),
            "status_code": status_code,
            "error_code": error_code or None,
            "request_id": request_id or None,
            "service": svc,
            "remediation": remediation or None,
        }
        if warnings:
            payload["warnings"] = warnings
        return json.dumps(payload, indent=2, sort_keys=True)

    lines = [f"ERROR: {exc}"]
    if request_id:
        lines.append(f"  request_id: {request_id}")
    if error_code:
        lines.append(f"  error_code: {error_code}")
    if remediation:
        lines.append(f"  remediation: {remediation}")
    for w in warnings:
        lines.append(f"  warning: {w}")
    return "\n".join(lines)


def fail(exc, as_json=None, exit_code=1):
    """Print a RequestFailed or SDK error verbatim (with request_id/error_code/remediation) to stderr and exit non-zero."""
    if isinstance(exc, RequestFailed):
        print(format_http_error(exc, as_json=as_json), file=sys.stderr)
    else:
        print(format_sdk_error(exc, as_json=as_json), file=sys.stderr)
    raise SystemExit(exit_code)


def print_json(value):
    print(json.dumps(value, indent=2, sort_keys=True, default=str))


def _scalar(value):
    if value is None:
        return "-"
    if isinstance(value, (dict, list)):
        return json.dumps(value, sort_keys=True, default=str)
    return str(value)


def print_table(rows, headers=None):
    """Print rows (list of dicts) with columns derived from the real payload."""
    if not isinstance(rows, list) or not rows:
        print("No rows returned by the provider.")
        return
    if not all(isinstance(row, dict) for row in rows):
        for row in rows:
            print(_scalar(row))
        return
    if headers is None:
        headers = []
        for row in rows:
            for key in row:
                if key not in headers:
                    headers.append(key)
    widths = {h: len(str(h)) for h in headers}
    for row in rows:
        for h in headers:
            widths[h] = max(widths[h], len(_scalar(row.get(h))))
    print(" | ".join(str(h).ljust(widths[h]) for h in headers))
    print("-+-".join("-" * widths[h] for h in headers))
    for row in rows:
        print(" | ".join(_scalar(row.get(h)).ljust(widths[h]) for h in headers))


def print_result(value, as_json=False):
    if is_json_enabled(as_json):
        print_json(value)
        return
    if isinstance(value, list):
        print_table(value)
    elif isinstance(value, dict):
        for key, item in value.items():
            if isinstance(item, list) and item and all(isinstance(x, dict) for x in item):
                print(f"{key}:")
                print_table(item)
            else:
                print(f"{key}: {_scalar(item)}")
    else:
        print(_scalar(value))
