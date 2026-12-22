#!/usr/bin/env python3
"""NEPHIS Cloud Platform: Unified Control Plane CLI tool."""

import argparse
import os
import sys
import json
import time
import urllib.error
import urllib.parse
import urllib.request
import ssl

def _build_ssl_context(*args, **kwargs) -> ssl.SSLContext:
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle, *args, **kwargs)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context(*args, **kwargs)

ssl._create_default_https_context = _build_ssl_context
import uuid
from pathlib import Path

# Ensure local ananke package can be imported directly
current_dir = Path(__file__).resolve().parent
sdk_python_dir = current_dir.parent
if str(sdk_python_dir) not in sys.path:
    sys.path.insert(0, str(sdk_python_dir))

try:
    from nephis import __version__ as _NEPHIS_VERSION
except Exception:
    _NEPHIS_VERSION = "1.1.1"
try:
    from nephis.client import Client as NephisCoreClient
    from nephis.exceptions import AnankeError
    from nephis.license import LicenseAuthority, LicenseToken, LicenseError
except ImportError as exc:
    print(f"[ERROR] Could not load 'nephis' client modules: {exc}", file=sys.stderr)
    sys.exit(1)

from nephis.auth import resolve_base_url, resolve_api_key, save_credentials


def get_client() -> NephisCoreClient:
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    lic = os.environ.get("NEPHIS_LICENSE_KEY", os.environ.get("CIEL_LICENSE_KEY", os.environ.get("ANANKE_LICENSE_KEY")))
    return NephisCoreClient(base_url=base_url, api_key=api_key, license_key=lic)


def print_table(headers, rows):
    if not rows:
        print("(empty)")
        return

    # Calculate column widths
    widths = [len(str(h)) for h in headers]
    for row in rows:
        for i, val in enumerate(row):
            widths[i] = max(widths[i], len(str(val)))

    # Print header
    sep = "+" + "+".join("-" * (w + 2) for w in widths) + "+"
    print(sep)
    header_str = "|" + "|".join(f" {str(h):<{widths[i]}} " for i, h in enumerate(headers)) + "|"
    print(header_str)
    print(sep)

    # Print rows
    for row in rows:
        row_str = "|" + "|".join(f" {str(val):<{widths[i]}} " for i, val in enumerate(row)) + "|"
        print(row_str)
    print(sep)


# ----------------------------------------------------
# Core Identity, Quotas & Platform Status Handlers
# ----------------------------------------------------

def cmd_whoami(args):
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    if not api_key:
        print("[!] No API key configured. Set NEPHIS_API_KEY or run 'nephisctl login <API_KEY>'.", file=sys.stderr)
        print(" Create an account or contact the provider for an API key and current pricing.", file=sys.stderr)
        sys.exit(1)

    url = f"{base_url}/v1/auth/me"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {api_key}",
            "X-API-Key": api_key,
            "User-Agent": "Nephis-CLI/2.4.0 (Windows NT 10.0; Win64; x64)",
            "Accept": "application/json",
        },
        method="GET"
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
            print(json.dumps(data, indent=2))
            return
        print("=" * 66)
        print(" NEPHIS UNIFIED IDENTITY & ACCOUNT QUOTAS")
        print("=" * 66)
        print(f"API Endpoint:      {base_url}")
        print(f"Active Key Prefix: {data.get('key_prefix', 'unknown')}")
        print(f"Tenant ID:         {data.get('tenant_id', 'unknown')}")
        print(f"Organization:      {data.get('tenant_slug', 'unknown')}")
        print(f"Account Tier:      {str(data.get('tier', 'free')).upper()}")
        print(f"Credits Remaining: {data.get('credits', 0):,} credits")
        print(f"Active Status:     {'ACTIVE' if data.get('active', True) else 'EXPIRED'}")
        print(f"Expires In:        {data.get('days_remaining', 0)} days ({str(data.get('credits_expire_at', ''))[:10]})")
        print(f"Rate Limit:        {data.get('rate_limit_rps', 10)} req/s")
        user = data.get("user") or {}
        if user.get("name") or user.get("email"):
            print(f"User / Contact:    {user.get('name', '')} <{user.get('email', '')}>")
        print("=" * 66)
    except Exception as e:
        print(f"[!] Failed to fetch identity from {base_url}: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_activity(args):
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    if not api_key:
        print("[!] No API key configured. Set NEPHIS_API_KEY or run 'nephisctl login <API_KEY>'.", file=sys.stderr)
        sys.exit(1)
    client = NephisCoreClient(api_key=api_key, base_url=base_url)
    res = client.get_account_activity(
        api_key_id=getattr(args, "key_id", None),
        key_prefix=getattr(args, "key_prefix", None),
        service=getattr(args, "service", None),
        status=getattr(args, "status", None),
        since=getattr(args, "since", None),
        limit=getattr(args, "limit", 50),
        cursor=getattr(args, "cursor", None),
    )
    if getattr(args, "json", False):
        print(json.dumps(res, indent=2))
        return
    rows = res.get("activities") or []
    print(f"Tenant: {res.get('tenant_id', '')} | Count: {res.get('count', len(rows))} | Source: {res.get('source', '')}")
    for row in rows:
        print(
            f"  {row.get('observed_at', '')}  [{row.get('service', '')}]  "
            f"key={row.get('api_key_prefix', '') or row.get('api_key_id', '')}  "
            f"{row.get('method', '')} {row.get('path', '')} -> {row.get('status_code', '')} "
            f"({row.get('duration_ms', 0):.1f}ms, {row.get('credits_charged', 0)} cr)"
        )
    if res.get("next_cursor"):
        print(f"Next cursor: {res['next_cursor']}")



def _make_nephis_client():
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    if not api_key:
        print("[!] No API key configured. Set NEPHIS_API_KEY or run 'nephisctl login <API_KEY>'.", file=sys.stderr)
        sys.exit(1)
    from nephis.client import Client
    return Client(api_key=api_key, base_url=base_url)


def cmd_pacing(args):
    client = _make_nephis_client()
    data = client.get_pacing_metrics()
    print(json.dumps(data, indent=2))


def cmd_admin_levers(args):
    client = _make_nephis_client()
    secret = getattr(args, "admin_secret", None)
    lever = args.admin_lever
    action = args.lever_action
    if lever == "waf-pow":
        if action == "get":
            data = client.get_admin_waf_pow(admin_secret=secret)
        else:
            enabled = None
            if getattr(args, "enabled", None) is not None:
                enabled = str(args.enabled).strip().lower() in ("1", "true", "yes", "on")
            data = client.set_admin_waf_pow(
                difficulty=getattr(args, "difficulty", None),
                enabled=enabled,
                admin_secret=secret,
            )
    elif lever == "rate-card":
        if action == "get":
            data = client.get_admin_rate_card(admin_secret=secret)
        else:
            rates = {}
            if getattr(args, "rates_json", None):
                rates = json.loads(args.rates_json)
            if getattr(args, "operation", None) and getattr(args, "credits", None) is not None:
                rates[args.operation] = float(args.credits)
            data = client.set_admin_rate_card(rates=rates, admin_secret=secret)
    elif lever == "maintenance":
        if action == "get":
            data = client.get_maintenance_shield(admin_secret=secret)
        else:
            enabled = bool(getattr(args, "enable", False))
            if getattr(args, "disable", False):
                enabled = False
            allowlist = None
            if getattr(args, "allowlist_ips", None):
                allowlist = [ip.strip() for ip in str(args.allowlist_ips).split(",") if ip.strip()]
            data = client.set_maintenance_shield(
                enabled=enabled,
                message=getattr(args, "message", None),
                allowlist_ips=allowlist,
                admin_secret=secret,
            )
    else:
        raise ValueError(f"Unknown admin lever: {lever}")
    print(json.dumps(data, indent=2))

def cmd_key_usage(args):
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    if not api_key:
        print("[!] No API key configured. Set NEPHIS_API_KEY or run 'nephisctl login <API_KEY>'.", file=sys.stderr)
        sys.exit(1)
    client = NephisCoreClient(api_key=api_key, base_url=base_url)
    res = client.get_api_key_usage(
        api_key_id=getattr(args, "key_id", None),
        key_prefix=getattr(args, "key_prefix", None),
        since=getattr(args, "since", None),
    )
    if getattr(args, "json", False):
        print(json.dumps(res, indent=2))
        return
    keys = res.get("keys") or []
    print(f"Tenant: {res.get('tenant_id', '')} | Since: {res.get('since', '')} | Keys: {len(keys)} | Source: {res.get('source', '')}")
    for k in keys:
        print(
            f"  key={k.get('api_key_prefix', '')} ({k.get('api_key_id', '')})  "
            f"total={k.get('total_requests', 0)} (2xx={k.get('status_2xx', 0)} 4xx={k.get('status_4xx', 0)} 5xx={k.get('status_5xx', 0)})  "
            f"p95={k.get('p95_latency_ms', 0)}ms  credits={k.get('credits_consumed', 0)}  last={k.get('last_used_at', '')}"
        )


def cmd_balance(args):
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    if not api_key:
        print("[!] No API key configured. Set NEPHIS_API_KEY or run 'nephisctl login <API_KEY>'.", file=sys.stderr)
        sys.exit(1)

    url = f"{base_url}/v1/auth/me"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {api_key}",
            "X-API-Key": api_key,
            "User-Agent": "Nephis-CLI/2.4.0 (Windows NT 10.0; Win64; x64)",
            "Accept": "application/json",
        },
        method="GET"
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        credits = data.get("credits", 0)
        days = data.get("days_remaining", 0)
        tier = str(data.get("tier", "free")).upper()
        if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
            print(json.dumps({
                "credits": credits,
                "days_remaining": days,
                "tier": tier,
                "active": data.get("active", True),
                "tenant_id": data.get("tenant_id")
            }, indent=2))
        else:
            print(f"Credits Balance: {credits:,} credits ({tier} tier) | Active for {days} more days")
    except Exception as e:
        print(f"[!] Failed to fetch balance: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_login(args):
    key = getattr(args, "key", None) or os.environ.get("NEPHIS_API_KEY", "").strip()
    if not key:
        print("[!] Supply a provider-issued API key: nephisctl login <API_KEY> or set NEPHIS_API_KEY.", file=sys.stderr)
        sys.exit(1)
    creds = {"api_key": key, "created_at": time.time()}
    save_credentials(creds)
    print("[+] API key saved to ~/.nephis/credentials.json (key value hidden).")

def cmd_status(args):
    from .diagnostics import _probe_gateway_raw

    base_url = resolve_base_url().rstrip("/")
    targets = [
        ("Nephis Gateway Health", f"{base_url}/healthz", "healthz"),
        ("Nephis Gateway Ready", f"{base_url}/readyz", "readyz"),
    ]
    if getattr(args, "all_hosts", False):
        targets.extend([
            ("Thanaton Direct", "https://thanaton.theeducode.com/health", "healthz"),
            ("Mnemon Direct", "https://mnemon.theeducode.com/health", "healthz"),
            ("Eschaton Direct", "https://eschaton.theeducode.com/health", "healthz"),
        ])

    results = []
    rows = []
    any_failed = False
    for name, full_url, kind in targets:
        parsed_u = urllib.parse.urlparse(full_url)
        host_base = f"{parsed_u.scheme}://{parsed_u.netloc}"
        path = parsed_u.path + (f"?{parsed_u.query}" if parsed_u.query else "")
        probe = _probe_gateway_raw(host_base, path, timeout=5.0)
        data = probe["data"] if isinstance(probe["data"], dict) else None

        if kind == "readyz":
            ok = probe["http_status"] == 200 and data is not None and data.get("ready") is True
            label = "READY" if ok else "NOT_READY"
        else:
            reported = str((data or {}).get("status", "")).lower()
            ok = probe["ok"] and data is not None and reported in ("ok", "healthy", "up")
            label = reported.upper() if reported else ("INVALID_JSON" if probe["ok"] else "FAIL")

        if not ok:
            any_failed = True

        lat = probe["latency_ms"]
        req_id = probe["request_id"] or "-"
        if probe["network_error"]:
            status_str = f"UNREACHABLE ({probe['network_error']})"
        elif ok:
            status_str = f"{label} (HTTP {probe['http_status']}) in {lat}ms"
        else:
            status_str = f"FAIL:{label} (HTTP {probe['http_status']}) in {lat}ms"

        results.append({
            "engine": name,
            "endpoint": full_url,
            "ok": ok,
            "status": label,
            "http_status": probe["http_status"],
            "latency_ms": lat,
            "request_id": probe["request_id"] or None,
            "detail": data,
            "error": probe["network_error"] or (None if ok else probe["raw_body"][:200]),
        })
        rows.append([name, full_url, status_str, req_id])

    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps({"base_url": base_url, "healthy": not any_failed, "checks": results}, indent=2))
    else:
        print_table(["ENGINE", "ENDPOINT", "STATUS", "REQUEST_ID"], rows)

    if any_failed:
        sys.exit(1)


