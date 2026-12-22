#!/usr/bin/env python3
"""
================================================================================
  ESCHATON CONTROL PLANE UNIFIED CLI (eschatonctl)
  Full Multi-Tier Control: Tier 1 (Nginx) -> Tier 2 (Gateway) -> Tier 3 (Brain)
================================================================================
"""

import sys
import os
import json
import time
import argparse
import ssl

import urllib.request
import urllib.error


def _build_ssl_context() -> ssl.SSLContext:
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context()


_DEFAULT_SSL_CTX = _build_ssl_context()


def _resolve_verify():
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ca_bundle
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return False
    return True


try:
    import requests as _requests
    _requests_session = _requests.Session()
    _requests_session.verify = _resolve_verify()
except Exception:
    _requests_session = None


def _urlopen(req, timeout, **kwargs):
    kwargs.setdefault("context", _DEFAULT_SSL_CTX)
    return urllib.request.urlopen(req, timeout=timeout, **kwargs)


import socket
import uuid
from datetime import datetime, timezone

if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

# --- Configuration & Credentials ---
GATEWAY_URL = os.getenv("ESCHATON_GATEWAY_URL", "https://nephis.theeducode.com")
PORTAL_URL = os.getenv("ESCHATON_PORTAL_URL", "https://compiler.theeducode.com")
ADMIN_KEY = os.getenv("ESCHATON_ADMIN_KEY", "").strip()
MASTER_KEY = os.getenv("ESCHATON_MASTER_KEY", "").strip()
DEFAULT_API_KEY = (os.getenv("ESCHATON_API_KEY") or os.getenv("NEPHIS_API_KEY") or "").strip()

AWS_PROFILE = os.getenv("AWS_PROFILE", "sujit2")
AWS_REGION = os.getenv("AWS_REGION", "ap-south-1")
AWS_INSTANCE_ID = os.getenv("ESCHATON_INSTANCE_ID", "i-006d576ab903ac02e")

# --- Safe Terminal Formatting (Compatible with all Windows CodePages) ---
class Colors:
    HEADER = '\033[95m'
    BLUE = '\033[94m'
    CYAN = '\033[96m'
    GREEN = '\033[92m'
    WARNING = '\033[93m'
    FAIL = '\033[91m'
    BOLD = '\033[1m'
    UNDERLINE = '\033[4m'
    DIM = '\033[2m'
    END = '\033[0m'

def colorize(text, color):
    # Disable color if stdout is piped or non-tty
    if not sys.stdout.isatty():
        return str(text)
    return f"{color}{text}{Colors.END}"

def print_header(title):
    print(colorize(f"\n[*] {title}", Colors.BOLD + Colors.CYAN))
    print(colorize("-" * 72, Colors.DIM))

def print_success(msg):
    print(colorize(f"[+] {msg}", Colors.GREEN))

def print_error(msg):
    print(colorize(f"[-] {msg}", Colors.FAIL), file=sys.stderr)

def print_warning(msg):
    print(colorize(f"[!] {msg}", Colors.WARNING))

def require_admin_key(master=False):
    key = MASTER_KEY if master else ADMIN_KEY
    env_name = "ESCHATON_MASTER_KEY" if master else "ESCHATON_ADMIN_KEY"
    if not key:
        print_error(f"Set {env_name} to use this administrative command.")
        return None
    return key

def require_api_key(key=None):
    resolved = (key or DEFAULT_API_KEY or "").strip()
    if not resolved:
        print_error("Set ESCHATON_API_KEY (or a scoped NEPHIS_API_KEY), or pass --key.")
        sys.exit(1)
    return resolved

# --- HTTP Helpers ---
def http_get(url, headers=None, timeout=30):
    req_headers = {"User-Agent": "Eschaton-CLI/2.0"}
    if headers:
        req_headers.update(headers)
    try:
        import requests
        if _requests_session is None:
            raise ImportError("requests unavailable")
        return _requests_session.get(url, headers=req_headers, timeout=timeout)
    except Exception as e:
        import urllib.request
        import urllib.error
        req = urllib.request.Request(url, headers=req_headers)
        class DummyResp:
            def __init__(self, status_code, text, resp_headers=None):
                self.status_code = status_code
                self.text = text
                self.headers = resp_headers or {}
            def json(self):
                return json.loads(self.text)

        try:
            with _urlopen(req, timeout=timeout) as resp:
                data = resp.read().decode('utf-8')
                return DummyResp(resp.status, data, dict(resp.headers))
        except urllib.error.HTTPError as he:
            err_data = he.read().decode('utf-8', errors='replace')
            return DummyResp(he.code, err_data, dict(he.headers) if he.headers else {})
        except Exception as ue:
            raise RuntimeError(f"HTTP GET failed: {ue}")

def http_post(url, json_data, headers=None, timeout=15):
    req_headers = {'Content-Type': 'application/json', "User-Agent": "Eschaton-CLI/2.0"}
    if headers:
        req_headers.update(headers)
    if url.rstrip("/").endswith("/v1/execute") and not req_headers.get("Idempotency-Key"):
        req_headers["Idempotency-Key"] = str(uuid.uuid4())
    try:
        import requests
        if _requests_session is None:
            raise ImportError("requests unavailable")
        return _requests_session.post(url, json=json_data, headers=req_headers, timeout=timeout)
    except Exception as e:
        import urllib.request
        import urllib.error
        data = json.dumps(json_data).encode('utf-8')
        req = urllib.request.Request(url, data=data, headers=req_headers)
        class DummyResp:
            def __init__(self, status_code, text, resp_headers=None):
                self.status_code = status_code
                self.text = text
                self.headers = resp_headers or {}
            def json(self):
                return json.loads(self.text)

        try:
            with _urlopen(req, timeout=timeout) as resp:
                return DummyResp(resp.status, resp.read().decode('utf-8'), dict(resp.headers))
        except urllib.error.HTTPError as he:
            return DummyResp(he.code, he.read().decode('utf-8', errors='replace'), dict(he.headers) if he.headers else {})

        try:
            with _urlopen(req, timeout=timeout) as resp:
                res_text = resp.read().decode('utf-8')
                return DummyResp(resp.status, res_text)
        except urllib.error.HTTPError as he:
            err_data = he.read().decode('utf-8', errors='replace')
            return DummyResp(he.code, err_data)
        except Exception as ue:
            raise RuntimeError(f"HTTP POST failed: {ue}")

# --- AWS SSM Helper for Host-Level Actions (Nginx reload, Docker logs) ---
_ssm_client = None
def get_ssm_client():
    global _ssm_client
    if _ssm_client is None:
        try:
            import boto3
            session = boto3.Session(profile_name=AWS_PROFILE, region_name=AWS_REGION)
            _ssm_client = session.client("ssm")
        except Exception as e:
            try:
                import boto3
                session = boto3.Session(region_name=AWS_REGION)
                _ssm_client = session.client("ssm")
            except Exception:
                raise RuntimeError(f"Failed to initialize AWS SSM client: {e}")
    return _ssm_client

def run_host_command(commands, desc="Executing command on host", timeout=30):
    ssm = get_ssm_client()
    if isinstance(commands, str):
        commands = [commands]
    
    response = ssm.send_command(
        InstanceIds=[AWS_INSTANCE_ID],
        DocumentName="AWS-RunShellScript",
        Parameters={"commands": commands}
    )
    cmd_id = response["Command"]["CommandId"]
    
    start = time.time()
    time.sleep(1.5)
    while time.time() - start < timeout:
        try:
            res = ssm.get_command_invocation(CommandId=cmd_id, InstanceId=AWS_INSTANCE_ID)
            status = res["Status"]
            if status in ["Success", "Failed", "TimedOut", "Cancelled"]:
                if status == "Success":
                    return res.get("StandardOutputContent", "")
                else:
                    err = res.get("StandardErrorContent", "") or res.get("StandardOutputContent", "")
                    raise RuntimeError(f"Host command failed with status {status}: {err}")
        except ssm.exceptions.InvocationDoesNotExist:
            pass
        time.sleep(1)
    raise TimeoutError(f"Host command timed out after {timeout} seconds")

# ==============================================================================
# COMMAND IMPLEMENTATIONS
# ==============================================================================

