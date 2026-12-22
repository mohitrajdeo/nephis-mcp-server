"""Linux cgroup memory snapshots and a pre-OOM recorder."""
import argparse
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

from .auth import _DEFAULT_SSL_CTX, resolve_api_key, resolve_base_url
from .license import LicenseAuthority
from .exceptions import APIError
from ._obs import (
    emit_debug_event,
    extract_error_fields,
    extract_warnings,
    generate_request_id,
    get_header_ci,
)


def _read(path: Path, limit: int = 1024 * 1024) -> Dict[str, Any]:
    try:
        with path.open('rb') as stream:
            data = stream.read(limit + 1)
        return {'content': data[:limit].decode('utf-8', errors='replace'),
                'truncated': len(data) > limit}
    except OSError as exc:
        return {'error': str(exc)}


def capture(cgroup_path: str, output_path: str, reason: str = 'manual') -> Dict[str, Any]:
    """Capture actual kernel files; unavailable fields contain their OS error."""
    if sys.platform != 'linux':
        raise OSError('flight recorder requires Linux')
    group = Path(cgroup_path).resolve(strict=True)
    if not group.is_dir() or not (group / 'cgroup.procs').is_file():
        raise ValueError('cgroup_path must name a cgroup v2 directory')
    memory = {name: _read(group / name) for name in (
        'memory.current', 'memory.peak', 'memory.max', 'memory.events',
        'memory.stat', 'memory.pressure', 'memory.swap.current', 'cgroup.procs')}
    pids = memory['cgroup.procs'].get('content', '').split()
    processes = {}
    for pid in pids[:32]:
        if not pid.isdigit():
            continue
        proc = Path('/proc') / pid
        processes[pid] = {name: _read(proc / name) for name in ('status', 'smaps', 'smaps_rollup')}
    bundle = {'captured_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'reason': reason, 'cgroup': str(group), 'meminfo': _read(Path('/proc/meminfo')),
              'memory': memory, 'processes': processes, 'processes_truncated': len(pids) > 32}
    output = Path(output_path).absolute()
    output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temp_path = tempfile.mkstemp(prefix='.flight-', dir=str(output.parent))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(bundle, stream, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_path, output)
        dir_fd = os.open(output.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)
    return bundle


def monitor(cgroup_path: str, threshold_pct: int, output_path: str, interval: float = 0.25) -> None:
    if not 1 <= threshold_pct <= 100 or interval <= 0:
        raise ValueError('threshold and interval must be positive')
    group = Path(cgroup_path).resolve(strict=True)
    armed = True
    while True:
        current = int((group / 'memory.current').read_text().strip())
        maximum = (group / 'memory.max').read_text().strip()
        if maximum == 'max':
            raise ValueError('cgroup memory.max must be finite')
        limit = int(maximum)
        if limit <= 0:
            raise ValueError('invalid cgroup memory.max')
        percent = current * 100 / limit
        if armed and percent >= threshold_pct:
            capture(str(group), output_path, 'memory_threshold')
            armed = False
        elif percent < threshold_pct * 0.8:
            armed = True
        time.sleep(interval)


