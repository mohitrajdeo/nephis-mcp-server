#!/usr/bin/env python3
"""Mnemon Serverless PostgreSQL Platform CLI tool."""

import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
import ssl

def _build_ssl_context(*args, **kwargs) -> ssl.SSLContext:
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle, *args, **kwargs)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context(*args, **kwargs)

ssl._create_default_https_context = _build_ssl_context
from datetime import datetime
from typing import Any, Dict, List, Optional


def get_base_url() -> str:
    raw = os.environ.get("MNEMON_API_URL", os.environ.get("MNEMON_URL", os.environ.get("MNEMON_MGMT_URL", os.environ.get("NEPHIS_BASE_URL", "https://db.theeducode.com"))))
    return raw.strip().rstrip("/")


def get_config_dir() -> str:
    home = os.path.expanduser("~")
    return os.path.join(home, ".mnemon")


def get_auth_token() -> Optional[str]:
    # 1. Environment variables (NEPHIS_API_KEY prioritized for unified authentication)
    for env_var in ("NEPHIS_API_KEY", "MNEMON_API_KEY", "MNEMON_TOKEN"):
        val = os.environ.get(env_var)
        if val and val.strip():
            return val.strip()

    # 2. Config file ~/.mnemon/config.json
    cfg_file = os.path.join(get_config_dir(), "config.json")
    if os.path.isfile(cfg_file):
        try:
            with open(cfg_file, "r", encoding="utf-8") as f:
                cfg = json.load(f)
                token = cfg.get("api_key") or cfg.get("token")
                if token:
                    return str(token).strip()
        except Exception:
            pass
    return None


def get_client():
    from pathlib import Path
    sdk_dir = Path(__file__).resolve().parent.parent
    if str(sdk_dir) not in sys.path:
        sys.path.insert(0, str(sdk_dir))
    from mnemon.client import MnemonClient
    return MnemonClient(api_url=get_base_url(), api_key=get_auth_token())