# ----------------- GLOBAL STATUS -----------------
def cmd_status(args):
    import urllib.parse as _up

    print_header("Eschaton Multi-Tier Fleet Status")

    status_summary = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "nginx": {},
        "gateway": {},
        "readyz": {},
        "brain": {},
    }
    any_failed = False

    # 1. Tier 1: TLS Edge check using configured GATEWAY_URL
    parsed_gw = _up.urlparse(GATEWAY_URL)
    gw_host = parsed_gw.hostname or "eschaton.theeducode.com"
    gw_port = parsed_gw.port or (443 if parsed_gw.scheme == "https" else 80)
    if parsed_gw.scheme == "https":
        try:
            ctx = ssl.create_default_context()
            with socket.create_connection((gw_host, gw_port), timeout=4) as sock:
                with ctx.wrap_socket(sock, server_hostname=gw_host) as ssock:
                    cert = ssock.getpeercert()
                    expiry = cert.get('notAfter')
                    status_summary["nginx"] = {"status": "ONLINE", "host": gw_host, "ssl_expiry": expiry}
                    print(f"[{colorize('TIER 1 - TLS', Colors.BOLD)}]     "
                          f"Edge Proxy ({gw_host}): {colorize('ONLINE', Colors.GREEN)} (Valid until {expiry})")
        except Exception as e:
            any_failed = True
            status_summary["nginx"] = {"status": "ERROR", "host": gw_host, "error": str(e)}
            print(f"[{colorize('TIER 1 - TLS', Colors.BOLD)}]     "
                  f"Edge Proxy ({gw_host}): {colorize('ERROR', Colors.FAIL)} ({e})")
    else:
        status_summary["nginx"] = {"status": "SKIPPED", "reason": "non-HTTPS gateway URL"}

    # 2. Tier 2: Gateway /healthz & /readyz
    try:
        resp = http_get(f"{GATEWAY_URL}/healthz", timeout=4)
        if resp.status_code == 200:
            try:
                data = resp.json()
            except Exception:
                data = {"status": "UNVERIFIED", "raw": resp.text.strip()[:60]}
            status_summary["gateway"] = data
            reported = str(data.get("status", "UNVERIFIED")).upper()
            healthy = reported in ("OK", "HEALTHY", "ONLINE")
            if not healthy:
                any_failed = True
            print(f"[{colorize('TIER 2 - HEALTHZ', Colors.BOLD)}] "
                  f"Gateway Health: {colorize(('HEALTHY' if healthy else reported), (Colors.GREEN if healthy else Colors.FAIL))} "
                  f"(status={reported}, brain={data.get('upstream_brain', '—')}, langs={data.get('supported_languages_count', '—')})")
        else:
            any_failed = True
            status_summary["gateway"] = {"status": "ERROR", "code": resp.status_code}
            print(f"[{colorize('TIER 2 - HEALTHZ', Colors.BOLD)}] "
                  f"Gateway Health: {colorize('FAIL', Colors.FAIL)} (HTTP {resp.status_code})")
    except Exception as e:
        any_failed = True
        status_summary["gateway"] = {"status": "ERROR", "error": str(e)}
        print(f"[{colorize('TIER 2 - HEALTHZ', Colors.BOLD)}] "
              f"Gateway Health: {colorize('UNREACHABLE', Colors.FAIL)} ({e})")

    try:
        r_resp = http_get(f"{GATEWAY_URL}/readyz", timeout=4)
        try:
            r_data = r_resp.json()
        except Exception:
            r_data = {"ready": False, "raw": r_resp.text.strip()[:120]}
        status_summary["readyz"] = r_data
        is_ready = r_resp.status_code == 200 and r_data.get("ready") is True
        if not is_ready:
            any_failed = True
        print(f"[{colorize('TIER 2 - READYZ', Colors.BOLD)}]  "
              f"Gateway Ready:  {colorize(('READY' if is_ready else 'NOT_READY'), (Colors.GREEN if is_ready else Colors.FAIL))} "
              f"(HTTP {r_resp.status_code})")
    except Exception as e:
        any_failed = True
        status_summary["readyz"] = {"ready": False, "error": str(e)}
        print(f"[{colorize('TIER 2 - READYZ', Colors.BOLD)}]  "
              f"Gateway Ready:  {colorize('UNREACHABLE', Colors.FAIL)} ({e})")

    # 3. Tier 3: Admin Telemetry ONLY if ADMIN_KEY is explicitly set; otherwise tenant reliability
    if ADMIN_KEY:
        try:
            resp = http_get(
                f"{GATEWAY_URL}/v1/admin/telemetry",
                headers={"X-Admin-Key": ADMIN_KEY, "X-Admin-Secret": ADMIN_KEY},
                timeout=5
            )
            if resp.status_code == 200:
                data = resp.json()
                status_summary["brain"] = data
                metrics = data.get("metrics", {})
                active_null = data.get("active_nullifiers", 0)
                active_anni = data.get("active_annihilators", 0)
                queue_depth = metrics.get("queue_depth", 0)
                completed = data.get("telemetry", {}).get("submissions_completed", 0)
                print(f"[{colorize('TIER 3 - BRAIN', Colors.BOLD)}]   "
                      f"Engine Cluster: {colorize('ONLINE', Colors.GREEN)} "
                      f"({active_null} Nullifier, {active_anni} Annihilator | Queue: {queue_depth} | Completed: {completed})")
            else:
                any_failed = True
                status_summary["brain"] = {"status": "ERROR", "code": resp.status_code}
                print(f"[{colorize('TIER 3 - BRAIN', Colors.BOLD)}]   "
                      f"Engine Cluster: {colorize('AUTH_ERROR', Colors.FAIL)} (HTTP {resp.status_code})")
        except Exception as e:
            any_failed = True
            status_summary["brain"] = {"status": "ERROR", "error": str(e)}
            print(f"[{colorize('TIER 3 - BRAIN', Colors.BOLD)}]   "
                  f"Engine Cluster: {colorize('ERROR', Colors.FAIL)} ({e})")
    elif DEFAULT_API_KEY:
        try:
            rel = http_get(
                f"{GATEWAY_URL}/v1/user/reliability?limit=5",
                headers={"Authorization": f"Bearer {DEFAULT_API_KEY}", "X-API-Key": DEFAULT_API_KEY},
                timeout=5,
            )
            if rel.status_code == 200:
                r_data = rel.json()
                status_summary["brain"] = r_data
                verdict = str(r_data.get("overall_system_verdict", "UNKNOWN")).upper()
                print(f"[{colorize('TIER 3 - RELIABILITY', Colors.BOLD)}] "
                      f"Tenant Verdict: {colorize(verdict, Colors.GREEN if verdict == 'UP' else Colors.WARNING)}")
            else:
                status_summary["brain"] = {"status": "ERROR", "code": rel.status_code}
        except Exception as e:
            status_summary["brain"] = {"status": "ERROR", "error": str(e)}
    else:
        status_summary["brain"] = {"status": "skipped (tenant mode)"}
        print(f"[{colorize('TIER 3 - BRAIN', Colors.BOLD)}]   skipped (tenant mode; set ESCHATON_ADMIN_KEY or NEPHIS_API_KEY)")

    if getattr(args, 'json', False):
        print("\n" + json.dumps(status_summary, indent=2))

    if any_failed:
        sys.exit(1)

# ----------------- TIER 1: NGINX COMMANDS -----------------
def cmd_nginx(args):
    action = args.action
    if action == "status":
        print_header("Nginx Edge Proxy Status")
        try:
            out = run_host_command([
                "docker ps --filter 'name=eschaton-nginx' --format 'Container: {{.Names}} | Status: {{.Status}} | Ports: {{.Ports}}'",
                "docker exec eschaton-nginx nginx -v"
            ])
            print(out)
            print_success("Nginx container is running.")
        except Exception as e:
            print_error(f"Failed to query Nginx container: {e}")

    elif action == "test":
        print_header("Nginx Syntax Configuration Test")
        try:
            out = run_host_command("docker exec eschaton-nginx nginx -t")
            print(out)
            print_success("Nginx configuration syntax is valid.")
        except Exception as e:
            print_error(f"Nginx test failed: {e}")

    elif action == "reload":
        print_header(" Nginx Reload")
        try:
            out = run_host_command("docker exec eschaton-nginx nginx -s reload")
            if out: print(out)
            print_success("Nginx reload command completed; behaviour was not verified.")
        except Exception as e:
            print_error(f"Failed to reload Nginx: {e}")

    elif action == "logs":
        lines = getattr(args, 'lines', 50)
        print_header(f"Nginx Container Logs (Last {lines} Lines)")
        try:
            out = run_host_command(f"docker logs --tail {lines} eschaton-nginx")
            print(out)
        except Exception as e:
            print_error(f"Failed to fetch Nginx logs: {e}")