def _probe_gateway_raw(
    base_url: str,
    endpoint: str,
    *,
    method: str = "GET",
    body: Optional[Dict[str, Any]] = None,
    api_key: str = "",
    timeout: float = 15.0,
    request_id: Optional[str] = None,
) -> Dict[str, Any]:
    url = f"{base_url.rstrip('/')}{endpoint}"
    sent_req_id = request_id or generate_request_id("diag")
    headers: Dict[str, str] = {
        "Accept": "application/json",
        "User-Agent": "nephis-python-sdk/1.1.1",
        "X-Request-ID": sent_req_id,
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
        headers["X-API-Key"] = api_key
    data_bytes = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data_bytes = json.dumps(body).encode("utf-8")

    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method.upper())
    started = time.monotonic()
    emit_debug_event(None, {"phase": "request", "service": "nephis", "method": method.upper(), "url": url, "request_id": sent_req_id})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_DEFAULT_SSL_CTX) as resp:
            latency_ms = int((time.monotonic() - started) * 1000)
            req_id = get_header_ci(resp.headers, "X-Request-ID") or sent_req_id
            raw_body = resp.read().decode("utf-8", errors="replace")
            parsed = None
            try:
                parsed = json.loads(raw_body) if raw_body.strip() else None
            except Exception:
                parsed = None
            warnings = extract_warnings(headers=resp.headers, body=parsed)
            emit_debug_event(None, {"phase": "response", "service": "nephis", "method": method.upper(), "url": url, "status_code": resp.status, "duration_ms": latency_ms, "request_id": req_id, "warnings": warnings})
            return {
                "ok": 200 <= resp.status < 300,
                "http_status": resp.status,
                "latency_ms": latency_ms,
                "request_id": req_id,
                "raw_body": raw_body,
                "data": parsed,
                "warnings": warnings,
                "network_error": None,
            }
    except urllib.error.HTTPError as e:
        latency_ms = int((time.monotonic() - started) * 1000)
        raw_body = e.read().decode("utf-8", errors="replace")
        info = extract_error_fields(e.code, raw_body, headers=e.headers, sent_request_id=sent_req_id, service="nephis")
        parsed = None
        try:
            parsed = json.loads(raw_body) if raw_body.strip() else None
        except Exception:
            parsed = None
        emit_debug_event(None, {"phase": "error", "service": "nephis", "method": method.upper(), "url": url, "status_code": e.code, "duration_ms": latency_ms, "request_id": info["request_id"], "error_code": info["error_code"], "warnings": info["warnings"]})
        return {
            "ok": False,
            "http_status": e.code,
            "latency_ms": latency_ms,
            "request_id": info["request_id"],
            "error_code": info["error_code"],
            "remediation": info["remediation"],
            "warnings": info["warnings"],
            "raw_body": raw_body,
            "data": parsed,
            "network_error": None,
        }
    except Exception as e:
        latency_ms = int((time.monotonic() - started) * 1000)
        emit_debug_event(None, {"phase": "error", "service": "nephis", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": latency_ms, "request_id": sent_req_id, "error_code": "NETWORK_ERROR"})
        return {
            "ok": False,
            "http_status": 0,
            "latency_ms": latency_ms,
            "request_id": sent_req_id,
            "error_code": "NETWORK_ERROR",
            "warnings": [],
            "raw_body": "",
            "data": None,
            "network_error": str(e),
        }


def fetch_recent_logs(
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    *,
    project: Optional[str] = None,
    limit: Optional[int] = None,
    timeout: float = 15.0,
    service: str = "nephis",
) -> Dict[str, Any]:
    """Fetch recent tenant-scoped logs from GET /api/v1/logs/recent.

    Raises APIError with full observability fields on non-2xx or network failures.
    """
    resolved_url = (base_url or resolve_base_url()).rstrip("/")
    resolved_key = (api_key if api_key is not None else (resolve_api_key() or "")).strip()
    params: Dict[str, str] = {}
    if project:
        params["project"] = str(project).strip()
    if limit is not None:
        params["limit"] = str(int(limit))
    qs = "?" + urllib.parse.urlencode(params) if params else ""
    res = _probe_gateway_raw(
        resolved_url,
        f"/api/v1/logs/recent{qs}",
        method="GET",
        api_key=resolved_key,
        timeout=timeout,
    )
    if not res["ok"]:
        status = res["http_status"] or 0
        raw = res["network_error"] or res["raw_body"] or f"HTTP {status}"
        raise APIError(
            raw,
            status_code=status,
            response_body=res["raw_body"] or "",
            request_id=res.get("request_id", ""),
            error_code=res.get("error_code", "NETWORK_ERROR" if status == 0 else ""),
            remediation=res.get("remediation", ""),
            service=service,
            warnings=res.get("warnings") or [],
        )
    for _w in (res.get("warnings") or []):
        print(f"Warning: {_w}", file=sys.stderr)
    data = res["data"]
    if isinstance(data, dict):
        out = dict(data)
        if res.get("request_id") and "request_id" not in out:
            out["request_id"] = res["request_id"]
        if res.get("warnings"):
            out["_warnings"] = list(res["warnings"])
        return out
    return {
        "logs": data if isinstance(data, list) else [],
        "raw_body": res["raw_body"],
        "request_id": res.get("request_id", ""),
        **({"_warnings": res["warnings"]} if res.get("warnings") else {}),
    }


def run_doctor(
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    *,
    refresh: bool = False,
    include_endpoints: bool = False,
) -> Dict[str, Any]:
    """Run the 7-step non-admin, zero-credit diagnostic matrix."""
    resolved_url = (base_url or resolve_base_url()).rstrip("/")
    resolved_key = (api_key if api_key is not None else (resolve_api_key() or "")).strip()
    has_key = bool(resolved_key)
    checks: List[Dict[str, Any]] = []

    def now_iso() -> str:
        return datetime.datetime.now(datetime.timezone.utc).isoformat()

    # 1. config
    parsed_url = urllib.parse.urlparse(resolved_url)
    url_valid = parsed_url.scheme in ("http", "https") and bool(parsed_url.netloc)
    if not url_valid:
        checks.append({
            "name": "config",
            "status": "FAIL",
            "http_status": None,
            "latency_ms": 0,
            "request_id": None,
            "observed_at": now_iso(),
            "detail": {"base_url": resolved_url, "has_api_key": has_key},
            "raw_error": f"Invalid gateway base URL: {resolved_url}",
            "remediation": "Set NEPHIS_BASE_URL to a valid http(s) URL.",
        })
    elif not has_key:
        checks.append({
            "name": "config",
            "status": "WARN",
            "http_status": None,
            "latency_ms": 0,
            "request_id": None,
            "observed_at": now_iso(),
            "detail": {"base_url": resolved_url, "has_api_key": False},
            "raw_error": "No API key resolved from environment or ~/.nephis/credentials.json",
            "remediation": "Set NEPHIS_API_KEY or run `nephisctl login <key>`",
        })
    else:
        checks.append({
            "name": "config",
            "status": "PASS",
            "http_status": None,
            "latency_ms": 0,
            "request_id": None,
            "observed_at": now_iso(),
            "detail": {"base_url": resolved_url, "has_api_key": True},
            "raw_error": None,
            "remediation": None,
        })

    # 2. gateway_healthz
    h_probe = _probe_gateway_raw(resolved_url, "/healthz")
    h_data = h_probe["data"] if isinstance(h_probe["data"], dict) else None
    h_status = str((h_data or {}).get("status", "")).lower()
    h_ok = h_probe["ok"] and h_data is not None and h_status in ("ok", "healthy")
    h_degraded = h_probe["ok"] and h_data is not None and h_status == "degraded"
    checks.append({
        "name": "gateway_healthz",
        "status": "PASS" if h_ok else ("WARN" if h_degraded else "FAIL"),
        "http_status": h_probe["http_status"] or None,
        "latency_ms": h_probe["latency_ms"],
        "request_id": h_probe["request_id"] or None,
        "observed_at": now_iso(),
        "detail": h_data,
        "raw_error": None if h_ok else (h_probe["network_error"] or h_probe["raw_body"] or f"Unexpected health status: {h_status or 'invalid JSON'}"),
        "remediation": None if h_ok else "Inspect degraded upstream(s) and request_id.",
    })

    # 3. gateway_readyz
    r_path = "/readyz?refresh=1" if refresh else "/readyz"
    r_probe = _probe_gateway_raw(resolved_url, r_path)
    r_data = r_probe["data"] if isinstance(r_probe["data"], dict) else None
    r_ok = r_probe["http_status"] == 200 and (r_data or {}).get("ready") is True
    checks.append({
        "name": "gateway_readyz",
        "status": "PASS" if r_ok else "FAIL",
        "http_status": r_probe["http_status"] or None,
        "latency_ms": r_probe["latency_ms"],
        "request_id": r_probe["request_id"] or None,
        "observed_at": now_iso(),
        "detail": r_data,
        "raw_error": None if r_ok else (r_probe["network_error"] or r_probe["raw_body"] or f"Readiness failed with HTTP {r_probe['http_status']}"),
        "remediation": None if r_ok else "Mutations may return 503 until failing upstream/event-journal recovers.",
    })

    # 4-6. Authenticated checks
    if not has_key:
        for cname in ("auth_and_account", "credits_and_usage", "reliability"):
            checks.append({
                "name": cname,
                "status": "SKIP",
                "http_status": None,
                "latency_ms": 0,
                "request_id": None,
                "observed_at": now_iso(),
                "detail": {"reason": "SKIP_NO_KEY"},
                "raw_error": None,
                "remediation": "Set NEPHIS_API_KEY or run `nephisctl login <key>`",
            })
    else:
        acct = _probe_gateway_raw(resolved_url, "/v1/account", api_key=resolved_key)
        acct_data = acct["data"] if isinstance(acct["data"], dict) else None
        acct_ok = acct["http_status"] == 200 and (acct_data or {}).get("active") is True and (acct_data or {}).get("is_credits_expired") is not True
        checks.append({
            "name": "auth_and_account",
            "status": "PASS" if acct_ok else "FAIL",
            "http_status": acct["http_status"] or None,
            "latency_ms": acct["latency_ms"],
            "request_id": acct["request_id"] or None,
            "observed_at": now_iso(),
            "detail": acct_data,
            "raw_error": None if acct_ok else (acct["network_error"] or acct["raw_body"] or f"Account check failed (HTTP {acct['http_status']})"),
            "remediation": None if acct_ok else "Verify/rotate API key or renew expired credits.",
        })

        usage = _probe_gateway_raw(resolved_url, "/v1/account/usage", api_key=resolved_key)
        u_data = usage["data"] if isinstance(usage["data"], dict) else None
        if usage["http_status"] != 200 or u_data is None:
            checks.append({
                "name": "credits_and_usage",
                "status": "FAIL",
                "http_status": usage["http_status"] or None,
                "latency_ms": usage["latency_ms"],
                "request_id": usage["request_id"] or None,
                "observed_at": now_iso(),
                "detail": u_data,
                "raw_error": usage["network_error"] or usage["raw_body"] or f"HTTP {usage['http_status']}",
                "remediation": "Verify API key and inspect /v1/account/usage.",
            })
        else:
            bal = float(u_data.get("balance_credits") or 0)
            daily_limit = float(u_data.get("daily_limit_cr") or 0)
            daily_usage = float(u_data.get("daily_usage_cr") or 0)
            exhausted = bal <= 0 or (daily_limit > 0 and daily_usage >= daily_limit)
            low_or_near = (not exhausted) and (bal < 50 or (daily_limit > 0 and (daily_usage / daily_limit) > 0.9))
            checks.append({
                "name": "credits_and_usage",
                "status": "FAIL" if exhausted else ("WARN" if low_or_near else "PASS"),
                "http_status": usage["http_status"],
                "latency_ms": usage["latency_ms"],
                "request_id": usage["request_id"] or None,
                "observed_at": now_iso(),
                "detail": u_data,
                "raw_error": f"Credits exhausted or daily quota reached (balance_credits={bal})" if exhausted else None,
                "remediation": "Top up credits or wait for 00:00 UTC daily quota reset." if (exhausted or low_or_near) else None,
            })

        rel = _probe_gateway_raw(resolved_url, "/v1/user/reliability?limit=10", api_key=resolved_key)
        rel_data = rel["data"] if isinstance(rel["data"], dict) else None
        if rel["http_status"] != 200 or rel_data is None:
            checks.append({
                "name": "reliability",
                "status": "FAIL",
                "http_status": rel["http_status"] or None,
                "latency_ms": rel["latency_ms"],
                "request_id": rel["request_id"] or None,
                "observed_at": now_iso(),
                "detail": rel_data,
                "raw_error": rel["network_error"] or rel["raw_body"] or f"HTTP {rel['http_status']}",
                "remediation": "Check /v1/user/reliability and trace request_id.",
            })
        else:
            verdict = str(rel_data.get("overall_system_verdict", "")).upper()
            alerts = rel_data.get("active_system_alerts") or []
            rel_status = "PASS" if (verdict == "UP" and len(alerts) == 0) else ("FAIL" if verdict in ("DOWN", "UNCONFIGURED") else "WARN")
            checks.append({
                "name": "reliability",
                "status": rel_status,
                "http_status": rel["http_status"],
                "latency_ms": rel["latency_ms"],
                "request_id": rel["request_id"] or None,
                "observed_at": now_iso(),
                "detail": {
                    "overall_system_verdict": verdict,
                    "active_system_alerts": alerts,
                    "tenant_request_summary": rel_data.get("tenant_request_summary"),
                },
                "raw_error": None if rel_status == "PASS" else f"System verdict={verdict}, active_alerts={len(alerts)}",
                "remediation": None if rel_status == "PASS" else "Check active_system_alerts and trace failing request_ids.",
            })

    # 7. preflight_engine
    pf = _probe_gateway_raw(
        resolved_url,
        "/v1/execute/preflight",
        method="POST",
        body={"source_code": "print(1)", "language_id": 204},
        api_key=resolved_key,
    )
    pf_data = pf["data"] if isinstance(pf["data"], dict) else None
    pf_ok = (
        pf["http_status"] == 200
        and (pf_data or {}).get("allowed") is True
        and (pf_data or {}).get("verdict") == "allowed"
        and (pf_data or {}).get("recommended_backend") == "eschaton"
    )
    checks.append({
        "name": "preflight_engine",
        "status": "PASS" if pf_ok else "FAIL",
        "http_status": pf["http_status"] or None,
        "latency_ms": pf["latency_ms"],
        "request_id": pf["request_id"] or None,
        "observed_at": now_iso(),
        "detail": pf_data,
        "raw_error": None if pf_ok else (pf["network_error"] or pf["raw_body"] or f"Unexpected preflight response (HTTP {pf['http_status']})"),
        "remediation": None if pf_ok else "Verify Eschaton preflight / gateway routing.",
    })

    has_fail = any(c["status"] == "FAIL" for c in checks)
    has_warn_or_skip = any(c["status"] in ("WARN", "SKIP") for c in checks)
    overall_verdict = "FAIL" if has_fail else ("DEGRADED" if has_warn_or_skip else "HEALTHY")

    report: Dict[str, Any] = {
        "overall_verdict": overall_verdict,
        "base_url": resolved_url,
        "observed_at": now_iso(),
        "checks": checks,
    }
    if include_endpoints:
        ep = _probe_gateway_raw(resolved_url, "/v1/endpoints")
        report["endpoints"] = ep["data"] if ep["ok"] else {"error": ep["raw_body"] or ep["network_error"], "http_status": ep["http_status"]}
    return report


def render_doctor_text(report: Dict[str, Any]) -> str:
    lines = [
        f"NEPHIS DOCTOR: {report.get('overall_verdict', 'UNKNOWN')} ({report.get('base_url', '')})",
        f"{'CHECK':<20} {'STATUS':<8} {'HTTP':<6} {'LAT':<8} {'REQUEST_ID':<20} DETAIL",
        "-" * 90,
    ]
    for c in report.get("checks", []):
        http_s = str(c["http_status"]) if c.get("http_status") is not None else "—"
        lat_s = f"{c.get('latency_ms', 0)}ms"
        req_s = c.get("request_id") or "—"
        msg = c.get("raw_error") or ("ok" if c.get("status") == "PASS" else (c.get("remediation") or "—"))
        lines.append(f"{c['name']:<20} {c['status']:<8} {http_s:<6} {lat_s:<8} {req_s:<20} {msg[:60]}")
        if c.get("remediation") and c["status"] in ("FAIL", "WARN"):
            lines.append(f"  -> Remediation: {c['remediation']}")
    return "\n".join(lines)


class DiagnosticsManager:
    def __init__(self, client: Any, authority: Optional[LicenseAuthority] = None):
        self._client = client
        self._authority = authority or getattr(client, 'authority', LicenseAuthority())

    def health(self) -> Dict[str, Any]:
        """Probe public gateway health (GET /healthz)."""
        base_url = getattr(self._client, "base_url", None) or resolve_base_url()
        res = _probe_gateway_raw(base_url, "/healthz")
        if not res["ok"] or not isinstance(res["data"], dict):
            raise RuntimeError(f"Health probe failed (HTTP {res['http_status']}): {res['network_error'] or res['raw_body']}")
        out = dict(res["data"])
        out["http_status"] = res["http_status"]
        if res["request_id"]:
            out["request_id"] = res["request_id"]
        return out

    def readyz(self, refresh: bool = False) -> Dict[str, Any]:
        """Probe gateway readiness (GET /readyz). Never discards 503 JSON payloads."""
        base_url = getattr(self._client, "base_url", None) or resolve_base_url()
        path = "/readyz?refresh=1" if refresh else "/readyz"
        res = _probe_gateway_raw(base_url, path)
        if res["http_status"] == 0:
            raise RuntimeError(f"Readiness probe connection failed: {res['network_error']}")
        out = dict(res["data"]) if isinstance(res["data"], dict) else {"raw_body": res["raw_body"]}
        out["ready"] = bool(out.get("ready")) and res["http_status"] == 200
        out["http_status"] = res["http_status"]
        if res["request_id"]:
            out["request_id"] = res["request_id"]
        return out

    def reliability(self, limit: int = 25) -> Dict[str, Any]:
        """Fetch tenant-scoped reliability report (GET /v1/user/reliability)."""
        clamped = max(1, min(100, int(limit)))
        return self._client._request("GET", f"/v1/user/reliability?limit={clamped}")

    def report_client_log(
        self,
        level: str,
        message: str,
        *,
        portal: str = "",
        error: str = "",
        request_id: str = "",
        status: int = 0,
        method: str = "",
        url: str = "",
        latency_ms: int = 0,
        meta: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """Submit a client-side diagnostic log (POST /v1/telemetry/client-logs)."""
        payload: Dict[str, Any] = {"level": level, "message": message}
        if portal:
            payload["portal"] = portal
        if error:
            payload["error"] = error
        if request_id:
            payload["request_id"] = request_id
        if status:
            payload["status"] = int(status)
        if method:
            payload["method"] = method
        if url:
            payload["url"] = url
        if latency_ms:
            payload["latency_ms"] = int(latency_ms)
        if meta:
            payload["meta"] = meta
        return self._client._request("POST", "/v1/telemetry/client-logs", body=payload)

    def doctor(self, refresh: bool = False, include_endpoints: bool = False) -> Dict[str, Any]:
        """Run the 7-step non-admin, zero-credit diagnostic matrix."""
        base_url = getattr(self._client, "base_url", None) or resolve_base_url()
        api_key = getattr(self._client, "api_key", None) or ""
        return run_doctor(base_url, api_key, refresh=refresh, include_endpoints=include_endpoints)

    def inspect(self, tombstone_file: str) -> Dict[str, Any]:
        self._authority.assert_feature('flight_recorder')
        with open(tombstone_file, encoding='utf-8') as stream:
            bundle = json.load(stream)
        return {'exit_code': 0, 'autopsy': json.dumps(bundle, indent=2), 'stderr': ''}

    def capture(self, cgroup_path: str, output_path: str) -> Dict[str, Any]:
        self._authority.assert_feature('flight_recorder')
        return capture(cgroup_path, output_path)

    def start_recorder(self, cgroup_path: str, threshold_pct: int = 80,
                       output_path: str = '/tmp/tombstone.json') -> subprocess.Popen:
        self._authority.assert_feature('flight_recorder')
        if sys.platform != 'linux':
            raise OSError('flight recorder requires Linux')
        return subprocess.Popen([sys.executable, '-m', 'nephis.diagnostics', '--cgroup', cgroup_path,
                                 '--threshold', str(threshold_pct), '--output', output_path])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cgroup', required=True)
    parser.add_argument('--threshold', type=int, default=80)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    monitor(args.cgroup, args.threshold, args.output)


if __name__ == '__main__':
    main()