def request(method: str, path: str, body: Optional[Dict[str, Any]] = None, exit_on_error: bool = True) -> Any:
    import time as _time
    from nephis._obs import (
        attach_warnings,
        build_safe_url,
        emit_debug_event,
        extract_error_fields,
        extract_warnings,
        generate_request_id,
        get_header_ci,
    )

    base_url = get_base_url().rstrip("/")
    api_key = get_auth_token()
    # On the unified Nephis Gateway (e.g. https://nephis.theeducode.com), Mnemon
    # project/branch routes live under /v1/db/v1/projects/... (NOT /v1/projects/...,
    # which routes to Thanaton).
    routed_path = path
    try:
        parsed_base = urllib.parse.urlparse(base_url)
        host_lower = (parsed_base.hostname or "").lower()
        is_gateway_host = host_lower in ("nephis.theeducode.com", "api.nephis.theeducode.com")
        if is_gateway_host and not parsed_base.path.rstrip("/").endswith("/v1/db"):
            if routed_path == "/v1/projects" or routed_path.startswith("/v1/projects/"):
                routed_path = "/v1/db" + routed_path
    except Exception:
        pass
    url = build_safe_url(base_url, routed_path)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    sent_req_id = generate_request_id("mnemon")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "Mnemon-CLI/2.0 (Nephis/Unified)",
        "X-Request-ID": sent_req_id,
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
        headers["X-API-Key"] = api_key
    if method.upper() == "POST":
        headers["Idempotency-Key"] = str(uuid.uuid4())

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    started = _time.monotonic()
    emit_debug_event(None, {"phase": "request", "service": "mnemon", "method": method.upper(), "url": url, "request_id": sent_req_id})
    try:
        with urllib.request.urlopen(req, timeout=15.0) as response:
            duration_ms = int((_time.monotonic() - started) * 1000)
            resp_req_id = get_header_ci(response.headers, "X-Request-ID") or sent_req_id
            resp_bytes = response.read()
            parsed = json.loads(resp_bytes.decode("utf-8")) if resp_bytes else {}
            warnings = extract_warnings(headers=response.headers, body=parsed)
            attach_warnings(parsed, warnings)
            emit_debug_event(None, {"phase": "response", "service": "mnemon", "method": method.upper(), "url": url, "status_code": response.status, "duration_ms": duration_ms, "request_id": resp_req_id, "warnings": warnings})
            for w in warnings:
                print(f"[warn] {w}", file=sys.stderr)
            return parsed
    except urllib.error.HTTPError as e:
        duration_ms = int((_time.monotonic() - started) * 1000)
        if not exit_on_error:
            raise
        raw_body = e.read().decode("utf-8", errors="replace")
        info = extract_error_fields(e.code, raw_body, headers=e.headers, sent_request_id=sent_req_id, service="mnemon")
        emit_debug_event(None, {"phase": "error", "service": "mnemon", "method": method.upper(), "url": url, "status_code": e.code, "duration_ms": duration_ms, "request_id": info["request_id"], "error_code": info["error_code"], "warnings": info["warnings"]})
        print(f"[!] HTTP Error {e.code}: {info['message'] or raw_body}", file=sys.stderr)
        if info["request_id"]:
            print(f"    request_id: {info['request_id']}", file=sys.stderr)
        if info["error_code"]:
            print(f"    error_code: {info['error_code']}", file=sys.stderr)
        if info.get("hint"):
            print(f"    hint: {info['hint']}", file=sys.stderr)
        if info["remediation"]:
            print(f"    remediation: {info['remediation']}", file=sys.stderr)
        sys.exit(1)
    except urllib.error.URLError as e:
        duration_ms = int((_time.monotonic() - started) * 1000)
        if not exit_on_error:
            raise
        emit_debug_event(None, {"phase": "error", "service": "mnemon", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": duration_ms, "request_id": sent_req_id, "error_code": "NETWORK_ERROR"})
        print(f"[!] Cannot connect to Mnemon-DB daemon at {url}: {e.reason}", file=sys.stderr)
        print(f"    request_id: {sent_req_id}", file=sys.stderr)
        print("    remediation: Ensure 'mnemon-daemon' or 'nephis-gateway' is running and check MNEMON_API_URL.", file=sys.stderr)
        sys.exit(1)

def normalize_list(data: Any, *candidate_keys: str) -> List[Dict[str, Any]]:
    """Extract a list of dictionaries from either a raw list or wrapped dictionary."""
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    if isinstance(data, dict):
        for k in candidate_keys:
            if k in data and isinstance(data[k], list):
                return [item for item in data[k] if isinstance(item, dict)]
        for k in ("items", "data", "tenants", "projects", "branches", "plans", "snapshots", "timelines"):
            if k in data and isinstance(data[k], list):
                return [item for item in data[k] if isinstance(item, dict)]
        for v in data.values():
            if isinstance(v, list) and v and isinstance(v[0], dict):
                return v
        if data and any(k in data for k in ("tenant_id", "project_id", "branch_id", "id")):
            return [data]
    return []


def api_get(path: str, params: Optional[Dict[str, Any]] = None) -> Any:
    if params:
        qs = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        if qs:
            path = f"{path}?{qs}"
    return request("GET", path)


def api_post(path: str, body: Optional[Dict[str, Any]] = None) -> Any:
    return request("POST", path, body=body)


def print_table(headers: List[str], rows: List[List[Any]]) -> None:
    if not rows:
        print("(empty)")
        return
    widths = [len(str(h)) for h in headers]
    for row in rows:
        for i, val in enumerate(row):
            widths[i] = max(widths[i], len(str(val)))

    sep = "+" + "+".join("-" * (w + 2) for w in widths) + "+"
    print(sep)
    header_str = "|" + "|".join(f" {str(h):<{widths[i]}} " for i, h in enumerate(headers)) + "|"
    print(header_str)
    print(sep)
    for row in rows:
        row_str = "|" + "|".join(f" {str(val):<{widths[i]}} " for i, val in enumerate(row)) + "|"
        print(row_str)
    print(sep)


def cmd_list(args):
    # /v1/status is master-only at the gateway (403 for tenant keys); the
    # tenant-scoped project list works for every key. Status is the fallback.
    data = None
    try:
        data = request("GET", "/v1/projects", exit_on_error=False)
    except Exception:
        data = None
    items = normalize_list(data, "projects", "tenants", "items") if data else []
    if not items:
        data = request("GET", "/v1/status")
        items = normalize_list(data, "tenants", "projects", "instances")
    headers = ["TENANT ID", "STATE", "PORT", "PID", "ACTIVE CONNS", "WAKES", "LAST ACTIVE"]
    rows = []
    for item in items:
        tid = item.get("tenant_id") or item.get("id") or item.get("project_id", "")
        rows.append([
            tid,
            item.get("state") or item.get("status", "ACTIVE"),
            str(item.get("port", "")),
            str(item.get("pid", "")),
            str(item.get("active_conns", 0)),
            str(item.get("wake_count", 0)),
            item.get("last_active", "")[:19] if item.get("last_active") else "-"
        ])
    print_table(headers, rows)


def cmd_create(args):
    engine = getattr(args, "engine", "postgres") or "postgres"
    payload = {
        "tenant_id": args.tenant_id,
        "engine": engine,
        "memory_mb": args.memory_mb,
        "vcpus": args.vcpus,
        "port": args.port
    }
    if getattr(args, "expires_at", None):
        payload["expires_at"] = args.expires_at
        payload.setdefault("metadata", {})["expires_at"] = args.expires_at
    if getattr(args, "ttl_seconds", None) is not None:
        payload["ttl_seconds"] = int(args.ttl_seconds)
    print(f"[*] Provisioning {engine.upper()} tenant '{args.tenant_id}' (Memory: {args.memory_mb}MB, VCPUs: {args.vcpus})...")
    eng = engine.lower()
    if eng == "sqlite":
        res = request("POST", "/v1/sqlite/tenants", body={"tenant_id": args.tenant_id})
    elif eng == "redis":
        res = request("POST", "/v1/redis/tenants", body={"tenant_id": args.tenant_id, "max_memory_mb": args.memory_mb})
    elif eng == "mongodb":
        res = request("POST", "/v1/mongodb/tenants", body={"tenant_id": args.tenant_id, "memory_max_mb": args.memory_mb})
    elif eng == "qdrant":
        res = request("POST", "/v1/qdrant/tenants", body={"tenant_id": args.tenant_id, "max_memory_mb": args.memory_mb})
    else:
        res = request("POST", "/v1/tenants/provision", body=payload)
    port = res.get("port") or args.port
    print(f"[+] Tenant '{args.tenant_id}' ({engine}) successfully created and listening on port {port}!")
    headers = ["PROPERTY", "VALUE"]
    raw_api_key = res.get("api_key") or res.get("token") or ""
    raw_claim_token = res.get("claim_token") or ""

    def _mask(value: str) -> str:
        if not value:
            return "-"
        return value[:8] + "..." + value[-4:] if len(value) > 12 else "***"

    api_key = _mask(raw_api_key)
    claim_token = _mask(raw_claim_token)
    base_host = get_base_url().split("://")[-1].split("/")[0].split(":")[0]

    if eng in ("mysql", "mariadb"):
        u = res.get("username") or "root"
        pw = res.get("password") or "<password>"
        default_conn = f"mysql://{u}:{pw}@{base_host}:{port or 17001}/{args.tenant_id}"
    elif eng == "mongodb":
        default_conn = f"mongodb://{base_host}:{port or 27101}/{args.tenant_id}"
    elif eng == "redis":
        default_conn = f"redis://{base_host}:{port or 18001}"
    elif eng == "sqlite":
        default_conn = res.get("db_path") or f"/var/lib/mnemon/sqlite/{args.tenant_id}/database.db"
    elif eng == "qdrant":
        default_conn = f"http://{base_host}:{port or 21001}"
    else:
        default_conn = f"postgresql://postgres@{base_host}:{port}/{args.tenant_id}?sslmode=require"

    conn_str = res.get("connection_string") or res.get("uri") or res.get("dsn") or default_conn
    rows = [
        ["Tenant ID", res.get("tenant_id", args.tenant_id)],
        ["Engine", engine.upper()],
        ["Assigned Port", str(port)],
        ["Unix Socket", str(res.get("socket_path", "-"))],
        ["Cgroup Path", str(res.get("cgroup_path", "-"))],
        ["Initial State", str(res.get("state", "ACTIVE"))],
        ["API Key", str(api_key)],
        ["Claim Token", str(claim_token)],
        ["Connection String", str(conn_str)]
    ]
    print_table(headers, rows)
    if raw_claim_token:
        claim_dir = os.path.expanduser("~/.mnemon")
        os.makedirs(claim_dir, mode=0o700, exist_ok=True)
        claim_path = os.path.join(claim_dir, f"claim-{args.tenant_id}.token")
        fd = os.open(claim_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(raw_claim_token + "\n")
        print("\n[INFO] Anonymous Database Created! Claim token saved to:")
        print(f"     {claim_path} (mode 0600)")
        print(f"     mnemon claim {args.tenant_id} \"$(cat {claim_path})\"")


def cmd_freeze(args):
    res = request("POST", f"/v1/tenants/freeze?tenant={urllib.parse.quote(args.tenant_id)}")
    print(f"[+] Tenant '{args.tenant_id}' frozen in Cgroups v2 ( usage).")


def cmd_resume(args):
    res = request("POST", f"/v1/tenants/unfreeze?tenant={urllib.parse.quote(args.tenant_id)}")
    dur = res.get("duration_ms", 0.0)
    print(f"[+] Tenant '{args.tenant_id}' resumed in {dur:.2f}ms ( target).")


# ---------------------------------------------------------------------------
# Phase 3: Schema Diff, Branch Reset, Time-Travel, BM25 Search, Object Storage
# ---------------------------------------------------------------------------

def cmd_reset(args):
    """Reset a branch back to its parent branch state. Warning: destructive — unmerged modifications are discarded; billable (credit-metered). Reset latency: Not measured; no fixed figure published."""
    payload = {"tenant_id": args.tenant_id, "branch_id": args.branch}
    res = api_post("/v1/tenants/branch/reset", payload)
    dur = res.get("duration_ms", 0.0)
    print(f"[OK] Branch '{args.branch}' reset to parent state in {dur:.2f}ms.")


def cmd_search(args):
    """Full-text BM25 search (or tsvector fallback) on a tenant table."""
    payload = {
        "tenant_id": args.tenant_id,
        "table": args.table,
        "query": args.query,
    }
    if args.columns:
        payload["columns"] = args.columns.split(",")
    res = api_post("/v1/tenants/search", payload)
    mode = res.get("index_mode", "unknown")
    rows = res.get("rows", [])
    print(f"[OK] Search complete — engine: {mode}")
    if isinstance(rows, list):
        print(f" Returned {len(rows)} row(s):")
        import json as _json
        for row in rows:
            print("   ", _json.dumps(row))
    else:
        import json as _json
        print(_json.dumps(rows, indent=2))


def cmd_branch(args):
    engine = (getattr(args, "engine", "postgres") or "postgres").lower()
    iso_mode = getattr(args, "isolation_mode", None)
    print(f"[*] Creating {engine.upper()} CoW reflink branch '{args.new_branch}' from '{args.parent}'...")
    if engine in ("sqlite", "redis", "mongodb", "qdrant"):
        body = {
            "parent_tenant": args.tenant_id,
            "new_branch": args.new_branch,
        }
        if iso_mode:
            body["isolation_mode"] = iso_mode
        res = request("POST", f"/v1/{engine}/tenants/branch", body=body)
    else:
        payload = {
            "tenant_id": args.tenant_id,
            "parent_branch": args.parent,
            "new_branch": args.new_branch,
            "target_lsn": args.lsn,
            "engine": engine,
        }
        if iso_mode:
            payload["isolation_mode"] = iso_mode
        res = request("POST", "/v1/tenants/branch", body=payload)
    print(f"[+] Branch '{res.get('branch_id')}' ({engine}) created at timeline {res.get('timeline_id', '-')}.")


def cmd_branches(args):
    tenant = args.tenant or ""
    if not tenant:
        try:
            acct = request("GET", "/v1/account", exit_on_error=False)
            if isinstance(acct, dict) and acct.get("tenant_id"):
                tenant = acct["tenant_id"]
        except Exception:
            pass
    path = f"/v1/tenants/branches?tenant={urllib.parse.quote(tenant)}" if tenant else "/v1/tenants/branches"
    data = request("GET", path)
    items = normalize_list(data, "branches")
    headers = ["BRANCH ID", "PARENT", "TENANT", "TIMELINE", "TARGET LSN", "CREATED AT"]
    rows = []
    for item in items:
        lsn_val = item.get("target_lsn", 0)
        try:
            lsn_str = f"0x{int(str(lsn_val), 0):X}"
        except Exception:
            lsn_str = str(lsn_val)
        rows.append([
            item.get("branch_id", "") or item.get("id", ""),
            item.get("parent_branch_id", "") or item.get("parent_id", "") or "-",
            item.get("tenant_id", "") or item.get("project_id", ""),
            str(item.get("timeline_id", "")),
            lsn_str,
            item.get("created_at", "")[:19] if item.get("created_at") else "-"
        ])
    print_table(headers, rows)


def cmd_sql(args):
    if getattr(args, "project", False):
        payload = {"query": args.query}
        if getattr(args, "branch", None):
            payload["branch"] = args.branch
        if getattr(args, "branch_id", None):
            payload["branch_id"] = args.branch_id
        path = f"/v1/projects/{urllib.parse.quote(args.tenant_id, safe='')}/sql"
        res = request("POST", path, body=payload)
    else:
        payload = {
            "tenant_id": args.tenant_id,
            "query": args.query
        }
        if getattr(args, "branch", None):
            payload["branch"] = args.branch
        if getattr(args, "branch_id", None):
            payload["branch_id"] = args.branch_id
        res = request("POST", "/v1/tenants/sql", body=payload)
    if "output" in res:
        print(res["output"].rstrip())
        print(f"\n(Query executed in {res.get('duration_ms', 0.0):.2f}ms)")
    elif "rows" in res:
        print(json.dumps(res, indent=2))


def cmd_psql(args):
    port = os.environ.get("MNEMON_PROXY_PORT", "5432")
    host = os.environ.get("MNEMON_PROXY_HOST", "127.0.0.1")
    user = args.user or "postgres"
    cmd = ["psql", "-h", host, "-p", str(port), "-U", user, "-d", args.tenant_id]
    print(f"[*] Connecting to tenant '{args.tenant_id}' via L4 Proxy on {host}:{port}...")
    try:
        res = subprocess.run(cmd)
    except FileNotFoundError:
        print("[!] 'psql' client utility not found in PATH.", file=sys.stderr)
        sys.exit(1)
    if res.returncode != 0:
        sys.exit(res.returncode)


def cmd_stats(args):
    # Project detail first (tenant keys allowed); /v1/status is master-only.
    items = []
    try:
        p_data = request("GET", f"/v1/projects/{urllib.parse.quote(args.tenant_id)}", exit_on_error=False)
        if isinstance(p_data, dict) and p_data.get("id"):
            items = [p_data]
    except Exception:
        pass
    if not items:
        data = request("GET", "/v1/status")
        items = normalize_list(data, "tenants", "projects")

    for item in items:
        tid = item.get("tenant_id") or item.get("id") or item.get("project_id")
        if tid == args.tenant_id:
            cgroup_path = item.get("cgroup_path", "")
            raw_state = str(item.get("state", "UNKNOWN")).upper()
            cg = item.get("cgroups")

            # Fallback to querying dedicated cgroup endpoint if not embedded in /v1/status
            if not cg:
                try:
                    cg_resp = request("GET", f"/v1/tenants/cgroups?tenant={urllib.parse.quote(args.tenant_id)}", exit_on_error=False)
                    if isinstance(cg_resp, dict):
                        cg = cg_resp.get("cgroups") or cg_resp
                except Exception:
                    pass

            freeze_state = "— (not measured)"
            mem_str = "— (not measured)"
            peak_str = "— (not measured)"
            cpu_str = "— (not measured)"
            pids_str = "— (not measured)"

            if cg and isinstance(cg, dict):
                if "frozen" in cg or "state" in cg or raw_state in ("PAUSED", "FROZEN", "ACTIVE", "RUNNING"):
                    is_frozen = cg.get("frozen", False) or cg.get("state") == "PAUSED" or raw_state in ("PAUSED", "FROZEN")
                    freeze_state = "FROZEN" if is_frozen else "RUNNING"
                mem_bytes = cg.get("memory_bytes")
                peak_bytes = cg.get("memory_peak_bytes")
                cpu_usec = cg.get("cpu_usage_usec")
                pids_val = cg.get("pids_current")

                mem_str = f"{mem_bytes / (1024 * 1024):.2f} MB" if mem_bytes is not None else "— (not measured)"
                peak_str = f"{peak_bytes / (1024 * 1024):.2f} MB" if peak_bytes is not None else "— (not measured)"
                cpu_str = f"{cpu_usec / 1000.0:.2f} ms" if cpu_usec is not None else "— (not measured)"
                pids_str = str(pids_val) if pids_val is not None else "— (not measured)"
            else:
                if raw_state in ("PAUSED", "FROZEN"):
                    freeze_state = "FROZEN"
                elif raw_state in ("ACTIVE", "RUNNING"):
                    freeze_state = "RUNNING"

            if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
                print(json.dumps({
                    "tenant_id": tid,
                    "state": raw_state,
                    "cgroups": cg if isinstance(cg, dict) else None,
                    "port": item.get("port"),
                    "pid": item.get("pid"),
                    "active_conns": item.get("active_conns"),
                    "wake_count": item.get("wake_count"),
                    "last_active": item.get("last_active"),
                    "cgroup_path": cgroup_path or None,
                }, indent=2))
                return

            headers = ["METRIC", "VALUE"]
            rows = [
                ["Tenant ID", str(tid)],
                ["State", str(raw_state)],
                ["Cgroup Freeze", str(freeze_state)],
                ["Memory Current", mem_str],
                ["Memory Peak", peak_str],
                ["CPU Usage Time", cpu_str],
                ["Active PIDs", pids_str],
                ["Assigned Port", str(item.get("port", ""))],
                ["Backend PID", str(item.get("pid", ""))],
                ["Active Conns", str(item.get("active_conns", 0))],
                ["Wake Count", str(item.get("wake_count", 0))],
                ["Last Active", str(item.get("last_active", "-"))],
                ["Cgroup Path", str(cgroup_path or "-")]
            ]
            print_table(headers, rows)
            return
    print(f"[!] Tenant '{args.tenant_id}' not found.", file=sys.stderr)



def cmd_whoami(args):
    # Thanaton whoami (no credits/email) succeeds via the gateway, which made
    # the /v1/account fallback unreachable and hid the balance. Fetch both
    # and merge: account fields fill what whoami lacks.
    acct = None
    try:
        acct = request("GET", "/v1/account", exit_on_error=False)
    except Exception:
        pass
    data = None
    try:
        data = request("GET", "/v1/auth/whoami", exit_on_error=False)
    except Exception:
        pass
    if not data:
        data = acct or request("GET", "/v1/auth/whoami")
    if isinstance(data, dict) and isinstance(acct, dict):
        for k, v in acct.items():
            data.setdefault(k, v)
        if "credits" not in data and "balance_credits" in acct:
            data["credits"] = acct["balance_credits"]

    print("==================================================================")
    print(" MNEMON CONTROL PLANE: IDENTITY & RESOURCE LIMITS               ")
    print("==================================================================")
    if data.get("status") == "anonymous":
        print("Status: ANONYMOUS (Hacker Free Tier)")
        print("Memory Limit:    256 MB (Cgroup v2 boundary)")
    else:
        acct_id = data.get("account_id") or data.get("tenant_id", "anonymous")
        tier = data.get("tier", "free")
        email = data.get("email", "-")
        dbs = data.get("databases", 1)
        credits = data.get("credits", "-")
        rps = data.get("rate_limit_rps", "-")
        print(f"Tenant / Acct:   {acct_id}")
        if email != "-":
            print(f"Email:           {email}")
        print(f"Tier:            {str(tier).upper()}")
        if credits != "-":
            try:
                c_val = float(credits)
                print(f"Credits Balance: {int(c_val)} Credits (${c_val * 0.0002:.4f})")
            except Exception:
                print(f"Credits Balance: {credits}")
        if rps != "-":
            print(f"Rate Limit:      {rps} RPS")
        print(f"Active DBs:      {dbs}")
    print("==================================================================")


def cmd_plans(args):
    plans = None
    try:
        plans = request("GET", "/v1/billing/plans", exit_on_error=False)
    except Exception:
        pass

    if not plans:
        try:
            rc = request("GET", "/v1/billing/rate-card", exit_on_error=False)
            if isinstance(rc, dict) and "matrix" in rc:
                headers = ["SUBSYSTEM", "OPERATION", "FEE", "USD EQUIV", "MARGIN", "GUARDRAIL"]
                rows = []
                for m in rc["matrix"]:
                    rows.append([
                        m.get("subsystem", ""),
                        m.get("operation", "")[:35],
                        str(m.get("credit_fee", "")),
                        str(m.get("usd_equivalent", "")),
                        str(m.get("gross_margin", "")),
                        str(m.get("guardrail", "")[:30])
                    ])
                print(f"[OK] Unified Silicon Credit Economy ({rc.get('currency_anchor', {}).get('unit', '1 Credit')} = ${rc.get('currency_anchor', {}).get('usd_value', 0.0002):.5f}):")
                print_table(headers, rows)
                return
        except Exception:
            pass

    items = normalize_list(plans, "plans", "tiers")
    headers = ["PLAN ID", "NAME", "PRICE", "MIN ACU", "MAX ACU", "RAM"]
    rows = []
    for p in items:
        price_str = f"${p.get('price_usd', 0.0):.2f}/{p.get('interval')}" if p.get('price_usd', 0.0) > 0 else "FREE"
        rows.append([
            p.get("id", ""),
            p.get("name", ""),
            price_str,
            f"{p.get('min_acu', 0.0)} ACU",
            f"{p.get('max_acu', 1.0)} ACU",
            f"{p.get('max_memory_mb', 0)} MB",
        ])
    print_table(headers, rows)


def cmd_login(args):
    cfg_dir = get_config_dir()
    os.makedirs(cfg_dir, exist_ok=True)
    cfg_file = os.path.join(cfg_dir, "config.json")
    with open(cfg_file, "w", encoding="utf-8") as f:
        json.dump({"api_key": args.api_key.strip()}, f, indent=2)
    print(f"[OK] API key saved to {cfg_file}")


def cmd_claim(args):
    # There is no /v1/auth/claim route, and claim-agent-key requires a PoW
    # challenge (challenge_nonce/solution_nonce/machine_signature) -- delegate
    # to the shared bootstrap flow instead of posting an unusable payload.
    from pathlib import Path as _Path
    sdk_dir = _Path(__file__).resolve().parent.parent / "python"
    if str(sdk_dir) not in sys.path:
        sys.path.insert(0, str(sdk_dir))
    try:
        from nephis.auth import bootstrap_agent_key
        result = bootstrap_agent_key(base_url=get_base_url())
    except Exception as e:
        print(f"[!] Agent key claim failed: {e}", file=sys.stderr)
        sys.exit(1)
    api_key = result.get("api_key", "")
    cfg_dir = get_config_dir()
    os.makedirs(cfg_dir, exist_ok=True)
    cfg_file = os.path.join(cfg_dir, "config.json")
    if api_key:
        with open(cfg_file, "w", encoding="utf-8") as f:
            json.dump({"api_key": api_key}, f, indent=2)
    print(f"[OK] Agent key claimed for tenant '{result.get('tenant_id', '')}'; saved to {cfg_file}")


def cmd_studio(args):
    base = get_base_url()
    print(f"Mnemon Web Studio URL: {base}/studio")


def cmd_mcp(args):
    print("NEPHIS MCP Server Config: npx -y nephis-mcp-server --profile=labs")


def cmd_sdk(args):
    print("NEPHIS Unified SDK (includes Mnemon): Python (pip install nephis) | TypeScript/Node.js (npm i @nephis/sdk)")


def cmd_promote(args):
    """Promote a preview/ephemeral branch to primary root with zero downtime. Warning: destructive — supersedes the previous primary; billable (credit-metered)."""
    payload = {"tenant_id": args.tenant_id, "branch_id": args.branch}
    res = request("POST", "/v1/tenants/branch/promote", body=payload)
    print(f"[OK] Branch '{args.branch}' promoted to primary root (superseding previous main) with zero downtime.")

def cmd_lineage(args):
    """Display visual DAG tree of database branch lineage."""
    project_id = args.project_id
    res = request("GET", f"/v1/projects/{urllib.parse.quote(project_id)}/branches/lineage")
    print(f"\n=== Mnemon-DB Branch Lineage DAG for '{project_id}' ===")
    print(f"Root Branch:     {res.get('root_branch_id', 'main')}")
    print(f"Total Branches:  {res.get('total_branches', 0)}")
    print(f"Active Branches: {res.get('active_branches', 0)}\n")

    nodes = res.get("nodes", [])
    headers = ["BRANCH ID", "PARENT", "CREATED FROM LSN", "CURRENT LSN", "COW PAGES", "COW BYTES", "STATE"]
    rows = []
    for n in nodes:
        rows.append([
            n.get("name") or n.get("id"),
            n.get("parent_id") or "-",
            n.get("created_from_lsn", "-"),
            n.get("current_lsn", "-"),
            str(n.get("diverged_page_count", 0)),
            f"{n.get('divergence_bytes', 0):,} B",
            n.get("state", "ACTIVE"),
        ])
    print_table(headers, rows)

    print("\nVisual DAG Hierarchy:")
    for n in nodes:
        indent = "  " * n.get("depth", 0)
        prefix = "└── " if n.get("depth", 0) > 0 else "● "
        branch_name = n.get("name") or n.get("id")
        lsn_info = f"[forked @ {n.get('created_from_lsn')}]" if n.get("created_from_lsn") != "-" else "[root]"
        print(f"{indent}{prefix}{branch_name} {lsn_info} (CoW: {n.get('diverged_page_count', 0)} pages)")


def cmd_advisor(args):
    """Inspect slow queries, circuit breaker status, and index advice."""
    project_id = args.project_id
    res = request("GET", f"/v1/projects/{urllib.parse.quote(project_id)}/queries/advisor")
    print(f"=== Mnemon-DB Query Performance & FinOps Advisor ===")
    print(f"Project ID:              {res.get('project_id', project_id)}")
    print(f"Circuit Breaker Active:  {res.get('circuit_breaker_active')}")
    print(f"Statement Timeout:       {res.get('statement_timeout_ms')}ms (10s hard kill)")
    print(f"Slow Query Tax Rate:     {res.get('slow_query_tax_rate_cr_per_s')} Credits/sec (> CPU)")
    print(f"Queries Analyzed:        {res.get('queries_analyzed')}\n")

    slow = res.get("slow_queries_detected", [])
    if slow:
        print("Detected Slow Queries:")
        headers = ["QUERY ID", "CALLS", "MEAN (MS)", "CPU (MS)", "CACHE HIT", "KILLED", "TAX (CR)"]
        rows = []
        for q in slow:
            rows.append([
                q.get("query_id", ""),
                str(q.get("calls", 0)),
                f"{q.get('mean_time_ms', 0):.1f}",
                f"{q.get('cpu_time_ms', 0):.1f}",
                f"{q.get('cache_hit_pct', 0):.1f}%",
                "YES (10s Timeout)" if q.get("is_circuit_killed") else "NO",
                f"{q.get('tax_levied_cr', 0):.2f}",
            ])
        print_table(headers, rows)

    recs = res.get("index_recommendations", [])
    if recs:
        print("\nAutomated Index Recommendations:")
        for r in recs:
            print(f"  * Table: {r.get('table')}, Column: {r.get('column')} ({r.get('index_type')})")
            print(f" Speedup: {r.get('estimated_speedup')}")
            print(f" Reason:  {r.get('reason')}")
            print(f" DDL:     {r.get('suggested_ddl')}\n")


def cmd_import(args):
    """ 1-click database importer from Neon/Supabase."""
    project_id = args.project_id
    if args.action == "start":
        payload = {"source_url": args.source}
        res = request("POST", f"/v1/projects/{urllib.parse.quote(project_id)}/import", body=payload)
        print(f"[OK] Import Initiated for '{project_id}':")
        print(f" Import ID:        {res.get('import_id')}")
        print(f" Source Host:      {res.get('source_host')}")
        print(f" Phase:            {res.get('phase')}")
        print(f" Progress:         {res.get('progress_pct')}%")
        print(f" Tables Synced:    {res.get('tables_completed')} / {res.get('tables_total')}")
        print(f" Rows Transferred: {res.get('rows_transferred'):,}")
        print(f" Replication Lag:  {res.get('replication_lag_ms')}ms")
        print(f" Message:          {res.get('message')}")
    elif args.action == "status":
        res = request("GET", f"/v1/projects/{urllib.parse.quote(project_id)}/import/status")
        print(f"[OK] Import Status for '{project_id}':")
        print(f" Phase:            {res.get('phase')}")
        print(f" Progress:         {res.get('progress_pct')}%")
        print(f" Replication Lag:  {res.get('replication_lag_ms')}ms")
        print(f" Cutover Direct:   {res.get('cutover_direct_url')}")
        print(f" Cutover Pooled:   {res.get('cutover_pooled_url')}")
    elif args.action == "cutover":
        res = request("POST", f"/v1/projects/{urllib.parse.quote(project_id)}/import/cutover")
        print(f"[OK] Cutover Complete! {res.get('message')}")
        print(f" Cutover Latency:  {res.get('cutover_time_ms')}ms")
        print(f" Direct URL:       {res.get('direct_connection')}")
        print(f" Pooled URL:       {res.get('pooled_connection')}")


def cmd_quantize(args):
    """Configure pgvector + HNSW-PQ vector quantization with disk-spill indexing."""
    project_id = args.project_id
    if args.action == "set":
        payload = {
            "table": args.table,
            "column": args.column,
            "dimensions": args.dimensions,
            "quantization_type": args.type,
            "disk_spill": args.disk_spill,
        }
        res = request("POST", f"/v1/projects/{urllib.parse.quote(project_id)}/vector/quantize", body=payload)
        print(f"[OK] Vector Quantization Configured for '{project_id}':")
        print(f" Table.Column:      {res.get('table')}.{res.get('column')}")
        print(f" Dimensions:        {res.get('dimensions')}")
        print(f" Type:              {res.get('quantization_type')} (PQ M={res.get('pq_m_subvectors')})")
        print(f" Compression Ratio: {res.get('compression_ratio')}")
        print(f" Memory Footprint:  {res.get('initial_ram_kb'):,} KB -> {res.get('compressed_ram_kb'):,} KB")
        print(f" Estimated Recall:  {res.get('estimated_recall')}")
        print(f" Generated DDL:     {res.get('index_ddl')}")
    elif args.action == "stats":
        res = request("GET", f"/v1/projects/{urllib.parse.quote(project_id)}/vector/stats")
        print(f"[OK] Vector Index Stats for '{project_id}':")
        print(f" Total Vectors:     {res.get('total_vectors'):,}")
        print(f" Dimensions:        {res.get('dimensions')}")
        print(f" Uncompressed RAM:  {res.get('uncompressed_ram_mb'):.1f} MB")
        print(f" Quantized RAM:     {res.get('quantized_ram_mb'):.1f} MB")
        print(f" Host RAM Saved:    {res.get('ram_saved_pct')}%")
        print(f" Index Mode:        {res.get('index_mode')}")


def cmd_pooler(args):
    """Inspect PgBouncer connection pooler. Warning: POST pooler update returns 501 (operator reload)."""
    if args.mode or args.max_size:
        payload = {
            "tenant_id": args.tenant_id,
            "pool_mode": args.mode or "session",
            "max_pool_size": args.max_size or 10,
        }
        res = request("POST", f"/v1/tenants/pooler?tenant_id={urllib.parse.quote(args.tenant_id)}", body=payload)
        print(f"[OK] Connection pooler updated: mode={res.get('pool_mode')}, max_size={res.get('max_pool_size')}")
    else:
        res = request("GET", f"/v1/tenants/pooler?tenant_id={urllib.parse.quote(args.tenant_id)}")
        headers = ["METRIC", "VALUE"]
        rows = [
            ["Pool Mode", res.get("pool_mode", "-")],
            ["Max Pool Size", str(res.get("max_pool_size", "-"))],
            ["Active Connections", str(res.get("active_connections", 0))],
            ["Idle Connections", str(res.get("idle_connections", 0))],
            ["Waiting Clients", str(res.get("waiting_clients", 0))],
            ["Cache Hit Rate", f"{float(res.get('cache_hit_rate', 0.0))*100:.1f}%"],
            ["Avg Latency", f"{res.get('avg_latency_us', 0)} us"],
            ["Health Status", res.get("status") or "unknown"],
        ]
        print_table(headers, rows)

def cmd_tables(args):
    """List tables, columns, and constraints for a tenant database."""
    res = request("GET", f"/v1/tenants/schema/tables?tenant_id={urllib.parse.quote(args.tenant_id)}")
    tables = res.get("tables", [])
    print(f"[OK] Found {len(tables)} table(s) in tenant '{args.tenant_id}':")
    for tbl in tables:
        print(f"\n  * Table: {tbl.get('schema')}.{tbl.get('name')} (est. rows: {tbl.get('row_count_estimate', 0)})")
        cols = tbl.get("columns", [])
        for c in cols:
            pk = " [PK]" if c.get("is_primary_key") else ""
            print(f"      - {c.get('name')}: {c.get('type')}{pk}")

def cmd_extensions(args):
    """Inspect or toggle PostgreSQL extensions."""
    if args.action == "list":
        res = request("GET", f"/v1/tenants/extensions?tenant={urllib.parse.quote(args.tenant_id)}")
        exts = res.get("extensions", [])
        headers = ["EXTENSION", "VERSION", "INSTALLED", "DESCRIPTION"]
        rows = [[e.get("name"), e.get("version"), "YES" if e.get("installed") else "NO", e.get("description")] for e in exts]
        print_table(headers, rows)
    elif args.action in ("enable", "disable"):
        payload = {"tenant": args.tenant_id, "action": args.action, "name": args.name}
        res = request("POST", "/v1/tenants/extensions", body=payload)
        print(f"[OK] {res.get('message', 'Extension updated')}")

def cmd_slow_queries(args):
    """Inspect slow query execution logs and cache metrics."""
    res = request("GET", f"/v1/tenants/queries/slow?tenant_id={urllib.parse.quote(args.tenant_id)}")
    queries = res.get("queries", [])
    headers = ["CALLS", "MEAN (MS)", "CACHE HIT", "QUERY"]
    rows = [[str(q.get("calls", 0)), f"{q.get('mean_time_ms', 0.0):.2f}", f"{q.get('cache_hit_pct', 0.0)}%", q.get("query", "")[:50]] for q in queries]
    print_table(headers, rows)

def cmd_admin(args):
    """Administrative fleet governance and multi-tenant management."""
    action = args.admin_action
    if action == "fleet":
        res = request("GET", "/v1/admin/fleet")
        print("[+] Mnemon Global Fleet Status:")
        for k, v in res.items():
            print(f"    {k}: {v}")
    elif action == "tenants":
        res = request("GET", "/v1/admin/tenants")
        print(f"[+] Total Tenants: {res.get('tenant_count', 0)}")
        for tid, projs in res.get("tenants", {}).items():
            print(f"  * Tenant {tid}:")
            for p in projs:
                print(f"      - {p.get('project_id')} ({p.get('name')}): State={p.get('state')}, Branches={p.get('branch_count')}")
    elif action == "quarantine":
        res = request("POST", f"/v1/admin/tenants/{urllib.parse.quote(str(args.target_id), safe='')}/quarantine")
        print(f"[!] {res.get('message', 'Quarantined')}")
    elif action == "unquarantine":
        res = request("POST", f"/v1/admin/tenants/{urllib.parse.quote(str(args.target_id), safe='')}/unquarantine")
        print(f"[+] {res.get('message', 'Unquarantined')}")
    elif action == "kill-query":
        payload = {}
        proj = getattr(args, "project_id", None)
        if proj:
            payload["project_id"] = str(proj).strip()
        pid_val = getattr(args, "pid_flag", None)
        if pid_val is None:
            pid_val = getattr(args, "pid", None)
        if pid_val is not None:
            payload["pid"] = int(pid_val)
        if getattr(args, "op_id", None):
            payload["op_id"] = str(args.op_id).strip()
        if getattr(args, "client_id", None):
            payload["client_id"] = str(args.client_id).strip()
        if getattr(args, "branch", None):
            payload["branch"] = str(args.branch).strip()
        if getattr(args, "engine", None):
            payload["engine"] = str(args.engine).strip().lower()
        if getattr(args, "query_id", None):
            payload["query_id"] = str(args.query_id).strip()
        if getattr(args, "duration_sec", None) is not None:
            payload["duration_sec"] = float(args.duration_sec)
        if not any(k in payload for k in ("pid", "op_id", "client_id", "query_id", "duration_sec")):
            print("[!] Specify at least one target: --pid (Postgres/MySQL), --op-id (MongoDB), --client-id (Redis), --query-id, or --duration-sec.", file=sys.stderr)
            sys.exit(2)
        res = request("POST", "/v1/admin/queries/kill", body=payload)
        if getattr(args, "json", False):
            print(json.dumps(res, indent=2))
        else:
            print(f"[!] {res.get('message', 'Query killed')}")
    elif action == "reap-branches":
        res = request("POST", "/v1/admin/branches/reap")
        print(f"[+] {res.get('message', 'Branches reaped')}")

def cmd_scaling(args):
    """Inspect or configure Aurora Serverless v2 ACU capacity limits."""
    project_id = args.project_id
    if args.action == "get":
        res = request("GET", f"/v1/projects/{urllib.parse.quote(project_id)}/scaling")
        sc = res.get("scaling", res) if isinstance(res, dict) else {}
        headers = ["FIELD", "VALUE"]
        rows = [
            ["Project ID", res.get("project_id", project_id) if isinstance(res, dict) else project_id],
            ["Min ACU", f"{sc.get('min_acu', 0.0):.1f} ACU ({int(sc.get('min_acu', 0.0)*2)} GB RAM)"],
            ["Max ACU", f"{sc.get('max_acu', 16.0):.1f} ACU ({int(sc.get('max_acu', 16.0)*2)} GB RAM)"],
            ["Current ACU", f"{sc.get('current_acu', 0.0):.1f} ACU"],
            ["Scale-to-Zero", "ENABLED (Suspends to )" if sc.get("scale_to_zero_enabled") else "DISABLED (Always Warm)"],
            ["Idle Suspend", f"{sc.get('idle_suspend_seconds', 300)}s"],
            ["Auto Freeze Profile", str(sc.get("auto_freeze_profile", "balanced_15s"))],
            ["Circuit Breaker", f"{sc.get('slow_query_circuit_breaker_ms', 5000)}ms"],
            ["Branch TTL", f"{sc.get('branch_ttl_hours', 24)}h"],
            ["Tier", str(sc.get("tier", "free")).upper()],
        ]
        print_table(headers, rows)
    elif args.action == "set":
        payload = {}
        if args.min_acu is not None:
            payload["min_acu"] = args.min_acu
        if args.max_acu is not None:
            payload["max_acu"] = args.max_acu
        if args.scale_to_zero is not None:
            payload["scale_to_zero_enabled"] = args.scale_to_zero
        if args.idle_suspend is not None:
            payload["idle_suspend_seconds"] = args.idle_suspend
        if args.tier is not None:
            payload["tier"] = args.tier

        res = request("POST", f"/v1/projects/{urllib.parse.quote(project_id)}/scaling", body=payload)
        sc = res.get("scaling", res) if isinstance(res, dict) else {}
        print(f"[OK] Autoscaling updated for '{project_id}':")
        print(f" Min ACU:       {sc.get('min_acu', 0.0):.1f} ACU")
        print(f" Max ACU:       {sc.get('max_acu', 16.0):.1f} ACU")
        print(f" Scale-to-Zero: {sc.get('scale_to_zero_enabled')}")
        print(f" Idle Suspend:  {sc.get('idle_suspend_seconds')}s")

def cmd_cdc(args):
    """Lethe Real-time Change Data Capture (CDC) streaming and introspection."""
    project_id = args.project_id
    if args.action == "stats":
        res = request("GET", f"/v1/projects/{urllib.parse.quote(project_id)}/cdc/stats")
        headers = ["METRIC", "VALUE"]
        rows = [
            ["Project ID", res.get("project_id", project_id)],
            ["Total Ingested", f"{res.get('total_ingested', 0):,}"],
            ["Total Dispatched", f"{res.get('total_dispatched', 0):,}"],
            ["Active Subscribers", str(res.get("active_subscribers", 0))],
            ["Buffered Events", f"{res.get('buffered_events', 0)} / {res.get('max_buffer_size', 5000)}"],
            ["Dropped Events", str(res.get("drop_count", 0))],
        ]
        print_table(headers, rows)

    elif args.action == "publish":
        record = json.loads(args.record) if args.record else {}
        old_record = json.loads(args.old_record) if args.old_record else None
        payload = {
            "table": args.table,
            "action": args.action_type.upper(),
            "record": record,
            "old_record": old_record,
        }
        res = request("POST", f"/v1/projects/{urllib.parse.quote(project_id)}/cdc/publish", body=payload)
        print(f"[OK] Published CDC event '{res.get('id')}' to table '{args.table}' (Dispatched to {res.get('dispatched', 0)} active listeners)")

    elif args.action == "stream":
        url = f"{get_base_url()}/v1/projects/{urllib.parse.quote(project_id, safe='')}/cdc/stream?table={urllib.parse.quote(args.table, safe='')}&action={urllib.parse.quote(args.event_action, safe='')}"
        if args.replay_since:
            url += f"&replay_since={urllib.parse.quote(str(args.replay_since), safe='')}"
        print(f"[*] Connecting to Lethe CDC real-time stream for project '{project_id}'...")
        print(f"[*] Filters: Table='{args.table}', Action='{args.event_action}'")
        print(" Press Ctrl+C to disconnect.\n" + "-" * 70)
        stream_headers = {
            "Accept": "text/event-stream",
            "User-Agent": "Mnemon-CLI/2.0.0",
            "X-Request-ID": str(uuid.uuid4()),
        }
        token = get_auth_token()
        if token:
            stream_headers["Authorization"] = f"Bearer {token}"
            stream_headers["X-API-Key"] = token
        req = urllib.request.Request(url, headers=stream_headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                for line in resp:
                    line_str = line.decode("utf-8").strip()
                    if line_str.startswith("data:"):
                        payload = line_str[5:].strip()
                        try:
                            parsed = json.loads(payload)
                            if parsed.get("type") == "connected":
                                print(f"[+] Connected! Subscriber ID: {parsed.get('sub_id')}\n")
                            else:
                                action = parsed.get("action", "MUTATION")
                                table = parsed.get("table", "")
                                rec = json.dumps(parsed.get("record", {}))
                                print(f"[{datetime.now().strftime('%H:%M:%S')}] [{action}] {table} :: {rec}")
                        except Exception:
                            print(payload)
        except KeyboardInterrupt:
            print("\n[*] Disconnected from CDC stream.")
        except Exception as e:
            print(f"[!] CDC Stream error: {e}", file=sys.stderr)
            sys.exit(1)


def cmd_snapshot(args):
    tenant_id = args.tenant_id
    action = args.action
    encoded_tenant = urllib.parse.quote(tenant_id, safe="")

    try:
        if action == "create":
            payload = {}
            if getattr(args, "name", None):
                payload["name"] = args.name
            if getattr(args, "branch", None):
                payload["branch_id"] = args.branch
            res = api_post(f"/v1/projects/{encoded_tenant}/snapshots", payload)
            snap = res.get("snapshot", res) if isinstance(res, dict) else {}
            print(f"[OK] Created Database Snapshot:")
            print(f" ID:         {snap.get('id')}")
            print(f" Name:       {snap.get('name')}")
            print(f" Branch:     {snap.get('branch_id')}")
            print(f" LSN:        {snap.get('lsn')}")
            print(f" Created At: {snap.get('created_at')}")
        elif action == "list":
            res = api_get(f"/v1/projects/{encoded_tenant}/snapshots")
            snapshots = res.get("snapshots", []) if isinstance(res, dict) else res
            if not snapshots:
                print(f"No snapshots found for database {tenant_id}.")
                return
            headers = ["SNAPSHOT ID", "NAME", "BRANCH", "LSN", "CREATED AT"]
            rows = []
            for s in snapshots:
                rows.append([
                    s.get("id", ""),
                    s.get("name", ""),
                    s.get("branch_id", ""),
                    s.get("lsn", 0),
                    str(s.get("created_at", ""))[:19]
                ])
            print_table(headers, rows)
        elif action == "restore":
            encoded_snap = urllib.parse.quote(str(args.snapshot_id).strip(), safe="")
            payload = {}
            if getattr(args, "target_branch", None):
                payload["target_branch"] = str(args.target_branch).strip()
            if getattr(args, "engine", None):
                payload["engine"] = str(args.engine).strip().lower()
            res = api_post(f"/v1/projects/{encoded_tenant}/snapshots/{encoded_snap}/restore", payload)
            if getattr(args, "json", False):
                print(json.dumps(res, indent=2))
            else:
                print(f"[OK] Snapshot '{args.snapshot_id}' restore triggered for {tenant_id}:")
                print(json.dumps(res, indent=2))
    except Exception as e:
        print(f"[!] Database snapshot operation failed: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_pitr(args):
    print(
        "[!] Point-in-time recovery (PITR) / WAL rewind is dropped and no longer supported. "
        "Use Mnemon CoW branches (`mnemon branch create`) or snapshots (`mnemon snapshot`) instead.",
        file=sys.stderr,
    )
    sys.exit(2)


def cmd_version(args):
    print("Mnemon CLI v2.0.0 (Dual-Arch: Linux x86_64 / AWS Graviton4 ARM64)")


def normalize_argv(argv: List[str]) -> List[str]:
    """
    Normalizes positional argument inversions so both syntaxes work seamlessly:
      mnemon scale <project_id> get   <==> mnemon scale get <project_id>
      mnemon cdc <project_id> stats   <==> mnemon cdc stats <project_id>
      mnemon snapshot <id> list       <==> mnemon snapshot list <id>
      mnemon pitr <id> timelines      <==> mnemon pitr timelines <id>
    """
    if len(argv) < 3:
        return argv

    new_argv = list(argv)
    subcmd = new_argv[1]

    subcmd_actions = {
        "scale": {"get", "set"},
        "cdc": {"stream", "publish", "stats"},
        "snapshot": {"create", "list"},
        "import": {"start", "status", "cutover"},
        "quantize": {"set", "stats"},
    }

    if subcmd in subcmd_actions:
        actions = subcmd_actions[subcmd]
        if len(new_argv) >= 4 and new_argv[2] not in actions and not new_argv[2].startswith("-"):
            if new_argv[3] in actions:
                new_argv[2], new_argv[3] = new_argv[3], new_argv[2]

    return new_argv


def cmd_man(args):
    try:
        from mnemon.man import print_man_page
    except ImportError:
        try:
            from mnemon_man import print_man_page
        except ImportError:
            print("[!] Mnemon manual provider not found.", file=sys.stderr)
            sys.exit(1)
    print_man_page(args.command)


def cmd_rls(args):
    client = get_client()
    try:
        res = client.create_rls_policy(
            tenant_id=args.tenant_id,
            table=args.table,
            policy_name=args.policy_name,
            expression=args.expression,
            action=args.action,
        )
        print(f"[OK] Configured Row-Level Security (RLS) on '{args.table}':")
        print(f" Tenant:      {args.tenant_id}")
        print(f" Policy:      {res.get('policy_name')}")
        print(f" Status: ACTIVE")
        print(f" SQL:         {res.get('sql')}")
    except Exception as e:
        print(f"[!] Failed to configure RLS policy: {e}", file=sys.stderr)
        sys.exit(1)


def cmd_redis(args):
    client = get_client()
    res = client.redis_command(args.tenant_id, args.command.upper(), *args.args)
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(res, indent=2))
    else:
        print(f"[+] Redis command '{args.command.upper()}' executed on '{args.tenant_id}':")
        print(res.get("result", res))


def cmd_mongo(args):
    flt = {}
    if args.filter:
        try:
            flt = json.loads(args.filter)
        except Exception as e:
            print(f"[!] Invalid JSON for --filter: {e}", file=sys.stderr)
            sys.exit(1)
    client = get_client()
    res = client.mongo_query(args.tenant_id, args.collection, action=args.action, filter=flt)
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(res, indent=2))
    else:
        print(f"[+] MongoDB {args.action} on '{args.collection}' (tenant '{args.tenant_id}'):")
        docs = res.get("documents") or res.get("result") or res
        print(json.dumps(docs, indent=2) if isinstance(docs, (dict, list)) else str(docs))


def cmd_vector(args):
    client = get_client()
    if args.vector_action == "search":
        try:
            vec = json.loads(args.vector) if isinstance(args.vector, str) else args.vector
        except Exception as e:
            print(f"[!] Invalid JSON for vector: {e}", file=sys.stderr)
            sys.exit(1)
        res = client.vector_search(args.tenant_id, args.collection, vector=vec, limit=args.limit, with_payload=True)
        if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
            print(json.dumps(res, indent=2))
        else:
            print(f"[+] Qdrant vector search on '{args.collection}' (tenant '{args.tenant_id}'):")
            hits = res.get("hits") or res.get("result") or []
            headers = ["ID", "SCORE", "PAYLOAD"]
            rows = [[str(h.get("id")), f"{h.get('score', 0):.4f}", json.dumps(h.get("payload", {}))] for h in hits]
            print_table(headers, rows)
    elif args.vector_action == "upsert":
        try:
            pts = json.loads(args.points)
        except Exception as e:
            print(f"[!] Invalid JSON for points: {e}", file=sys.stderr)
            sys.exit(1)
        res = client.vector_upsert(args.tenant_id, args.collection, points=pts)
        print(f"[+] Upserted points into '{args.collection}' (tenant '{args.tenant_id}'): {res.get('status', 'OK')}")


def cmd_sqlite(args):
    client = get_client()
    res = client.sqlite_query(args.tenant_id, args.sql)
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(res, indent=2))
    else:
        print(f"[+] SQLite query on '{args.tenant_id}':")
        rows = res.get("rows", [])
        cols = res.get("columns", [])
        if cols and rows:
            print_table(cols, rows)
        else:
            print(json.dumps(res, indent=2))



def get_metrics_base_url() -> str:
    base = get_base_url()
    if base.endswith("/api"):
        base = base[:-4]
    return base


def metrics_request(path: str) -> Any:
    url = get_metrics_base_url() + path
    token = get_auth_token()
    headers = {"Accept": "application/json", "User-Agent": "nephis-cli/1.0"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
        headers["X-API-Key"] = token
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")
        print(f"[ERROR] {exc.code}: {body}", file=sys.stderr)
        raise SystemExit(1)


def cmd_metrics(args) -> None:
    paths = {
        "catalog": "/v1/metrics/catalog",
        "branches": "/v1/metrics/branches",
        "snapshots": "/v1/metrics/snapshots",
    }
    if args.scope == "project":
        if not args.project_id:
            print("[ERROR] --project-id is required for the project scope", file=sys.stderr)
            raise SystemExit(1)
        path = "/v1/projects/%s/metrics/overview" % urllib.parse.quote(args.project_id, safe="")
    else:
        path = paths[args.scope]
    print(json.dumps(metrics_request(path), indent=2))


def cmd_db_studio(args) -> None:
    client = get_client()
    branch = getattr(args, "branch", None)
    if args.engine == "mysql":
        res = client.mysql_tables(args.project_id, branch=branch) if args.schema else client.mysql_query(args.project_id, args.query, branch=branch)
    elif args.engine == "sqlite":
        res = client.sqlite_tables(args.project_id, branch=branch) if args.schema else client.project_sqlite_query(args.project_id, args.query, branch=branch)
    elif args.engine == "mongodb":
        res = client.mongodb_collections(args.project_id, branch=branch) if args.schema else client.mongodb_query(args.project_id, args.query, branch=branch)
    elif args.engine == "redis":
        res = client.project_redis_command(args.project_id, args.query, branch=branch)
    elif args.engine == "qdrant":
        res = client.qdrant_collections(args.project_id, branch=branch) if args.schema else client.qdrant_query(args.project_id, query=args.query, branch=branch)
    else:
        print(f"Unsupported engine: {args.engine}", file=sys.stderr)
        raise SystemExit(1)
    print(json.dumps(res, indent=2))



def cmd_doctor(args) -> None:
    from nephis.auth import resolve_api_key, resolve_base_url
    from nephis.diagnostics import render_doctor_text, run_doctor

    base_url = resolve_base_url()
    api_key = resolve_api_key() or ""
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


def cmd_logs(args) -> None:
    from nephis.auth import resolve_api_key, resolve_base_url
    from nephis.diagnostics import fetch_recent_logs
    from nephis._obs import render_logs_text

    base_url = resolve_base_url()
    api_key = resolve_api_key() or ""
    data = fetch_recent_logs(
        base_url,
        api_key,
        project=getattr(args, "project_opt", None) or getattr(args, "project", None),
        limit=getattr(args, "limit", None),
        service="mnemon",
    )
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(data, indent=2))
    else:
        print(render_logs_text(data))


def main():
    sys.argv = normalize_argv(sys.argv)
    parser = argparse.ArgumentParser(
        prog="mnemon",
        description="Mnemon Serverless PostgreSQL CLI",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
AI AGENT QUICKSTART WORKFLOW:
  1. List active database tenants:
     $ mnemon list

  2. Fork an zero-copy branch in :
     $ mnemon branch prod-db staging --parent main

  3. Execute SQL query on the branch:
     $ mnemon sql prod-db "SELECT count(*) FROM users;" --branch staging

  4. Read full Linux-style manual pages:
     $ mnemon man
     $ mnemon man branch
""",
    )
    try:
        from mnemon import __version__ as _CLI_VERSION
    except Exception:
        _CLI_VERSION = "1.1.1"
    parser.add_argument("--version", action="version", version=f"%(prog)s {_CLI_VERSION}")
    from nephis._obs import apply_cli_global_flags, format_cli_error
    cleaned_argv, _gflags = apply_cli_global_flags(sys.argv[1:])
    sys.argv = [sys.argv[0]] + cleaned_argv

    parser.add_argument("--verbose", action="store_true", help="Print verbose request/response traces to stderr")
    parser.add_argument("--debug", action="store_true", help="Print full debug diagnostics to stderr")
    parser.add_argument("--json", action="store_true", help="Output raw JSON where supported")
    json_parent = argparse.ArgumentParser(add_help=False)
    json_parent.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="Output raw JSON where supported")
    json_parent.add_argument("--verbose", action="store_true", default=argparse.SUPPRESS, help="Verbose debug trace")
    json_parent.add_argument("--debug", action="store_true", default=argparse.SUPPRESS, help="Full debug trace")
    subparsers = parser.add_subparsers(dest="subcommand", required=True)

    # mnemon man
    p_man = subparsers.add_parser("man", help="Display Linux-style manual pages for commands and arguments")
    p_man.add_argument("command", nargs="?", default=None, help="Target command to inspect (e.g. branch, sql, cdc, create)")
    p_man.set_defaults(func=cmd_man)

    # mnemon rls <tenant_id> <table> [--policy-name <name>] [--expression <expr>] [--action <act>]
    p_rls = subparsers.add_parser("rls", help="Configure PostgreSQL Row-Level Security (RLS) tenant isolation policies")
    p_rls.add_argument("tenant_id", help="Tenant or project identifier")
    p_rls.add_argument("table", help="Database table to secure with RLS")
    p_rls.add_argument("--policy-name", help="Custom policy name")
    p_rls.add_argument("--expression", help="RLS SQL check expression")
    p_rls.add_argument("--action", default="ALL", choices=["SELECT", "INSERT", "UPDATE", "DELETE", "ALL"], help="SQL action (default: ALL)")
    p_rls.set_defaults(func=cmd_rls)

    # mnemon list
    p_list = subparsers.add_parser("list", parents=[json_parent], help="List all managed database tenants")
    p_list.set_defaults(func=cmd_list)

    # mnemon create <tenant_id>
    p_create = subparsers.add_parser(
        "create",
        parents=[json_parent],
        help="Provision a new tenant database",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
EXAMPLES:
  # Provision a standard PostgreSQL 16 cluster:
  $ mnemon create my-app-db --memory-mb 512 --vcpus 2

  # Provision on custom port with JSON output:
  $ mnemon create test-db --port 5433 --json
""",
    )
    p_create.add_argument("tenant_id", help="Unique tenant identifier")
    p_create.add_argument("--engine", default="postgres", choices=["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"], help="Database engine (default: postgres)")
    p_create.add_argument("--memory-mb", type=int, default=256, help="Memory limit in MB (default: 256)")
    p_create.add_argument("--expires-at", dest="expires_at", default=None, help="Optional RFC3339 UTC expiration timestamp for ephemeral DB reaping")
    p_create.add_argument("--ttl-seconds", dest="ttl_seconds", type=int, default=None, help="Optional TTL in seconds for ephemeral DB reaping")
    p_create.add_argument("--vcpus", type=int, default=2, help="vCPU quota")
    p_create.add_argument("--port", type=int, default=0, help="Custom port (0 = auto)")
    p_create.set_defaults(func=cmd_create)

    # mnemon freeze <tenant_id>
    p_freeze = subparsers.add_parser("freeze", help="Freeze tenant into 0.0%% CPU scale-to-zero")
    p_freeze.add_argument("tenant_id", help="Tenant identifier")
    p_freeze.set_defaults(func=cmd_freeze)

    # mnemon resume <tenant_id>
    p_resume = subparsers.add_parser("resume", help="Wake tenant from scale-to-zero stasis (wakeup latency: Not measured, no fixed figure published)")
    p_resume.add_argument("tenant_id", help="Tenant identifier")
    p_resume.set_defaults(func=cmd_resume)

    # mnemon branch <tenant_id> <new_branch> [--parent main]
    p_branch = subparsers.add_parser(
        "branch",
        help="Create CoW reflink branch",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
EXAMPLES:
  # Fork a staging branch from main (0 initial disk allocated; branch-creation latency: Not measured, no fixed figure published):
  $ mnemon branch prod-db staging --parent main

  # Fork a branch for an autonomous PR test:
  $ mnemon branch my-app feat-auth-migration --parent main

  # Fork from historical LSN barrier:
  $ mnemon branch prod-db recovery-branch --parent main --lsn 0/16B38D8
""",
    )
    p_branch.add_argument("tenant_id", help="Tenant identifier")
    p_branch.add_argument("new_branch", help="New branch identifier")
    p_branch.add_argument("--parent", default="main", help="Parent branch (default: main)")
    p_branch.add_argument("--engine", default="postgres", choices=["postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant"], help="Database engine (default: postgres)")
    p_branch.add_argument("--lsn", type=lambda x: int(x, 0), default=0, help="Target LSN")
    p_branch.add_argument("--isolation-mode", choices=["logical", "process"], default=None, help="Branch isolation mode (logical or process; free tier restricted to logical)")
    p_branch.set_defaults(func=cmd_branch)

    # mnemon redis <tenant_id> <command> [args...]
    p_redis = subparsers.add_parser("redis", help="Execute atomic Redis command via Unix socket or TCP bridge")
    p_redis.add_argument("tenant_id", help="Tenant identifier")
    p_redis.add_argument("command", help="Redis command (GET, SET, INCR, HSET, EXPIRE, etc.)")
    p_redis.add_argument("args", nargs="*", help="Arguments for the command")
    p_redis.set_defaults(func=cmd_redis)

    # mnemon mongo <tenant_id> <collection> [--action find] [--filter JSON]
    p_mongo = subparsers.add_parser("mongo", help="Query or mutate MongoDB collection with WiredTiger B-Tree storage")
    p_mongo.add_argument("tenant_id", help="Tenant identifier")
    p_mongo.add_argument("collection", help="Target collection")
    p_mongo.add_argument("--action", default="find", choices=["find", "findOne", "insertOne", "insertMany", "aggregate", "count"], help="Action to execute")
    p_mongo.add_argument("--filter", default="{}", help="Filter query JSON string")
    p_mongo.set_defaults(func=cmd_mongo)

    # mnemon vector <tenant_id> <collection> {search,upsert}
    p_vector = subparsers.add_parser("vector", help="SIMD-accelerated HNSW vector operations on Qdrant")
    p_vec_sub = p_vector.add_subparsers(dest="vector_action", required=True)
    p_vec_srch = p_vec_sub.add_parser("search", help="Execute HNSW vector similarity search")
    p_vec_srch.add_argument("tenant_id", help="Tenant identifier")
    p_vec_srch.add_argument("collection", help="Vector collection name")
    p_vec_srch.add_argument("vector", help="JSON array of float embeddings (e.g. '[0.1, 0.2, ...]')")
    p_vec_srch.add_argument("--limit", type=int, default=10, help="Max results to return (default: 10)")

    p_vec_ups = p_vec_sub.add_parser("upsert", help="Upsert vector points into collection")
    p_vec_ups.add_argument("tenant_id", help="Tenant identifier")
    p_vec_ups.add_argument("collection", help="Vector collection name")
    p_vec_ups.add_argument("points", help="JSON array of points: '[{\"id\": 1, \"vector\": [...], \"payload\": {...}}]'")
    p_vector.set_defaults(func=cmd_vector)

    # mnemon sqlite <tenant_id> <sql>
    p_sqlite = subparsers.add_parser("sqlite", help="Execute embedded SQL on zero-daemon SQLite branch")
    p_sqlite.add_argument("tenant_id", help="Tenant identifier")
    p_sqlite.add_argument("sql", help="SQL query to execute")
    p_sqlite.set_defaults(func=cmd_sqlite)

    # mnemon promote <tenant_id> <branch>
    p_promote = subparsers.add_parser("promote", help="Promote a preview branch to primary root (destructive: supersedes previous primary; billable)")
    p_promote.add_argument("tenant_id", help="Tenant identifier")
    p_promote.add_argument("branch", help="Branch identifier to promote")
    p_promote.set_defaults(func=cmd_promote)

    # mnemon pooler <tenant_id> [--mode transaction|session] [--max-size N]
    p_pooler = subparsers.add_parser("pooler", help="Inspect PgBouncer connection pooler (POST update returns 501; operator reload)")
    p_pooler.add_argument("tenant_id", help="Tenant identifier")
    p_pooler.add_argument("--mode", choices=["transaction", "session"], help="Pooling mode")
    p_pooler.add_argument("--max-size", type=int, help="Maximum pool connections")
    p_pooler.set_defaults(func=cmd_pooler)

    # mnemon scale <project_id> {get,set} (Aurora Serverless v2 ACUs)
    p_scale = subparsers.add_parser("scale", help="Inspect or update Aurora Serverless v2 ACU capacity scaling")
    p_scale_sub = p_scale.add_subparsers(dest="action", required=True)
    p_sc_get = p_scale_sub.add_parser("get", help="Inspect ACU limits and scale-to-zero status")
    p_sc_get.add_argument("project_id", help="Database project / tenant identifier")

    p_sc_set = p_scale_sub.add_parser("set", help="Configure ACU autoscaling limits and warm buffer")
    p_sc_set.add_argument("project_id", help="Database project / tenant identifier")
    p_sc_set.add_argument("--min-acu", type=float, help="Minimum ACU capacity (0.0 for scale-to-zero, >=1.0 for warm buffer)")
    p_sc_set.add_argument("--max-acu", type=float, help="Maximum ACU capacity burst limit (e.g. 1.0, 16.0, 128.0)")
    stz_grp = p_sc_set.add_mutually_exclusive_group()
    stz_grp.add_argument("--scale-to-zero", dest="scale_to_zero", action="store_true", default=None, help="Enable automatic scale-to-zero when idle")
    stz_grp.add_argument("--no-scale-to-zero", dest="scale_to_zero", action="store_false", default=None, help="Keep compute permanently warm (Pro/Enterprise)")
    p_sc_set.add_argument("--idle-suspend", type=int, help="Seconds before idle suspension (default: 300)")
    p_sc_set.add_argument("--tier", choices=["free", "pro", "enterprise"], help="Subscription tier for validation")
    p_scale.set_defaults(func=cmd_scaling)

    # mnemon cdc <project_id> {stream,publish,stats}
    p_cdc = subparsers.add_parser("cdc", help="Lethe Real-time Change Data Capture (CDC) streaming and introspection")
    p_cdc_sub = p_cdc.add_subparsers(dest="action", required=True)
    p_cdc_stream = p_cdc_sub.add_parser("stream", help="Stream live row mutations over real-time SSE stream")
    p_cdc_stream.add_argument("project_id", help="Database project / tenant identifier")
    p_cdc_stream.add_argument("--table", default="*", help="Filter by table name (default: *)")
    p_cdc_stream.add_argument("--action", dest="event_action", default="*", help="Filter by action (INSERT, UPDATE, DELETE, default: *)")
    p_cdc_stream.add_argument("--replay-since", type=int, help="Optional LSN to replay missed events from buffer")
    p_cdc_stats = p_cdc_sub.add_parser("stats", help="Inspect real-time CDC throughput, buffer utilization, and subscriber count")
    p_cdc_stats.add_argument("project_id", help="Database project / tenant identifier")
    p_cdc.set_defaults(func=cmd_cdc)

    # mnemon tables <tenant_id>
    p_tables = subparsers.add_parser("tables", help="Inspect schema tables and columns")
    p_tables.add_argument("tenant_id", help="Tenant identifier")
    p_tables.set_defaults(func=cmd_tables)

    # mnemon ext <tenant_id> <action> [name]
    p_ext = subparsers.add_parser("ext", help="Manage PostgreSQL extensions (vector, pg_search, postgis)")
    p_ext.add_argument("tenant_id", help="Tenant identifier")
    p_ext.add_argument("action", choices=["list", "enable", "disable"], help="Action to perform")
    p_ext.add_argument("name", nargs="?", default="", help="Extension name (for enable/disable)")
    p_ext.set_defaults(func=cmd_extensions)

    # mnemon slow-queries <tenant_id>
    p_slow = subparsers.add_parser("slow-queries", help="Inspect slow query diagnostics and cache hit rates")
    p_slow.add_argument("tenant_id", help="Tenant identifier")
    p_slow.set_defaults(func=cmd_slow_queries)

    # mnemon reset <tenant_id> <branch>
    p_reset = subparsers.add_parser("reset", help="One-click branch reset to parent state")
    p_reset.add_argument("tenant_id", help="Tenant identifier")
    p_reset.add_argument("branch", help="Branch ID to reset")
    p_reset.set_defaults(func=cmd_reset)

    # mnemon search <tenant_id> <table> <query> [--columns id,title,content]
    p_search = subparsers.add_parser("search", help="BM25 / tsvector full-text search on a table")
    p_search.add_argument("tenant_id", help="Tenant identifier")
    p_search.add_argument("table", help="Table to search")
    p_search.add_argument("query", help="Search query string")
    p_search.add_argument("--columns", default=None, help="Comma-separated columns to include (default: all)")
    p_search.set_defaults(func=cmd_search)

    # mnemon branches [--tenant <id>]
    p_branches = subparsers.add_parser("branches", help="List all database branches")
    p_branches.add_argument("--tenant", default=None, help="Filter by tenant ID")
    p_branches.set_defaults(func=cmd_branches)

    # mnemon sql <tenant_id> "<query>"
    p_sql = subparsers.add_parser("sql", help="Execute SQL on tenant or project database (postgres, mysql, sqlite)")
    p_sql.add_argument("tenant_id", help="Tenant or project identifier")
    p_sql.add_argument("query", help="SQL query")
    p_sql.add_argument("--project", action="store_true", help="Route to unified POST /v1/projects/{id}/sql (postgres, mysql, sqlite)")
    p_sql.add_argument("--branch", default=None, help="Optional branch name")
    p_sql.add_argument("--branch-id", dest="branch_id", default=None, help="Optional branch_id alias")
    p_sql.set_defaults(func=cmd_sql)

    # mnemon psql <tenant_id>
    p_psql = subparsers.add_parser("psql", help="Open interactive psql console through L4 Proxy")
    p_psql.add_argument("tenant_id", help="Tenant identifier")
    p_psql.add_argument("--user", default="postgres", help="Database user")
    p_psql.set_defaults(func=cmd_psql)

    # mnemon stats <tenant_id>
    p_stats = subparsers.add_parser("stats", help="Show tenant Cgroups and scaling stats")
    p_stats.add_argument("tenant_id", help="Tenant identifier")
    p_stats.set_defaults(func=cmd_stats)

    
    # mnemon whoami
    p_whoami = subparsers.add_parser("whoami", help="Display account identity and tier")
    p_whoami.set_defaults(func=cmd_whoami)

    # mnemon plans
    p_plans = subparsers.add_parser("plans", help="List SaaS subscription tiers")
    p_plans.set_defaults(func=cmd_plans)

    # mnemon login <api_key>
    p_login = subparsers.add_parser("login", help="Authenticate CLI with an API key")
    p_login.add_argument("api_key", help="Mnemon API key")
    p_login.set_defaults(func=cmd_login)

    # mnemon claim <tenant_id> <claim_token>
    p_claim = subparsers.add_parser("claim", help="Claim an anonymous tenant")
    p_claim.add_argument("tenant_id", help="Tenant identifier")
    p_claim.add_argument("claim_token", help="Claim token")
    p_claim.set_defaults(func=cmd_claim)

    # mnemon studio
    p_studio = subparsers.add_parser("studio", help="Web Studio management console")
    p_studio.set_defaults(func=cmd_studio)

    # mnemon mcp
    p_mcp = subparsers.add_parser("mcp", help="Output MCP server config")
    p_mcp.set_defaults(func=cmd_mcp)

    # mnemon sdk
    p_sdk = subparsers.add_parser("sdk", help="Display SDK quick-start documentation")
    p_sdk.set_defaults(func=cmd_sdk)

    # mnemon version
    p_ver = subparsers.add_parser("version", help="Print CLI version")
    p_ver.set_defaults(func=cmd_version)

    # mnemon snapshot <tenant_id> {create,list}
    p_snap = subparsers.add_parser("snapshot", help="Manage point-in-time database cluster snapshots")
    p_snap_sub = p_snap.add_subparsers(dest="action", required=True)
    p_snap_create = p_snap_sub.add_parser("create", help="Create a point-in-time database snapshot")
    p_snap_create.add_argument("tenant_id", help="Tenant or project identifier")
    p_snap_create.add_argument("--name", help="Snapshot name")
    p_snap_create.add_argument("--branch", default="main", help="Source branch (default: main)")
    p_snap_list = p_snap_sub.add_parser("list", help="List all snapshots for a tenant")
    p_snap_list.add_argument("tenant_id", help="Tenant or project identifier")
    p_snap_restore = p_snap_sub.add_parser("restore", help="Restore a snapshot (POST /v1/projects/{id}/snapshots/{snapshot_id}/restore)")
    p_snap_restore.add_argument("tenant_id", help="Tenant or project identifier")
    p_snap_restore.add_argument("snapshot_id", help="Snapshot identifier to restore")
    p_snap_restore.add_argument("--target-branch", dest="target_branch", help="Optional target branch name")
    p_snap_restore.add_argument("--engine", choices=["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"], help="Optional database engine")
    p_snap_restore.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_snap.set_defaults(func=cmd_snapshot)

    # mnemon admin
    p_adm = subparsers.add_parser("admin", help="Administrative fleet and tenant governance")
    p_adm_sub = p_adm.add_subparsers(dest="admin_action", required=True)
    p_adm_fleet = p_adm_sub.add_parser("fleet", help="Show global cluster fleet overview")
    p_adm_tenants = p_adm_sub.add_parser("tenants", help="List all tenant database clusters")
    p_adm_quar = p_adm_sub.add_parser("quarantine", help="Quarantine and freeze tenant database")
    p_adm_quar.add_argument("target_id", help="Tenant or Project ID")
    p_adm_unquar = p_adm_sub.add_parser("unquarantine", help="Unfreeze and restore tenant database")
    p_adm_unquar.add_argument("target_id", help="Tenant or Project ID")
    p_adm_kill = p_adm_sub.add_parser("kill-query", help="Terminate active query/operation (pid for Postgres/MySQL, op_id for MongoDB, client_id for Redis)")
    p_adm_kill.add_argument("project_id", nargs="?", default=None, help="Target project ID")
    p_adm_kill.add_argument("pid", nargs="?", type=int, default=None, help="Backend PostgreSQL/MySQL PID")
    p_adm_kill.add_argument("--pid", dest="pid_flag", type=int, default=None, help="Backend PostgreSQL/MySQL PID")
    p_adm_kill.add_argument("--op-id", dest="op_id", default=None, help="MongoDB operation ID (op_id)")
    p_adm_kill.add_argument("--client-id", dest="client_id", default=None, help="Redis client ID (client_id)")
    p_adm_kill.add_argument("--branch", default=None, help="Optional branch name")
    p_adm_kill.add_argument("--engine", choices=["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"], default=None, help="Optional database engine")
    p_adm_kill.add_argument("--query-id", dest="query_id", default=None, help="Optional query identifier")
    p_adm_kill.add_argument("--duration-sec", dest="duration_sec", type=float, default=None, help="Kill queries exceeding duration in seconds")
    p_adm_kill.add_argument("--json", action="store_true", help="Emit raw JSON")
    p_adm_reap = p_adm_sub.add_parser("reap-branches", help="Reap stale ephemeral preview branches")
    p_adm.set_defaults(func=cmd_admin)

    # mnemon lineage <project_id>
    p_lineage = subparsers.add_parser("lineage", help="Display visual DAG tree of branch ancestry")
    p_lineage.add_argument("project_id", help="Database project / tenant identifier")
    p_lineage.set_defaults(func=cmd_lineage)

    # mnemon advisor <project_id>
    p_adv = subparsers.add_parser("advisor", help="Slow query circuit breaker and index recommendations")
    p_adv.add_argument("project_id", help="Database project / tenant identifier")
    p_adv.set_defaults(func=cmd_advisor)

    # mnemon import <project_id> {start,status,cutover}
    p_imp = subparsers.add_parser("import", help="Zero-downtime database importer from Neon/Supabase (billable: credit-metered)")
    p_imp_sub = p_imp.add_subparsers(dest="action", required=True)
    p_imp_start = p_imp_sub.add_parser("start", help="Start continuous live replication from external database")
    p_imp_start.add_argument("project_id", help="Target project identifier")
    p_imp_start.add_argument("--source", required=True, help="External PostgreSQL connection URI (postgres://...)")
    p_imp_stat = p_imp_sub.add_parser("status", help="Inspect import progress and replication lag")
    p_imp_stat.add_argument("project_id", help="Target project identifier")
    p_imp_cut = p_imp_sub.add_parser("cutover", help="Issue 1-click cutover signal")
    p_imp_cut.add_argument("project_id", help="Target project identifier")
    p_imp.set_defaults(func=cmd_import)

    # mnemon quantize <project_id> {set,stats}
    p_quant = subparsers.add_parser("quantize", help="pgvector + HNSW-PQ vector quantization and disk-spill indexing")
    p_quant_sub = p_quant.add_subparsers(dest="action", required=True)
    p_quant_set = p_quant_sub.add_parser("set", help="Configure vector quantization on a table column")
    p_quant_set.add_argument("project_id", help="Target project identifier")
    p_quant_set.add_argument("--table", default="documents", help="Table name (default: documents)")
    p_quant_set.add_argument("--column", default="embedding", help="Vector column (default: embedding)")
    p_quant_set.add_argument("--dimensions", type=int, default=1536, help="Vector dimensions (default: 1536)")
    p_quant_set.add_argument("--type", choices=["PQ", "SQ8"], default="PQ", help="Quantization type (default: PQ)")
    p_quant_set.add_argument("--disk-spill", action=argparse.BooleanOptionalAction, default=True, help="Enable disk-backed memory spill")
    p_quant_stats = p_quant_sub.add_parser("stats", help="Inspect active vector compression and memory metrics")
    p_quant_stats.add_argument("project_id", help="Target project identifier")
    p_quant.set_defaults(func=cmd_quantize)

    p_metrics = subparsers.add_parser("metrics", help="Query provider metrics with value, unit, timestamp and source")
    p_metrics.add_argument("scope", choices=['catalog', 'branches', 'snapshots', 'project'], help="Metrics view")
    p_metrics.add_argument("--project-id", default="", help='project ID for the project scope')
    p_metrics.set_defaults(func=cmd_metrics)

    p_studio = subparsers.add_parser("db-studio", help="Run 6-DB Studio queries or inspect schemas/collections")
    p_studio.add_argument("engine", choices=["mysql", "sqlite", "mongodb", "redis", "qdrant"], help="Database engine")
    p_studio.add_argument("project_id", help="Mnemon project ID")
    p_studio.add_argument("--query", "-q", default="", help="Query or command to execute")
    p_studio.add_argument("--schema", action="store_true", help="List tables or collections instead of executing a query")
    p_studio.add_argument("--branch", help="Optional branch name")
    p_studio.set_defaults(func=cmd_db_studio)

    p_doctor = subparsers.add_parser("doctor", aliases=["api-check"], help="Run 7-step non-admin, zero-credit API diagnostics")
    p_doctor.add_argument("--refresh", action="store_true", help="Bypass readiness cache (?refresh=1)")
    p_doctor.add_argument("--include-endpoints", action="store_true", help="Include /v1/endpoints catalog")
    p_doctor.add_argument("--strict", action="store_true", help="Exit 1 on DEGRADED as well as FAIL")
    p_doctor.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_doctor.set_defaults(func=cmd_doctor)

    p_logs = subparsers.add_parser("logs", parents=[json_parent], help="Fetch recent tenant-scoped gateway logs (GET /api/v1/logs/recent)")
    p_logs.add_argument("project", nargs="?", default=None, help="Project slug or ID")
    p_logs.add_argument("--project", "-p", dest="project_opt", default=None, help="Project slug or ID")
    p_logs.add_argument("--limit", "-n", type=int, default=50, help="Maximum number of log entries")
    p_logs.set_defaults(func=cmd_logs)


    args = parser.parse_args()

    # Capability gate: these commands call documented 501/503 routes or SDK
    # methods that raise NotImplementedError. Fail closed with an honest error.
    disabled_funcs = {
        "cmd_search", "cmd_import",
        "cmd_pooler",
    }
    if getattr(args.func, "__name__", "") in disabled_funcs:
        print(
            "ERROR: this capability is not enabled on the current deployment "
            "(501/503 or unimplemented). Do not rely on it for a purchase decision.",
            file=sys.stderr,
        )
        raise SystemExit(2)

    as_json = bool(getattr(args, "json", False) or _gflags.get("json", False))
    try:
        args.func(args)
    except Exception as exc:
        if isinstance(exc, SystemExit):
            raise
        if hasattr(exc, "status_code") or hasattr(exc, "request_id"):
            print(format_cli_error(exc, service="mnemon", as_json=as_json), file=sys.stderr)
            raise SystemExit(1)
        raise


if __name__ == "__main__":
    main()