# ----------------- TIER 2: GATEWAY COMMANDS -----------------
def cmd_gateway(args):
    action = args.action
    if action == "status":
        print_header("SaaS Gateway Health & Upstream")
        try:
            resp = http_get(f"{GATEWAY_URL}/v1/livez")
            if resp.status_code != 200:
                resp = http_get(f"{GATEWAY_URL}/health")
            print(f"Status Code: {colorize(str(resp.status_code), Colors.GREEN if resp.status_code==200 else Colors.FAIL)}")
            try:
                print(json.dumps(resp.json(), indent=2))
            except Exception:
                print(resp.text[:300])
        except Exception as e:
            print_error(f"Failed to connect to Gateway: {e}")

    elif action == "telemetry":
        print_header("Live Cluster Telemetry (Via Gateway)")
        admin_key = require_admin_key()
        if not admin_key:
            return
        try:
            resp = http_get(
                f"{GATEWAY_URL}/v1/admin/telemetry",
                headers={"X-Admin-Key": admin_key, "X-Admin-Secret": admin_key}
            )
            if resp.status_code == 200:
                data = resp.json()
                print(json.dumps(data, indent=2))
            else:
                print_error(f"Unauthorized (HTTP {resp.status_code}): {resp.text}")
        except Exception as e:
            print_error(f"Failed to fetch telemetry: {e}")

    elif action == "tenants":
        print_header("Registered Tenants & Credit Quotas")
        master_key = require_admin_key(master=True)
        if not master_key:
            return
        try:
            resp = http_get(
                f"{PORTAL_URL}/api/master/overview",
                headers={"X-Admin-Master-Key": master_key}
            )
            if resp.status_code == 200:
                data = resp.json()
                tenants = data.get("tenants", [])
                if getattr(args, 'json', False):
                    print(json.dumps(tenants, indent=2))
                    return

                print(f"{'SLUG':<22} {'NAME':<24} {'CREDITS':<12} {'TIER':<10} {'ACTIVE':<8} {'24H USAGE'}")
                print(colorize("-" * 84, Colors.DIM))
                for t in tenants:
                    credits = f"{t.get('credits_balance', 0):,}"
                    active = colorize("YES", Colors.GREEN) if t.get('is_active') else colorize("NO", Colors.FAIL)
                    print(f"{t.get('slug', '')[:20]:<22} {t.get('name', '')[:22]:<24} {credits:<12} {t.get('tier', 'free'):<10} {active:<17} {t.get('daily_usage_count', 0)}")
                print_success(f"Retrieved {len(tenants)} registered tenants.")
            else:
                print_error(f"Master API returned HTTP {resp.status_code}: {resp.text}")
        except Exception as e:
            print_error(f"Failed to fetch tenants: {e}")

    elif action == "keys":
        print_header("Active API Keys Overview")
        master_key = require_admin_key(master=True)
        if not master_key:
            return
        try:
            resp = http_get(
                f"{PORTAL_URL}/api/master/overview",
                headers={"X-Admin-Master-Key": master_key}
            )
            if resp.status_code == 200:
                data = resp.json()
                tenants = data.get("tenants", [])
                # Flatten keys from all tenants
                keys = []
                for t in tenants:
                    for k in t.get("keys", []):
                        k["tenant_slug"] = t.get("slug")
                        keys.append(k)

                if getattr(args, 'json', False):
                    print(json.dumps(keys, indent=2))
                    return

                print(f"{'PREFIX':<20} {'TENANT':<20} {'NAME':<22} {'ENV':<8} {'ACTIVE':<8} {'LAST USED'}")
                print(colorize("-" * 88, Colors.DIM))
                for k in keys:
                    active = colorize("YES", Colors.GREEN) if k.get('is_active') else colorize("NO", Colors.FAIL)
                    last_used = k.get('last_used_at') or "Never"
                    if last_used != "Never": last_used = last_used[:10]
                    print(f"{k.get('key_prefix', ''):<20} {k.get('tenant_slug', '')[:18]:<20} {k.get('name', 'Default')[:20]:<22} {k.get('environment', 'live'):<8} {active:<17} {last_used}")
                print_success(f"Retrieved {len(keys)} active API keys.")
            else:
                print_error(f"Master API returned HTTP {resp.status_code}: {resp.text}")
        except Exception as e:
            print_error(f"Failed to fetch API keys: {e}")

    elif action == "topup":
        master_key = require_admin_key(master=True)
        if not master_key:
            return
        tenant_id = args.tenant_id
        amount = args.amount
        reason = getattr(args, 'reason', 'CLI manual top-up')
        print_header(f"Top-Up Credits for Tenant: {tenant_id}")
        try:
            resp = http_post(
                f"{PORTAL_URL}/api/master/adjust-credits",
                json_data={
                    "tenantId": tenant_id,
                    "mode": "add",
                    "amount": int(amount),
                    "reason": reason
                },
                headers={"X-Admin-Master-Key": master_key}
            )
            if resp.status_code == 200:
                res = resp.json()
                print_success(f"Successfully added {amount} credits!")
                print(f"Previous Balance: {res.get('previous_balance'):,}")
                new_bal = f"{res.get('new_balance', 0):,}"
                print(f"New Balance:      {colorize(new_bal, Colors.BOLD + Colors.GREEN)}")
            else:
                print_error(f"Topup failed (HTTP {resp.status_code}): {resp.text}")
        except Exception as e:
            print_error(f"Failed to adjust credits: {e}")

    elif action == "logs":
        lines = getattr(args, 'lines', 50)
        print_header(f"Gateway Container Logs (Last {lines} Lines)")
        try:
            out = run_host_command(f"docker logs --tail {lines} eschaton-saas-gateway")
            print(out)
        except Exception as e:
            print_error(f"Failed to fetch Gateway logs: {e}")

# ----------------- TIER 3: BRAIN COMMANDS -----------------
def cmd_brain(args):
    action = args.action
    if action == "status" or action == "workers":
        print_header("Brain Compiler Cluster & Worker Nodes")
        admin_key = require_admin_key()
        if not admin_key:
            return
        try:
            resp = http_get(
                f"{GATEWAY_URL}/v1/admin/telemetry",
                headers={"X-Admin-Key": admin_key, "X-Admin-Secret": admin_key}
            )
            if resp.status_code == 200:
                data = resp.json()
                workers = data.get("active_workers", [])
                print(f"Uptime:         {data.get('uptime_seconds')} seconds")
                print(f"Active Workers: {len(workers)} ({data.get('active_nullifiers')} Nullifiers, {data.get('active_annihilators')} Annihilators)")
                print(f"Success Rate:   {data.get('telemetry', {}).get('success_rate', 'N/A')}\n")
                
                print(f"{'TYPE':<16} {'RPC ADDRESS':<24} {'CAPACITY':<12} {'IN FLIGHT':<12} {'LAST SEEN'}")
                print(colorize("-" * 80, Colors.DIM))
                for w in workers:
                    w_type = colorize(w.get('type', '').upper(), Colors.CYAN if w.get('type')=='nullifier' else Colors.BLUE)
                    print(f"{w_type:<25} {w.get('rpc_addr', ''):<24} {w.get('capacity', 0):<12} {w.get('in_flight', 0):<12} {w.get('last_seen')}")
            else:
                print_error(f"Failed to query Brain status (HTTP {resp.status_code}): {resp.text}")
        except Exception as e:
            print_error(f"Failed to connect to Brain: {e}")

    elif action == "metrics":
        print_header("Internal Worker Saturation & Queue Depth (Raw /metrics)")
        try:
            out = run_host_command("curl -s http://127.0.0.1:9010/metrics")
            try:
                parsed = json.loads(out)
                print(json.dumps(parsed, indent=2))
            except Exception:
                print(out)
        except Exception as e:
            print_error(f"Failed to scrape /metrics on host: {e}")

    elif action == "selfcheck":
        print_header("Running Brain 15-Point Internal Compiler Sanity Battery")
        try:
            out = run_host_command("curl -s http://127.0.0.1:9010/selfcheck", timeout=45)
            try:
                parsed = json.loads(out)
                print(json.dumps(parsed, indent=2))
            except Exception:
                print(out)
        except Exception as e:
            print_error(f"Failed to run selfcheck: {e}")

    elif action == "restart":
        print_header("Restarting Engine Worker Fleet Containers")
        try:
            out = run_host_command("docker restart eschaton-brain")
            print(out)
            print_success("Brain restart command completed; worker health was not verified by this command.")
        except Exception as e:
            print_error(f"Failed to restart containers: {e}")

    elif action == "logs":
        lines = getattr(args, 'lines', 50)
        print_header(f"Brain Container Logs (Last {lines} Lines)")
        try:
            out = run_host_command(f"docker logs --tail {lines} eschaton-brain")
            print(out)
        except Exception as e:
            print_error(f"Failed to fetch Brain logs: {e}")

