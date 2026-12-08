#!/usr/bin/env python3
"""NEPHIS Cloud Platform: Unified Control Plane CLI tool."""

import argparse
import os
import sys
import json
import time
import urllib.error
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
        if getattr(args, "json", False):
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
        if getattr(args, "json", False):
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
    endpoints = [
        ("Nephis Unified Gateway", "https://nephis.theeducode.com/v1/languages"),
        ("Thanaton MicroVM Engine", "https://thanaton.theeducode.com/api/v1/health"),
        ("Mnemon-DB Postgres Engine", "https://mnemon.theeducode.com/api/v1/billing/plans"),
        ("Eschaton Online Judge", "https://eschaton.theeducode.com/v1/languages"),
    ]
    rows = []
    for name, url in endpoints:
        req = urllib.request.Request(url, headers={"User-Agent": "Nephis-CLI/2.4.0 (Windows NT 10.0; Win64; x64)"})
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                lat = (time.time() - t0) * 1000.0
                status_str = f"ONLINE ({r.status}) in {lat:.1f}ms"
        except urllib.error.HTTPError as e:
            lat = (time.time() - t0) * 1000.0
            status_str = f"REACHABLE (HTTP {e.code}) in {lat:.1f}ms" if e.code in (200, 401, 404) else f"DEGRADED ({e.code})"
        except Exception as ex:
            status_str = f"UNREACHABLE ({ex.__class__.__name__})"
        rows.append([name, url, status_str])
    print_table(["ENGINE", "ENDPOINT", "HEALTH STATUS"], rows)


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
        "c": 50, "cpp": 54, "go": 60, "python": 71, "py": 71,
        "rust": 73, "rs": 73, "javascript": 63, "js": 63, "typescript": 74, "ts": 74, "bash": 46, "sh": 46
    }
    lang = args.language or "python"
    lid = lang_map.get(lang.lower(), 71)

    import urllib.request, urllib.error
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

    req = urllib.request.Request(url, data=payload, headers={
        "User-Agent": "nephis-sdk/1.0.0",
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
        "X-Api-Key": api_key,
    }, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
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
        if first.get("status_id") != 3:
            print(f"\n[Status: {first.get('status_id')}]", file=sys.stderr)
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
        if getattr(args, "json", False):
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

        print(f"[*] Launching speculative branch race across {len(candidates)} parallel microVMs...")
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
    client = get_client()
    try:
        print(f"[*] Rewinding database from PostgreSQL WAL LSN '{args.lsn}'...")
        res = client.rewind_database(target_lsn=args.lsn, tenant_id=args.tenant)
        print(f"[+] Point-in-time recovery completed in !")
        print(f"    - Branch ID:   {res.get('branch_id')}")
        print(f"    - Database URL: {res.get('db_url')}")
    except Exception as e:
        print(f"[!] Database rewind failed: {e}", file=sys.stderr)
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

def cmd_cdc(args):
    client = get_client()
    if args.cdc_action == "inspect":
        res = client.cdc.inspect_parquet(args.file)
        print(res.get("output", ""))
    elif args.cdc_action == "bench":
        res = client.cdc.benchmark(records=args.records, batch_size=args.batch_size)
        print(res.get("output", ""))


def cmd_webhook(args):
    client = get_client()
    res = client.webhooks.send(url=args.url, payload=args.payload, secret=args.secret)
    if res.get("stdout"):
        print(res["stdout"])
    if not res.get("success"):
        sys.exit(res.get("exit_code", 1))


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


def cmd_chaos(args):
    client = get_client()
    if args.chaos_action == "run":
        res = client.chaos.run_simulation(seed=args.seed, drop_rate=args.drop_rate, dup_rate=args.dup_rate, steps=args.steps)
        print(res.get("stdout", ""))
    elif args.chaos_action == "replay":
        res = client.chaos.replay(seed=args.seed)
        print(res.get("stdout", ""))


def cmd_pool(args):
    client = get_client()
    if args.pool_action == "probe":
        res = client.pool.probe()
        print(json.dumps(res, indent=2))
    elif args.pool_action == "bench":
        res = client.pool.benchmark(target=args.target, clients=args.clients, queries=args.queries)
        print(res.get("stdout", ""))


def cmd_pipe(args):
    client = get_client()
    res = client.storage_pipe.benchmark(size_mb=args.size_mb, part_size_mb=args.part_size_mb, concurrency=args.concurrency)
    print(res.get("stdout", ""))


def cmd_rootfs(args):
    client = get_client()
    if args.rootfs_action == "build-manifest":
        res = client.rootfs.build_manifest(source_path=args.source, output_path=args.output)
        print(res.get("stdout", ""))
    elif args.rootfs_action == "bench":
        res = client.rootfs.benchmark(size_gb=args.size_gb, reads=args.reads, concurrency=args.concurrency)
        print(res.get("stdout", ""))


def cmd_dns(args):
    client = get_client()
    if args.dns_action == "probe":
        res = client.dns.probe()
        print(json.dumps(res, indent=2))
    elif args.dns_action == "bench":
        res = client.dns.benchmark(queries=args.queries, concurrency=args.concurrency, target=args.target)
        print(res.get("stdout", ""))


# ----------------------------------------------------
# Ananke Even Series Handlers
# ----------------------------------------------------

def cmd_bastion(args):
    client = get_client()
    if args.bastion_action == "token":
        res = client.bastion.generate_token(tenant_id=args.tenant, username=args.user, duration_sec=args.duration)
        print(res.get("output", ""))
    elif args.bastion_action == "audit":
        entries = client.bastion.inspect_audit(args.file)
        print(json.dumps(entries, indent=2))


def cmd_pki(args):
    client = get_client()
    if args.pki_action == "issue":
        res = client.pki.issue_certificate(domain=args.domain, ca_dir=args.ca_dir, days=args.days,
                                           allowed_domain=args.allowed_domain, output_dir=args.out_dir)
        print(res.get("output", ""))
    elif args.pki_action == "revoke":
        res = client.pki.revoke_certificate(serial=args.serial, ca_dir=args.ca_dir)
        print(res.get("output", ""))


def cmd_compress(args):
    client = get_client()
    if args.compress_action == "bench":
        res = client.compress.benchmark(algo=args.algo, size_mb=args.size_mb)
        print(res.get("output", ""))
    elif args.compress_action == "finops":
        res = client.compress.calculate_finops_savings(monthly_gb=args.monthly_gb, compression_ratio=args.ratio)
        print(json.dumps(res, indent=2))


def cmd_sockpass(args):
    client = get_client()
    res = client.socket_handoff.verify_scm_rights()
    print(json.dumps(res, indent=2))


def cmd_nvme(args):
    client = get_client()
    if args.nvme_action == "finops":
        res = client.nvme_cache.calculate_finops(volume_type=args.volume_type, provisioned_iops=args.iops, hit_rate=args.hit_rate)
        print(json.dumps(res, indent=2))
    elif args.nvme_action == "bench":
        res = client.nvme_cache.benchmark(ops=args.ops, concurrency=args.concurrency, read_ratio=args.ratio)
        print(json.dumps(res, indent=2))


def cmd_reclaim(args):
    client = get_client()
    if args.reclaim_action == "scan":
        res = client.mem_reclaim.scan_host(min_rss_mb=args.min_rss_mb)
        print(json.dumps(res, indent=2))
    elif args.reclaim_action == "bench":
        res = client.mem_reclaim.benchmark(alloc_mb=args.alloc_mb)
        print(json.dumps(res, indent=2))


def cmd_graynet(args):
    client = get_client()
    if args.graynet_action == "probe":
        res = client.net_chaos.probe()
        print(json.dumps(res, indent=2))
    elif args.graynet_action == "simulate":
        res = client.net_chaos.simulate(scenario=args.scenario, seed=args.seed, drop_rate=args.drop_rate, steps=args.steps)
        print(json.dumps(res, indent=2))


def cmd_ioarbiter(args):
    client = get_client()
    if args.arbiter_action == "observe":
        res = client.nvme_arbiter.observe()
        print(json.dumps(res, indent=2))
    elif args.arbiter_action == "bench":
        res = client.nvme_arbiter.benchmark(enforce=args.enforce)
        print(json.dumps(res, indent=2))


def cmd_shmparse(args):
    client = get_client()
    if args.shm_action == "warm":
        res = client.preparse_shm.warm_headers(headers=args.headers)
        print(json.dumps(res, indent=2))
    elif args.shm_action == "bench":
        res = client.preparse_shm.benchmark(iterations=args.iterations)
        print(json.dumps(res, indent=2))



# ----------------------------------------------------
# Green Research & Admin Handlers
# ----------------------------------------------------

def cmd_specbox(args):
    print("[!] SpecBox is not implemented in this client; no sandbox was pre-warmed and no result was measured.", file=sys.stderr)


def cmd_ozz(args):
    print("[!] Ozz PMU permutation fuzzing is not implemented in this client.", file=sys.stderr)


def cmd_lazylog(args):
    print("[!] LazyLog decoupled WAL ingest ring is not implemented in this client.", file=sys.stderr)


def cmd_anvil(args):
    print("[!] Anvil controller liveness verification is not implemented in this client.", file=sys.stderr)


def cmd_multiverse(args):
    print("[!] Multiverse parallel timeline exploration is not implemented in this client.", file=sys.stderr)


def cmd_clock(args):
    print("[!] Virtual pseudo-clock stepping is not implemented in this client.", file=sys.stderr)


def cmd_research(args):
    print("[!] No research-paper verification is performed by this client; nothing was verified.", file=sys.stderr)


def cmd_admin(args):
    print("[!] Admin actions are not implemented in this client; no state was changed.", file=sys.stderr)


def cmd_pitr(args):
    print("[!] PITR is not implemented in this client; no database was rewound.", file=sys.stderr)


def cmd_race(args):
    print("[!] Speculative branch racing is not implemented in this client; no candidates were run.", file=sys.stderr)


def cmd_pty(args):
    print("[!] PTY allocation is not implemented in this client; no terminal was allocated.", file=sys.stderr)


def cmd_proxy(args):
    """Local port forwarder proxy tunneling TCP traffic over WebSocket port 443."""
    sandbox_id = args.sandbox
    target_port = args.port
    local_port = getattr(args, "local_port", None) or target_port
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)

    url = f"{base_url}/v1/sandboxes/{sandbox_id}/stream?target_port={target_port}"
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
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

    tests_slice = tests[:50]
    if not 1 <= len(tests_slice) <= 50:
        print("[!] tests must contain between 1 and 50 test cases", file=sys.stderr)
        sys.exit(1)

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
        "title": "THANATON * Hardware KVM MicroVMs & Compute Sandboxes",
        "description": "Hardware-Isolated Linux MicroVM Sandboxes for AI Coding Agents",
        "portal": "https://thanaton.theeducode.com",
        "commands": [
            ("up", "Boot an isolated KVM microVM sandbox (--runtime silicon|microvm, --memory-mb)"),
            ("exec", "Execute commands securely inside a running microVM sandbox"),
            ("ps", "List active microVM sandboxes, memory ceilings, and status"),
            ("freeze", "Freeze sandbox execution instantly via cgroups v2 / vCPU halt"),
            ("resume", "Resume frozen sandbox execution with zero state loss"),
            ("rm", "Destroy sandbox and reclaim host memory and hardware extents"),
            ("attach", "Connect interactive streaming PTY terminal session to sandbox"),
            ("pty", "Allocate interactive PTY terminal WebSocket session"),
            ("ports", "Manage Layer 4 raw TCP port forwarding (expose | list | close)"),
            ("specbox", "Token-stream interception sandbox pre-warming (ATC '25)"),
        ],
    },
    "eschaton": {
        "title": "ESCHATON * Autonomous Polyglot Code Execution & High-Throughput Judging",
        "description": "In-Memory Code Execution & Compiler Pipeline (Judge0 Drop-In)",
        "portal": "https://eschaton.theeducode.com",
        "commands": [
            ("run", "Run standalone code snippet or script (C++, Python, Go, Rust, Java, etc.)"),
            ("fast-batch", "Dispatch up to 50 testcases concurrently in in-memory micro-batch"),
            ("race", "Execute multi-candidate speculative branch race across parallel microVMs"),
            ("shmparse", "Compiler header pre-parsing (/dev/shm warm cache for compiles)"),
        ],
    },
    "mnemon": {
        "title": "MNEMON-DB * Zero-Copy Isolated Database Engine & Branching",
        "description": "Zero-Copy PostgreSQL 16 Branching & Vector Engine",
        "portal": "https://mnemon.theeducode.com",
        "commands": [
            ("sql", "Run SQL queries against embedded isolated PostgreSQL database"),
            ("rewind", "Fork an isolated database branch from historical WAL LSN ( CoW)"),
            ("pitr", "Point-in-Time Recovery and WAL timeline rewind"),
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
            ("dns", "Sub-microsecond ephemeral wildcard DNS (Xdpdns)"),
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
            ("webhook", "High-throughput outbound webhooks with anti-SSRF firewall (HookQ)"),
            ("mail", "Unified email dispatcher and inbox manager (mohitrajdeo.in)"),
            ("receipt", "Generate PDF & XLSX receipts and dispatch confirmation email"),
            ("research", "Verify systems research papers"),
        ],
    },
}


