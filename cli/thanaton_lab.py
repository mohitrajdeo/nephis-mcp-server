"""Thanaton lab commands for the sdk/cli launcher.

Implements the lab / lab-branch / lab-grade and database-grant routes exposed by
the Thanaton control plane (and proxied by nephis-gateway). All values printed
by these commands come from the provider response; failures propagate with
their real HTTP status, verbatim response body, and an actionable hint.
"""

import argparse
import json
import os
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from _cli_util import (  # noqa: E402
    RequestFailed,
    admin_base_url,
    fail,
    print_result,
    request,
)

VALID_ISOLATION_MODES = ("logical", "process")
VALID_DATABASE_ENGINES = ("postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant")
VALID_GRANT_SCOPES = ("fork_read", "fork_grade")
VALID_GRANT_VISIBILITIES = ("granted", "public", "private")
VALID_SERVICE_ROLES = ("backend", "frontend", "worker")
VALID_LAB_EXECUTION_MODES = ("sandbox",)


def normalize_isolation_mode(value):
    """Return 'logical' or 'process'. Legacy 'database' normalizes to 'logical'."""
    if value is None or not str(value).strip():
        return "logical"
    mode = str(value).strip().lower()
    if mode == "database":
        mode = "logical"
    if mode not in VALID_ISOLATION_MODES:
        raise ValueError(
            f"invalid isolation mode {value!r}; expected logical or process"
        )
    return mode


def normalize_execution_mode(value):
    if value is None or not str(value).strip():
        return "sandbox"
    mode = str(value).strip().lower()
    if mode not in VALID_LAB_EXECUTION_MODES:
        raise ValueError(
            f"invalid execution mode {value!r}; lab commands support sandbox only"
        )
    return mode


def normalize_databases(databases):
    """Validate and deduplicate the 6 selective Mnemon database engines."""
    normalized = []
    seen = set()
    for raw in (databases or []):
        engine = str(raw).strip().lower()
        if engine not in VALID_DATABASE_ENGINES:
            raise ValueError(
                f"unsupported database engine {raw!r}; expected one of "
                f"{', '.join(VALID_DATABASE_ENGINES)}"
            )
        if engine in seen:
            raise ValueError(f"duplicate database engine {engine!r}")
        seen.add(engine)
        normalized.append(engine)
    return normalized


def parse_service(spec):
    """Parse ROLE:RUNTIME[:PORT] into the control-plane service object."""
    parts = str(spec).split(":")
    if len(parts) not in (2, 3):
        raise ValueError(
            f"invalid service {spec!r}; expected ROLE:RUNTIME[:PORT] "
            "(role is backend, frontend or worker)"
        )
    role = parts[0].strip().lower()
    runtime = parts[1].strip()
    if role not in VALID_SERVICE_ROLES:
        raise ValueError(
            f"invalid service role {role!r}; expected backend, frontend or worker"
        )
    if not runtime:
        raise ValueError(f"service {spec!r} is missing a runtime")
    service = {"role": role, "runtime": runtime, "auto_start": True}
    if len(parts) == 3:
        try:
            port = int(parts[2])
        except ValueError:
            raise ValueError(f"invalid service port {parts[2]!r}; expected an integer")
        if not (1 <= port <= 65535):
            raise ValueError(f"invalid service port {port}; expected 1-65535")
        service["port"] = port
    return service


def build_lab_create_payload(name, slug=None, databases=None, services=None,
                             init_command=None):
    clean_name = str(name or "").strip()
    if not clean_name:
        raise ValueError("lab name is required")
    service_list = [dict(s) for s in (services or [])]
    if not service_list:
        raise ValueError("at least one --service ROLE:RUNTIME[:PORT] is required")
    payload = {
        "name": clean_name,
        "execution_mode": "sandbox",
        "databases": normalize_databases(databases),
        "services": service_list,
    }
    if slug:
        payload["slug"] = slug
    if init_command:
        for service in payload["services"]:
            service["init_command"] = init_command
    return payload