# ----------------- EXECUTION TEST -----------------
CORE_VOID_LANG_IDS = {
    50, 201, 221,  # C (GCC 9, C17, C23)
    54, 202, 222,  # C++ (GCC 9, C++20, C++23)
}

LANG_MAP = {
    'cpp': 202,
    'c++': 202,
    'c++20': 202,
    'c++23': 222,
    'c': 201,
    'c17': 201,
    'c23': 221,
    'python': 204,
    'py': 204,
    'python3': 204,
    'java': 205,
    'java21': 205,
    'rust': 210,
    'rs': 210,
    'go': 209,
    'golang': 209,
    'js': 63,
    'javascript': 63,
    'node': 63,
    'nodejs': 63,
    'ts': 74,
    'typescript': 74,
    'sql': 213,
    'php': 211,
    'kotlin': 214,
    'kt': 214,
    'csharp': 208,
    'cs': 208,
    'c#': 208,
    'bash': 212,
    'sh': 212,
    'shell': 212,
    'ruby': 216,
    'rb': 216,
    'dart': 217,
    'scala': 218,
    'elixir': 219,
    'ex': 219,
    'r': 220,
    'swift': 223,
}

EXT_MAP = {
    '.cpp': 202,
    '.cc': 202,
    '.cxx': 202,
    '.hpp': 202,
    '.c': 201,
    '.h': 201,
    '.py': 204,
    '.java': 205,
    '.cs': 208,
    '.rs': 210,
    '.go': 209,
    '.js': 63,
    '.ts': 74,
    '.sql': 213,
    '.php': 211,
    '.kt': 214,
    '.sh': 212,
    '.bash': 212,
    '.rb': 216,
    '.dart': 217,
    '.scala': 218,
    '.ex': 219,
    '.exs': 219,
    '.r': 220,
    '.swift': 223,
}

def execute_code_payload(lang_id, code, stdin_input="", expected=None, suite="Apex", key=None, as_json=False):
    api_key = require_api_key(key)
    if not api_key:
        return
    tc = {
        "id": 1,
        "stdin": stdin_input or ""
    }
    if expected is not None and expected != "":
        tc["expected_output"] = expected

    payload = {
        "language_id": lang_id,
        "suite": suite or "Apex",
        "source_code": code,
        "test_cases": [tc]
    }

    start = time.time()
    try:
        import uuid
        req_id = f"eschaton-cli-{uuid.uuid4().hex[:12]}"
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "X-API-Key": api_key,
            "X-Request-ID": req_id,
            "Idempotency-Key": str(uuid.uuid4()),
            "User-Agent": "Eschaton-CLI/2.1"
        }

        resp = http_post(f"{GATEWAY_URL}/v1/execute", json_data=payload, headers=headers, timeout=60)
        roundtrip_ms = round((time.time() - start) * 1000, 2)
        
        if resp.status_code == 200:
            data = resp.json()
            if as_json:
                print(json.dumps(data, indent=2))
                return

            print(f"Roundtrip Latency: {colorize(f'{roundtrip_ms} ms', Colors.BOLD + Colors.GREEN)}")
            results = data.get("Results") or []
            if results:
                r = results[0]
                status_id = r.get("status_id")
                passed = r.get("passed", False)
                has_stderr = bool(r.get("stderr"))

                if expected:
                    is_success = bool(passed and status_id == 3)
                    status_label = "ACCEPTED" if is_success else f"STATUS_{status_id}"
                else:
                    # Execution-only run (no answer key asserted by caller)
                    is_success = (status_id == 3)
                    status_label = "SUCCESS / EXECUTED" if is_success else f"STATUS_{status_id}"

                status_color = Colors.GREEN if is_success else Colors.FAIL
                
                print(f"Verdict:           {colorize(status_label, Colors.BOLD + status_color)}")
                print(f"Execution Time:    {r.get('time')} s")
                print(f"Peak Memory:       {r.get('memory')} KB")
                stdout_val = r.get('stdout', '')
                print(f"\nSTDOUT:\n{stdout_val}")
                if r.get('stderr'):
                    print(colorize(f"STDERR:\n{r.get('stderr')}", Colors.WARNING))
                if not is_success:
                    sys.exit(1)
            elif data.get("Error"):
                print_error(f"Compilation/Engine Error:\n{data.get('Error')}")
                sys.exit(1)
            else:
                print(json.dumps(data, indent=2))
        else:
            print_error(f"Gateway returned HTTP {resp.status_code}:\n{resp.text}")
            sys.exit(1)
    except Exception as e:
        print_error(f"Execution request failed: {e}")
        sys.exit(1)

def cmd_exec(args):
    lang = args.lang.lower()
    code = args.code
    stdin_input = getattr(args, 'input', '') or ''
    expected = getattr(args, 'expected', '') or ''
    key = getattr(args, 'key', '') or DEFAULT_API_KEY
    lang_id = LANG_MAP.get(lang)
    if not lang_id:
        valid_langs = ", ".join(sorted(set(LANG_MAP.keys())))
        print_error(f"Unrecognized language '{lang}'. Available choices: {valid_langs}")
        sys.exit(1)

    user_suite = getattr(args, 'suite', None)
    if user_suite and user_suite.upper() != "AUTO":
        suite = user_suite
    else:
        suite = "Apex"

    print_header(f"Executing {lang.upper()} (Suite: {suite}) against {GATEWAY_URL}")
    execute_code_payload(lang_id, code, stdin_input, expected, suite, key, getattr(args, 'json', False))

def cmd_run(args):
    file_path = args.file
    if not os.path.exists(file_path):
        print_error(f"File not found: {file_path}")
        sys.exit(1)

    ext = os.path.splitext(file_path)[1].lower()
    lang_id = None
    if getattr(args, 'lang', None):
        lang_id = LANG_MAP.get(args.lang.lower())
    if not lang_id:
        lang_id = EXT_MAP.get(ext)

    if not lang_id:
        print_error(f"Cannot auto-detect language for extension '{ext}'. Specify --lang (e.g. --lang cpp, python, rust, go)")
        sys.exit(1)

    try:
        with open(file_path, 'r', encoding='utf-8', errors='replace') as f:
            code = f.read()
    except Exception as e:
        print_error(f"Failed to read file {file_path}: {e}")
        sys.exit(1)

    stdin_input = getattr(args, 'input', '') or ''
    if getattr(args, 'input_file', None) and os.path.exists(args.input_file):
        try:
            with open(args.input_file, 'r', encoding='utf-8', errors='replace') as f:
                stdin_input = f.read()
        except Exception as e:
            print_warning(f"Could not read stdin file: {e}")

    expected = getattr(args, 'expected', '') or ''
    if getattr(args, 'expected_file', None) and os.path.exists(args.expected_file):
        try:
            with open(args.expected_file, 'r', encoding='utf-8', errors='replace') as f:
                expected = f.read()
        except Exception as e:
            print_warning(f"Could not read expected file: {e}")

    user_suite = getattr(args, 'suite', None)
    if user_suite and user_suite.upper() != "AUTO":
        suite = user_suite
    else:
        suite = "Apex"

    key = getattr(args, 'key', '') or DEFAULT_API_KEY

    print_header(f"Running File: {os.path.basename(file_path)} (Lang ID: {lang_id}, Suite: {suite})")
    execute_code_payload(lang_id, code, stdin_input, expected, suite, key, getattr(args, 'json', False))