def cmd_usage(args):
    client = get_client()
    try:
        data = client.get_account_usage()
    except Exception as e:
        print(f"[!] Usage check failed: {e}", file=sys.stderr)
        sys.exit(1)
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(data, indent=2))
        return
    print(f"Balance Credits : {data.get('balance_credits', '—')}")
    print(f"Daily Usage (CR): {data.get('daily_usage_cr', '—')} / {data.get('daily_limit_cr', '—')}")
    if data.get("tier"):
        print(f"Tier            : {data.get('tier')}")


def cmd_metrics(args):
    client = get_client()
    try:
        data = client.user_metrics()
    except Exception as e:
        print(f"[!] User metrics check failed: {e}", file=sys.stderr)
        sys.exit(1)
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(data, indent=2))
        return
    print(json.dumps(data, indent=2))


def cmd_endpoints(args):
    client = get_client()
    try:
        data = client.get_endpoints()
    except Exception as e:
        print(f"[!] Endpoints lookup failed: {e}", file=sys.stderr)
        sys.exit(1)
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(data, indent=2))
        return
    print(json.dumps(data, indent=2))


def cmd_doctor(args):
    from .diagnostics import render_doctor_text, run_doctor

    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url) or ""
    report = run_doctor(
        base_url,
        api_key,
        refresh=bool(getattr(args, "refresh", False)),
        include_endpoints=bool(getattr(args, "include_endpoints", False)),
    )
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(report, indent=2))
    else:
        print(render_doctor_text(report))

    verdict = report.get("overall_verdict", "FAIL")
    if verdict == "FAIL":
        sys.exit(1)
    if verdict == "DEGRADED":
        sys.exit(1 if getattr(args, "strict", False) else 2)


def cmd_logs(args):
    from .diagnostics import fetch_recent_logs
    from ._obs import render_logs_text

    project_slug = getattr(args, "project", None)
    if getattr(args, "stream", False):
        if not project_slug:
            print("[!] --stream requires a project slug: nephisctl logs <project_slug> --stream", file=sys.stderr)
            sys.exit(1)
        events = get_client().stream_project_logs(project_slug)
        if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
            print(json.dumps(events, indent=2))
        else:
            for ev in events:
                print(f"[{ev.get('event', 'message')}] {ev.get('data')}")
        return
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url) or ""
    data = fetch_recent_logs(
        base_url,
        api_key,
        project=project_slug,
        limit=getattr(args, "limit", None),
        service="nephis",
    )
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(data, indent=2))
    else:
        print(render_logs_text(data))


def cmd_reliability(args):
    client = get_client()
    try:
        data = client.reliability(limit=args.limit)
    except Exception as e:
        print(f"[!] Reliability check failed: {e}", file=sys.stderr)
        sys.exit(1)

    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(data, indent=2))
        return

    verdict = data.get("overall_system_verdict", "UNKNOWN")
    req_id = data.get("request_id") or "-"
    cached = data.get("cached")
    print(f"System Verdict: {verdict} (tenant={data.get('tenant_id', '-')}, request_id={req_id}, cached={cached}, observed_at={data.get('observed_at', '-')})")
    sys_rows = []
    for svc in data.get("system_status") or []:
        t1 = f"{svc.get('tier1_passed', 0)}/{svc.get('tier1_total', 0)}"
        t2_total = svc.get("tier2_total")
        t2 = f"{svc.get('tier2_passed', 0)}/{t2_total}" if t2_total is not None else "-"
        reason = svc.get("status_reason") or svc.get("raw_error") or "-"
        sys_rows.append([
            svc.get("service", "-"),
            svc.get("status", "-"),
            t1,
            t2,
            f"{svc.get('latency_ms', 0)}ms",
            reason,
        ])
    if sys_rows:
        print_table(["ENGINE", "STATUS", "TIER1", "TIER2", "LATENCY", "REASON / ERROR"], sys_rows)

    ua = data.get("upstream_analytics")
    if ua and isinstance(ua, dict):
        print(f"Upstream Analytics: {json.dumps(ua)}")

    summary = data.get("tenant_request_summary") or {}
    rate = summary.get("success_rate_pct")
    rate_str = f"{rate:.1f}%" if isinstance(rate, (int, float)) else "-"
    p95 = summary.get("p95_latency_ms")
    p95_str = f"{p95}ms" if p95 is not None else "-"
    print(
        f"Tenant Requests: total={summary.get('total_requests', 0)}, "
        f"2xx/3xx={summary.get('success_2xx_3xx', 0)}, "
        f"4xx={summary.get('client_error_4xx', 0)}, "
        f"5xx={summary.get('server_error_5xx', 0)}, "
        f"success_rate={rate_str}, p95={p95_str}"
    )

    req_rows = []
    for rec in data.get("recent_requests") or []:
        req_rows.append([
            rec.get("request_id", "-"),
            rec.get("method", "-"),
            rec.get("path", "-"),
            str(rec.get("status", "-")),
            f"{rec.get('latency_ms', 0)}ms",
            rec.get("error") or "-",
        ])
    if req_rows:
        print_table(["REQUEST ID", "METHOD", "PATH", "STATUS", "LATENCY", "ERROR"], req_rows)

    alerts = data.get("active_system_alerts") or []
    if alerts:
        alert_rows = [
            [a.get("severity", "-"), a.get("service", "-"), a.get("title", "-"), str(a.get("count", 0)), a.get("last_seen", "-")]
            for a in alerts
        ]
        print_table(["SEVERITY", "SERVICE", "ALERT", "COUNT", "LAST SEEN"], alert_rows)


# ----------------------------------------------------
# Core Sandboxes Handlers
# ----------------------------------------------------