def build_lab_branch_payload(name, parent_branch_id="main", isolation_mode=None,
                             execution_mode=None, ttl_seconds=None):
    clean_name = str(name or "").strip().lower()
    if not clean_name or clean_name == "main":
        raise ValueError("a non-empty, non-main branch name is required")
    payload = {
        "name": clean_name,
        "parent_branch_id": parent_branch_id or "main",
        "execution_mode": normalize_execution_mode(execution_mode),
        "isolation_mode": normalize_isolation_mode(isolation_mode),
    }
    if ttl_seconds is not None:
        ttl = int(ttl_seconds)
        if ttl < 0:
            raise ValueError("ttl_seconds must be non-negative")
        if ttl > 0:
            payload["ttl_seconds"] = ttl
    return payload


def build_grade_payload(service_role=None, command=None, http_path=None,
                        expect_status=0, timeout_sec=0, http_assertions=None,
                        sql_assertions=None):
    payload = {}
    if service_role:
        payload["service_role"] = service_role
    if command:
        payload["command"] = command
    if http_path:
        payload["http_path"] = http_path
    if expect_status:
        payload["expect_status"] = int(expect_status)
    if timeout_sec:
        payload["timeout_sec"] = int(timeout_sec)
    if http_assertions:
        payload["http_assertions"] = http_assertions
    if sql_assertions:
        payload["sql_assertions"] = sql_assertions
    if not any(
        key in payload
        for key in ("command", "http_path", "http_assertions", "sql_assertions")
    ):
        raise ValueError(
            "at least one of --command, --http-path, --http-assertions or "
            "--sql-assertions is required"
        )
    return payload


def default_grant_scope(database_tenant_id):
    """Mirror the control plane: lab_* databases default to fork_grade."""
    if str(database_tenant_id or "").startswith("lab_"):
        return "fork_grade"
    return "fork_read"


def build_grant_payload(database_tenant_id, grantee_tenant_id=None, owner_tenant_id=None,
                        scope=None, visibility="granted", expires_at=None, isolation_mode=None):
    visibility = (visibility or "granted").strip().lower()
    if visibility not in VALID_GRANT_VISIBILITIES:
        raise ValueError(
            f"invalid grant visibility {visibility!r}; expected granted, public or private"
        )
    grantee = str(grantee_tenant_id or "").strip()
    if visibility == "public" and not grantee:
        grantee = "*"
    db_id = str(database_tenant_id or "").strip()
    if not db_id or not grantee:
        raise ValueError("--database and --grantee are required (or omit --grantee with --visibility public)")
    scope = (scope or default_grant_scope(db_id)).strip().lower()
    if scope not in VALID_GRANT_SCOPES:
        raise ValueError(
            f"invalid grant scope {scope!r}; expected fork_read or fork_grade"
        )
    payload = {
        "database_tenant_id": db_id,
        "grantee_tenant_id": grantee,
        "visibility": visibility,
        "scope": scope,
    }
    if owner_tenant_id:
        payload["owner_tenant_id"] = owner_tenant_id
    if expires_at:
        payload["expires_at"] = expires_at
    if isolation_mode is not None and str(isolation_mode).strip():
        payload["isolation_mode"] = normalize_isolation_mode(isolation_mode)
    return payload


def load_json_file(path, label):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            value = json.load(handle)
    except OSError as exc:
        raise ValueError(f"cannot read {label} file {path!r}: {exc}")
    except json.JSONDecodeError as exc:
        raise ValueError(f"{label} file {path!r} is not valid JSON: {exc}")
    if not isinstance(value, list):
        raise ValueError(f"{label} file {path!r} must contain a JSON array")
    return value


def _call(method, path, body=None, base=None):
    try:
        return request(method, path, body=body, base=base)
    except RequestFailed as exc:
        fail(exc)


def _quote(value):
    return urllib.parse.quote(str(value), safe="")


def cmd_create(args):
    try:
        services = [parse_service(spec) for spec in (args.service or [])]
        payload = build_lab_create_payload(
            args.name,
            slug=args.slug,
            databases=args.database,
            services=services,
            init_command=args.init_command,
        )
    except ValueError as exc:
        print(f"[!] {exc}", file=sys.stderr)
        raise SystemExit(2)
    print_result(_call("POST", "/api/v1/labs", body=payload), args.json)