def cmd_doctor(args):
    from nephis.auth import resolve_api_key, resolve_base_url
    from nephis.diagnostics import render_doctor_text, run_doctor

    base_url = os.environ.get("ESCHATON_GATEWAY_URL") or os.environ.get("NEPHIS_BASE_URL") or GATEWAY_URL or resolve_base_url()
    key = getattr(args, "key", "") or os.environ.get("ESCHATON_API_KEY") or os.environ.get("NEPHIS_API_KEY") or DEFAULT_API_KEY or resolve_api_key(base_url=base_url) or ""
    report = run_doctor(
        base_url,
        key,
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
    from nephis.auth import resolve_api_key, resolve_base_url
    from nephis.diagnostics import fetch_recent_logs
    from nephis._obs import render_logs_text

    base_url = os.environ.get("ESCHATON_GATEWAY_URL") or os.environ.get("NEPHIS_BASE_URL") or GATEWAY_URL or resolve_base_url()
    key = getattr(args, "key", "") or os.environ.get("ESCHATON_API_KEY") or os.environ.get("NEPHIS_API_KEY") or DEFAULT_API_KEY or resolve_api_key(base_url=base_url) or ""
    data = fetch_recent_logs(
        base_url,
        key,
        project=getattr(args, "project_opt", None) or getattr(args, "project", None),
        limit=getattr(args, "limit", None),
        service="eschaton",
    )
    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(data, indent=2))
    else:
        print(render_logs_text(data))


def cmd_account(args):
    key = require_api_key(getattr(args, 'key', ''))
    if not key:
        return
    masked_key = f"{key[:12]}...{key[-4:]}" if len(key) > 16 else key
    print_header(f"Fetching Account Quota & Metering for Key: {masked_key}")
    try:
        resp = http_get(
            f"{GATEWAY_URL}/v1/account",
            headers={"Authorization": f"Bearer {key}", "X-API-Key": key},
        )
        if resp.status_code == 200:
            data = resp.json()
            if getattr(args, 'json', False):
                print(json.dumps(data, indent=2))
                return
            print(f"Tenant ID:         {colorize(data.get('tenant_id'), Colors.BOLD)}")
            print(f"Tier:              {colorize(str(data.get('tier', 'standard')).upper(), Colors.CYAN)}")
            status_text = 'ACTIVE' if data.get('active') else 'SUSPENDED'
            status_col = Colors.GREEN if data.get('active') else Colors.FAIL
            print(f"Status:            {colorize(status_text, status_col)}")
            print(f"Remaining Credits: {colorize(str(data.get('credits', 0)), Colors.BOLD + Colors.GREEN)}")
            rl_str = f"{data.get('rate_limit_rps', 0)} req/s"
            print(f"Rate Limit:        {colorize(rl_str, Colors.WARNING)}")
            print(f"Key Prefix:        {data.get('key_prefix')}")
        else:
            req_id = getattr(resp, "headers", {}).get("X-Request-ID") or getattr(resp, "headers", {}).get("x-request-id") or ""
            trace_part = f" [request_id={req_id}]" if req_id else ""
            print_error(f"Account check failed (HTTP {resp.status_code}{trace_part}): {resp.text}")
            sys.exit(1)
    except Exception as e:
        print_error(f"Failed to query account endpoint: {e}")
        sys.exit(1)

def cmd_languages(args):
    key = getattr(args, 'key', '') or DEFAULT_API_KEY
    print_header(f"Supported Compilers & Runtimes ({GATEWAY_URL}/v1/languages)")
    try:
        lang_headers = {"Authorization": f"Bearer {key}", "X-API-Key": key} if key else None
        resp = http_get(f"{GATEWAY_URL}/v1/languages", headers=lang_headers)
        if resp.status_code == 200:
            data = resp.json()
            if getattr(args, 'json', False):
                print(json.dumps(data, indent=2))
                return
            langs = data.get("languages", data) if isinstance(data, dict) else data
            if not isinstance(langs, list):
                print_warning(f"Unexpected response format: {data}")
                return
            print(f"{'ID':<6} | {'Language / Runtime / Compiler':<50}")
            print("-" * 60)
            for item in langs:
                if isinstance(item, dict):
                    print(f"{item.get('id', ''):<6} | {item.get('name', '')}")
                else:
                    print(f"{item}")
            print(colorize(f"\nTotal Available Compilers/Runtimes: {len(langs)}", Colors.DIM))
        else:
            req_id = getattr(resp, "headers", {}).get("X-Request-ID") or getattr(resp, "headers", {}).get("x-request-id") or ""
            trace_part = f" [request_id={req_id}]" if req_id else ""
            print_error(f"Failed to fetch languages (HTTP {resp.status_code}{trace_part}): {resp.text}")
            sys.exit(1)
    except Exception as e:
        print_error(f"Failed to query languages endpoint: {e}")
        sys.exit(1)

def cmd_preflight(args):
    try:
        with open(args.file, "r", encoding="utf-8") as source_file:
            source_code = source_file.read()
        key = getattr(args, "key", "") or DEFAULT_API_KEY
        import uuid
        headers = {
            "Content-Type": "application/json",
            "X-Request-ID": f"eschaton-cli-{uuid.uuid4().hex[:12]}",
            "User-Agent": "Eschaton-CLI/2.1",
        }
        if key:
            headers["X-API-Key"] = key
            headers["Authorization"] = f"Bearer {key}"
        pf_payload = {"source_code": source_code, "language_id": args.language_id}
        if getattr(args, "suite", None):
            pf_payload["suite"] = args.suite
        response = http_post(
            f"{GATEWAY_URL}/v1/execute/preflight",
            json_data=pf_payload,
            headers=headers,
            timeout=15,
        )
        if response.status_code not in (200, 422):
            print_error(f"Preflight request failed (HTTP {response.status_code}): {response.text}")
            sys.exit(1)
        result = response.json()
        if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
            print(json.dumps(result, indent=2))
        else:
            print(json.dumps(result, indent=2))
        if not result.get("allowed", result.get("passed", False)):
            sys.exit(1)
    except FileNotFoundError:
        print_error(f"Source file not found: {args.file}")
        sys.exit(1)
    except Exception as e:
        print_error(f"Preflight did not produce a verdict: {e}")
        sys.exit(1)

def cmd_route(args):
    from eschaton.client import EschatonClient

    key = getattr(args, "key", "") or DEFAULT_API_KEY
    api_key = require_api_key(key)
    if not api_key:
        sys.exit(1)
    language_id = LANG_MAP.get((getattr(args, "lang", "python") or "python").lower(), 204)
    client = EschatonClient(base_url=GATEWAY_URL, api_key=api_key)
    try:
        result = client.execute_routed(
            source_code=args.code,
            language_id=language_id,
            suite=getattr(args, "suite", None) or "Apex",
            db_backend=getattr(args, "db_backend", None),
            tenant_id=getattr(args, "tenant_id", None),
            sql=getattr(args, "sql", None),
        )
    except Exception as e:
        print_error(f"routed execution failed: {e}")
        sys.exit(1)

    if getattr(args, "json", False) or os.environ.get("NEPHIS_JSON") == "1":
        print(json.dumps(result, indent=2, default=str))
    else:
        verdict = result.get("preflight", {})
        print(f"routed_to: {result.get('routed_to')}")
        print(f"verdict:   {verdict.get('verdict', 'unknown')}")
        if verdict.get("blocked_reason"):
            print(f"reason:    {verdict['blocked_reason']}")
        print(json.dumps(result.get("result"), indent=2, default=str))

# ==============================================================================
# MAIN ENTRYPOINT & CLI PARSER
# ==============================================================================