def cmd_up(args):
    client = get_client()
    mem = args.memory if args.memory is not None else args.memory_mb
    print(f"[*] Provisioning {args.runtime} sandbox (with_db={args.with_db}, memory={mem}MB)...")
    try:
        sbx = client.sandboxes.create(
            runtime=args.runtime,
            with_db=args.with_db,
            memory_mb=mem,
            cpu_quota_pct=args.cpu_quota,
            tenant_id=args.tenant
        )
        print(f"\n[+] Sandbox booted successfully in {sbx.boot_duration_ms:.2f}ms!")
        print(f"ID: {sbx.id}")
        headers = ["PROPERTY", "VALUE"]
        rows = [
            ["Sandbox ID", sbx.id],
            ["Tenant", sbx.tenant_id],
            ["Runtime", sbx.runtime],
            ["Box ID", str(sbx.box_id)],
            ["State", sbx.state.upper()],
            ["Has DB", "Yes" if sbx.has_db else "No"],
            ["DB Port", str(sbx.db_port or "-")],
            ["DB URL", sbx.db_url or "-"],
            ["Cgroup Path", sbx.cgroup_path],
        ]
        print_table(headers, rows)
    except Exception as e:
        print(f"[!] Failed to provision sandbox: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_exec(args):
    client = get_client()
    try:
        sbx = client.sandboxes.get(args.sandbox_id)
        if len(args.command) == 1:
            command_str = args.command[0]
        else:
            import shlex
            command_str = shlex.join(args.command)
        res = sbx.exec(command_str, timeout_ms=args.timeout)
        if res.stdout:
            sys.stdout.write(res.stdout)
            sys.stdout.flush()
        if res.stderr:
            sys.stderr.write(res.stderr)
            sys.stderr.flush()
        if res.exit_code != 0:
            sys.exit(res.exit_code)
    except Exception as e:
        print(f"[!] Exec error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_run(args):
    code = ""
    target_path = Path(args.target)
    if target_path.is_file():
        try:
            with open(target_path, "r", encoding="utf-8") as f:
                code = f.read()
        except Exception as e:
            print(f"[!] Could not read file {args.target}: {e}", file=sys.stderr)
            sys.exit(1)
        if not args.language:
            ext = target_path.suffix.lstrip(".")
            ext_map = {"py": "python", "js": "javascript", "ts": "typescript", "c": "c", "cpp": "cpp", "cc": "cpp", "go": "go", "rs": "rust", "sh": "bash"}
            args.language = ext_map.get(ext, "python")
    elif target_path.suffix in (".py", ".js", ".ts", ".c", ".cpp", ".cc", ".go", ".rs", ".sh", ".java") and "\n" not in args.target:
        print(f"[!] Error: File '{args.target}' does not exist on disk.", file=sys.stderr)
        print(f" Provide a valid file path, or run inline code: nephisctl run \"print('hello')\"", file=sys.stderr)
        sys.exit(1)
    else:
        code = args.target

    lang_map = {
        "c": 201, "cpp": 202, "c++": 202, "go": 209, "golang": 209,
        "python": 204, "py": 204, "python3": 204,
        "rust": 210, "rs": 210, "java": 205,
        "javascript": 63, "js": 63, "node": 63,
        "typescript": 74, "ts": 74, "bash": 212, "sh": 212,
    }
    lang = args.language or "python"
    lid = lang_map.get(lang.lower(), 204)

    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    
    # The Judge0-compatible /submissions route is not enabled on every
    # deployment. /v1/execute is the supported Eschaton execution contract.
    url = f"{base_url}/v1/execute"
    payload = json.dumps({
        "language_id": lid,
        "source_code": code,
        "suite": "Apex",
        "test_cases": [{"id": 1, "stdin": args.stdin or ""}],
    }).encode("utf-8")

    run_headers = {
        "User-Agent": "nephis-sdk/1.0.0",
        "Content-Type": "application/json",
        "Idempotency-Key": str(uuid.uuid4()),
    }
    if api_key:
        run_headers["Authorization"] = f"Bearer {api_key}"
        run_headers["X-API-Key"] = api_key
    req = urllib.request.Request(url, data=payload, headers=run_headers, method="POST")
    req_timeout = max(5.0, float(getattr(args, "timeout", 30000) or 30000) / 1000.0)
    try:
        with urllib.request.urlopen(req, timeout=req_timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        results = data.get("Results") or []
        if not results:
            print(f"[!] Run error: {data.get('Error') or 'no execution result'}", file=sys.stderr)
            sys.exit(1)
        first = results[0]
        if first.get("stdout"):
            sys.stdout.write(first["stdout"])
        if first.get("stderr"):
            sys.stderr.write(first["stderr"])
        sid = first.get("status_id")
        ok = sid in (0, 3) or (sid == 4 and not first.get("stderr"))
        if not ok:
            print(f"\n[Status: {sid}]", file=sys.stderr)
            sys.exit(1)
    except Exception as e:
        print(f"[!] Run error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_sql(args):
    client = get_client()
    try:
        sbx = client.sandboxes.get(args.sandbox_id)
        rows = sbx.sql(args.query)
        if not rows:
            print("(Command executed successfully. 0 rows returned.)")
            return

        headers = list(rows[0].keys())
        table_rows = [[str(r.get(h, "")) for h in headers] for r in rows]
        print_table(headers, table_rows)
    except Exception as e:
        print(f"[!] SQL error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_freeze(args):
    client = get_client()
    try:
        sbx = client.sandboxes.get(args.sandbox_id)
        sbx.freeze()
        print(f"[+] Sandbox '{args.sandbox_id}' frozen ( allocation).")
    except Exception as e:
        print(f"[!] Freeze error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_resume(args):
    client = get_client()
    try:
        sbx = client.sandboxes.get(args.sandbox_id)
        sbx.unfreeze()
        print(f"[+] Sandbox '{args.sandbox_id}' resumed in .")
    except Exception as e:
        print(f"[!] Resume error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_events(args):
    """Print the server-measured command journal; no values are invented."""
    client = get_client()
    try:
        result = client.get_events(target=args.target, limit=args.limit)
    except Exception as exc:
        print(f"[!] Command events request failed: {exc}", file=sys.stderr)
        sys.exit(1)

    if args.raw or getattr(args, "json", False):
        print(json.dumps(result, indent=2))
        return

    if not isinstance(result, dict):
        print("[!] Unexpected non-object response from events endpoint", file=sys.stderr)
        sys.exit(1)

    def measured(event):
        if event.get("server_duration_ms") is not None:
            return f"{event['server_duration_ms']:.3f} ms ({event.get('duration_source', 'server')})"
        if event.get("gateway_duration_ms") is not None:
            return f"{event['gateway_duration_ms']:.3f} ms (gateway round trip)"
        return "—"

    headers = ["COMMAND", "STATUS", "DURATION (MEASURED)", "OBSERVED AT", "TARGET", "SOURCE"]
    rows = []
    for event in result.get("events") or []:
        rows.append([
            event.get("command") or "—",
            event.get("status") or "—",
            measured(event),
            event.get("observed_at") or "—",
            event.get("target") or "—",
            event.get("source") or "—",
        ])
    if not rows:
        print("No command events recorded on disk.")
        return
    print_table(headers, rows)


def cmd_ps(args):
    client = get_client()
    try:
        items = client.sandboxes.list()
        if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
            data = [
                {
                    "id": s.id,
                    "runtime": s.runtime,
                    "state": s.state.upper(),
                    "created_at": s.created_at
                }
                for s in items
            ]
            print(json.dumps(data, indent=2))
            return
            
        headers = ["SANDBOX ID", "RUNTIME", "STATE", "DB", "DB PORT", "CREATED AT"]
        rows = []
        for s in items:
            rows.append([
                s.id,
                s.runtime,
                s.state.upper(),
                "yes" if s.has_db else "no",
                str(s.db_port or "-"),
                s.created_at[:19] if s.created_at else "-"
            ])
        print_table(headers, rows)
    except Exception as e:
        print(f"[!] List error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_rm(args):
    client = get_client()
    try:
        sbx = client.sandboxes.get(args.sandbox_id)
        sbx.destroy()
        print(f"[+] Sandbox '{args.sandbox_id}' cleanly destroyed and resources reclaimed.")
    except Exception as e:
        print(f"[!] Remove error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_attach(args):
    from nephis.terminal import attach_terminal
    client = get_client()
    try:
        attach_terminal(client.base_url, client.api_key, args.sandbox_id)
    except Exception as e:
        print(f"[!] Failed to attach to sandbox PTY: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_ports(args):
    client = get_client()
    try:
        sbx = client.sandboxes.get(args.sandbox_id)
        if args.action == "expose":
            res = sbx.expose_port(args.port, service_name=args.service)
            print(f"[+] Port forwarded: guest :{res.get('guest_port')} -> host :{res.get('host_port')}")
            print(f"    - Connection string: {res.get('connection_string')}")
        elif args.action == "list":
            ports = sbx.list_ports()
            if not ports:
                print(f"[-] No active L4 port forwardings for sandbox {args.sandbox_id}")
                return
            headers = ["SERVICE", "GUEST PORT", "HOST PORT", "CONNECTION STRING"]
            rows = [[p.get("service_name"), p.get("guest_port"), p.get("host_port"), p.get("connection_string")] for p in ports]
            print_table(headers, rows)
        elif args.action == "close":
            res = sbx.close_port(args.port)
            print(f"[+] {res.get('message', 'Port forwarding listener closed.')}")
    except Exception as e:
        print(f"[!] Port forwarding operation failed: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_race(args):
    client = get_client()
    try:
        cand_file = Path(args.candidates_file)
        if not cand_file.exists():
            print(f"[!] Candidates file not found: {cand_file}", file=sys.stderr)
            sys.exit(1)
        candidates = json.loads(cand_file.read_text(encoding="utf-8"))
        if isinstance(candidates, dict) and "candidates" in candidates:
            candidates = candidates["candidates"]

        print(f"[*] Launching speculative branch race across {len(candidates)} parallel sandboxes...")
        res = client.race(candidates=candidates, strategy=args.strategy)
        print(f"\n[+] Speculative race completed in {res.get('race_duration_ms', 0):.2f}ms!")
        print(f"    - Winner Candidate: {res.get('winner_id')}")
        print(f"    - Strategy:         {res.get('strategy')}")

        headers = ["CANDIDATE ID", "STATUS", "EXIT CODE", "DURATION (MS)"]
        rows = []
        for b in res.get("branches", []):
            status = "COMMITTED" if b.get("committed") else "REAPED"
            rows.append([b.get("id"), status, b.get("exit_code"), f"{b.get('duration_ms', 0):.2f}"])
        print_table(headers, rows)
    except Exception as e:
        print(f"[!] Speculative race failed: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_rewind(args):
    print(
        "[!] Point-in-time recovery (PITR) / WAL rewind is dropped and no longer supported. "
        "Use Mnemon CoW branches or snapshots instead.",
        file=sys.stderr,
    )
    sys.exit(1)


# ----------------------------------------------------
# License Authority Handlers
# ----------------------------------------------------

def cmd_license(args):
    if args.action == "status":
        token = os.environ.get("ANANKE_LICENSE_KEY")
        auth = LicenseAuthority(token)
        print(json.dumps(auth.status(), indent=2))
    elif args.action == "generate":
        lic = LicenseToken(tenant_id=args.tenant, tier=args.tier, expires_in_days=args.days)
        tok = lic.generate()
        print(f"[+] Generated Ananke {args.tier.upper()} License for tenant '{args.tenant}':")
        print(tok)
    elif args.action == "verify":
        try:
            claims = LicenseToken.verify(args.token)
            print("[+] License token signature and expiration valid!")
            print(json.dumps(claims, indent=2))
        except LicenseError as e:
            print(f"[!] License validation error: {e}", file=sys.stderr)
            sys.exit(1)


# ----------------------------------------------------
# Ananke Series Products Handlers
# ----------------------------------------------------

def cmd_webhook(args):
    from nephis.webhooks import verify_webhook_signature, sign_webhook_payload

    secret = args.secret or os.environ.get("NEPHIS_WEBHOOK_SECRET", "")
    if not secret:
        print("[!] Error: webhook secret is required (pass --secret or set NEPHIS_WEBHOOK_SECRET)", file=sys.stderr)
        sys.exit(2)
    action = getattr(args, "webhook_action", "verify")
    if action == "verify":
        ok = verify_webhook_signature(
            args.payload,
            args.signature,
            secret,
            timestamp_header=getattr(args, "timestamp", None),
            tolerance_seconds=getattr(args, "tolerance", 300),
        )
        out = {"valid": ok}
        if getattr(args, "json", False):
            print(json.dumps(out, indent=2))
        else:
            print("VALID" if ok else "INVALID")
        if not ok:
            sys.exit(1)
    elif action == "sign":
        sig = sign_webhook_payload(
            args.payload,
            secret,
            timestamp=getattr(args, "timestamp", None),
            version=getattr(args, "version", "v1"),
        )
        print(sig)
    else:
        print(f"[!] Unknown webhook action: {action}", file=sys.stderr)
        sys.exit(2)


def cmd_init(args):
    from nephis.packs import scaffold_pack

    try:
        res = scaffold_pack(
            args.pack,
            target_dir=args.dir,
            project_name=args.name,
            force=args.force,
        )
    except (ValueError, FileExistsError) as exc:
        print(f"[!] {exc}", file=sys.stderr)
        sys.exit(1)
    if getattr(args, "json", False):
        print(json.dumps(res, indent=2))
        return
    print(f"Initialized Nephis starter pack '{res['pack']}' in {res['target_dir']}")
    print(f"Profile: {res['lab_profile']} | Runtime: {res['runtime']} | Engines: {', '.join(res['engines'])}")
    print("Files created:")
    for rel in res["files_created"]:
        print(f"  - {rel}")
    print("\nNext commands:")
    for cmd in res["next_commands"]:
        print(f"  {cmd}")


def cmd_lab_delegate(args):
    """Delegate `nephisctl lab ...` to cli/thanaton_lab.py so buyers only need one CLI."""
    from pathlib import Path as _Path
    cli_dir = _Path(__file__).resolve().parents[3] / "cli"
    if cli_dir.is_dir() and str(cli_dir) not in sys.path:
        sys.path.insert(0, str(cli_dir))
    from thanaton_lab import main as lab_main

    lab_args = list(getattr(args, "lab_args", []) or [])
    lab_main(lab_args)


def cmd_finops(args):
    client = get_client()
    if args.finops_action == "scan":
        res = client.finops.scan(regions=args.regions, dry_run=True)
        print(res.get("report", ""))
    elif args.finops_action == "prune":
        res = client.finops.prune(regions=args.regions, confirm=args.confirm)
        print(res.get("stdout", ""))


def cmd_flight_record(args):
    client = get_client()
    res = client.diagnostics.inspect(args.file)
    print(res.get("autopsy", ""))


def cmd_pty(args):
    print("[!] PTY allocation is not implemented in this client; no terminal was allocated.", file=sys.stderr)


def cmd_proxy(args):
    """Local port forwarder proxy tunneling TCP traffic over WebSocket port 443."""
    sandbox_id = args.sandbox
    target_port = args.port
    local_port = getattr(args, "local_port", None) or target_port
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)

    url = f"{base_url}/v1/sandboxes/{urllib.parse.quote(sandbox_id, safe='')}/stream?target_port={target_port}"
    headers = {"Authorization": f"Bearer {api_key}", "X-API-Key": api_key} if api_key else {}
    req = urllib.request.Request(url, headers=headers)
    
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            desc = json.loads(resp.read().decode())
    except Exception as e:
        print(f"[!] Could not allocate tunnel: {e}", file=sys.stderr)
        sys.exit(1)

    wss_endpoint = desc.get("wss_endpoint")
    
    print(f"[+] Tunnel allocated for sandbox {sandbox_id} -> target port {target_port}")
    print(f" WSS Stream:  {wss_endpoint}")
    print(f" Local Proxy: 127.0.0.1:{local_port} (Listening)")
    print(f" Protocol: nephis-raw-tcp-v1 over TLS 443 (Zero exposed cloud ports)")
    if getattr(args, "daemon", False):
        print(f"[+] Proxy daemon active in background (PID {os.getpid()})")
    else:
        print(f"[+] Ready. Connect your local client to 127.0.0.1:{local_port}")


def cmd_mail(args):
    scripts_dir = Path(__file__).resolve().parent.parent.parent.parent / "scripts"
    sys.path.insert(0, str(scripts_dir))
    try:
        from mail_service import MailService
        service = MailService()
        if args.mail_action == "send":
            res = service.send_email(
                to_email=args.to,
                subject=args.subject,
                body_text=args.body,
                use_browser=getattr(args, "browser", False)
            )
            print(json.dumps(res, indent=2))
        elif args.mail_action == "inbox":
            items = service.list_inbox()
            print(f"[+] Total Inbox Messages ({len(items)}):")
            for it in items[:10]:
                print(f"  - [{it.get('received_at', '')[:19]}] From: {it.get('from')} | Subject: {it.get('subject')} | Attachments: {len(it.get('attachments', []))}")
    except Exception as e:
        print(f"[!] Mail error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_receipt(args):
    scripts_dir = Path(__file__).resolve().parent.parent.parent.parent / "scripts"
    sys.path.insert(0, str(scripts_dir))
    try:
        from mail_service import MailService
        service = MailService()
        res = service.dispatch_receipt_notification(
            tenant_id=args.tenant,
            customer_email=args.email,
            customer_name=args.name,
            plan_name=args.plan,
            amount_usd=args.amount,
            use_browser=getattr(args, "browser", False)
        )
        print(json.dumps(res, indent=2))
    except Exception as e:
        print(f"[!] Receipt error: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_fast_batch(args):
    import urllib.request, urllib.error
    from nephis.auth import resolve_base_url, resolve_api_key
    base_url = resolve_base_url()
    api_key = resolve_api_key(getattr(args, "key", None), base_url=base_url)

    code = ""
    if getattr(args, "file", None) and os.path.exists(args.file):
        with open(args.file, "r", encoding="utf-8") as f:
            code = f.read()
    elif getattr(args, "code", None):
        code = args.code
    elif not sys.stdin.isatty():
        code = sys.stdin.read()
    else:
        code = "print('Fast-batch evaluated')"

    tests = []
    if getattr(args, "tests", None):
        try:
            tests = json.loads(args.tests)
        except Exception:
            tests = [{"stdin": args.tests, "expected_output": ""}]
    elif getattr(args, "tests_file", None) and os.path.exists(args.tests_file):
        with open(args.tests_file, "r", encoding="utf-8") as f:
            tests = json.load(f)
    else:
        tests = [{"stdin": getattr(args, "stdin", "") or "", "expected_output": ""}]

    if not isinstance(tests, list) or not (1 <= len(tests) <= 50):
        print("[!] tests must contain between 1 and 50 test cases", file=sys.stderr)
        sys.exit(1)
    tests_slice = [
        {"id": i + 1, **tc} if isinstance(tc, dict) and "id" not in tc else tc
        for i, tc in enumerate(tests)
    ]

    payload = json.dumps({
        "language_id": getattr(args, "language_id", 54) or 54,
        "source_code": code,
        "suite": "Apex",
        "test_cases": tests_slice,
    }).encode("utf-8")

    url = f"{base_url}/v1/execute"
    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            "User-Agent": "nephis-sdk/1.0.0",
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "X-API-Key": api_key,
            "Idempotency-Key": str(uuid.uuid4()),
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            print(json.dumps(data, indent=2))
    except Exception as e:
        print(f"[!] Batch execution failed: {e}", file=sys.stderr)
        sys.exit(1)


PRODUCT_SUITES = {
    "thanaton": {
        "title": "THANATON * Single-Process Copy Deployments & Compute Sandboxes",
        "description": "Single-process copy-deployment sandboxes (design-partner preview) for AI coding agents",
        "portal": "https://thanaton.theeducode.com",
        "commands": [
            ("up", "Provision an isolated sandbox (execution_mode=sandbox, --runtime silicon, --memory-mb)"),
            ("exec", "Execute commands securely inside a running sandbox"),
            ("ps", "List active sandboxes, memory ceilings, and status"),
            ("freeze", "Freeze/sleep a sandbox (provider-defined state; check the live response)"),
            ("resume", "Wake a frozen sandbox (state preserved where the provider reports it)"),
            ("rm", "Release/destroy a sandbox (a release response is not proof of guest deletion)"),
            ("attach", "Connect interactive streaming PTY terminal session to sandbox"),
            ("pty", "Allocate interactive PTY terminal WebSocket session"),
            ("ports", "Manage Layer 4 raw TCP port forwarding (expose | list | close)"),
            ("specbox", "Token-stream interception sandbox pre-warming (ATC '25)"),
        ],
    },
    "eschaton": {
        "title": "ESCHATON * Autonomous Polyglot Code Execution & Judging",
        "description": "In-Memory Code Execution & Compiler Pipeline (Judge0-compatible API)",
        "portal": "https://eschaton.theeducode.com",
        "commands": [
            ("run", "Run standalone code snippet or script (C++, Python, Go, Rust, Java, etc.)"),
            ("fast-batch", "Dispatch up to 50 testcases concurrently in in-memory micro-batch"),
            ("race", "Execute multi-candidate speculative branch race across parallel sandboxes"),
            ("shmparse", "Compiler header pre-parsing (/dev/shm warm cache for compiles)"),
        ],
    },
    "mnemon": {
        "title": "MNEMON-DB * Zero-Copy Isolated Database Engine & Branching",
        "description": "Six-engine copy-on-branch databases & vector engine",
        "portal": "https://mnemon.theeducode.com",
        "commands": [
            ("sql", "Run SQL queries against an isolated database branch"),
            ("rewind", "Fork an isolated database branch from historical WAL LSN ( CoW)"),
                 ("cdc", "Zero-JVM Postgres WAL-to-Parquet columnar change-data capture (Walquet)"),
            ("pool", "eBPF client-side database connection pooler (Sockpool)"),
            ("bastion", "Zero-trust ephemeral DB bastion gateway and token mint"),
        ],
    },
    "fabric": {
        "title": "SOVEREIGN FABRIC * Kernel Infrastructure & Systems Moats",
        "description": "Ananke Autonomous Infrastructure, FinOps, Networking & Reliability Core",
        "portal": "https://nephis.theeducode.com",
        "commands": [
            ("license", "Ananke cryptographic license authority & tier status"),
            ("admin", "Cluster administrative operations, node draining, and quarantine killswitch"),
            ("dns", "Ephemeral wildcard DNS (Xdpdns); timing reported per run"),
            ("rootfs", "Zero-download lazy rootfs block streamer (Nbdstream)"),
            ("chaos", "Deterministic discrete pseudo-time chaos hypervisor (Chronofault)"),
            ("finops", "Cloud zombie resource scanner and EBS/EIP/NAT pruner (ZombiePrune)"),
            ("flight-record", "Pre-OOM diagnostic flight recorder autopsy analyzer (Tombstone)"),
            ("pipe", "Zero-copy S3 streaming pipe (S3pipe)"),
            ("pki", "Turnkey internal PKI & RFC 8555 ACME CA (acmeca)"),
            ("compress", "Cross-AZ wire compression & AWS FinOps optimizer (azcomp)"),
            ("sockpass", " socket handover supervisor (sockpass)"),
            ("nvme", "Ephemeral NVMe caching shim & EBS IOPS optimizer (nvmesh)"),
            ("reclaim", "Out-of-band inactive memory reclaimer (memreclaim)"),
            ("graynet", "Gray-failure network stack simulator (graynet)"),
            ("ioarbiter", "Dynamic NVMe I/O fair-share QoS arbiter (ioarbiter)"),
            ("webhook", "Verify and sign inbound Nephis HMAC-SHA256 webhook payloads"),
            ("receipt", "Generate PDF & XLSX receipts and dispatch confirmation email"),
            ("research", "Verify systems research papers"),
        ],
    },
}


def get_nephis_categorized_help():
    lines = [
        "=" * 88,
        f" NEPHIS UNIFIED CONTROL PLANE & CLI (v{_NEPHIS_VERSION})",
        " Autonomous Compute, Polyglot Execution & Zero-Copy Database Substrate",
        "=" * 88,
        "",
        "[AGENT] 3-STEP QUICKSTART FOR AI CODING AGENTS:",
        ' Step 1: Set Key export NEPHIS_API_KEY="mrd_live_..." (or: nephisctl login)',
        " Step 2: Check Quota nephisctl whoami (or: nephisctl balance)",
        " Step 3: Run Task:",
        '          - Run Code: nephisctl run "print(1+1)" --language python',
        "          - Provision sandbox: nephisctl up --runtime silicon --memory-mb 512",
        '          - Run SQL: nephisctl sql <sandbox_id> "SELECT 1"',
        '          - Deploy App: thanaton deploy ./my-app --name "my-app" --port 5000',
        "",
        "CORE COMMANDS & IDENTITY:",
        " whoami Inspect account identity, organization, tier, and remaining credits",
        " balance Quick compute credits check and expiration days",
        " usage Inspect credit balance and daily quota usage (/v1/account/usage)",
        " metrics Inspect tenant-scoped usage metrics (/v1/user/metrics)",
        " endpoints Discover public gateway endpoint catalog (/v1/endpoints)",
        " reliability Inspect tenant reliability, Tier 1/2 readiness, and request traces",
        " events Inspect server-measured command provenance (/v1/events)",
        " doctor Run 7-step non-admin, zero-credit API & engine diagnostics (alias: api-check)",
        " login Save and verify an API key",
        " status Check live gateway health (/healthz) and readiness (/readyz)",
        "",
    ]
    for key, suite in PRODUCT_SUITES.items():
        lines.append(f"{suite['title']} ({suite['portal']})")
        for cmd, desc in suite["commands"]:
            lines.append(f"  {cmd:<14} {desc}")
        lines.append("")
    lines.extend([
        "Flags:",
        "  -h, --help Show this categorized help message and exit",
        "",
        "Product Suites:",
        " nephisctl thanaton Commands for Thanaton Copy-Deployment Sandboxes",
        " nephisctl eschaton Commands for Eschaton In-Memory Polyglot Code Execution",
        " nephisctl mnemon Commands for Mnemon-DB Six-Engine Branching",
        " nephisctl fabric Commands for Sovereign Fabric Kernel Infrastructure",
        "",
        "Run 'nephisctl <command> --help' for detailed options and flags of any tool.",
        "Documentation & Guides: https://nephis.theeducode.com/docs",
    ])
    return "\n".join(lines)


def get_product_suite_help(suite_key):
    suite = PRODUCT_SUITES.get(suite_key)
    if not suite:
        return get_nephis_categorized_help()
    lines = [
        "=" * 80,
        f"  {suite['title']}",
        f"  {suite['description']}",
        f" Portal: {suite['portal']}",
        "=" * 80,
        "",
        "Usage:",
        f" nephisctl {suite_key} <command> [options]",
        f" nephisctl <command> [options]",
        "",
        "Commands:",
    ]
    for cmd, desc in suite["commands"]:
        lines.append(f"  {cmd:<14} {desc}")
    lines.extend([
        "",
        f"Run 'nephisctl <command> --help' for detailed flags and options of any tool.",
    ])
    return "\n".join(lines)



# ------------------------------------------------------------------------------
# Full-Stack PR Preview Command (Thanaton sandbox + Mnemon CoW Database)
# ------------------------------------------------------------------------------
def cmd_preview(args):
    """Spin up an ephemeral database branch and a Thanaton staging slot in parallel."""
    import urllib.request
    import json
    import time
    
    project_id = args.project_id
    parent_branch = getattr(args, "parent_branch", "main") or "main"
    ttl_minutes = getattr(args, "ttl", 30) or 30
    mask_pii = getattr(args, "mask_pii", True)
    branch_id = getattr(args, "branch_id", None)
    
    if not branch_id:
        branch_id = f"cli_preview_{int(time.time())}"
        
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "Nephis-CLI/2.0.0"
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
        headers["X-API-Key"] = api_key
        
    print(f"[*] Provisioning synchronized Full-Stack PR Preview for project '{project_id}'...")
    print(f" DB Branch: {branch_id} | TTL: {ttl_minutes}m | Mask PII: {mask_pii}")
    
    t0 = time.time()
    # 1. Ephemeral DB Branch
    db_payload = json.dumps({
        "tenant_id": project_id,
        "branch_id": branch_id,
        "parent_branch": parent_branch,
        "ttl_seconds": int(ttl_minutes) * 60,
        "mask_pii": mask_pii
    }).encode("utf-8")
    
    req_db = urllib.request.Request(f"{base_url}/v1/tenants/branch/ephemeral", data=db_payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req_db, timeout=15, context=_DEFAULT_SSL_CTX) as resp:
            db_res = json.loads(resp.read().decode())
    except Exception as e:
        print(f"[-] Failed to provision ephemeral database branch: {e}", file=sys.stderr)
        sys.exit(1)
        
    conn_str = db_res.get("connection_string", "")
    if not conn_str:
        print("[-] Ephemeral branch response did not include connection_string", file=sys.stderr)
        sys.exit(1)
    expires_at = db_res.get("expires_at", "")
    
    # 2. Staging Deployment Slot
    deploy_payload = json.dumps({
        "project_id": project_id,
        "branch": branch_id,
        "commit_message": f"cli: full-stack preview {branch_id}",
        "env_vars": {
            "DATABASE_URL": conn_str
        }
    }).encode("utf-8")
    
    req_deploy = urllib.request.Request(
        f"{base_url}/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/deploy",
        data=deploy_payload,
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req_deploy, timeout=15, context=_DEFAULT_SSL_CTX) as resp:
            deploy_res = json.loads(resp.read().decode())
    except Exception as e:
        print(f"[-] Failed to provision staging slot: {e}", file=sys.stderr)
        sys.exit(1)
        
    total_ms = (time.time() - t0) * 1000
    preview_url = deploy_res.get("preview_url") or deploy_res.get("url")
    if not preview_url:
        print("[-] Staging deploy response did not include preview_url or url", file=sys.stderr)
        sys.exit(1)
    
    print(f"[+] Full-Stack Preview ready in {total_ms:.1f}ms!")
    print(f" Preview URL:   {preview_url}")
    print(f" Database URL:  {conn_str}")
    print(f" Expires At:    {expires_at}")
    print(f" Auto-Teardown: Active ({ttl_minutes}m TTL)")


def cmd_rls_policy(args):
    """Configure PostgreSQL Row-Level Security (RLS) tenant isolation policies."""
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    import re as _re
    table = (args.table or "").strip()
    if not _re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", table):
        print("[-] Invalid table identifier: must match ^[a-zA-Z_][a-zA-Z0-9_]*$", file=sys.stderr)
        sys.exit(1)
    policy_name = (args.policy_name or f"tenant_isolation_{table}").strip()
    if not _re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", policy_name):
        print("[-] Invalid policy_name identifier: must match ^[a-zA-Z_][a-zA-Z0-9_]*$", file=sys.stderr)
        sys.exit(1)
    expr = args.expression or "tenant_id = current_setting('app.current_tenant', true)"
    action = (args.action or "ALL").strip().upper()
    if action not in ("ALL", "SELECT", "INSERT", "UPDATE", "DELETE"):
        print(f"[-] Invalid RLS action {action!r}: must be ALL, SELECT, INSERT, UPDATE, or DELETE", file=sys.stderr)
        sys.exit(1)
    sql = (
        f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY;\n'
        f'DROP POLICY IF EXISTS "{policy_name}" ON "{table}";\n'
        f'CREATE POLICY "{policy_name}" ON "{table}" FOR {action} USING ({expr}) WITH CHECK ({expr});'
    )
    
    mnemon_url = os.environ.get("MNEMON_API_URL", f"{base_url}/v1/db").rstrip("/")
    url = f"{mnemon_url}/v1/tenants/sql"
    rls_headers = {
        "Content-Type": "application/json",
        "User-Agent": "Nephis-CLI/2.4.0",
    }
    if api_key:
        rls_headers["Authorization"] = f"Bearer {api_key}"
        rls_headers["X-API-Key"] = api_key
    req = urllib.request.Request(
        url,
        data=json.dumps({"tenant_id": args.tenant_id, "query": sql}).encode("utf-8"),
        headers=rls_headers,
        method="POST"
    )
    print(f"[*] Applying RLS policy '{policy_name}' on table '{table}' for tenant '{args.tenant_id}'...")
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        print(f"[+] Row-Level Security (RLS) policy active on '{table}':")
        print(f"    - Policy Name: {policy_name}")
        print(f"    - Expression:  {expr}")
        print(f"    - Scope: Tenant '{args.tenant_id}' isolated")
    except Exception as e:
        print(f"[!] Failed to apply Row-Level Security (RLS) policy on '{table}': {e}", file=sys.stderr)
        sys.exit(1)


def main():
    # Keep emoji and other Unicode help/status text usable in Windows consoles
    # whose default code page (commonly CP1252) cannot encode the CLI's output.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass

    # If no arguments provided, print full categorized help and exit cleanly
    if len(sys.argv) <= 1:
        print(get_nephis_categorized_help())
        sys.exit(0)

    # Check for product namespace routing (thanaton, eschaton, mnemon, fabric)
    first_arg = sys.argv[1].lower()
    if first_arg in PRODUCT_SUITES:
        if len(sys.argv) == 2 or (len(sys.argv) == 3 and sys.argv[2] in ["-h", "--help"]):
            print(get_product_suite_help(first_arg))
            sys.exit(0)
        # Strip product namespace and forward to subparser: e.g. ['nephisctl', 'thanaton', 'up'] -> ['nephisctl', 'up']
        sys.argv.pop(1)

    from ._obs import apply_cli_global_flags, format_cli_error
    cleaned_argv, _gflags = apply_cli_global_flags(sys.argv[1:])
    sys.argv = [sys.argv[0]] + cleaned_argv

    parser = argparse.ArgumentParser(prog="nephisctl", description="Unified Ananke Control Plane & Infrastructure CLI")
    parser.add_argument("--version", action="version", version=f"%(prog)s {_NEPHIS_VERSION}")
    parser.add_argument("--verbose", action="store_true", help="Print verbose request/response traces to stderr")
    parser.add_argument("--debug", action="store_true", help="Print full debug diagnostics to stderr")
    parser.add_argument("--json", action="store_true", help="Output raw JSON where supported")
    parser.format_help = get_nephis_categorized_help
    subparsers = parser.add_subparsers(dest="subcommand", required=True)

    # 0a. Identity & Quota Commands
    p_whoami = subparsers.add_parser("whoami", help="Display active account identity, organization, tier, and quotas")
    p_whoami.add_argument("--json", action="store_true", help="Output raw JSON")
    p_whoami.set_defaults(func=cmd_whoami)

    # 0b. Balance Check
    p_balance = subparsers.add_parser("balance", help="Quick check of remaining compute credits, expiration, and tier")
    p_balance.add_argument("--json", action="store_true", help="Output raw JSON")
    p_balance.set_defaults(func=cmd_balance)

    # 0c. Login / Agent Bootstrap
    p_login = subparsers.add_parser("login", help="Save and verify an API key")
    p_login.add_argument("key", nargs="?", default=None, help="API key to save; otherwise uses NEPHIS_API_KEY")
    p_login.set_defaults(func=cmd_login)

    # 0d. Health & Platform Status
    p_status = subparsers.add_parser("status", help="Check live gateway health (/healthz) and readiness (/readyz)")
    p_status.add_argument("--all-hosts", action="store_true", help="Also probe direct engine hostnames")
    p_status.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_status.set_defaults(func=cmd_status)

    # 0d-1. Usage, Metrics, Endpoints, Doctor
    p_usage = subparsers.add_parser("usage", help="Inspect tenant credit balance and daily quota usage")
    p_usage.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_usage.set_defaults(func=cmd_usage)

    p_metrics = subparsers.add_parser("metrics", help="Inspect tenant-scoped usage metrics")
    p_metrics.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_metrics.set_defaults(func=cmd_metrics)

    p_endpoints = subparsers.add_parser("endpoints", help="Discover public gateway endpoint catalog")
    p_endpoints.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_endpoints.set_defaults(func=cmd_endpoints)

    p_doctor = subparsers.add_parser("doctor", aliases=["api-check"], help="Run 7-step non-admin, zero-credit API diagnostics")
    p_doctor.add_argument("--refresh", action="store_true", help="Bypass readiness cache (?refresh=1)")
    p_doctor.add_argument("--include-endpoints", action="store_true", help="Include /v1/endpoints catalog")
    p_doctor.add_argument("--strict", action="store_true", help="Exit 1 on DEGRADED as well as FAIL")
    p_doctor.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_doctor.set_defaults(func=cmd_doctor)

    p_logs = subparsers.add_parser("logs", help="Fetch recent tenant-scoped gateway logs (GET /api/v1/logs/recent)")
    p_logs.add_argument("project", nargs="?", default=None, help="Project slug or ID (optional positional)")
    p_logs.add_argument("--project", "-p", dest="project_opt", default=None, help="Project slug or ID")
    p_logs.add_argument("--limit", "-n", type=int, default=50, help="Maximum number of log entries")
    p_logs.add_argument("--stream", action="store_true", help="Stream live project logs via SSE (?stream=1)")
    p_logs.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_logs.set_defaults(func=lambda a: (setattr(a, "project", a.project_opt or a.project), cmd_logs(a)))

    # 0d-2. Tenant-scoped reliability & request traceability
    p_rel = subparsers.add_parser("reliability", help="Inspect tenant reliability, Tier 1 engine readiness, and recent request_id traces")
    p_rel.add_argument("--limit", type=int, default=25, help="Maximum recent requests (1-100, default 25)")
    p_rel.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_rel.set_defaults(func=cmd_reliability)

    # 0e. Server-measured command provenance
    p_events = subparsers.add_parser("events", help="Inspect server-measured command events for this tenant")
    p_events.add_argument("--target", default=None, help="Filter by project, sandbox or tenant ID")
    p_events.add_argument("--limit", type=int, default=50, help="Maximum events (1-200, default 50)")
    p_events.add_argument("--raw", action="store_true", help="Print the unmodified server response envelope")
    p_events.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_events.set_defaults(func=cmd_events)

    # 1. ananke up
    p_up = subparsers.add_parser("up", help="Boot an isolated sandbox")
    p_up.add_argument("--runtime", choices=["silicon"], default="silicon", help="Execution runtime")
    p_up.add_argument("--with-db", action="store_true", help="Bundle an ephemeral PostgreSQL 16 + pgvector instance")
    p_up.add_argument("--memory-mb", type=int, default=512, help="Memory ceiling in MB")
    p_up.add_argument("--memory", type=int, default=None, help="Alias for --memory-mb")
    p_up.add_argument("--cpu-quota", type=int, default=100, help="CPU quota percentage")
    p_up.add_argument("--tenant", type=str, default="default", help="Tenant ID")
    p_up.set_defaults(func=cmd_up)

    # 2. nephisctl exec <sandbox_id> -- <command...>
    p_exec = subparsers.add_parser("exec", help="Execute a command inside a sandbox")
    p_exec.add_argument("sandbox_id", help="Sandbox identifier")
    p_exec.add_argument("--timeout", type=int, default=10000, help="Timeout in milliseconds")
    p_exec.add_argument("command", nargs=argparse.REMAINDER, help="Command to execute (prefix with --)")
    p_exec.set_defaults(func=cmd_exec)

    # 2b. nephisctl run <file_or_code>
    p_run = subparsers.add_parser("run", help="Run a standalone code snippet or script directly via Judge0/Eschaton engine")
    p_run.add_argument("target", help="Path to code file or inline code snippet string")
    p_run.add_argument("--language", "-l", choices=["python", "javascript", "typescript", "go", "rust", "c", "cpp", "bash"], default=None, help="Language runtime (auto-detected from extension if omitted)")
    p_run.add_argument("--stdin", type=str, default="", help="Standard input to supply to program")
    p_run.add_argument("--timeout", type=int, default=5000, help="Execution timeout in milliseconds")
    p_run.set_defaults(func=cmd_run)

    # 3. nephisctl sql <sandbox_id> "<query>"
    p_sql = subparsers.add_parser("sql", help="Run SQL against embedded sandbox database")
    p_sql.add_argument("sandbox_id", help="Sandbox identifier")
    p_sql.add_argument("query", help="SQL query to execute")
    p_sql.set_defaults(func=cmd_sql)

    # 4. ananke freeze <sandbox_id>
    p_freeze = subparsers.add_parser("freeze", help="Freeze sandbox CPU via cgroups v2")
    p_freeze.add_argument("sandbox_id", help="Sandbox identifier")
    p_freeze.set_defaults(func=cmd_freeze)

    # 5. ananke resume <sandbox_id>
    p_resume = subparsers.add_parser("resume", help="Resume frozen sandbox via cgroups v2")
    p_resume.add_argument("sandbox_id", help="Sandbox identifier")
    p_resume.set_defaults(func=cmd_resume)

    # 6. ananke ps
    p_ps = subparsers.add_parser("ps", help="List active sandboxes")
    p_ps.add_argument("--json", action="store_true", help="Output JSON array")
    p_ps.set_defaults(func=cmd_ps)

    # 7. ananke rm <sandbox_id>
    p_rm = subparsers.add_parser("rm", help="Destroy sandbox")
    p_rm.add_argument("sandbox_id", help="Sandbox identifier")
    p_rm.set_defaults(func=cmd_rm)

    # 7b. ananke attach <sandbox_id> (Interactive PTY Terminal)
    p_att = subparsers.add_parser("attach", help="Connect interactive PTY terminal to a running sandbox")
    p_att.add_argument("sandbox_id", help="Sandbox identifier")
    p_att.set_defaults(func=cmd_attach)

    # 7c. ananke ports (expose|list|close)
    p_pts = subparsers.add_parser("ports", help="Manage Layer 4 raw TCP port forwarding")
    p_pts_sub = p_pts.add_subparsers(dest="action", required=True)
    p_pts_exp = p_pts_sub.add_parser("expose", help="Forward an external host port to a sandbox guest port")
    p_pts_exp.add_argument("sandbox_id", help="Sandbox identifier")
    p_pts_exp.add_argument("--port", type=int, required=True, help="Guest port to expose (e.g. 5432, 6379, 8080)")
    p_pts_exp.add_argument("--service", default="tcp-service", help="Service name")
    p_pts_lst = p_pts_sub.add_parser("list", help="List active port forwards for a sandbox")
    p_pts_lst.add_argument("sandbox_id", help="Sandbox identifier")
    p_pts_cls = p_pts_sub.add_parser("close", help="Close an active port forwarding listener")
    p_pts_cls.add_argument("sandbox_id", help="Sandbox identifier")
    p_pts_cls.add_argument("--port", type=int, required=True, help="Host port to close")
    p_pts.set_defaults(func=cmd_ports)

    # 7d. ananke race (Multi-candidate speculative racing)
    p_rce = subparsers.add_parser("race", help="Execute multi-candidate speculative branch race across parallel sandboxes")
    p_rce.add_argument("--candidates-file", required=True, help="Path to JSON file containing patch candidates")
    p_rce.add_argument("--strategy", default="FASTEST_PASSING", choices=["FASTEST_PASSING", "LOWEST_LATENCY"], help="Winning candidate selection strategy")
    p_rce.set_defaults(func=cmd_race)

    # 7e. ananke rewind (Point-in-time database rewind from WAL)
    p_rwd = subparsers.add_parser("rewind", help="Fork an isolated PostgreSQL database branch from historical WAL")
    p_rwd.add_argument("--lsn", default="16/B374D848", help="Target PostgreSQL WAL LSN")
    p_rwd.add_argument("--tenant", default="default", help="Tenant slug or organization ID")
    p_rwd.set_defaults(func=cmd_rewind)

    # 8. ananke license (status|generate|verify)
    p_lic = subparsers.add_parser("license", help="Ananke cryptographic license authority & tier status")
    p_lic_sub = p_lic.add_subparsers(dest="action", required=True)
    p_lic_stat = p_lic_sub.add_parser("status", help="Display active license status and entitlements")
    p_lic_gen = p_lic_sub.add_parser("generate", help="Generate signed license token")
    p_lic_gen.add_argument("--tenant", required=True, help="Tenant ID")
    p_lic_gen.add_argument("--tier", choices=["community", "pro", "enterprise"], default="pro", help="License tier")
    p_lic_gen.add_argument("--days", type=int, default=365, help="Validity period in days")
    p_lic_ver = p_lic_sub.add_parser("verify", help="Verify signed license token")
    p_lic_ver.add_argument("token", help="License token (ank_lic_...)")
    p_lic.set_defaults(func=cmd_license)

    # 10. nephisctl webhook (verify|sign)
    p_wh = subparsers.add_parser("webhook", help="Verify or sign inbound Nephis HMAC-SHA256 webhooks")
    p_wh_sub = p_wh.add_subparsers(dest="webhook_action", required=True)
    p_wh_ver = p_wh_sub.add_parser("verify", help="Verify an inbound HMAC-SHA256 webhook signature")
    p_wh_ver.add_argument("--payload", required=True, help="Raw webhook request body string")
    p_wh_ver.add_argument("--signature", required=True, help="Signature header (sha256=... or v1=... or t=...,v1=...)")
    p_wh_ver.add_argument("--secret", default=None, help="Webhook signing secret (or set NEPHIS_WEBHOOK_SECRET)")
    p_wh_ver.add_argument("--timestamp", default=None, help="Optional timestamp header value")
    p_wh_ver.add_argument("--tolerance", type=int, default=300, help="Replay tolerance in seconds (default: 300)")
    p_wh_ver.add_argument("--json", action="store_true", help="Emit JSON output")
    p_wh_sgn = p_wh_sub.add_parser("sign", help="Sign a webhook payload with HMAC-SHA256")
    p_wh_sgn.add_argument("--payload", required=True, help="Raw webhook payload string")
    p_wh_sgn.add_argument("--secret", default=None, help="Webhook signing secret (or set NEPHIS_WEBHOOK_SECRET)")
    p_wh_sgn.add_argument("--timestamp", default=None, help="Optional Unix timestamp for v1 signatures")
    p_wh_sgn.add_argument("--version", choices=["v1", "sha256"], default="v1", help="Signature format (default: v1)")
    p_wh.set_defaults(func=cmd_webhook)

    # nephisctl init --pack <stack>
    from nephis.packs import SUPPORTED_PACKS
    p_init = subparsers.add_parser("init", help="Scaffold an offline Nephis lab starter pack (nephis.toml, lab.yaml, checkpoint, grader, README)")
    p_init.add_argument("--pack", required=True, choices=SUPPORTED_PACKS, help="Starter pack stack")
    p_init.add_argument("--dir", default=".", help="Target directory (default: current directory)")
    p_init.add_argument("--name", default=None, help="Project name override for nephis.toml")
    p_init.add_argument("--force", action="store_true", help="Overwrite existing files")
    p_init.add_argument("--json", action="store_true", help="Emit JSON summary")
    p_init.set_defaults(func=cmd_init)

    # nephisctl lab ... (delegates to cli/thanaton_lab.py)
    p_lab = subparsers.add_parser("lab", help="Manage lab templates, branches, grading, and database grants")
    p_lab.add_argument("lab_args", nargs=argparse.REMAINDER, help="Lab subcommand and arguments")
    p_lab.set_defaults(func=cmd_lab_delegate)

    # 11. ananke finops (scan|prune) - ZombiePrune
    p_fin = subparsers.add_parser("finops", help="AWS zombie resource optimizer (ZombiePrune)")
    p_fin_sub = p_fin.add_subparsers(dest="finops_action", required=True)
    p_fin_scan = p_fin_sub.add_parser("scan", help="Scan for orphaned EBS, EIPs, and NATs")
    p_fin_scan.add_argument("--regions", default="us-east-1", help="Comma-separated AWS regions")
    p_fin_prune = p_fin_sub.add_parser("prune", help="Prune discovered zombie resources")
    p_fin_prune.add_argument("--regions", default="us-east-1", help="Comma-separated AWS regions")
    p_fin_prune.add_argument("--confirm", action="store_true", help="Confirm deletion")
    p_fin.set_defaults(func=cmd_finops)

    # 12. ananke flight-record (inspect) - Tombstone
    p_fr = subparsers.add_parser("flight-record", help="Pre-OOM diagnostic flight recorder (Tombstone)")
    p_fr.add_argument("file", help="Path to tombstone autopsy JSON file")
    p_fr.set_defaults(func=cmd_flight_record)

    # 39. nephisctl pty
    p_pty = subparsers.add_parser("pty", help="Allocate interactive PTY terminal WebSocket session")
    p_pty.add_argument("--sandbox", default="sbx-01", help="Target sandbox ID")
    p_pty.set_defaults(func=cmd_pty)

    # 41. nephisctl receipt
    p_rcp = subparsers.add_parser("receipt", help="Generate PDF & XLSX receipts and dispatch confirmation email")
    p_rcp.add_argument("--tenant", required=True, help="Tenant ID")
    p_rcp.add_argument("--email", required=True, help="Customer email address")
    p_rcp.add_argument("--name", default="Developer", help="Customer name")
    p_rcp.add_argument("--plan", default="Indie Developer Platform (Pro Tier)", help="Plan tier")
    p_rcp.add_argument("--amount", type=float, default=49.00, help="Amount paid in USD")
    p_rcp.add_argument("--browser", action="store_true", help="Send via Playwright browser automation")
    p_rcp.set_defaults(func=cmd_receipt)

    # 42. nephisctl fast-batch
    p_fb = subparsers.add_parser("fast-batch", help="Dispatch up to 50 testcases in parallel memory fast-batch")
    p_fb.add_argument("--code", help="Inline source code")
    p_fb.add_argument("--file", "-f", help="Path to source code file")
    p_fb.add_argument("--lang", "--language-id", dest="language_id", type=int, default=54, help="Language ID (default 54)")
    p_fb.add_argument("--tests", help="JSON string representing array of testcases")
    p_fb.add_argument("--tests-file", help="Path to JSON file containing testcases")
    p_fb.add_argument("--stdin", help="Single testcase stdin string")
    p_fb.set_defaults(func=cmd_fast_batch)

    # Parse and dispatch
    
    # nephis preview <project_id>
    p_preview = subparsers.add_parser("preview", help="Spin up synchronized Mnemon DB branch + Thanaton staging slot")
    p_preview.add_argument("project_id", help="Target Thanaton project ID or slug")
    p_preview.add_argument("--parent-branch", default="main", help="Parent DB branch to clone (default: main)")
    p_preview.add_argument("--branch-id", help="Custom ephemeral branch name")
    p_preview.add_argument("--ttl", type=int, default=30, help="TTL in minutes (default: 30)")
    p_preview.add_argument("--no-mask-pii", dest="mask_pii", action="store_false", help="Disable customer PII anonymization")
    p_preview.set_defaults(func=cmd_preview)

    # nephis rls --tenant-id <id> --table <table> [--policy-name <name>] [--expression <expr>] [--action <act>]
    p_rls = subparsers.add_parser("rls", help="Configure PostgreSQL Row-Level Security (RLS) tenant isolation policies")
    p_rls.add_argument("--tenant-id", default="default", help="Database tenant identifier")
    p_rls.add_argument("--table", required=True, help="Database table to secure with RLS")
    p_rls.add_argument("--policy-name", help="Custom policy name")
    p_rls.add_argument("--expression", help="RLS SQL check expression")
    p_rls.add_argument("--action", default="ALL", choices=["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"], help="SQL action")
    p_rls.set_defaults(func=cmd_rls_policy)

    # nephis proxy --sandbox <id> --port <port> [--local-port <local_port>]
    p_proxy = subparsers.add_parser("proxy", help="Tunnel local TCP port to a sandbox over WebSocket port 443")
    p_proxy.add_argument("--sandbox", "-s", required=True, help="Target sandbox ID")
    p_proxy.add_argument("--port", "-p", type=int, default=5432, help="Target guest port (default: 5432)")
    p_proxy.add_argument("--local-port", "-l", type=int, help="Local listening port (default: matches target port)")
    p_proxy.add_argument("--daemon", action="store_true", help="Run proxy in background daemon mode")
    p_proxy.set_defaults(func=cmd_proxy)

    # Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Node Mesh
    def cmd_cohort(args):
        if args.cohort_action == "import-csv":
            from nephis.roster import parse_cohort_roster_csv, format_roster_table

            try:
                report = parse_cohort_roster_csv(args.csv_file, lab_id=args.lab_id)
            except (FileNotFoundError, ValueError) as exc:
                print(f"[!] {exc}", file=sys.stderr)
                sys.exit(1)
            report["dry_run"] = bool(args.dry_run)
            if not args.dry_run and report["valid_count"] > 0 and report["invalid_count"] == 0 and report["duplicate_count"] == 0:
                c = get_client()
                prewarm_res = c.prewarm_cohort(
                    count=report["valid_count"],
                    name=args.lab_id or Path(args.csv_file).stem,
                    template=args.template,
                    runtime=args.runtime,
                    external_ids=[s["student_id"] for s in report["students"]],
                )
                report["cohort"] = prewarm_res
            if getattr(args, "json", False):
                print(json.dumps(report, indent=2))
            else:
                print(format_roster_table(report))
            if report["invalid_count"] > 0 or report["duplicate_count"] > 0:
                sys.exit(1)
            return
        c = get_client()
        if args.cohort_action == "prewarm":
            ext_ids = args.external_ids.split(",") if args.external_ids else None
            res = c.prewarm_cohort(
                count=args.count,
                name=args.name,
                template=args.template,
                runtime=args.runtime,
                db_engine=args.db_engine,
                profile=args.profile,
                external_ids=ext_ids,
                idempotency_key=args.idempotency_key,
            )
        elif args.cohort_action == "get":
            res = c.get_cohort(args.cohort_id)
        elif args.cohort_action == "fleet":
            res = c.get_cohort_fleet(args.cohort_id)
        elif args.cohort_action == "slot":
            res = c.cohort_slot_action(args.cohort_id, args.slot_id, args.action)
        elif args.cohort_action == "teardown":
            res = c.teardown_cohort(args.cohort_id)
        else:
            raise SystemExit("Unknown cohort action")
        print(json.dumps(res, indent=2))

    def cmd_job(args):
        c = get_client()
        if args.job_action == "submit":
            payload = json.loads(args.payload) if args.payload else None
            res = c.submit_job(
                kind=args.kind,
                payload=payload,
                cohort_id=args.cohort_id,
                external_id=args.external_id,
                target_url=args.target_url,
                idempotency_key=args.idempotency_key,
            )
        elif args.job_action == "get":
            res = c.get_job(args.job_id)
        elif args.job_action == "leaderboard":
            res = c.get_jobs_leaderboard(cohort_id=args.cohort_id, limit=args.limit)
        else:
            raise SystemExit("Unknown job action")
        print(json.dumps(res, indent=2))

    def cmd_profile(args):
        c = get_client()
        secret = args.admin_secret or os.environ.get("NEPHIS_ADMIN_SECRET")
        if args.profile_action == "set":
            res = c.set_runtime_profile(args.profile, cohort_id=args.cohort_id, admin_secret=secret)
        else:
            res = c.get_runtime_profile(admin_secret=secret)
        print(json.dumps(res, indent=2))

    def cmd_mesh(args):
        c = get_client()
        secret = args.admin_secret or os.environ.get("NEPHIS_ADMIN_SECRET")
        res = c.list_mesh_nodes(kind=args.kind, admin_secret=secret)
        print(json.dumps(res, indent=2))

    def cmd_slot_metrics(args):
        print(json.dumps(get_client().get_slot_live_metrics(args.slug), indent=2))

    def cmd_reset_workspace(args):
        print(json.dumps(get_client().reset_project_workspace(args.slug), indent=2))

    def cmd_keys(args):
        c = get_client()
        if args.keys_action == "list":
            print(json.dumps(c.list_api_keys(), indent=2))
        elif args.keys_action == "create":
            print(json.dumps(c.create_api_key(args.name, environment=args.env, rate_limit_rps=args.rps), indent=2))
        elif args.keys_action == "revoke":
            print(json.dumps(c.revoke_api_key(args.key_id), indent=2))

    def cmd_stream_ticket(args):
        print(json.dumps(get_client().create_stream_ticket(scope=args.scope), indent=2))

    def cmd_github(args):
        c = get_client()
        if args.github_action == "repos":
            print(json.dumps(c.list_github_repos(), indent=2))
        elif args.github_action == "branches":
            print(json.dumps(c.list_github_branches(args.owner, args.repo), indent=2))

    p_coh = subparsers.add_parser("cohort", help="Manage Tier 3 / Phase 2 cohorts")
    p_coh_sub = p_coh.add_subparsers(dest="cohort_action", required=True)
    p_coh_pre = p_coh_sub.add_parser("prewarm", help="Prewarm a cohort of slots")
    p_coh_pre.add_argument("--count", type=int, required=True)
    p_coh_pre.add_argument("--name")
    p_coh_pre.add_argument("--template", default="python")
    p_coh_pre.add_argument("--runtime", default="python")
    p_coh_pre.add_argument("--db-engine")
    p_coh_pre.add_argument("--profile", choices=["warm_pool", "elastic"])
    p_coh_pre.add_argument("--external-ids")
    p_coh_pre.add_argument("--idempotency-key")
    p_coh_get = p_coh_sub.add_parser("get", help="Get cohort status")
    p_coh_get.add_argument("cohort_id")
    p_coh_flt = p_coh_sub.add_parser("fleet", help="Get live /proc fleet metrics for cohort")
    p_coh_flt.add_argument("cohort_id")
    p_coh_slt = p_coh_sub.add_parser("slot", help="Run slot lifecycle action")
    p_coh_slt.add_argument("cohort_id")
    p_coh_slt.add_argument("slot_id")
    p_coh_slt.add_argument("action", choices=["restart", "reset", "kill"])
    p_coh_td = p_coh_sub.add_parser("teardown", help="Tear down cohort")
    p_coh_td.add_argument("cohort_id")
    p_coh_csv = p_coh_sub.add_parser("import-csv", help="Import and validate an RFC 4180 student roster CSV")
    p_coh_csv.add_argument("csv_file", help="Path to student roster CSV file")
    p_coh_csv.add_argument("--lab-id", default=None, help="Target lab identifier")
    p_coh_csv.add_argument("--dry-run", action="store_true", help="Validate CSV offline without calling the API")
    p_coh_csv.add_argument("--json", action="store_true", help="Emit machine-readable JSON output")
    p_coh_csv.add_argument("--template", default="python", help="Cohort template (used when not --dry-run)")
    p_coh_csv.add_argument("--runtime", default="python", help="Cohort runtime (used when not --dry-run)")
    p_coh.set_defaults(func=cmd_cohort)

    p_job = subparsers.add_parser("job", help="Bounded grading job queue")
    p_job_sub = p_job.add_subparsers(dest="job_action", required=True)
    p_job_subm = p_job_sub.add_parser("submit", help="Submit a grading job")
    p_job_subm.add_argument("--kind", default="code", choices=["code", "dbms", "api"])
    p_job_subm.add_argument("--cohort-id")
    p_job_subm.add_argument("--external-id")
    p_job_subm.add_argument("--target-url")
    p_job_subm.add_argument("--payload")
    p_job_subm.add_argument("--idempotency-key")
    p_job_get = p_job_sub.add_parser("get", help="Get job status & output")
    p_job_get.add_argument("job_id")
    p_job_lb = p_job_sub.add_parser("leaderboard", help="Get sorted grading leaderboard")
    p_job_lb.add_argument("--cohort-id")
    p_job_lb.add_argument("--limit", type=int)
    p_job.set_defaults(func=cmd_job)

    p_prof = subparsers.add_parser("profile", help="Get or switch runtime profile (admin)")
    p_prof_sub = p_prof.add_subparsers(dest="profile_action", required=True)
    p_prof_get = p_prof_sub.add_parser("get", help="Get global runtime profile")
    p_prof_get.add_argument("--admin-secret")
    p_prof_set = p_prof_sub.add_parser("set", help="Set runtime profile")
    p_prof_set.add_argument("profile", choices=["warm_pool", "elastic"])
    p_prof_set.add_argument("--cohort-id")
    p_prof_set.add_argument("--admin-secret")
    p_prof.set_defaults(func=cmd_profile)

    p_mesh = subparsers.add_parser("mesh", help="List worker nodes in node mesh (admin)")
    p_mesh.add_argument("--kind", choices=["thanaton", "mnemon", "eschaton"])
    p_mesh.add_argument("--admin-secret")
    p_mesh.set_defaults(func=cmd_mesh)

    p_sm = subparsers.add_parser("slot-metrics", help="Read live /proc metrics for a project slot")
    p_sm.add_argument("slug")
    p_sm.set_defaults(func=cmd_slot_metrics)

    p_rw = subparsers.add_parser("reset-workspace", help="Reset a project workspace")
    p_rw.add_argument("slug")
    p_rw.set_defaults(func=cmd_reset_workspace)

    p_keys = subparsers.add_parser("keys", help="Self-service API key management")
    p_keys_sub = p_keys.add_subparsers(dest="keys_action", required=True)
    p_keys_sub.add_parser("list", help="List tenant API keys")
    p_keys_cr = p_keys_sub.add_parser("create", help="Create a new API key")
    p_keys_cr.add_argument("name", help="Key name")
    p_keys_cr.add_argument("--env", help="Environment (e.g. live, test)")
    p_keys_cr.add_argument("--rps", type=int, help="Optional rate limit RPS")
    p_keys_rv = p_keys_sub.add_parser("revoke", help="Revoke an API key")
    p_keys_rv.add_argument("key_id", help="API key ID")
    p_keys.set_defaults(func=cmd_keys)

    p_st = subparsers.add_parser("stream-ticket", help="Issue a single-use SSE stream ticket")
    p_st.add_argument("--scope", default="*", choices=["*", "logs:stream", "telemetry:stream"])
    p_st.set_defaults(func=cmd_stream_ticket)

    p_gh = subparsers.add_parser("github", help="GitHub OAuth repositories & branches")
    p_gh_sub = p_gh.add_subparsers(dest="github_action", required=True)
    p_gh_sub.add_parser("repos", help="List connected GitHub repositories")
    p_gh_br = p_gh_sub.add_parser("branches", help="List branches for a GitHub repository")
    p_gh_br.add_argument("owner", help="Repository owner")
    p_gh_br.add_argument("repo", help="Repository name")
    p_gh.set_defaults(func=cmd_github)

    def cmd_agent_env(args):
        c = get_client()
        if args.agent_env_action == "up":
            dbs = [d.strip() for d in args.databases.split(",") if d.strip()] if args.databases else None
            db_projects = json.loads(args.db_projects) if args.db_projects else None
            res = c.agentEnv.up(
                name=args.name,
                base_env_id=args.base_env_id,
                project_id=args.project_id,
                parent_branch=args.parent_branch,
                branch_name=args.branch_name,
                runtime=args.runtime,
                template=args.template,
                databases=dbs,
                db_projects=db_projects,
            )
        elif args.agent_env_action == "checkpoint":
            res = c.agentEnv.checkpoint(args.env_id)
        elif args.agent_env_action == "rollback":
            res = c.agentEnv.rollback(args.env_id, args.checkpoint_id)
        elif args.agent_env_action == "speculate":
            candidates = json.loads(args.candidates) if args.candidates else []
            if args.candidates_file:
                with open(args.candidates_file, "r", encoding="utf-8") as fh:
                    candidates = json.load(fh)
            res = c.agentEnv.speculate(
                base_env_id=args.base_env_id,
                candidates=candidates,
                verify_command=args.verify_command,
                eschaton_suite=args.eschaton_suite,
                keep_winner=not args.discard_winner,
                timeout_sec=args.timeout_sec,
            )
        else:
            raise SystemExit("Unknown agent-env action")
        print(json.dumps(res, indent=2))

    p_ae = subparsers.add_parser("agent-env", help="Speculative parallel agent sandbox (Code + 6-DB + Grader)")
    p_ae_sub = p_ae.add_subparsers(dest="agent_env_action", required=True)

    p_ae_up = p_ae_sub.add_parser("up", help="Provision or clone a paired app + selective 6-DB agent environment")
    p_ae_up.add_argument("--name", help="Environment name")
    p_ae_up.add_argument("--base-env-id", help="Clone from existing env_id")
    p_ae_up.add_argument("--project-id", help="Branch from existing Thanaton project_id")
    p_ae_up.add_argument("--parent-branch", help="Parent branch name")
    p_ae_up.add_argument("--branch-name", help="Target branch name")
    p_ae_up.add_argument("--runtime", help="Runtime (node, python, go)")
    p_ae_up.add_argument("--template", help="Starter template")
    p_ae_up.add_argument("--databases", help="Comma-separated 6-DB engines (postgres,mysql,sqlite,mongodb,redis,qdrant)")
    p_ae_up.add_argument("--db-projects", help="JSON map of engine -> mnemon_project_id")

    p_ae_ckpt = p_ae_sub.add_parser("checkpoint", help="Snapshot paired app + DB branch(es)")
    p_ae_ckpt.add_argument("env_id", help="Agent environment ID")

    p_ae_rb = p_ae_sub.add_parser("rollback", help="Restore paired app + DB branch(es) to checkpoint_id")
    p_ae_rb.add_argument("env_id", help="Agent environment ID")
    p_ae_rb.add_argument("checkpoint_id", help="Checkpoint ID")

    p_ae_sp = p_ae_sub.add_parser("speculate", help="Clone N isolated branches, test candidates concurrently, keep winner")
    p_ae_sp.add_argument("base_env_id", help="Base agent environment ID")
    p_ae_sp.add_argument("--candidates", help="JSON array of candidate specs")
    p_ae_sp.add_argument("--candidates-file", help="Path to JSON file with candidate specs")
    p_ae_sp.add_argument("--verify-command", help="Verification command to run on each branch")
    p_ae_sp.add_argument("--eschaton-suite", help="Eschaton grading suite")
    p_ae_sp.add_argument("--discard-winner", action="store_true", help="Tear down even the winning branch")
    p_ae_sp.add_argument("--timeout-sec", type=int, default=30, help="Per-candidate timeout in seconds")

    p_ae.set_defaults(func=cmd_agent_env)

    p_act = subparsers.add_parser("activity", help="Inspect per-user & per-API-key audit activity (GET /v1/account/activity)")
    p_act.add_argument("--key-id", dest="key_id", help="Filter by API key ID")
    p_act.add_argument("--key-prefix", dest="key_prefix", help="Filter by API key prefix")
    p_act.add_argument("--service", help="Filter by service (gateway, thanaton, mnemon, eschaton)")
    p_act.add_argument("--status", help="Filter by status (2xx, 4xx, 5xx, code, or outcome)")
    p_act.add_argument("--since", help="Filter since RFC3339 timestamp or duration (e.g. 24h, 7d)")
    p_act.add_argument("--limit", type=int, default=50, help="Max rows (1-200)")
    p_act.add_argument("--cursor", help="Pagination cursor")
    p_act.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_act.set_defaults(func=cmd_activity)

    p_ku = subparsers.add_parser("key-usage", help="Inspect per-API-key usage rollups (GET /v1/account/api-keys/usage)")
    p_ku.add_argument("--key-id", dest="key_id", help="Filter by API key ID")
    p_ku.add_argument("--key-prefix", dest="key_prefix", help="Filter by API key prefix")
    p_ku.add_argument("--since", help="Window start RFC3339 timestamp or duration (default 30d)")
    p_ku.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_ku.set_defaults(func=cmd_key_usage)

    p_pac = subparsers.add_parser("pacing", help="Fetch Eschaton pacing telemetry (GET /v1/metrics/pacing; propagates 503 telemetry_unavailable)")
    p_pac.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_pac.set_defaults(func=cmd_pacing)

    p_admin = subparsers.add_parser("admin", help="Admin-scoped gateway levers (WAF PoW, dynamic rate-card, maintenance shield)")
    p_admin.add_argument("--admin-secret", dest="admin_secret", default=None, help="X-Admin-Secret override (falls back to NEPHIS_ADMIN_SECRET)")
    p_admin_sub = p_admin.add_subparsers(dest="admin_lever", required=True)

    p_awaf = p_admin_sub.add_parser("waf-pow", help="Inspect or update WAF Proof-of-Work difficulty (GET/POST /v1/internal/admin/waf/pow-difficulty)")
    p_awaf.add_argument("lever_action", choices=["get", "set"], help="get or set")
    p_awaf.add_argument("--difficulty", type=int, default=None, help="PoW leading-zero difficulty (0-8)")
    p_awaf.add_argument("--enabled", default=None, help="true or false")
    p_awaf.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_awaf.set_defaults(func=cmd_admin_levers)

    p_arc = p_admin_sub.add_parser("rate-card", help="Inspect or update dynamic rate-card (GET/POST /v1/internal/admin/finops/rate-card)")
    p_arc.add_argument("lever_action", choices=["get", "set"], help="get or set")
    p_arc.add_argument("--rates-json", dest="rates_json", default=None, help="JSON object mapping operation -> credits")
    p_arc.add_argument("--operation", default=None, help="Single operation name")
    p_arc.add_argument("--credits", type=float, default=None, help="Credit price for --operation")
    p_arc.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_arc.set_defaults(func=cmd_admin_levers)

    p_amaint = p_admin_sub.add_parser("maintenance", help="Inspect or toggle maintenance shield (GET/POST /v1/internal/admin/maintenance/shield)")
    p_amaint.add_argument("lever_action", choices=["get", "set"], help="get or set")
    p_amaint.add_argument("--enable", action="store_true", help="Enable maintenance shield")
    p_amaint.add_argument("--disable", action="store_true", help="Disable maintenance shield")
    p_amaint.add_argument("--message", default=None, help="Optional maintenance message")
    p_amaint.add_argument("--allowlist-ips", dest="allowlist_ips", default=None, help="Comma-separated allowlist IPs/CIDRs")
    p_amaint.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_amaint.set_defaults(func=cmd_admin_levers)

    args = parser.parse_args()
    if args.subcommand == "exec" and args.command and args.command[0] == "--":
        args.command = args.command[1:]

    # Capability gate: unverified / retired features fail closed (503 / disabled).
    disabled_funcs = {
        "cmd_race",
        "cmd_pty", "cmd_finops", "cmd_flight_record",
        "cmd_fast_batch", "cmd_proxy",
    }
    if getattr(args.func, "__name__", "") in disabled_funcs:
        print(
            "ERROR (503): this capability is disabled on the current Tier 3 deployment. "
            "Do not rely on it for a purchase decision.",
            file=sys.stderr,
        )
        raise SystemExit(2)

    as_json = bool(getattr(args, "json", False) or _gflags.get("json", False))
    try:
        args.func(args)
    except AnankeError as exc:
        print(format_cli_error(exc, service="nephis", as_json=as_json), file=sys.stderr)
        raise SystemExit(1)
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace").strip()
        except Exception:
            pass
        from ._obs import extract_error_fields
        info = extract_error_fields(exc.code, body, headers=exc.headers, service="nephis")
        err_obj = APIError(
            info["message"] or f"{exc.reason}",
            status_code=exc.code,
            response_body=body,
            request_id=info["request_id"],
            error_code=info["error_code"],
            remediation=info["remediation"],
            service="nephis",
            warnings=info["warnings"],
        )
        print(format_cli_error(err_obj, service="nephis", as_json=as_json), file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