def cmd_list(args):
    print_result(_call("GET", "/api/v1/labs"), args.json)


def cmd_get(args):
    print_result(_call("GET", f"/api/v1/labs/{_quote(args.lab_id)}"), args.json)


def cmd_delete(args):
    if not args.yes:
        print(
            f"[!] refusing to delete lab {args.lab_id!r} without --yes",
            file=sys.stderr,
        )
        raise SystemExit(2)
    print_result(_call("DELETE", f"/api/v1/labs/{_quote(args.lab_id)}"), args.json)


def cmd_branch_create(args):
    try:
        payload = build_lab_branch_payload(
            args.name,
            parent_branch_id=args.parent,
            isolation_mode=args.isolation_mode,
            ttl_seconds=args.ttl_seconds,
        )
    except ValueError as exc:
        print(f"[!] {exc}", file=sys.stderr)
        raise SystemExit(2)
    path = f"/api/v1/labs/{_quote(args.lab_id)}/branches"
    print_result(_call("POST", path, body=payload), args.json)


def cmd_branch_delete(args):
    if not args.yes:
        print(
            f"[!] refusing to delete lab branch {args.branch!r} without --yes",
            file=sys.stderr,
        )
        raise SystemExit(2)
    path = (
        f"/api/v1/labs/{_quote(args.lab_id)}/branches/{_quote(args.branch)}"
    )
    print_result(_call("DELETE", path), args.json)


def cmd_grade(args):
    try:
        http_assertions = (
            load_json_file(args.http_assertions, "http_assertions")
            if args.http_assertions
            else None
        )
        sql_assertions = (
            load_json_file(args.sql_assertions, "sql_assertions")
            if args.sql_assertions
            else None
        )
        payload = build_grade_payload(
            service_role=args.service_role,
            command=args.command,
            http_path=args.http_path,
            expect_status=args.expect_status,
            timeout_sec=args.timeout,
            http_assertions=http_assertions,
            sql_assertions=sql_assertions,
        )
    except ValueError as exc:
        print(f"[!] {exc}", file=sys.stderr)
        raise SystemExit(2)
    path = (
        f"/api/v1/labs/{_quote(args.lab_id)}/branches/{_quote(args.branch)}/grade"
    )
    print_result(_call("POST", path, body=payload), args.json)


def cmd_grant_create(args):
    try:
        payload = build_grant_payload(
            args.database,
            args.grantee,
            owner_tenant_id=args.owner,
            scope=args.scope,
            visibility=args.visibility,
            expires_at=args.expires_at,
            isolation_mode=args.isolation_mode,
        )
    except ValueError as exc:
        print(f"[!] {exc}", file=sys.stderr)
        raise SystemExit(2)
    print_result(
        _call(
            "POST", "/v1/admin/database/grant", body=payload, base=admin_base_url()
        ),
        args.json,
    )


def cmd_grant_list(args):
    path = "/v1/admin/database/grant"
    if args.tenant:
        path += "?tenant_id=" + _quote(args.tenant)
    print_result(_call("GET", path, base=admin_base_url()), args.json)


def cmd_grant_revoke(args):
    path = "/v1/admin/database/grant?id=" + _quote(args.grant_id)
    print_result(_call("DELETE", path, base=admin_base_url()), args.json)


def cmd_grant_audit(args):
    path = "/v1/admin/database/grant/audit"
    if args.grant_id:
        path += "?grant_id=" + _quote(args.grant_id)
    print_result(_call("GET", path, base=admin_base_url()), args.json)