def dispatch_suite_payload(payload, key=None, as_json=False, title="Executing"):
    api_key = require_api_key(key)
    if not api_key:
        return
    start = time.time()
    try:
        import uuid
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "X-API-Key": api_key,
            "X-Request-ID": f"eschaton-cli-{uuid.uuid4().hex[:12]}",
            "Idempotency-Key": str(uuid.uuid4()),
            "User-Agent": "Eschaton-CLI/2.1"
        }

        # Never replay on a second origin after an ambiguous response: the first
        # service may already have run the code and charged for the execution.
        url = f"{GATEWAY_URL}/v1/execute"
        resp = http_post(url, json_data=payload, headers=headers, timeout=120)

        roundtrip_ms = round((time.time() - start) * 1000, 2)
        if resp.status_code == 200:
            data = resp.json()
            if as_json:
                print(json.dumps(data, indent=2))
                return

            print(f"Roundtrip Latency: {colorize(f'{roundtrip_ms} ms', Colors.BOLD + Colors.GREEN)}")
            results = data.get("Results") or []
            if results:
                print(colorize(f"\n{'='*72}", Colors.DIM))
                print(colorize(f"  {title.upper()} EVALUATION REPORT ({len(results)} Test Cases)", Colors.BOLD + Colors.CYAN))
                print(colorize(f"{'='*72}", Colors.DIM))
                for i, r in enumerate(results, 1):
                    tcid = r.get("test_case_id", i)
                    passed = r.get("passed", False)
                    status_id = r.get("status_id", 0)
                    t_val = r.get("time", 0)
                    m_val = r.get("memory", 0)
                    out = r.get("stdout") or ""
                    err = r.get("stderr") or ""

                    status_str = "ACCEPTED (PASS)" if passed or status_id == 3 else f"FAIL (Status {status_id})"
                    status_color = Colors.GREEN if (passed or status_id == 3) else Colors.FAIL

                    print(f"\n[Test Case #{tcid}] {colorize(status_str, Colors.BOLD + status_color)}")
                    print(f"  * Execution Time : {t_val} s")
                    print(f"  * Peak Memory    : {m_val} KB")
                    if out:
                        print(f"  * STDOUT         : {out}")
                    if err:
                        print(colorize(f"  * DIAGNOSTICS    : {err}", Colors.WARNING))

                print(colorize(f"\n{'='*72}", Colors.DIM))
            elif data.get("Error"):
                print_error(f"Execution Error: {data.get('Error')}")
                sys.exit(1)
            else:
                print(json.dumps(data, indent=2))
        else:
            try:
                err_json = resp.json()
            except Exception:
                err_json = {}
            err_code = err_json.get("error_code", "") if isinstance(err_json, dict) else ""
            err_hint = err_json.get("hint", "") if isinstance(err_json, dict) else ""
            err_msg = err_json.get("error", resp.text) if isinstance(err_json, dict) else resp.text
            detail = f"HTTP {resp.status_code} Error"
            if err_code:
                detail += f" [{err_code}]"
            detail += f": {err_msg}"
            if err_hint:
                detail += f" | Hint: {err_hint}"
            print_error(detail)
            sys.exit(1)
    except Exception as e:
        print_error(f"Request failed: {e}")
        sys.exit(1)

def resolve_code_and_lang(args):
    if hasattr(args, "file") and args.file:
        if not os.path.exists(args.file):
            print_error(f"File not found: {args.file}")
            sys.exit(1)
        ext = os.path.splitext(args.file)[1].lower()
        lang_id = LANG_MAP.get(getattr(args, "lang", "").lower()) if getattr(args, "lang", None) else EXT_MAP.get(ext)
        with open(args.file, "r", encoding="utf-8", errors="replace") as f:
            code = f.read()
    elif hasattr(args, "code") and args.code:
        code = args.code
        lang_id = LANG_MAP.get((getattr(args, "lang", None) or "python").lower(), 204)
    else:
        print_error("Must specify a code file or --code string")
        sys.exit(1)

    if not lang_id:
        print_error("Cannot resolve language ID. Use --lang (e.g. cpp, c, python, java, rust)")
        sys.exit(1)
    return code, lang_id

def cmd_batch(args):
    code, lang_id = resolve_code_and_lang(args)
    test_cases = []
    if getattr(args, "tests_file", None):
        with open(args.tests_file, "r", encoding="utf-8") as f:
            test_cases = json.load(f)
    elif getattr(args, "tests", None):
        test_cases = json.loads(args.tests)
    else:
        # Default 2 demo cases
        test_cases = [
            {"id": 1, "stdin": "10\n", "expected_output": "20\n"},
            {"id": 2, "stdin": "20\n", "expected_output": "40\n"}
        ]

    raw_suite = (getattr(args, "suite", "Apex") or "Apex").strip()
    suite = {"apex": "Apex", "void": "Void", "fastbatch": "FastBatch"}.get(raw_suite.lower(), raw_suite)
    payload = {
        "language_id": lang_id,
        "suite": suite,
        "source_code": code,
        "test_cases": test_cases
    }
    dispatch_suite_payload(payload, key=getattr(args, "key", None), as_json=getattr(args, "json", False), title=f"Batch Matrix ({suite} Suite)")

def cmd_complexity(args):
    code, lang_id = resolve_code_and_lang(args)
    if lang_id in (50, 221):
        lang_id = 201
    elif lang_id in (54, 222):
        lang_id = 202
    if lang_id not in (201, 202):
        print_error("Complexity suite (Valgrind lackey) is only supported for C (201) and C++ (202).")
        sys.exit(1)

    inp = getattr(args, "input", "100") or "100"
    payload = {
        "language_id": lang_id,
        "suite": "Complexity",
        "source_code": code,
        "test_cases": [{"id": 1, "stdin": inp}]
    }
    dispatch_suite_payload(payload, key=getattr(args, "key", None), as_json=getattr(args, "json", False), title="Complexity (Valgrind Lackey)")

def cmd_sanitize(args):
    code, lang_id = resolve_code_and_lang(args)
    if lang_id in (50, 221):
        lang_id = 201
    elif lang_id in (54, 222):
        lang_id = 202
    if lang_id not in (201, 202):
        print_error("Sanitizer suite (ASan + UBSan) is only supported for C (201) and C++ (202).")
        sys.exit(1)
    inp = getattr(args, "input", "") or ""
    payload = {
        "language_id": lang_id,
        "suite": "Sanitizer",
        "source_code": code,
        "test_cases": [{"id": 1, "stdin": inp}]
    }
    dispatch_suite_payload(payload, key=getattr(args, "key", None), as_json=getattr(args, "json", False), title="Memory Sanitizer (ASan + UBSan)")

def cmd_dbms(args):
    code, lang_id = resolve_code_and_lang(args)
    schema_sql = getattr(args, "schema", "") or ""
    if getattr(args, "schema_file", None):
        with open(args.schema_file, "r", encoding="utf-8") as f:
            schema_sql = f.read()

    database = getattr(args, "database", "sqlite") or "sqlite"
    expected = getattr(args, "expected", None)
    tc = {
        "id": 1,
        "schema_sql": schema_sql,
        "stdin": getattr(args, "input", "") or "",
    }
    if expected is not None and expected != "":
        tc["expected_output"] = expected
    payload = {
        "language_id": lang_id,
        "suite": "DBMS",
        "database": database,
        "source_code": code,
        "test_cases": [tc]
    }
    dispatch_suite_payload(payload, key=getattr(args, "key", None), as_json=getattr(args, "json", False), title=f"DBMS SQL Evaluation ({database.upper()})")

def cmd_fileio(args):
    code, lang_id = resolve_code_and_lang(args)
    in_file = getattr(args, "input_name", "input.txt")
    in_content = getattr(args, "input_content", "DATA")
    out_file = getattr(args, "output_name", "output.txt")
    expected = getattr(args, "expected", None)
    tc = {
        "id": 1,
        "files": {in_file: in_content},
        "output_file": out_file,
    }
    if expected is not None and expected != "":
        tc["expected_output"] = expected

    payload = {
        "language_id": lang_id,
        "suite": "FileIO",
        "source_code": code,
        "test_cases": [tc]
    }
    dispatch_suite_payload(payload, key=getattr(args, "key", None), as_json=getattr(args, "json", False), title="FileIO Filesystem Sandbox Grading")

def cmd_special_judge(args):
    code, lang_id = resolve_code_and_lang(args)
    checker_code = ""
    if getattr(args, "checker_file", None):
        with open(args.checker_file, "r", encoding="utf-8") as f:
            checker_code = f.read()
    elif getattr(args, "checker", None):
        checker_code = args.checker
    else:
        print_error("Must specify --checker or --checker-file")
        sys.exit(1)

    checker_lang_id = LANG_MAP.get((getattr(args, "checker_lang", None) or "cpp").lower(), 202)
    payload = {
        "language_id": lang_id,
        "suite": "SpecialJudge",
        "source_code": code,
        "checker_code": checker_code,
        "checker_language_id": checker_lang_id,
        "test_cases": [
            {
                "id": 1,
                "stdin": getattr(args, "input", "5.0") or "5.0",
                "expected_output": getattr(args, "expected", "2.5") or "2.5"
            }
        ]
    }
    dispatch_suite_payload(payload, key=getattr(args, "key", None), as_json=getattr(args, "json", False), title="SpecialJudge Custom Checker")