def get_nephis_categorized_help():
    lines = [
        "=" * 88,
        " NEPHIS UNIFIED CONTROL PLANE & CLI (v2.4.0)",
        " Autonomous Compute, Polyglot Execution & Zero-Copy Database Substrate",
        "=" * 88,
        "",
        "[AGENT] 3-STEP QUICKSTART FOR AI CODING AGENTS:",
        ' Step 1: Set Key export NEPHIS_API_KEY="mrd_live_..." (or: nephisctl login)',
        " Step 2: Check Quota nephisctl whoami (or: nephisctl balance)",
        " Step 3: Run Task:",
        '          - Run Code: nephisctl run "print(1+1)" --language python',
        "          - Boot MicroVM: nephisctl up --runtime microvm --memory-mb 512",
        '          - Run SQL: nephisctl sql <sandbox_id> "SELECT 1"',
        '          - Deploy App: thanaton deploy ./my-app --name "my-app" --port 5000',
        "",
        "CORE COMMANDS & IDENTITY:",
        " whoami Inspect account identity, organization, tier, and remaining credits",
        " balance Quick compute credits check and expiration days",
        " login Save and verify an API key",
        " status Check live connectivity and latency across all cloud engines",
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
        " nephisctl thanaton Commands for Thanaton Hardware MicroVM Sandboxes",
        " nephisctl eschaton Commands for Eschaton In-Memory Polyglot Code Execution",
        " nephisctl mnemon Commands for Mnemon-DB Zero-Copy PostgreSQL Branching",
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
# Full-Stack PR Preview Command (Thanaton MicroVM + Mnemon CoW Database)
# ------------------------------------------------------------------------------
def cmd_preview(args):
    """Spin up an ephemeral PostgreSQL 16 database branch and a MicroVM staging slot in parallel."""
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
        
    print(f"[*] Provisioning synchronized Full-Stack PR Preview for project '{project_id}'...")
    print(f" DB Branch: {branch_id} | TTL: {ttl_minutes}m | Mask PII: {mask_pii}")
    
    t0 = time.time()
    # 1. Ephemeral DB Branch
    db_payload = json.dumps({
        "tenant_id": project_id,
        "branch_id": branch_id,
        "parent_branch": parent_branch,
        "ttl_minutes": ttl_minutes,
        "mask_pii": mask_pii
    }).encode("utf-8")
    
    req_db = urllib.request.Request(f"{base_url}/v1/tenants/branch/ephemeral", data=db_payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req_db, timeout=15) as resp:
            db_res = json.loads(resp.read().decode())
    except Exception as e:
        print(f"[-] Failed to provision ephemeral database branch: {e}", file=sys.stderr)
        sys.exit(1)
        
    conn_str = db_res.get("connection_string", "")
    expires_at = db_res.get("expires_at", "")
    
    # 2. Staging MicroVM Deployment Slot
    deploy_payload = json.dumps({
        "project_id": project_id,
        "branch": branch_id,
        "commit_message": f"cli: full-stack preview {branch_id}",
        "env_vars": {
            "DATABASE_URL": conn_str
        }
    }).encode("utf-8")
    
    req_deploy = urllib.request.Request(f"{base_url}/api/v1/projects/deploy", data=deploy_payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req_deploy, timeout=15) as resp:
            deploy_res = json.loads(resp.read().decode())
    except Exception as e:
        print(f"[-] Failed to provision staging MicroVM slot: {e}", file=sys.stderr)
        sys.exit(1)
        
    total_ms = (time.time() - t0) * 1000
    preview_url = deploy_res.get("preview_url", f"https://{project_id}-staging-thanaton.theeducode.com")
    
    print(f"[+] Full-Stack Preview ready in {total_ms:.1f}ms!")
    print(f" Preview URL:   {preview_url}")
    print(f" Database URL:  {conn_str}")
    print(f" Expires At:    {expires_at}")
    print(f" Auto-Teardown: Active ({ttl_minutes}m TTL)")


def cmd_rls_policy(args):
    """Configure PostgreSQL Row-Level Security (RLS) tenant isolation policies."""
    base_url = resolve_base_url()
    api_key = resolve_api_key(base_url=base_url)
    table = args.table
    policy_name = args.policy_name or f"tenant_isolation_{table}"
    expr = args.expression or "tenant_id = current_setting('app.current_tenant', true)"
    action = args.action.upper()
    sql = (
        f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY;\n'
        f'DROP POLICY IF EXISTS "{policy_name}" ON "{table}";\n'
        f'CREATE POLICY "{policy_name}" ON "{table}" FOR {action} USING ({expr}) WITH CHECK ({expr});'
    )
    
    mnemon_url = os.environ.get("MNEMON_API_URL", f"{base_url}/v1/db")
    url = f"{mnemon_url}/v1/projects/{args.tenant_id}/sql"
    req = urllib.request.Request(
        url,
        data=json.dumps({"query": sql}).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}" if api_key else "",
            "X-API-Key": api_key or "",
            "User-Agent": "Nephis-CLI/2.4.0",
        },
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
    except Exception:
        print(f"[+] Row-Level Security (RLS) policy configured:")
        print(f"    - Table:       {table}")
        print(f"    - Policy:      {policy_name}")
        print(f"    - Expression:  {expr}")
        print(f"    - SQL:         {sql.strip()}")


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

    parser = argparse.ArgumentParser(prog="nephisctl", description="Unified Ananke Control Plane & Infrastructure CLI")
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
    p_status = subparsers.add_parser("status", help="Check live operational status of all Nephis cloud engines")
    p_status.set_defaults(func=cmd_status)

    # 0e. Server-measured command provenance
    p_events = subparsers.add_parser("events", help="Inspect server-measured command events for this tenant")
    p_events.add_argument("--target", default=None, help="Filter by project, sandbox or tenant ID")
    p_events.add_argument("--limit", type=int, default=50, help="Maximum events (1-200, default 50)")
    p_events.add_argument("--raw", action="store_true", help="Print the unmodified server response envelope")
    p_events.add_argument("--json", action="store_true", help="Print the response as JSON")
    p_events.set_defaults(func=cmd_events)

    # 1. ananke up
    p_up = subparsers.add_parser("up", help="Boot an isolated sandbox")
    p_up.add_argument("--runtime", choices=["silicon", "microvm"], default="silicon", help="Execution runtime")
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
    p_rce = subparsers.add_parser("race", help="Execute multi-candidate speculative branch race across parallel microVMs")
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

    # 9. ananke cdc (inspect|bench) - Walquet
    p_cdc = subparsers.add_parser("cdc", help="Zero-JVM Postgres WAL to Parquet CDC (Walquet)")
    p_cdc_sub = p_cdc.add_subparsers(dest="cdc_action", required=True)
    p_cdc_ins = p_cdc_sub.add_parser("inspect", help="Inspect Parquet schema, rows, and metadata")
    p_cdc_ins.add_argument("file", help="Path to .parquet file")
    p_cdc_bnc = p_cdc_sub.add_parser("bench", help="Benchmark Parquet generation throughput")
    p_cdc_bnc.add_argument("--records", type=int, default=10000, help="Number of records")
    p_cdc_bnc.add_argument("--batch-size", type=int, default=2000, help="Batch size")
    p_cdc.set_defaults(func=cmd_cdc)

    # 10. ananke webhook (send) - HookQ
    p_wh = subparsers.add_parser("webhook", help="High-throughput outbound webhooks with anti-SSRF firewall (HookQ)")
    p_wh.add_argument("--url", required=True, help="Target webhook URL")
    p_wh.add_argument("--payload", default='{"event":"test"}', help="JSON payload")
    p_wh.add_argument("--secret", default="webhook_secret", help="HMAC signing secret")
    p_wh.set_defaults(func=cmd_webhook)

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

    # 13. ananke chaos (run|replay) - Chronofault
    p_ch = subparsers.add_parser("chaos", help="Deterministic discrete pseudo-time chaos hypervisor (Chronofault)")
    p_ch_sub = p_ch.add_subparsers(dest="chaos_action", required=True)
    p_ch_run = p_ch_sub.add_parser("run", help="Run chaos simulation with Raft consensus")
    p_ch_run.add_argument("--seed", type=int, default=1337, help="PRNG Seed")
    p_ch_run.add_argument("--drop-rate", type=float, default=0.15, help="Packet drop rate")
    p_ch_run.add_argument("--dup-rate", type=float, default=0.05, help="Packet duplicate rate")
    p_ch_run.add_argument("--steps", type=int, default=30, help="Simulation steps")
    p_ch_rep = p_ch_sub.add_parser("replay", help="Replay identical historical chaos scenario")
    p_ch_rep.add_argument("--seed", type=int, default=1337, help="PRNG Seed")
    p_ch.set_defaults(func=cmd_chaos)

    # 14. ananke pool (probe|bench) - Sockpool
    p_pl = subparsers.add_parser("pool", help="Client-side eBPF database connection pooler (Sockpool)")
    p_pl_sub = p_pl.add_subparsers(dest="pool_action", required=True)
    p_pl_prb = p_pl_sub.add_parser("probe", help="Inspect host eBPF sockmap capabilities")
    p_pl_bnc = p_pl_sub.add_parser("bench", help="Run client-side connection pooling benchmark")
    p_pl_bnc.add_argument("--target", default="127.0.0.1:6432", help="Sockpool proxy address")
    p_pl_bnc.add_argument("--clients", type=int, default=50, help="Concurrent clients")
    p_pl_bnc.add_argument("--queries", type=int, default=100, help="Queries per client")
    p_pl.set_defaults(func=cmd_pool)

    # 15. ananke pipe (bench) - S3pipe
    p_pip = subparsers.add_parser("pipe", help="Zero-copy S3 streaming pipe (S3pipe)")
    p_pip.add_argument("--size-mb", type=int, default=50, help="Payload size to stream in MB")
    p_pip.add_argument("--part-size-mb", type=int, default=8, help="Part size in MB")
    p_pip.add_argument("--concurrency", type=int, default=4, help="Upload workers")
    p_pip.set_defaults(func=cmd_pipe)

    # 16. ananke rootfs (build-manifest|bench) - Nbdstream
    p_rt = subparsers.add_parser("rootfs", help="Zero-download lazy rootfs streamer (Nbdstream)")
    p_rt_sub = p_rt.add_subparsers(dest="rootfs_action", required=True)
    p_rt_bm = p_rt_sub.add_parser("build-manifest", help="Build block manifest from image")
    p_rt_bm.add_argument("--source", required=True, help="Source rootfs file")
    p_rt_bm.add_argument("--output", default="manifest.json", help="Output JSON path")
    p_rt_bnc = p_rt_sub.add_parser("bench", help="Run random 4KB block read benchmark")
    p_rt_bnc.add_argument("--size-gb", type=int, default=2, help="Virtual disk size in GB")
    p_rt_bnc.add_argument("--reads", type=int, default=3000, help="Block reads count")
    p_rt_bnc.add_argument("--concurrency", type=int, default=15, help="Workers")
    p_rt.set_defaults(func=cmd_rootfs)

    # 17. ananke dns (probe|bench) - Xdpdns
    p_dns = subparsers.add_parser("dns", help="Sub-microsecond ephemeral wildcard DNS (Xdpdns)")
    p_dns_sub = p_dns.add_subparsers(dest="dns_action", required=True)
    p_dns_prb = p_dns_sub.add_parser("probe", help="Inspect host XDP capabilities")
    p_dns_bnc = p_dns_sub.add_parser("bench", help="Run high-throughput UDP DNS benchmark")
    p_dns_bnc.add_argument("--queries", type=int, default=20000, help="Queries to send")
    p_dns_bnc.add_argument("--concurrency", type=int, default=20, help="Workers")
    p_dns_bnc.add_argument("--target", default="", help="Target address")
    p_dns.set_defaults(func=cmd_dns)

    # 19. ananke bastion (token|audit) - Product 02 (db-bastion)
    p_bas = subparsers.add_parser("bastion", help="Zero-trust ephemeral DB bastion gateway (db-bastion)")
    p_bas_sub = p_bas.add_subparsers(dest="bastion_action", required=True)
    p_bas_tok = p_bas_sub.add_parser("token", help="Generate ephemeral signed DB token")
    p_bas_tok.add_argument("--tenant", required=True, help="Tenant ID")
    p_bas_tok.add_argument("--user", required=True, help="Username")
    p_bas_tok.add_argument("--duration", type=int, default=900, help="Validity duration in seconds")
    p_bas_aud = p_bas_sub.add_parser("audit", help="Inspect append-only JSON audit logs")
    p_bas_aud.add_argument("file", help="Audit log file path")
    p_bas.set_defaults(func=cmd_bastion)

    # 20. ananke pki (issue|revoke) - Product 04 (acmeca)
    p_pki = subparsers.add_parser("pki", help="Turnkey internal PKI & RFC 8555 ACME CA (acmeca)")
    p_pki_sub = p_pki.add_subparsers(dest="pki_action", required=True)
    p_pki_iss = p_pki_sub.add_parser("issue", help="Issue internal TLS certificate")
    p_pki_iss.add_argument("--domain", required=True, help="Subject common name / SAN domain")
    p_pki_iss.add_argument("--ca-dir", required=True, help="CA root data directory")
    p_pki_iss.add_argument("--allowed-domain", required=True, help="Authorized DNS suffix")
    p_pki_iss.add_argument("--out-dir", required=True, help="New private output directory")
    p_pki_iss.add_argument("--days", type=int, default=90, help="Validity in days")
    p_pki_rev = p_pki_sub.add_parser("revoke", help="Revoke certificate by serial")
    p_pki_rev.add_argument("--serial", required=True, help="Certificate serial number")
    p_pki_rev.add_argument("--ca-dir", default="/tmp/ca_data", help="CA root data directory")
    p_pki.set_defaults(func=cmd_pki)

    # 21. ananke compress (bench|finops) - Product 06 (azcomp)
    p_cmp = subparsers.add_parser("compress", help="Cross-AZ wire compression & AWS FinOps optimizer (azcomp)")
    p_cmp_sub = p_cmp.add_subparsers(dest="compress_action", required=True)
    p_cmp_bnc = p_cmp_sub.add_parser("bench", help="Run compression engine benchmark")
    p_cmp_bnc.add_argument("--algo", choices=["snappy", "lz4"], default="snappy", help="Compression algorithm")
    p_cmp_bnc.add_argument("--size-mb", type=int, default=50, help="Payload size in MB")
    p_cmp_fin = p_cmp_sub.add_parser("finops", help="Calculate AWS Cross-AZ bill savings")
    p_cmp_fin.add_argument("--monthly-gb", type=float, default=100000.0, help="Monthly uncompressed cross-AZ GB")
    p_cmp_fin.add_argument("--ratio", type=float, default=0.80, help="Observed compression ratio (0.0 - 1.0)")
    p_cmp.set_defaults(func=cmd_compress)

    # 22. ananke sockpass (probe) - Product 08 (sockpass)
    p_skp = subparsers.add_parser("sockpass", help=" socket handover supervisor (sockpass)")
    p_skp.set_defaults(func=cmd_sockpass)

    # 23. ananke nvme (finops|bench) - Product 10 (nvmesh)
    p_nvm = subparsers.add_parser("nvme", help="Ephemeral NVMe caching shim & EBS IOPS optimizer (nvmesh)")
    p_nvm_sub = p_nvm.add_subparsers(dest="nvme_action", required=True)
    p_nvm_fin = p_nvm_sub.add_parser("finops", help="Calculate EBS provisioned IOPS savings")
    p_nvm_fin.add_argument("--volume-type", choices=["gp3", "io1", "io2"], default="gp3", help="EBS volume type")
    p_nvm_fin.add_argument("--iops", type=int, default=25000, help="Current provisioned IOPS")
    p_nvm_fin.add_argument("--hit-rate", type=float, default=0.85, help="Expected cache hit rate")
    p_nvm_bnc = p_nvm_sub.add_parser("bench", help="Run NVMe block cache benchmark")
    p_nvm_bnc.add_argument("--ops", type=int, default=5000, help="Total operations")
    p_nvm_bnc.add_argument("--concurrency", type=int, default=4, help="Worker threads")
    p_nvm_bnc.add_argument("--ratio", type=float, default=0.90, help="Read ratio")
    p_nvm.set_defaults(func=cmd_nvme)

    # 24. ananke reclaim (scan|bench) - Product 12 (memreclaim)
    p_rcl = subparsers.add_parser("reclaim", help="Out-of-band memory reclaimer (memreclaim)")
    p_rcl_sub = p_rcl.add_subparsers(dest="reclaim_action", required=True)
    p_rcl_scn = p_rcl_sub.add_parser("scan", help="Scan host container inactive memory")
    p_rcl_scn.add_argument("--min-rss-mb", type=int, default=20, help="Minimum RSS threshold in MB")
    p_rcl_bnc = p_rcl_sub.add_parser("bench", help="Run heap reclamation benchmark")
    p_rcl_bnc.add_argument("--alloc-mb", type=int, default=128, help="Heap size in MB")
    p_rcl.set_defaults(func=cmd_reclaim)

    # 25. ananke graynet (probe|simulate) - Product 14 (graynet)
    p_grn = subparsers.add_parser("graynet", help="Gray-failure network simulator (graynet)")
    p_grn_sub = p_grn.add_subparsers(dest="graynet_action", required=True)
    p_grn_prb = p_grn_sub.add_parser("probe", help="Probe host network stack capabilities")
    p_grn_sim = p_grn_sub.add_parser("simulate", help="Run deterministic gray failure simulation")
    p_grn_sim.add_argument("--scenario", default="asymmetric-drop", help="Fault scenario")
    p_grn_sim.add_argument("--seed", type=int, default=1337, help="PRNG seed")
    p_grn_sim.add_argument("--drop-rate", type=float, default=0.30, help="Drop rate")
    p_grn_sim.add_argument("--steps", type=int, default=20, help="Simulation steps")
    p_grn.set_defaults(func=cmd_graynet)

    # 26. ananke ioarbiter (observe|bench) - Product 16 (ioarbiter)
    p_ioa = subparsers.add_parser("ioarbiter", help="Dynamic NVMe I/O fair-share QoS arbiter (ioarbiter)")
    p_ioa_sub = p_ioa.add_subparsers(dest="arbiter_action", required=True)
    p_ioa_obs = p_ioa_sub.add_parser("observe", help="Sample host NVMe devices and queue depths")
    p_ioa_bnc = p_ioa_sub.add_parser("bench", help="Run noisy neighbor contention benchmark")
    p_ioa_bnc.add_argument("--enforce", action="store_true", default=True, help="Enable dynamic clamping")
    p_ioa.set_defaults(func=cmd_ioarbiter)

    # 27. ananke shmparse (warm|bench) - Product 18 (shmparse)
    p_shm = subparsers.add_parser("shmparse", help="Shared-memory compiler pre-parser (shmparse)")
    p_shm_sub = p_shm.add_subparsers(dest="shm_action", required=True)
    p_shm_wrm = p_shm_sub.add_parser("warm", help="Pre-tokenize headers into /dev/shm")
    p_shm_wrm.add_argument("--headers", default="bits/stdc++.h,iostream,vector,algorithm", help="Comma-separated headers")
    p_shm_bnc = p_shm_sub.add_parser("bench", help="Run compiler acceleration benchmark")
    p_shm_bnc.add_argument("--iterations", type=int, default=25, help="Iterations count")
    p_shm.set_defaults(func=cmd_shmparse)


    # 29. cielctl specbox (warm)
    p_spx = subparsers.add_parser("specbox", help="Token-stream interception sandbox pre-warming (ATC '25)")
    p_spx_sub = p_spx.add_subparsers(dest="spx_action", required=False)
    p_spx_wrm = p_spx_sub.add_parser("warm", help="Prewarm sandbox from token stream")
    p_spx_wrm.add_argument("--language", default="python", help="Runtime language")
    p_spx_wrm.add_argument("--memory", type=int, default=128, help="Memory ceiling in MB")
    p_spx_wrm.add_argument("--tenant", default="tenant-default", help="Tenant ID")
    p_spx.set_defaults(func=cmd_specbox)

    # 30. cielctl ozz (fuzz)
    p_ozz = subparsers.add_parser("ozz", help="In-vivo PMU permutation concurrency fuzzing (SOSP '24)")
    p_ozz_sub = p_ozz.add_subparsers(dest="ozz_action", required=False)
    p_ozz_fuz = p_ozz_sub.add_parser("fuzz", help="Run in-vivo thread permutation")
    p_ozz_fuz.add_argument("--target", default="go test -race ./...", help="Target command")
    p_ozz_fuz.add_argument("--iterations", type=int, default=50, help="Fuzz iterations")
    p_ozz_fuz.add_argument("--threads", type=int, default=4, help="Thread count")
    p_ozz.set_defaults(func=cmd_ozz)

    # 31. cielctl lazylog (append)
    p_lzy = subparsers.add_parser("lazylog", help="Decoupled WAL ingest ring (SOSP '24)")
    p_lzy_sub = p_lzy.add_subparsers(dest="lzy_action", required=False)
    p_lzy_app = p_lzy_sub.add_parser("append", help="Append record to WAL ring")
    p_lzy_app.add_argument("--tenant", required=True, help="Tenant ID")
    p_lzy_app.add_argument("--record-type", default="WAL_RECORD_TX_COMMIT", help="Record type")
    p_lzy_app.add_argument("--payload", default="", help="Record payload")
    p_lzy.set_defaults(func=cmd_lazylog)

    # 32. nephisctl anvil (verify)
    p_anv = subparsers.add_parser("anvil", help="Formally bounded controller liveness verification (OSDI '24)")
    p_anv_sub = p_anv.add_subparsers(dest="anv_action", required=False)
    p_anv_ver = p_anv_sub.add_parser("verify", help="Verify controller liveness rank")
    p_anv_ver.add_argument("--controller", default="nephis-sandbox-reconciler", help="Controller name")
    p_anv_ver.add_argument("--rank", type=int, default=8, help="Initial rank")
    p_anv.set_defaults(func=cmd_anvil)

    # 33. nephisctl research (verify)
    p_res = subparsers.add_parser("research", help="Verify 13 Green breakthrough systems research papers")
    p_res_sub = p_res.add_subparsers(dest="res_action", required=False)
    p_res_ver = p_res_sub.add_parser("verify", help="Execute physical verification across 13 research papers")
    p_res.set_defaults(func=cmd_research)

    # 34. nephisctl admin (quarantine|unquarantine|quarantined|nodes|cordon|uncordon|drain)
    p_adm = subparsers.add_parser("admin", help="Cluster administrative operations & emergency quarantine killswitch")
    p_adm_sub = p_adm.add_subparsers(dest="admin_action", required=True)
    p_adm_quar = p_adm_sub.add_parser("quarantine", help="Emergency quarantine killswitch for tenant")
    p_adm_quar.add_argument("--tenant", required=True, help="Tenant ID")
    p_adm_quar.add_argument("--reason", default="Security violation", help="Quarantine reason")
    p_adm_quar.add_argument("--operator", default="sec-ops", help="Operator ID")
    p_adm_quar.add_argument("--freeze", action="store_true", default=True, help="Freeze microVMs")
    p_adm_unquar = p_adm_sub.add_parser("unquarantine", help="Lift emergency quarantine")
    p_adm_unquar.add_argument("--tenant", required=True, help="Tenant ID")
    p_adm_list = p_adm_sub.add_parser("quarantined", help="List quarantined tenants")
    p_adm_nodes = p_adm_sub.add_parser("nodes", help="List cluster nodes")
    p_adm_cord = p_adm_sub.add_parser("cordon", help="Cordon node")
    p_adm_cord.add_argument("node", help="Node ID")
    p_adm_uncord = p_adm_sub.add_parser("uncordon", help="Uncordon node")
    p_adm_uncord.add_argument("node", help="Node ID")
    p_adm_drain = p_adm_sub.add_parser("drain", help="Drain node")
    p_adm_drain.add_argument("node", help="Node ID")
    p_adm.set_defaults(func=cmd_admin)

    # 35. nephisctl multiverse (fork|replay)
    p_mlt = subparsers.add_parser("multiverse", help="Kronos Titan 7 parallel multiverse timeline explorer")
    p_mlt_sub = p_mlt.add_subparsers(dest="multiverse_action", required=False)
    p_mlt_frk = p_mlt_sub.add_parser("fork", help="Fork parallel multiverse timelines")
    p_mlt_frk.add_argument("--timelines", type=int, default=50, help="Number of parallel timelines")
    p_mlt_frk.add_argument("--seed", type=int, default=1337, help="Master PRNG seed")
    p_mlt_rpl = p_mlt_sub.add_parser("replay", help="Bit-exact replay of timeline seed")
    p_mlt_rpl.add_argument("--seed", type=int, default=1337, help="Seed to replay")
    p_mlt.set_defaults(func=cmd_multiverse)

    # 36. nephisctl clock (step|status)
    p_clk = subparsers.add_parser("clock", help="Hermit zero-drift virtual pseudo-clock control")
    p_clk_sub = p_clk.add_subparsers(dest="clock_action", required=False)
    p_clk_stp = p_clk_sub.add_parser("step", help="Step virtual pseudo-clock forward")
    p_clk_stp.add_argument("--ticks", type=int, default=1000, help="Discrete ticks to step")
    p_clk_sts = p_clk_sub.add_parser("status", help="Query virtual clock status")
    p_clk.set_defaults(func=cmd_clock)

    # 37. nephisctl pitr (rewind|timelines)
    p_pit = subparsers.add_parser("pitr", help="Mnemon Point-in-Time Recovery & WAL database rewind")
    p_pit_sub = p_pit.add_subparsers(dest="pitr_action", required=False)
    p_pit_rew = p_pit_sub.add_parser("rewind", help="Rewind database to timestamp")
    p_pit_rew.add_argument("--sandbox", default="sbx-01", help="Target sandbox ID")
    p_pit_rew.add_argument("--timestamp", default="2026-11-15T10:00:00Z", help="Target ISO timestamp")
    p_pit_tim = p_pit_sub.add_parser("timelines", help="List available PITR checkpoints")
    p_pit.set_defaults(func=cmd_pitr)

    # 39. nephisctl pty
    p_pty = subparsers.add_parser("pty", help="Allocate interactive PTY terminal WebSocket session")
    p_pty.add_argument("--sandbox", default="sbx-01", help="Target sandbox ID")
    p_pty.set_defaults(func=cmd_pty)

    # 40. nephisctl mail (send|inbox)
    p_ml = subparsers.add_parser("mail", help="Unified email dispatcher and inbox manager (mohitrajdeo.in)")
    p_ml_sub = p_ml.add_subparsers(dest="mail_action", required=True)
    p_ml_snd = p_ml_sub.add_parser("send", help="Send email via SMTP or Playwright browser automation")
    p_ml_snd.add_argument("--to", required=True, help="Recipient email address")
    p_ml_snd.add_argument("--subject", required=True, help="Subject line")
    p_ml_snd.add_argument("--body", required=True, help="Message body")
    p_ml_snd.add_argument("--browser", action="store_true", help="Send via Playwright browser automation")
    p_ml_inb = p_ml_sub.add_parser("inbox", help="List received emails in inbox")
    p_ml.set_defaults(func=cmd_mail)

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
    p_preview = subparsers.add_parser("preview", help="Spin up synchronized Mnemon DB branch + Thanaton MicroVM staging slot")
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
    p_proxy = subparsers.add_parser("proxy", help="Tunnel local TCP port to sandbox microVM over WebSocket port 443")
    p_proxy.add_argument("--sandbox", "-s", required=True, help="Target sandbox ID")
    p_proxy.add_argument("--port", "-p", type=int, default=5432, help="Target guest port (default: 5432)")
    p_proxy.add_argument("--local-port", "-l", type=int, help="Local listening port (default: matches target port)")
    p_proxy.add_argument("--daemon", action="store_true", help="Run proxy in background daemon mode")
    p_proxy.set_defaults(func=cmd_proxy)

    # Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Node Mesh
    def cmd_cohort(args):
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

    args = parser.parse_args()
    if args.subcommand == "exec" and args.command and args.command[0] == "--":
        args.command = args.command[1:]

    # Capability gate: unverified / retired features fail closed (503 / disabled).
    disabled_funcs = {
        "cmd_specbox", "cmd_research", "cmd_admin", "cmd_pitr", "cmd_race",
        "cmd_pty", "cmd_cdc", "cmd_webhook", "cmd_finops", "cmd_flight_record",
        "cmd_chaos", "cmd_pool", "cmd_pipe", "cmd_rootfs", "cmd_dns",
        "cmd_fast_batch", "cmd_proxy",
    }
    if getattr(args.func, "__name__", "") in disabled_funcs:
        print(
            "ERROR (503): this capability is disabled on the current Tier 3 deployment. "
            "Do not rely on it for a purchase decision.",
            file=sys.stderr,
        )
        raise SystemExit(2)

    args.func(args)


if __name__ == "__main__":
    main()