def build_parser():
    json_parent = argparse.ArgumentParser(add_help=False)
    json_parent.add_argument(
        "--json", action="store_true", help="Output raw machine-readable JSON"
    )
    json_parent.add_argument(
        "--verbose", action="store_true", help="Print verbose request/response debug info to stderr"
    )
    json_parent.add_argument(
        "--debug", action="store_true", help="Print full debug diagnostics to stderr"
    )

    parser = argparse.ArgumentParser(
        prog="thanaton lab",
        description=(
            "Manage Thanaton labs, copy-deployment branches (execution_mode=sandbox, "
            "isolation_mode=logical|process), grading, and database grants (fork_read|fork_grade)."
        ),
        epilog=(
            "Exit codes: 0 success | 1 HTTP/transport error | 2 CLI usage/validation error.\n"
            "Run 'thanaton man lab' for full request/response schemas and error remediation."
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = parser.add_subparsers(dest="action", required=True)

    p_create = sub.add_parser(
        "create",
        parents=[json_parent],
        help="Create a lab (POST /api/v1/labs; execution_mode=sandbox)",
    )
    p_create.add_argument("name", help="Lab name")
    p_create.add_argument("--slug", help="Lab slug (derived from the name when omitted)")
    p_create.add_argument(
        "--database",
        action="append",
        default=[],
        metavar="ENGINE",
        choices=VALID_DATABASE_ENGINES,
        help="Selective Mnemon database engine (repeatable): postgres, mysql, mongodb, redis, sqlite, qdrant",
    )
    p_create.add_argument(
        "--service",
        action="append",
        default=[],
        metavar="ROLE:RUNTIME[:PORT]",
        help="Service to provision (repeatable, at least one required; role: backend|frontend|worker)",
    )
    p_create.add_argument("--init-command", help="Init command applied to every service")
    p_create.set_defaults(func=cmd_create)

    p_list = sub.add_parser(
        "list", parents=[json_parent], help="List labs (GET /api/v1/labs)"
    )
    p_list.set_defaults(func=cmd_list)

    p_get = sub.add_parser(
        "get", parents=[json_parent], help="Inspect one lab (GET /api/v1/labs/{id})"
    )
    p_get.add_argument("lab_id", help="Lab identifier (e.g. lab_my-lab_12345)")
    p_get.set_defaults(func=cmd_get)

    p_delete = sub.add_parser(
        "delete", parents=[json_parent], help="Delete a lab (DELETE /api/v1/labs/{id})"
    )
    p_delete.add_argument("lab_id", help="Lab identifier")
    p_delete.add_argument("--yes", action="store_true", help="Confirm destructive delete")
    p_delete.set_defaults(func=cmd_delete)

    p_branch = sub.add_parser("branch", help="Manage lab branches")
    branch_sub = p_branch.add_subparsers(dest="branch_action", required=True)
    p_br_create = branch_sub.add_parser(
        "create",
        parents=[json_parent],
        help="Fork a lab branch (POST /api/v1/labs/{id}/branches; execution_mode=sandbox)",
    )
    p_br_create.add_argument("lab_id", help="Lab identifier")
    p_br_create.add_argument("name", help="New non-main branch name")
    p_br_create.add_argument("--parent", default="main", help="Parent branch (default: main)")
    p_br_create.add_argument(
        "--isolation-mode",
        choices=VALID_ISOLATION_MODES,
        help="logical (default; all tiers) or process (paid tiers only; 402/403 on free)",
    )
    p_br_create.add_argument(
        "--ttl-seconds",
        type=int,
        default=None,
        help="Optional auto-expiry TTL in seconds (non-negative integer)",
    )
    p_br_create.set_defaults(func=cmd_branch_create)
    p_br_delete = branch_sub.add_parser(
        "delete",
        parents=[json_parent],
        help="Delete a lab branch (DELETE /api/v1/labs/{id}/branches/{branch})",
    )
    p_br_delete.add_argument("lab_id", help="Lab identifier")
    p_br_delete.add_argument("branch", help="Branch name to delete")
    p_br_delete.add_argument("--yes", action="store_true", help="Confirm destructive delete")
    p_br_delete.set_defaults(func=cmd_branch_delete)

    p_grade = sub.add_parser(
        "grade",
        parents=[json_parent],
        help="Grade a lab branch (POST /api/v1/labs/{id}/branches/{branch}/grade; requires fork_grade for non-owners)",
    )
    p_grade.add_argument("lab_id", help="Lab identifier")
    p_grade.add_argument("branch", help="Branch name to grade (grantees cannot grade main)")
    p_grade.add_argument(
        "--service-role",
        choices=VALID_SERVICE_ROLES,
        help="Service role to grade (default: lab's first service)",
    )
    p_grade.add_argument("--command", help="Allowlisted CLI command to run inside the branch sandbox")
    p_grade.add_argument("--http-path", help="HTTP path to probe on the branch service")
    p_grade.add_argument(
        "--expect-status",
        type=int,
        default=0,
        help="Expected HTTP status for --http-path (default: provider default)",
    )
    p_grade.add_argument(
        "--timeout",
        type=int,
        default=0,
        help="Per-check timeout in seconds (provider clamps to 60)",
    )
    p_grade.add_argument("--http-assertions", metavar="FILE", help="JSON array of HTTP assertions")
    p_grade.add_argument("--sql-assertions", metavar="FILE", help="JSON array of SQL assertions")
    p_grade.set_defaults(func=cmd_grade)

    p_grant = sub.add_parser("grant", help="Manage database grants (fork_read vs fork_grade)")
    grant_sub = p_grant.add_subparsers(dest="grant_action", required=True)
    p_g_create = grant_sub.add_parser(
        "create",
        parents=[json_parent],
        help="Create a database grant (POST /v1/admin/database/grant)",
    )
    p_g_create.add_argument(
        "--database",
        required=True,
        help="Database or lab tenant ID (lab_* defaults to fork_grade; others default to fork_read)",
    )
    p_g_create.add_argument(
        "--grantee",
        help="Grantee tenant ID (defaults to '*' when --visibility public)",
    )
    p_g_create.add_argument("--owner", help="Owner tenant ID")
    p_g_create.add_argument(
        "--scope",
        choices=VALID_GRANT_SCOPES,
        help="fork_read (fork/read; /grade returns 403) or fork_grade (fork/read/grade)",
    )
    p_g_create.add_argument(
        "--visibility",
        choices=VALID_GRANT_VISIBILITIES,
        default="granted",
        help="Grant visibility (default: granted)",
    )
    p_g_create.add_argument("--expires-at", help="RFC3339 expiry timestamp")
    p_g_create.add_argument(
        "--isolation-mode",
        choices=VALID_ISOLATION_MODES,
        help="logical (default) or process",
    )
    p_g_create.set_defaults(func=cmd_grant_create)
    p_g_list = grant_sub.add_parser(
        "list",
        parents=[json_parent],
        help="List database grants (GET /v1/admin/database/grant)",
    )
    p_g_list.add_argument("--tenant", help="Filter by tenant ID")
    p_g_list.set_defaults(func=cmd_grant_list)
    p_g_revoke = grant_sub.add_parser(
        "revoke",
        parents=[json_parent],
        help="Revoke a database grant (DELETE /v1/admin/database/grant?id=...)",
    )
    p_g_revoke.add_argument("grant_id", help="Grant ID (e.g. gnt_...)")
    p_g_revoke.set_defaults(func=cmd_grant_revoke)
    p_g_audit = grant_sub.add_parser(
        "audit",
        parents=[json_parent],
        help="List grant audit entries (GET /v1/admin/database/grant/audit)",
    )
    p_g_audit.add_argument("--grant-id", help="Filter by grant ID")
    p_g_audit.set_defaults(func=cmd_grant_audit)

    return parser


def main(argv=None):
    from _cli_util import configure_cli_runtime, extract_global_flags
    raw_argv = list(argv) if argv is not None else sys.argv[1:]
    cleaned_argv, gflags = extract_global_flags(raw_argv, keep_json=True)
    parser = build_parser()
    args = parser.parse_args(cleaned_argv)
    configure_cli_runtime(
        verbose=bool(getattr(args, "verbose", False) or gflags["verbose"]),
        debug=bool(getattr(args, "debug", False) or gflags["debug"]),
        as_json=bool(getattr(args, "json", False) or gflags["json"]),
    )
    args.func(args)


if __name__ == "__main__":
    main()