def cmd_pacing(args):
    """Fetch live Eschaton pacing telemetry from GET /v1/metrics/pacing.

    Handles HTTP 503 telemetry_unavailable honestly without fabricating numbers.
    """
    api_key = require_api_key(getattr(args, "key", None))
    base = os.environ.get("ESCHATON_BASE_URL") or os.environ.get("NEPHIS_BASE_URL") or GATEWAY_URL
    url = base.rstrip("/") + "/v1/metrics/pacing"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "X-API-Key": api_key,
        "X-Request-ID": f"eschaton-cli-{__import__('uuid').uuid4().hex[:12]}",
        "Accept": "application/json",
    }
    resp = http_get(url, headers=headers, timeout=15)
    if resp.status_code == 503:
        err_text = resp.text or ""
        try:
            err_obj = resp.json()
        except Exception:
            err_obj = {"error": "telemetry_unavailable", "detail": err_text}
        if getattr(args, "json", False):
            print(json.dumps({"status": 503, **err_obj}, indent=2), file=sys.stderr)
        else:
            print(f"[!] HTTP 503 telemetry_unavailable: {err_obj.get('message') or err_obj.get('error') or err_text}", file=sys.stderr)
        raise SystemExit(1)
    if resp.status_code < 200 or resp.status_code >= 300:
        print(f"[!] GET /v1/metrics/pacing failed (HTTP {resp.status_code}): {resp.text}", file=sys.stderr)
        raise SystemExit(1)
    try:
        data = resp.json()
    except Exception:
        data = {"raw": resp.text}
    print(json.dumps(data, indent=2))

def cmd_man(args):
    try:
        try:
            from .man import print_man_page
        except (ImportError, ValueError):
            from eschatonctl_man import print_man_page
        print_man_page(getattr(args, "command", None))
    except ImportError:
        print_error("Eschaton manual provider not found.")
        sys.exit(1)

def main():
    parser = argparse.ArgumentParser(
        prog="eschatonctl",
        description="Eschaton Multi-Tier Fleet Control Plane (Nginx + Gateway + Brain)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
AI AGENT QUICKSTART WORKFLOW:
  1. Inspect supported compilers & runtime IDs:
     $ eschatonctl languages

  2. Check remaining execution credits:
     $ eschatonctl account

  3. Execute a local code file:
     $ eschatonctl run solution.cpp --input "40 2"

  4. Read full Linux-style manual pages:
     $ eschatonctl man
     $ eschatonctl man run
""",
    )
    try:
        from eschaton import __version__ as _CLI_VERSION
    except Exception:
        _CLI_VERSION = "1.1.1"
    parser.add_argument("--version", action="version", version=f"%(prog)s {_CLI_VERSION}")
    from nephis._obs import apply_cli_global_flags, format_cli_error
    cleaned_argv, _gflags = apply_cli_global_flags(sys.argv[1:])
    sys.argv = [sys.argv[0]] + cleaned_argv

    parser.add_argument("--verbose", action="store_true", help="Print verbose request/response traces to stderr")
    parser.add_argument("--debug", action="store_true", help="Print full debug diagnostics to stderr")
    parser.add_argument("--json", action="store_true", help="Output raw JSON results where supported")
    json_parent = argparse.ArgumentParser(add_help=False)
    json_parent.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="Output raw JSON results")
    json_parent.add_argument("--verbose", action="store_true", default=argparse.SUPPRESS, help="Verbose debug trace")
    json_parent.add_argument("--debug", action="store_true", default=argparse.SUPPRESS, help="Full debug trace")
    subparsers = parser.add_subparsers(dest="component", help="Target component or action")

    # 0. man (Linux-style manual pages)
    p_man = subparsers.add_parser("man", help="Display Linux-style manual pages for commands and arguments")
    p_man.add_argument("command", nargs="?", default=None, help="Target command to inspect (e.g. run, exec, account, languages)")

    # 1. status
    p_status = subparsers.add_parser("status", help="Comprehensive health check across all 3 tiers")

    # 2. nginx
    p_nginx = subparsers.add_parser("nginx", help="Tier 1: Nginx Edge Proxy & SSL Management")
    p_nginx.add_argument("action", choices=["status", "test", "reload", "logs"], help="Nginx action")
    p_nginx.add_argument("--lines", type=int, default=50, help="Number of log lines to tail")

    # 3. gateway
    p_gateway = subparsers.add_parser("gateway", help="Tier 2: SaaS Gateway & Metering Management")
    p_gateway.add_argument("action", choices=["status", "telemetry", "tenants", "keys", "topup", "logs"], help="Gateway action")
    p_gateway.add_argument("--tenant-id", help="Tenant ID for top-up")
    p_gateway.add_argument("--amount", type=int, help="Credit amount to add")
    p_gateway.add_argument("--reason", default="CLI Topup", help="Audit reason for top-up")
    p_gateway.add_argument("--lines", type=int, default=50, help="Number of log lines to tail")

    # 4. brain
    p_brain = subparsers.add_parser("brain", help="Tier 3: Compiler Microkernel & Worker Fleet")
    p_brain.add_argument("action", choices=["status", "metrics", "workers", "selfcheck", "restart", "logs"], help="Brain action")
    p_brain.add_argument("--lines", type=int, default=50, help="Number of log lines to tail")

    # 5. exec
    p_exec = subparsers.add_parser(
        "exec",
        aliases=["execute"],
        parents=[json_parent],
        help="Submit inline code string to live cluster",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
EXAMPLES:
  # Execute Python code string with stdin:
  $ eschatonctl exec --lang python "import sys; print(sum(map(int, sys.stdin.read().split())))" --input "10 20 30"

  # Execute C++ code with JSON output:
  $ eschatonctl exec --lang cpp "#include <iostream>\\nint main(){ std::cout << 42; return 0; }" --json
""",
    )
    p_exec.add_argument("--lang", default="python", help="Language: cpp, c, python, java, rust, go, js, ts, sql, zig (default: python)")
    p_exec.add_argument("code", help="Inline source code string")
    p_exec.add_argument("--input", default="", help="Standard input (stdin)")
    p_exec.add_argument("--expected", default="", help="Expected stdout for grading")
    p_exec.add_argument("--suite", default=None, help="Execution suite (default: auto-detected, Void for C/C++, Apex for others)")
    p_exec.add_argument("--key", default="", help="Optional API key (defaults to active tenant key)")

    # 6. run (File execution with auto-language detection)
    p_run = subparsers.add_parser(
        "run",
        parents=[json_parent],
        help="Execute local code file on live cluster (auto-detects language)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
EXAMPLES:
  # Run a C++ solution in microkernel:
  $ eschatonctl run solution.cpp --input "40 2"

  # Grade a Python submission with expected output:
  $ eschatonctl run solution.py --input "15 27" --expected "42\\n"

  # Run Valgrind memory leak & pointer profiling:
  $ eschatonctl run solution.c --suite Valgrind --input "sample_data"

  # Output machine-readable JSON for AI agent orchestration:
  $ eschatonctl run solution.rs --input "test" --json
""",
    )
    p_run.add_argument("file", help="Path to source file (.cpp, .py, .rs, .go, .java, .js, .ts, .sql, etc.)")
    p_run.add_argument("--lang", help="Override auto-detected language")
    p_run.add_argument("--input", default="", help="Standard input (stdin string)")
    p_run.add_argument("--input-file", dest="input_file", help="Path to stdin file")
    p_run.add_argument("--expected", default="", help="Expected stdout string for grading")
    p_run.add_argument("--expected-file", dest="expected_file", help="Path to expected stdout file")
    p_run.add_argument("--suite", default=None, help="Execution suite (default: auto-detected, Void for C/C++, Apex for others)")
    p_run.add_argument("--key", default="", help="Optional API key (defaults to active tenant key)")

    # 7. account (Developer tenant credits and rate limits)
    p_account = subparsers.add_parser("account", parents=[json_parent], help="Check tenant credits, tier, and rate limit status")
    p_account.add_argument("--key", default="", help="API key to inspect (defaults to active tenant key)")

    p_pacing = subparsers.add_parser("pacing", parents=[json_parent], help="Fetch Eschaton pacing telemetry (GET /v1/metrics/pacing; propagates 503 telemetry_unavailable)")
    p_pacing.add_argument("--key", default="", help="Optional API key (defaults to active tenant key)")

    # 8. languages (List supported compilers and runtimes)
    p_langs = subparsers.add_parser("languages", parents=[json_parent], help="List all supported languages, compilers, and IDs")
    p_langs.add_argument("--key", default="", help="Optional API key")

    p_route = subparsers.add_parser(
        "route",
        help="Execute with Eschaton/Thanaton/Mnemon routing (safe=in-process, OS-level=Thanaton, DBMS=Mnemon)",
    )
    p_route.add_argument("code", help="Inline source code or SQL")
    p_route.add_argument("--lang", default="python", help="Language name (default: python)")
    p_route.add_argument("--suite", default="Apex", help="Eschaton suite (default: Apex)")
    p_route.add_argument("--db-backend", dest="db_backend", choices=["mnemon"], help="Use a real Mnemon database for DBMS")
    p_route.add_argument("--tenant-id", dest="tenant_id", help="Mnemon tenant ID when --db-backend mnemon")
    p_route.add_argument("--sql", help="SQL override when --db-backend mnemon")
    p_route.add_argument("--key", default="", help="Optional API key")

    p_preflight = subparsers.add_parser("preflight", parents=[json_parent], help="Request the real Eschaton preflight verdict for a source file")
    p_preflight.add_argument("file", help="Path to source code file")
    p_preflight.add_argument("--language-id", type=int, default=71, help="Eschaton compiler language ID")
    p_preflight.add_argument("--suite", default=None, help="Optional Eschaton suite (e.g. Apex, Void)")

    p_logs = subparsers.add_parser("logs", parents=[json_parent], help="Fetch recent tenant-scoped gateway logs (GET /api/v1/logs/recent)")
    p_logs.add_argument("project", nargs="?", default=None, help="Project slug or ID")
    p_logs.add_argument("--project", "-p", dest="project_opt", default=None, help="Project slug or ID")
    p_logs.add_argument("--limit", "-n", type=int, default=50, help="Maximum number of log entries")
    p_logs.add_argument("--key", help="API key override")

    p_doctor = subparsers.add_parser("doctor", aliases=["api-check"], parents=[json_parent], help="Run 7-step non-admin, zero-credit API diagnostics")
    p_doctor.add_argument("--refresh", action="store_true", help="Bypass readiness cache (?refresh=1)")
    p_doctor.add_argument("--include-endpoints", action="store_true", help="Include /v1/endpoints catalog")
    p_doctor.add_argument("--strict", action="store_true", help="Exit 1 on DEGRADED as well as FAIL")

    # 9. batch (Multi-testcase execution across Apex, or Void suites)
    p_batch = subparsers.add_parser("batch", parents=[json_parent], help="Run parallel or streamed testcase matrix (Apex, Void suites)")
    p_batch.add_argument("file", nargs="?", help="Path to source file")
    p_batch.add_argument("--code", help="Inline code string")
    p_batch.add_argument("--lang", help="Programming language (e.g. cpp, python, rust)")
    p_batch.add_argument("--suite", choices=["Apex", "Void", "FastBatch"], default="Apex", help="Execution suite (Apex, Void, FastBatch)")
    p_batch.add_argument("--tests", help="Inline JSON string of testcases array")
    p_batch.add_argument("--tests-file", dest="tests_file", help="Path to JSON testcases file")
    p_batch.add_argument("--key", default="", help="Optional API key")

    # 10. complexity (Deterministic Valgrind instruction counter)
    p_comp = subparsers.add_parser("complexity", parents=[json_parent], help="Deterministic instruction counting & algorithmic complexity (C/C++)")
    p_comp.add_argument("file", nargs="?", help="Path to source file (.c, .cpp)")
    p_comp.add_argument("--code", help="Inline C/C++ code")
    p_comp.add_argument("--lang", choices=["c", "cpp"], default="cpp", help="Language")
    p_comp.add_argument("--input", default="100", help="Standard input for algorithm")
    p_comp.add_argument("--key", default="", help="Optional API key")

    # 11. sanitize (ASan + UBSan memory leak and safety profiling)
    p_san = subparsers.add_parser("sanitize", parents=[json_parent], help="ASan + UBSan memory safety, leak, and buffer overflow profiling")
    p_san.add_argument("file", nargs="?", help="Path to source file (.c, .cpp)")
    p_san.add_argument("--code", help="Inline code string")
    p_san.add_argument("--lang", default="cpp", help="Language")
    p_san.add_argument("--input", default="", help="Standard input")
    p_san.add_argument("--key", default="", help="Optional API key")

    # 12. dbms (Automated SQL database grading across SQLite, Postgres, MySQL, Oracle)
    p_dbms = subparsers.add_parser("dbms", parents=[json_parent], help="Automated SQL database grading with ephemeral schema injection")
    p_dbms.add_argument("file", nargs="?", help="Path to Python database solution")
    p_dbms.add_argument("--code", help="Inline Python database solution")
    p_dbms.add_argument("--database", choices=["sqlite", "postgres", "mysql", "oracle"], default="sqlite", help="Target database backend")
    p_dbms.add_argument("--schema", default="", help="Inline schema DDL/DML string")
    p_dbms.add_argument("--schema-file", dest="schema_file", help="Path to schema SQL file")
    p_dbms.add_argument("--input", default="", help="Standard input")
    p_dbms.add_argument("--expected", default="", help="Expected query output")
    p_dbms.add_argument("--key", default="", help="Optional API key")

    # 13. fileio (Filesystem sandbox grading)
    p_fio = subparsers.add_parser("fileio", parents=[json_parent], help="Filesystem sandbox grading with input and output files")
    p_fio.add_argument("file", nargs="?", help="Path to solution file")
    p_fio.add_argument("--code", help="Inline code")
    p_fio.add_argument("--lang", default="python", help="Language")
    p_fio.add_argument("--input-name", dest="input_name", default="input.txt", help="Input file name")
    p_fio.add_argument("--input-content", dest="input_content", default="DATA", help="Input file text")
    p_fio.add_argument("--output-name", dest="output_name", default="output.txt", help="Expected output file name")
    p_fio.add_argument("--expected", default="", help="Expected file contents")
    p_fio.add_argument("--key", default="", help="Optional API key")

    # 14. special-judge (Custom validator checker binary)
    p_sp = subparsers.add_parser("special-judge", parents=[json_parent], help="Custom validator / special judge evaluation")
    p_sp.add_argument("file", nargs="?", help="Path to solution file")
    p_sp.add_argument("--code", help="Inline solution code")
    p_sp.add_argument("--lang", default="cpp", help="Language")
    p_sp.add_argument("--checker", help="Inline checker source code")
    p_sp.add_argument("--checker-file", dest="checker_file", help="Path to checker source code")
    p_sp.add_argument("--checker-lang", dest="checker_lang", default="cpp", help="Checker language")
    p_sp.add_argument("--input", default="5.0", help="Standard input")
    p_sp.add_argument("--expected", default="2.5", help="Standard expected output")
    p_sp.add_argument("--key", default="", help="Optional API key")

    args = parser.parse_args()

    # Capability gate: these groups hit retired routes, 404 portal APIs, or
    # unverified SSM host actions. Fail closed instead of showing a dead path.
    disabled = {
        ("nginx", None), ("brain", None),
        ("gateway", "tenants"), ("gateway", "keys"), ("gateway", "topup"),
        ("gateway", "status"), ("gateway", "telemetry"),
        ("batch", None),
    }
    component = getattr(args, "component", None)
    action = getattr(args, "action", None)
    if (component, None) in disabled or (component, action) in disabled:
        print_error(
            f"Capability '{component}" + (f" {action}" if action else "") +
            "' is not enabled on the current deployment. Do not rely on it for a purchase decision."
        )
        sys.exit(2)

    if not args.component:
        # Default behavior with no arguments: show overall status
        cmd_status(args)
        return

    if args.component == "man":
        cmd_man(args)
    elif args.component == "status":
        cmd_status(args)
    elif args.component == "nginx":
        cmd_nginx(args)
    elif args.component == "gateway":
        cmd_gateway(args)
    elif args.component == "brain":
        cmd_brain(args)
    elif args.component in ("exec", "execute"):
        cmd_exec(args)
    elif args.component == "run":
        cmd_run(args)
    elif args.component == "account":
        cmd_account(args)
    elif args.component == "pacing":
        cmd_pacing(args)
    elif args.component == "languages":
        cmd_languages(args)
    elif args.component == "route":
        cmd_route(args)
    elif args.component == "preflight":
        cmd_preflight(args)
    elif args.component == "logs":
        try:
            cmd_logs(args)
        except Exception as exc:
            print(format_cli_error(exc, service="eschaton", as_json=bool(getattr(args, "json", False))), file=sys.stderr)
            raise SystemExit(1)
    elif args.component in ("doctor", "api-check"):
        cmd_doctor(args)
    elif args.component == "batch":
        cmd_batch(args)
    elif args.component == "complexity":
        cmd_complexity(args)
    elif args.component == "sanitize":
        cmd_sanitize(args)
    elif args.component == "dbms":
        cmd_dbms(args)
    elif args.component == "fileio":
        cmd_fileio(args)
    elif args.component == "special-judge":
        cmd_special_judge(args)

if __name__ == "__main__":
    main()
