"""Thanaton HTTP Client using standard library urllib (zero external dependencies)."""

import json
import os
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Callable, Dict, List, Optional
from thanaton._obs import (
    attach_warnings,
    emit_debug_event,
    extract_error_fields,
    extract_warnings,
    generate_request_id,
    get_header_ci,
)

def _build_ssl_context() -> ssl.SSLContext:
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context()


_DEFAULT_SSL_CTX = _build_ssl_context()

ISOLATION_MODES = ("logical", "process")
LAB_GRANTS = ("fork_read", "fork_grade")
DATABASE_ENGINES = ("postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant")


def _assert_isolation_mode(value: Optional[str]) -> None:
    if value is not None and value not in ISOLATION_MODES:
        raise ValueError('invalid isolation_mode; must be "logical" or "process"')


def _assert_execution_mode(value: Optional[str]) -> None:
    if value is not None and value != "sandbox":
        raise ValueError(f'execution_mode must be "sandbox"; got {value!r}.')


def _assert_lab_grants(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(g not in LAB_GRANTS for g in value)):
        raise ValueError(f'grants must be a subset of ["fork_read", "fork_grade"]; got {value!r}.')


def _assert_databases(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(str(d).lower() not in DATABASE_ENGINES for d in value)):
        raise ValueError(f'databases must be a subset of ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]; got {value!r}.')


def _branch_payload(
    name: Optional[str] = None,
    parent_branch: Optional[str] = None,
    isolation_mode: Optional[str] = None,
    execution_mode: Optional[str] = None,
    databases: Optional[List[str]] = None,
    grants: Optional[List[str]] = None,
) -> Dict[str, Any]:
    _assert_isolation_mode(isolation_mode)
    _assert_execution_mode(execution_mode)
    _assert_lab_grants(grants)
    _assert_databases(databases)
    payload: Dict[str, Any] = {}
    if name is not None:
        payload["name"] = name
    if parent_branch is not None:
        payload["parent_branch"] = parent_branch
    if isolation_mode is not None:
        payload["isolation_mode"] = isolation_mode
    if execution_mode is not None:
        payload["execution_mode"] = execution_mode
    if databases is not None:
        payload["databases"] = databases
    if grants is not None:
        payload["grants"] = grants
    return payload

from .exceptions import (
    APIError,
    AuthenticationError,
    InsufficientCreditsError,
    EgressPolicyViolationError,
    EschatonFuelExhaustedError,
    EscalationRequiredException,
    SQLError,
    SSRFSecurityViolationError,
    SandboxNotFoundError,
    ThanatonCapacityError,
    ThanatonConnectionError,
    ThanatonRateLimitError,
    ThanatonTimeoutError,
)
from .sandbox import ExecResult, Sandbox


class SandboxManager:
    """Manages creation, retrieval, and listing of Thanaton sandboxes."""

    def __init__(self, client: "Client"):
        self._client = client

    def create(
        self,
        runtime: str = "silicon",
        with_db: bool = False,
        memory_mb: int = 256,
        cpu_quota_pct: int = 100,
        tenant_id: Optional[str] = None,
        env: Optional[Dict[str, str]] = None,
        execution_mode: str = "sandbox",
        isolation_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
    ) -> Sandbox:
        """Provision a new isolated sandbox instance. execution_mode is "sandbox" only."""
        _assert_execution_mode(execution_mode)
        _assert_isolation_mode(isolation_mode)
        _assert_databases(databases)
        payload: Dict[str, Any] = {
            "runtime": runtime,
            "execution_mode": execution_mode,
            "with_db": with_db,
            "memory_mb": memory_mb,
            "cpu_quota_pct": cpu_quota_pct,
            "tenant_id": tenant_id or "default"
        }
        if isolation_mode is not None:
            payload["isolation_mode"] = isolation_mode
        if databases is not None:
            payload["databases"] = databases
        if env:
            payload["env"] = env
        data = self._client._request("POST", "/v1/sandboxes", body=payload)
        return Sandbox(self._client, data)

    def get(self, sandbox_id: str) -> Sandbox:
        """Retrieve an existing sandbox by ID."""
        data = self._client._request("GET", f"/v1/sandboxes/{urllib.parse.quote(str(sandbox_id), safe='')}")
        return Sandbox(self._client, data)

    def list(self) -> List[Sandbox]:
        """List all active, frozen, or managed sandboxes."""
        data = self._client._request("GET", "/v1/sandboxes")
        if isinstance(data, dict):
            raw_items = data.get("sandboxes") or data.get("projects") or data.get("items") or []
            items = raw_items if isinstance(raw_items, list) else []
        elif isinstance(data, list):
            items = data
        else:
            items = []
        return [Sandbox(self._client, item) for item in items if isinstance(item, dict)]

    def destroy(self, sandbox_id: str) -> Dict[str, Any]:
        """Destroy a sandbox by ID."""
        return self._client._request("DELETE", f"/v1/sandboxes/{urllib.parse.quote(str(sandbox_id), safe='')}")

    def wake_coalesced(self, tenant_id: str, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        """Trigger or coalesce a wake request with 2-phase admission to prevent thundering herds."""
        payload = {"tenant_id": tenant_id, "sandbox_id": sandbox_id or ""}
        return self._client._request("POST", "/api/v1/sandboxes/wake-coalesce", body=payload)

    def get_coalesce_stats(self) -> Dict[str, Any]:
        """Retrieve host metrics on coalesced wake bursts and prevented thundering herds."""
        return self._client._request("GET", "/api/v1/sandboxes/wake-coalesce/stats")


class VolumeManager:
    """Manages persistent ext4 NVMe block volumes for sandboxes (SQLite & PocketBase)."""

    def __init__(self, client: "Client"):
        self._client = client

    def list(self, sandbox_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """List active and attached persistent volumes."""
        path = "/api/v1/sandboxes/volumes"
        if sandbox_id:
            path += f"?sandbox_id={sandbox_id}"
        res = self._client._request("GET", path)
        return res.get("volumes", []) if isinstance(res, dict) else (res if isinstance(res, list) else [])

    def attach(self, sandbox_id: str, mount_path: str = "/data", size_gb: int = 10) -> Dict[str, Any]:
        """Attach a persistent sparse ext4 volume mounted at /data."""
        payload = {"sandbox_id": sandbox_id, "mount_path": mount_path, "size_gb": size_gb}
        return self._client._request("POST", "/api/v1/sandboxes/volumes", body=payload)

    def freeze(self, sandbox_id: str, volume_id: str) -> Dict[str, Any]:
        """Safely freeze the filesystem (fsfreeze -f) before scale-to-zero stasis."""
        payload = {"sandbox_id": sandbox_id, "volume_id": volume_id}
        return self._client._request("POST", "/api/v1/sandboxes/volumes/freeze", body=payload)

    def thaw(self, sandbox_id: str, volume_id: str) -> Dict[str, Any]:
        """Thaw the filesystem (fsfreeze -u) upon cold wake."""
        payload = {"sandbox_id": sandbox_id, "volume_id": volume_id}
        return self._client._request("POST", "/api/v1/sandboxes/volumes/thaw", body=payload)


class SecretsManager:
    """Manages environment variable injection for a sandbox."""

    def __init__(self, client: "Client"):
        self._client = client

    def inject(self, sandbox_id: str, secrets: Dict[str, str]) -> Dict[str, Any]:
        """Stream secrets to the sandbox; injection timing is reported by the provider if measured."""
        payload = {"sandbox_id": sandbox_id, "secrets": secrets}
        return self._client._request("POST", "/api/v1/sandboxes/secrets/inject", body=payload)

    def get(self, sandbox_id: str) -> Dict[str, Any]:
        """MMDS readback is not exposed: the control plane only offers inject."""
        raise NotImplementedError("sandboxes/secrets readback is not implemented by the control plane (inject-only); sandboxes/secrets/inject is available")


class ProjectManager:
    """Manages Thanaton projects, deployments, and edge settings."""

    def __init__(self, client: "Client"):
        self._client = client

    def list(self) -> List[Dict[str, Any]]:
        res = self._client._request("GET", "/api/v1/projects")
        if isinstance(res, dict) and "projects" in res:
            return res["projects"] or []
        return res if isinstance(res, list) else []

    def create(
        self,
        name: str,
        slug: Optional[str] = None,
        runtime: str = "nodejs",
        app_port: int = 3000,
        execution_mode: str = "sandbox",
    ) -> Dict[str, Any]:
        _assert_execution_mode(execution_mode)
        payload = {
            "name": name,
            "slug": slug or "",
            "runtime": runtime,
            "app_port": app_port,
            "execution_mode": execution_mode,
        }
        return self._client._request("POST", "/api/v1/projects", body=payload)

    def stop(self, project_id: str) -> Dict[str, Any]:
        """Stop (sleep) a running project workload and set its state to SLEEPING."""
        return self._client._request("POST", f"/api/v1/projects/{urllib.parse.quote(str(project_id), safe='')}/stop")

    def start(self, project_id: str) -> Dict[str, Any]:
        """Start (wake) a stopped project workload and set its state to READY."""
        return self._client._request("POST", f"/api/v1/projects/{urllib.parse.quote(str(project_id), safe='')}/start")

    def stop_branch(self, project_id: str, branch_id: str) -> Dict[str, Any]:
        """Stop (sleep) a deployment branch workload and set its state to SLEEPING."""
        return self._client._request("POST", f"/api/v1/projects/{urllib.parse.quote(str(project_id), safe='')}/branches/{urllib.parse.quote(str(branch_id), safe='')}/stop")

    def start_branch(self, project_id: str, branch_id: str) -> Dict[str, Any]:
        """Start (wake) a deployment branch workload and set its state to READY."""
        return self._client._request("POST", f"/api/v1/projects/{urllib.parse.quote(str(project_id), safe='')}/branches/{urllib.parse.quote(str(branch_id), safe='')}/start")

    def create_branch(
        self,
        project_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /api/v1/projects/{id}/branches.

        isolation_mode is "logical" or "process" (free tier: "logical" only,
        enforced by the backend); execution_mode is "sandbox" only;
        databases selectively binds engines for env injection; grants may
        contain "fork_read" and/or "fork_grade".
        """
        payload = _branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants)
        return self._client._request(
            "POST",
            f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/branches",
            body=payload,
        )

    def create_branch_v1(
        self,
        project_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /v1/projects/{id}/branches."""
        payload = _branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants)
        return self._client._request(
            "POST",
            f"/v1/projects/{urllib.parse.quote(project_id, safe='')}/branches",
            body=payload,
        )

    def deploy(
        self,
        slug: str,
        code: Optional[str] = None,
        filename: Optional[str] = None,
        runtime: str = "python",
        execution_mode: str = "sandbox",
        environment: str = "production",
        branch: Optional[str] = None,
    ) -> Dict[str, Any]:
        _assert_execution_mode(execution_mode)
        payload = {
            "code": code or "",
            "filename": filename or ("server.js" if runtime in ("node", "nodejs") else "app.py"),
            "runtime": runtime,
            "execution_mode": execution_mode,
            "environment": environment,
            "branch": branch,
            "demo": not bool(code),
        }
        return self._client._request("POST", f"/api/v1/projects/{urllib.parse.quote(str(slug), safe='')}/deploy", body=payload)

    def list_deployments(self, project_id: str) -> Dict[str, Any]:
        """List deployment history for a Thanaton project with staging/production slots."""
        return self._client._request("GET", f"/api/v1/projects/deployments?project_id={urllib.parse.quote(str(project_id), safe='')}")

    def deployment_status(self, deployment_id: str) -> Dict[str, Any]:
        """Inspect status, build duration, bundle size, and worker node of a specific deployment."""
        return self._client._request("GET", f"/api/v1/deployments/status?id={urllib.parse.quote(str(deployment_id), safe='')}")

    def set_preview(self, project_id: str, deployment_id: str) -> Dict[str, Any]:
        """Pin a deployment snapshot to the Staging Preview slot with synchronized zero-copy Mnemon database branch."""
        return self._client._request("POST", "/api/v1/projects/set-preview", body={"project_id": project_id, "deployment_id": deployment_id})

    def get_metrics(self, project_id: str) -> Dict[str, Any]:
        """Fetch live operational analytics for a Thanaton project (latency, status codes, requests/min)."""
        return self._client._request("GET", f"/api/v1/analytics/overview?project_id={urllib.parse.quote(str(project_id), safe='')}")

    def get_telemetry(self, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        """Fetch real-time telemetry for a Thanaton sandbox (CPU, RSS, network rx/tx, disk I/O)."""
        query = f"?sandbox_id={sandbox_id}" if sandbox_id else ""
        return self._client._request("GET", f"/api/v1/user/sandboxes/telemetry{query}")

    def get_cluster_metrics(self) -> Dict[str, Any]:
        """Fetch physical cluster host telemetry (CPU, RAM used/total, active sandboxes, PPS)."""
        return self._client._request("GET", "/api/v1/admin/metrics/live")

    def rollback(self, project_id: str, deployment_id: Optional[str] = None, atomic: bool = True) -> Dict[str, Any]:
        """Roll back production traffic (atomic rollback on request; destructive: production traffic moves to the previous deployment)."""
        if atomic:
            return self.rollback_atomic(project_id, target_deployment_id=deployment_id)
        payload = {"project_id": project_id, "deployment_id": deployment_id or ""}
        return self._client._request("POST", "/api/v1/projects/rollback", body=payload)

    def promote(self, project_id: str, atomic: bool = True, skip_health_gate: bool = False) -> Dict[str, Any]:
        """Promote staging preview snapshot to production traffic. Defaults to atomic with health gate and watchdog."""
        if atomic:
            return self.promote_atomic(project_id, skip_health_gate=skip_health_gate)
        payload = {"project_id": project_id}
        return self._client._request("POST", "/api/v1/projects/promote", body=payload)

    def promote_atomic(self, project_id: str, skip_health_gate: bool = False) -> Dict[str, Any]:
        """Perform an atomic promotion of staging preview snapshot to production traffic with health verification."""
        payload = {"project_id": project_id, "skip_health_gate": skip_health_gate}
        return self._client._request("POST", "/api/v1/projects/promote-atomic", body=payload)

    def rollback_atomic(self, project_id: str, target_deployment_id: Optional[str] = None) -> Dict[str, Any]:
        """Perform an atomic rollback of production traffic to a previous healthy deployment snapshot."""
        payload = {"project_id": project_id, "target_deployment_id": target_deployment_id or ""}
        return self._client._request("POST", "/api/v1/projects/rollback-atomic", body=payload)

    def environments(self, project_id: str) -> Dict[str, Any]:
        """Inspect dual-slot environment state (Staging preview slot vs Production live slot) with Mnemon DB branches."""
        return self._client._request("GET", f"/api/v1/projects/environments?project_id={urllib.parse.quote(project_id, safe='')}")

    def diff(self, project_id: str, from_tag: Optional[str] = None, to_tag: Optional[str] = None) -> Dict[str, Any]:
        """Inspect Git commit log, physical unified code diff, and Mnemon zero-copy schema diff between snapshots."""
        params: Dict[str, str] = {"project_id": project_id}
        if from_tag:
            params["from"] = from_tag
        if to_tag:
            params["to"] = to_tag
        return self._client._request("GET", f"/api/v1/projects/diff?{urllib.parse.urlencode(params)}")

    def deploy_blue_green(self, project_id: str, version_tag: str = "v2") -> Dict[str, Any]:
        """No blue-green deploy route exists; deploy then promote-atomic instead."""
        raise NotImplementedError("projects/blue-green/deploy endpoint is not implemented by the control plane; use deploy() followed by promote_atomic()")

    def env_list(self, project_id: str) -> List[Dict[str, Any]]:
        res = self._client._request("GET", f"/api/v1/projects/env?project_id={urllib.parse.quote(project_id, safe='')}")
        return res.get("env_vars", []) if isinstance(res, dict) else []

    def env_set(self, project_id: str, key: str, value: str, environment: str = "all") -> Dict[str, Any]:
        payload = {"project_id": project_id, "key": key, "value": value, "environment": environment}
        return self._client._request("POST", "/api/v1/projects/env", body=payload)

    def env_delete(self, project_id: str, key: str) -> Dict[str, Any]:
        qs = urllib.parse.urlencode({"project_id": project_id, "key": key})
        return self._client._request("DELETE", f"/api/v1/projects/env?{qs}")

    def domains_list(self, project_id: str) -> List[Dict[str, Any]]:
        res = self._client._request("GET", f"/api/v1/projects/domains?project_id={urllib.parse.quote(project_id, safe='')}")
        return res.get("domains", []) if isinstance(res, dict) else []

    def domains_add(self, project_id: str, domain: str) -> Dict[str, Any]:
        payload = {"project_id": project_id, "domain": domain}
        return self._client._request("POST", "/api/v1/projects/domains", body=payload)

    def domains_delete(self, project_id: str, domain: str) -> Dict[str, Any]:
        qs = urllib.parse.urlencode({"project_id": project_id, "domain": domain})
        return self._client._request("DELETE", f"/api/v1/projects/domains?{qs}")

    def crons_list(self, project_id: str) -> List[Dict[str, Any]]:
        res = self._client._request("GET", f"/api/v1/projects/crons?project_id={urllib.parse.quote(project_id, safe='')}")
        return res.get("crons", []) if isinstance(res, dict) else []

    def crons_add(self, project_id: str, path: str, schedule: str) -> Dict[str, Any]:
        payload = {"project_id": project_id, "path": path, "schedule": schedule}
        return self._client._request("POST", "/api/v1/projects/crons", body=payload)

    def crons_delete(self, project_id: str, cron_id: str) -> Dict[str, Any]:
        qs = urllib.parse.urlencode({"project_id": project_id, "cron_id": cron_id})
        return self._client._request("DELETE", f"/api/v1/projects/crons?{qs}")

    def deploy_hooks_list(self, project_id: str) -> List[Dict[str, Any]]:
        res = self._client._request("GET", f"/api/v1/projects/deploy-hooks?project_id={urllib.parse.quote(project_id, safe='')}")
        return res.get("deploy_hooks", []) if isinstance(res, dict) else []

    def deploy_hooks_create(self, project_id: str, name: str, branch: str = "main") -> Dict[str, Any]:
        payload = {"project_id": project_id, "name": name, "branch": branch}
        return self._client._request("POST", "/api/v1/projects/deploy-hooks", body=payload)

    def deploy_hooks_delete(self, project_id: str, hook_id: str) -> Dict[str, Any]:
        qs = urllib.parse.urlencode({"project_id": project_id, "hook_id": hook_id})
        return self._client._request("DELETE", f"/api/v1/projects/deploy-hooks?{qs}")

    def waf_get(self, project_id: str) -> Dict[str, Any]:
        return self._client._request("GET", f"/api/v1/projects/waf?project_id={urllib.parse.quote(project_id, safe='')}")

    def waf_set(
        self,
        project_id: str,
        attack_mode: bool = False,
        rate_limit_rps: int = 1000,
        blocked_ips: Optional[List[str]] = None,
        blocklist: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        payload = {
            "project_id": project_id,
            "attack_mode": attack_mode,
            "rate_limit_rps": rate_limit_rps,
            "blocked_ips": blocked_ips if blocked_ips is not None else (blocklist or []),
        }
        return self._client._request("POST", "/api/v1/projects/waf", body=payload)

    def log_drains_list(self, project_id: str) -> List[Dict[str, Any]]:
        res = self._client._request("GET", f"/api/v1/projects/log-drains?project_id={urllib.parse.quote(project_id, safe='')}")
        return res.get("log_drains", []) if isinstance(res, dict) else []

    def log_drains_add(
        self,
        project_id: str,
        name: str,
        drain_type: str,
        url: str,
        api_token: Optional[str] = None,
        batch_size: int = 100,
    ) -> Dict[str, Any]:
        payload = {
            "project_id": project_id,
            "name": name,
            "provider": drain_type,
            "url": url,
            "api_token": api_token or "",
            "batch_size": batch_size,
        }
        return self._client._request("POST", "/api/v1/projects/log-drains", body=payload)

    def log_drains_delete(self, project_id: str, drain_id: str) -> Dict[str, Any]:
        qs = urllib.parse.urlencode({"project_id": project_id, "drain_id": drain_id})
        return self._client._request("DELETE", f"/api/v1/projects/log-drains?{qs}")

    def scaling_get(self, project_id: str) -> Dict[str, Any]:
        """Fetch project compute scaling, execution mode (Serverless vs Always-On), and resource allocations."""
        return self._client._request("GET", f"/api/v1/projects/scaling?project_id={urllib.parse.quote(project_id, safe='')}")

    def scaling_update(
        self,
        project_id: str,
        always_on: Optional[bool] = None,
        idle_timeout_seconds: Optional[int] = None,
        memory_mb: Optional[int] = None,
        vcpu_count: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Update compute scaling, toggle between Serverless (scale-to-zero) and Always-On (stateful daemon)."""
        payload: Dict[str, Any] = {"project_id": project_id}
        if always_on is not None:
            payload["always_on"] = always_on
        if idle_timeout_seconds is not None:
            payload["idle_timeout_seconds"] = idle_timeout_seconds
        if memory_mb is not None:
            payload["memory_mb"] = memory_mb
        if vcpu_count is not None:
            payload["vcpu_count"] = vcpu_count
        return self._client._request("POST", "/api/v1/projects/scaling", body=payload)


class BillingManager:
    """Manages developer wallet balance, Stripe checkout sessions, and invoice history."""

    def __init__(self, client: "Client"):
        self._client = client

    def get_wallet(self) -> Dict[str, Any]:
        """Fetch current developer wallet balance ($ USD and credits), tier, and limits."""
        return self._client._request("GET", "/api/v1/billing/wallet")

    def topup(self, amount_usd: float = 10.00) -> Dict[str, Any]:
        """Create a Stripe checkout session for a supported one-time credit pack."""
        if amount_usd not in (5, 10, 20, 25, 50):
            raise ValueError("amount_usd must be one of the supported credit packs: 5, 10, 20, 25, or 50")
        return self._client._request("POST", "/api/v1/billing/topup", body={"amount_usd": amount_usd})

    def get_plans(self) -> List[Dict[str, Any]]:
        """List all subscription tiers and one-time credit refill packs."""
        return self._client._request("GET", "/api/v1/billing/plans")

    def checkout(
        self,
        plan: str,
        success_url: Optional[str] = None,
        cancel_url: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a self-serve Stripe checkout session."""
        payload: Dict[str, Any] = {"plan": plan}
        if success_url:
            payload["success_url"] = success_url
        if cancel_url:
            payload["cancel_url"] = cancel_url
        return self._client._request("POST", "/api/v1/billing/checkout", body=payload)

    def list_invoices(self) -> List[Dict[str, Any]]:
        """Retrieve billing invoices and transaction payment history."""
        res = self._client._request("GET", "/api/v1/billing/invoices")
        return res if isinstance(res, list) else []



AGENT_ENV_DB_ENGINES = ("postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant")


def _assert_agent_env_databases(value: Optional[List[str]]) -> None:
    if value is not None and (
        not isinstance(value, (list, tuple))
        or any(str(d).lower() not in AGENT_ENV_DB_ENGINES for d in value)
    ):
        raise ValueError(
            'databases must be a subset of ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"]'
        )


class AgentEnvManager:
    """Manages 1-call stateful AI agent sandboxes (/v1/agent-env/*)."""

    def __init__(self, client: "Client"):
        self._client = client

    def up(
        self,
        name: Optional[str] = None,
        base_env_id: Optional[str] = None,
        project_id: Optional[str] = None,
        parent_branch: Optional[str] = None,
        branch_name: Optional[str] = None,
        runtime: Optional[str] = None,
        template: Optional[str] = None,
        databases: Optional[List[str]] = None,
        db_projects: Optional[Dict[str, str]] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Provision or clone a paired app branch and selective Mnemon 6-DB branch(es)."""
        _assert_isolation_mode(isolation_mode)
        _assert_execution_mode(execution_mode)
        _assert_lab_grants(grants)
        _assert_agent_env_databases(databases)
        payload: Dict[str, Any] = {}
        if name is not None:
            payload["name"] = name
        if base_env_id is not None:
            payload["base_env_id"] = base_env_id
        if project_id is not None:
            payload["project_id"] = project_id
        if parent_branch is not None:
            payload["parent_branch"] = parent_branch
        if branch_name is not None:
            payload["branch_name"] = branch_name
        if runtime is not None:
            payload["runtime"] = runtime
        if template is not None:
            payload["template"] = template
        if databases is not None:
            payload["databases"] = [str(d).lower() for d in databases]
        if db_projects is not None:
            for eng in db_projects.keys():
                if str(eng).lower() not in AGENT_ENV_DB_ENGINES:
                    raise ValueError(f"unsupported database engine in db_projects: {eng!r}")
            payload["db_projects"] = db_projects
        if isolation_mode is not None:
            payload["isolation_mode"] = isolation_mode
        if execution_mode is not None:
            payload["execution_mode"] = execution_mode
        if grants is not None:
            payload["grants"] = grants
        return self._client._request("POST", "/v1/agent-env/up", body=payload)

    def get(self, env_id: str) -> Dict[str, Any]:
        """Retrieve an existing stateful agent environment by env_id."""
        eid = str(env_id or "").strip()
        if not eid:
            raise ValueError("env_id is required")
        return self._client._request("GET", f"/v1/agent-env/{urllib.parse.quote(eid, safe='')}")

    def checkpoint(self, env_id: str) -> Dict[str, Any]:
        """Snapshot paired app state and Mnemon DB branch(es) of an agent environment."""
        eid = str(env_id or "").strip()
        if not eid:
            raise ValueError("env_id is required")
        return self._client._request(
            "POST",
            f"/v1/agent-env/{urllib.parse.quote(eid, safe='')}/checkpoint",
            body={},
        )

    def rollback(self, env_id: str, checkpoint_id: str) -> Dict[str, Any]:
        """Restore paired app state and Mnemon DB branch(es) to a checkpoint_id in lockstep."""
        eid = str(env_id or "").strip()
        ckpt = str(checkpoint_id or "").strip()
        if not eid or not ckpt:
            raise ValueError("env_id and checkpoint_id are required")
        return self._client._request(
            "POST",
            f"/v1/agent-env/{urllib.parse.quote(eid, safe='')}/rollback",
            body={"checkpoint_id": ckpt},
        )

    def speculate(
        self,
        base_env_id: str,
        candidates: List[Dict[str, Any]],
        verify_command: Optional[str] = None,
        eschaton_suite: Optional[str] = None,
        test_cases: Optional[List[Any]] = None,
        keep_winner: bool = True,
        timeout_sec: int = 30,
    ) -> Dict[str, Any]:
        """Clone N isolated app+DB branches in parallel, verify/grade, and tear down losers."""
        beid = str(base_env_id or "").strip()
        if not beid:
            raise ValueError("base_env_id is required")
        if not isinstance(candidates, list) or len(candidates) == 0:
            raise ValueError("at least one candidate is required")
        if len(candidates) > 16:
            raise ValueError("maximum 16 candidates per speculation run")
        payload: Dict[str, Any] = {
            "base_env_id": beid,
            "candidates": candidates,
            "keep_winner": keep_winner,
            "timeout_sec": timeout_sec,
        }
        if verify_command is not None:
            payload["verify_command"] = verify_command
        if eschaton_suite is not None:
            payload["eschaton_suite"] = eschaton_suite
        if test_cases is not None:
            payload["test_cases"] = test_cases
        return self._client._request("POST", "/v1/agent-env/speculate", body=payload)


class Client:
    """Thanaton Control Plane Client."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout: float = 120.0,
        admin_secret: Optional[str] = None,
        api_url: Optional[str] = None,
        request_id: Optional[str] = None,
        debug_hook: Optional[Callable[[Dict[str, Any]], None]] = None,
    ):
        target_url = (
            api_url
            or base_url
            or os.environ.get("NEPHIS_BASE_URL")
            or os.environ.get("THANATON_BASE_URL")
            or os.environ.get("THANATON_URL")
            or "https://nephis.theeducode.com"
        )
        self.base_url = target_url.rstrip("/")
        self.api_key = api_key or os.environ.get("THANATON_API_KEY") or os.environ.get("NEPHIS_API_KEY") or os.environ.get("ANANKE_API_KEY")
        self.admin_secret = admin_secret or os.environ.get("THANATON_ADMIN_SECRET")
        self.timeout = timeout
        self.default_request_id = request_id
        self.debug_hook = debug_hook
        self.last_request_id: str = ""
        self.last_warnings: List[str] = []
        self.sandboxes = SandboxManager(self)
        self.projects = ProjectManager(self)
        self.volumes = VolumeManager(self)
        self.secrets = SecretsManager(self)
        self.billing = BillingManager(self)
        self.agent_env = AgentEnvManager(self)

        # Unified Mnemon Serverless PostgreSQL Substrate Access
        try:
            from mnemon.client import MnemonClient
            mnemon_url = os.environ.get("MNEMON_API_URL", f"{self.base_url}/v1/db")
            proxy_h = self.base_url.split("://")[-1].split(":")[0]
            self.mnemon = MnemonClient(
                api_url=mnemon_url,
                api_key=self.api_key,
                proxy_host=proxy_h,
                request_id=self.default_request_id,
                debug_hook=self.debug_hook,
            )
            self.db = self.mnemon
        except Exception:
            self.mnemon = None
            self.db = None

        # Dedicated Eschaton Execution Substrate Access
        try:
            from eschaton.client import EschatonClient
            self.eschaton = EschatonClient(
                base_url=self.base_url,
                api_key=self.api_key,
                timeout=self.timeout,
                request_id=self.default_request_id,
                debug_hook=self.debug_hook,
            )
        except Exception:
            self.eschaton = None

    def list_deployments(self, project_id: str) -> Dict[str, Any]:
        return self.projects.list_deployments(project_id)

    def get_deployment_status(self, deployment_id: str) -> Dict[str, Any]:
        return self.projects.deployment_status(deployment_id)

    def set_preview(self, project_id: str, deployment_id: str) -> Dict[str, Any]:
        return self.projects.set_preview(project_id, deployment_id)

    def get_project_metrics(self, project_id: str) -> Dict[str, Any]:
        return self.projects.get_metrics(project_id)

    def get_sandbox_telemetry(self, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        return self.projects.get_telemetry(sandbox_id)

    def get_cluster_metrics(self) -> Dict[str, Any]:
        return self.projects.get_cluster_metrics()

    def inspect_environments(self, project_id: str) -> Dict[str, Any]:
        return self.projects.environments(project_id)

    def diff_deployments(self, project_id: str, from_tag: Optional[str] = None, to_tag: Optional[str] = None) -> Dict[str, Any]:
        return self.projects.diff(project_id, from_tag, to_tag)

    def get_events(self, target: Optional[str] = None, limit: int = 50) -> Any:
        """Return the tenant's server-measured command journal, unchanged.

        Unmeasured fields are null in the server response; this method never
        substitutes a placeholder value.
        """
        params: Dict[str, str] = {"limit": str(max(1, min(int(limit), 200)))}
        if target:
            params["target"] = target
        return self._request("GET", "/v1/events?" + urllib.parse.urlencode(params))

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
        request_id: Optional[str] = None,
    ) -> Any:
        url = f"{self.base_url}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req_headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Thanaton-CLI/2.0"
        }
        if self.api_key:
            req_headers["Authorization"] = f"Bearer {self.api_key}"
            req_headers["X-API-Key"] = self.api_key
        if getattr(self, "admin_secret", None):
            req_headers["X-Admin-Secret"] = self.admin_secret
        if headers:
            req_headers.update(headers)
        sent_req_id = (
            request_id
            or get_header_ci(req_headers, "X-Request-ID")
            or getattr(self, "default_request_id", None)
            or generate_request_id("thanaton")
        )
        req_headers["X-Request-ID"] = sent_req_id
        self.last_request_id = sent_req_id
        self.last_warnings = []
        if method.upper() == "POST" and "Idempotency-Key" not in req_headers:
            req_headers["Idempotency-Key"] = str(uuid.uuid4())

        # Gated-methods guard (narrow, by design -- see TS ThanatonClient):
        # admin-only or route-less paths fail closed locally unless an admin
        # secret is configured/supplied. Tenant-callable routes gated only in
        # the MCP allowlist remain callable and surface real server errors.
        _path_only = path.split("?")[0]
        # /v1/sandboxes/wal/rewind is a real tenant-callable Thanaton CP route
        # (server.go handleSandboxWALRewind), so it is NOT blocked here.
        _always_blocked = any(_path_only == p or _path_only.startswith(p + "/") for p in ("/v1/admin/autofreeze/stats", "/api/v1/health/dual-probe"))
        _is_admin_path = _path_only.startswith(("/api/v1/admin/", "/api/v1/metrics/fleet/")) or _path_only in ("/v1/admin/queries/kill", "/v1/admin/branches/reap")
        _has_admin = bool(getattr(self, "admin_secret", None)) or bool((headers or {}).get("X-Admin-Secret")) or bool((headers or {}).get("X-Admin-Key"))
        if _always_blocked or (_is_admin_path and not _has_admin):
            raise NotImplementedError(f"Capability '{_path_only}' is not enabled on the current deployment for tenant credentials; no operation was performed. Admin paths require an admin secret.")

        last_error = None
        for attempt in range(3):
            req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
            started = time.monotonic()
            emit_debug_event(
                getattr(self, "debug_hook", None),
                {"phase": "request", "service": "thanaton", "method": method.upper(), "url": url, "request_id": sent_req_id, "attempt": attempt + 1},
            )

            try:
                with urllib.request.urlopen(req, timeout=self.timeout, context=_DEFAULT_SSL_CTX) as response:
                    duration_ms = int((time.monotonic() - started) * 1000)
                    resp_req_id = get_header_ci(response.headers, "X-Request-ID") or sent_req_id
                    self.last_request_id = resp_req_id
                    resp_bytes = response.read()
                    if not resp_bytes:
                        warnings = extract_warnings(headers=response.headers)
                        self.last_warnings = warnings
                        emit_debug_event(
                            getattr(self, "debug_hook", None),
                            {"phase": "response", "service": "thanaton", "method": method.upper(), "url": url, "status_code": response.status, "duration_ms": duration_ms, "request_id": resp_req_id, "warnings": warnings},
                        )
                        return {"_warnings": warnings} if warnings else {}
                    parsed = json.loads(resp_bytes.decode("utf-8"))
                    warnings = extract_warnings(headers=response.headers, body=parsed)
                    self.last_warnings = warnings
                    attach_warnings(parsed, warnings)
                    emit_debug_event(
                        getattr(self, "debug_hook", None),
                        {"phase": "response", "service": "thanaton", "method": method.upper(), "url": url, "status_code": response.status, "duration_ms": duration_ms, "request_id": resp_req_id, "warnings": warnings},
                    )
                    return parsed
            except urllib.error.HTTPError as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                err_body = e.read().decode("utf-8", errors="replace")
                info = extract_error_fields(e.code, err_body, headers=e.headers, sent_request_id=sent_req_id, service="thanaton")
                req_id = info["request_id"]
                err_code = info["error_code"]
                retry_after = info["retry_after"]
                remediation = info["remediation"]
                warnings = info["warnings"]
                self.last_request_id = req_id
                self.last_warnings = warnings
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {"phase": "error", "service": "thanaton", "method": method.upper(), "url": url, "status_code": e.code, "duration_ms": duration_ms, "request_id": req_id, "error_code": err_code, "warnings": warnings},
                )
                # In-Flight Transparent Replay Protocol (X-Nephis-Replay)
                if e.code == 503 and e.headers and e.headers.get("X-Nephis-Replay"):
                    replay_header = e.headers.get("X-Nephis-Replay")
                    replay_count = int((headers or {}).get("X-Nephis-Replay-Count") or e.headers.get("X-Nephis-Replay-Count", "1"))
                    if replay_count <= 3:
                        target_addr = None
                        for part in replay_header.split(";"):
                            if part.strip().startswith("addr="):
                                target_addr = part.strip().split("=", 1)[1]
                        if target_addr and target_addr != self.base_url:
                            cur_parsed = urllib.parse.urlparse(self.base_url)
                            tgt_parsed = urllib.parse.urlparse(target_addr)
                            if tgt_parsed.scheme in ("https", cur_parsed.scheme) and tgt_parsed.hostname == cur_parsed.hostname:
                                replay_client = Client(
                                    base_url=target_addr,
                                    api_key=self.api_key,
                                    timeout=self.timeout,
                                    admin_secret=self.admin_secret,
                                    request_id=sent_req_id,
                                    debug_hook=self.debug_hook,
                                )
                                next_headers = dict(headers or {})
                                next_headers["X-Nephis-Replay-Count"] = str(replay_count + 1)
                                next_headers["X-Request-ID"] = sent_req_id
                                return replay_client._request(method, path, body=body, headers=next_headers)

                if e.code in (502, 503, 504) and attempt < 2 and method.upper() in ("GET", "HEAD", "DELETE", "POST"):
                    time.sleep(0.5 * (attempt + 1))
                    continue

                if e.code == 403 and "SSRF_BLOCKED" in err_body:
                    raise SSRFSecurityViolationError(message=err_body, request_id=req_id, response_body=err_body, error_code=err_code or "SSRF_BLOCKED", remediation=remediation, service="thanaton") from e
                elif e.code == 403 and ("EGRESS_BLOCKED" in err_body or "EGRESS_HOST_UNAUTHORIZED" in err_body):
                    raise EgressPolicyViolationError(message=err_body, request_id=req_id, response_body=err_body, error_code=err_code or "EGRESS_BLOCKED", remediation=remediation, service="thanaton") from e
                elif e.code in (401, 403):
                    raise AuthenticationError(status_code=e.code, message=err_body, request_id=req_id, response_body=err_body, error_code=err_code, remediation=remediation, service="thanaton", warnings=warnings) from e
                elif e.code == 402:
                    raise InsufficientCreditsError(status_code=402, message=err_body, request_id=req_id, response_body=err_body, error_code=err_code, remediation=remediation, service="thanaton", warnings=warnings) from e
                elif e.code == 404 and "sandbox" in path:
                    raise SandboxNotFoundError(f"Sandbox not found ({path}) [request_id={req_id}]: {err_body}", request_id=req_id, response_body=err_body, error_code=err_code or "SANDBOX_NOT_FOUND", remediation=remediation, service="thanaton", warnings=warnings) from e
                elif e.code == 429:
                    raise ThanatonRateLimitError(retry_after=retry_after if retry_after is not None else 5, message=err_body, request_id=req_id, response_body=err_body, error_code=err_code or "RATE_LIMITED", remediation=remediation, service="thanaton", warnings=warnings) from e
                elif e.code == 503:
                    raise ThanatonCapacityError(message=err_body, request_id=req_id, response_body=err_body, error_code=err_code or "CAPACITY_SATURATED", remediation=remediation, service="thanaton", warnings=warnings) from e
                elif e.code == 400 and ("fuel" in err_body.lower() or "budget" in err_body.lower()):
                    raise EschatonFuelExhaustedError(message=err_body, request_id=req_id, response_body=err_body, error_code=err_code or "FUEL_EXHAUSTED", remediation=remediation, service="thanaton") from e
                raise APIError(
                    status_code=e.code,
                    message=err_body,
                    request_id=req_id,
                    response_body=err_body,
                    error_code=err_code,
                    retry_after=retry_after,
                    remediation=remediation,
                    service="thanaton",
                    warnings=warnings,
                ) from e
            except (urllib.error.URLError, TimeoutError) as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                reason = getattr(e, "reason", str(e))
                is_to = isinstance(e, TimeoutError) or "timed out" in str(reason).lower()
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {"phase": "error", "service": "thanaton", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": duration_ms, "request_id": sent_req_id, "error_code": "REQUEST_TIMEOUT" if is_to else "CONNECTION_ERROR"},
                )
                if attempt < 2 and not is_to and method.upper() in ("GET", "HEAD", "DELETE", "POST"):
                    time.sleep(0.5 * (attempt + 1))
                    continue
                if is_to:
                    raise ThanatonTimeoutError(f"Request timed out after {self.timeout}s: {path}", request_id=sent_req_id, service="thanaton") from e
                raise ThanatonConnectionError(url=url, reason=str(reason), request_id=sent_req_id, service="thanaton") from e

    def get_logs(self, project_slug: str) -> Dict[str, Any]:
        """Fetch project logs by slug (mirrors MCP thanaton_get_logs)."""
        return self._request("GET", f"/api/v1/projects/{urllib.parse.quote(project_slug, safe='')}/logs")

    def get_fleet_projects(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Fleet project records. Admin credentials required (gateway 403 for tenant keys)."""
        headers = {"X-Admin-Secret": admin_secret} if admin_secret else None
        return self._request("GET", "/api/v1/metrics/fleet/projects", headers=headers)

    def get_fleet_deployments(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Fleet deployment metrics. Admin credentials required (gateway 403 for tenant keys)."""
        headers = {"X-Admin-Secret": admin_secret} if admin_secret else None
        return self._request("GET", "/api/v1/metrics/fleet/deployments", headers=headers)

    def get_fleet_snapshots(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Fleet snapshot inventory. Admin credentials required (gateway 403 for tenant keys)."""
        headers = {"X-Admin-Secret": admin_secret} if admin_secret else None
        return self._request("GET", "/api/v1/metrics/fleet/snapshots", headers=headers)

    def whoami(self) -> Dict[str, Any]:
        """Display active account identity and quotas."""
        return self._request("GET", "/api/v1/auth/whoami")

    def create_ram_snapshot(self, sandbox_id: str, warm_packages: Optional[List[str]] = None) -> Dict[str, Any]:
        """Not implemented: control plane exposes /api/v1/snapshots instead of /ram-snapshot."""
        raise NotImplementedError("ram-snapshot endpoint is not implemented by the control plane")

    def restore_ram_snapshot(self, snapshot_id: str, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        """Not implemented: control plane exposes /api/v1/snapshots instead of /ram-snapshot/restore."""
        raise NotImplementedError("ram-snapshot/restore endpoint is not implemented by the control plane")

    def configure_secret_shield(self, sandbox_id: str, options: Dict[str, Any] = None, action: str = "get") -> Dict[str, Any]:
        """Not implemented: secret shield endpoint is not exposed by the control plane."""
        raise NotImplementedError("sandboxes/shield endpoint is not implemented by the control plane")

    def capture_browser_display(self, sandbox_id: str, format: str = "jpeg", quality: int = 80) -> Dict[str, Any]:
        """Not implemented: browser display endpoint is not exposed by the control plane."""
        raise NotImplementedError("sandboxes/display endpoint is not implemented by the control plane")

    def live_migrate(
        self,
        target_node: str,
        pid: int,
        source_node: str = "localhost",
        socket_fd: Optional[int] = None,
        dry_run: bool = False,
    ) -> Dict[str, Any]:
        """Not implemented: live migration endpoint is not exposed by the control plane."""
        raise NotImplementedError("sandboxes/migrate endpoint is not implemented by the control plane")

    def create_checkpoint(
        self,
        sandbox_id: str,
        name: Optional[str] = None,
        snapshot_type: str = "ram",
    ) -> Dict[str, Any]:
        """Not implemented: use /api/v1/snapshots instead of /checkpoint."""
        raise NotImplementedError("sandboxes/checkpoint endpoint is not implemented by the control plane")

    def run_code(self, code: str, language: str = "python") -> ExecResult:
        """Helper to run code in an ephemeral sandbox and destroy it immediately."""
        with self.sandboxes.create(runtime="silicon", memory_mb=256) as sbx:
            return sbx.run_code(code, language=language)

    def create_project_branch(
        self,
        project_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /api/v1/projects/{id}/branches."""
        return self.projects.create_branch(
            project_id, name=name, parent_branch=parent_branch,
            isolation_mode=isolation_mode, execution_mode=execution_mode,
            databases=databases, grants=grants,
        )

    def create_project_branch_v1(
        self,
        project_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /v1/projects/{id}/branches."""
        return self.projects.create_branch_v1(
            project_id, name=name, parent_branch=parent_branch,
            isolation_mode=isolation_mode, execution_mode=execution_mode,
            databases=databases, grants=grants,
        )

    def create_lab_branch(
        self,
        lab_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Create a lab branch via POST /api/v1/labs/{id}/branches.

        grants may contain "fork_read" and/or "fork_grade".
        """
        payload = _branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants)
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches",
            body=payload,
        )

    def grade_lab_branch(
        self,
        lab_id: str,
        branch: str,
        command: Optional[str] = None,
        http_path: Optional[str] = None,
        http_assertions: Optional[Any] = None,
        sql_assertions: Optional[Any] = None,
        **extra: Any,
    ) -> Dict[str, Any]:
        """Grade a lab branch via POST /api/v1/labs/{id}/branches/{branch}/grade.

        Provide at least one of command, http_path, http_assertions or
        sql_assertions; the backend validates the allowed test-runner set
        for command.
        """
        payload: Dict[str, Any] = dict(extra)
        if command is not None:
            payload["command"] = command
        if http_path is not None:
            payload["http_path"] = http_path
        if http_assertions is not None:
            payload["http_assertions"] = http_assertions
        if sql_assertions is not None:
            payload["sql_assertions"] = sql_assertions
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches/{urllib.parse.quote(branch, safe='')}/grade",
            body=payload,
        )

    def race(
        self,
        candidates: List[Dict[str, Any]],
        problem_id: str = "patch-race",
        strategy: str = "FASTEST_PASSING",
        timeout_ms: int = 15000,
    ) -> Dict[str, Any]:
        """Execute parallel multi-candidate speculative branch race across ephemeral sandboxes.
        The fastest passing candidate wins and commits; losing candidate branches are reaped."""
        payload = {
            "problem_id": problem_id,
            "strategy": strategy,
            "timeout_ms": timeout_ms,
            "candidates": candidates,
        }
        return self._request("POST", "/api/v1/speculate/race", body=payload)

    def rewind_database(
        self,
        target_lsn: str = "16/B374D848",
        tenant_id: Optional[str] = None,
        target_time: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Fork an isolated database branch from historical PostgreSQL WAL in (point-in-time recovery)."""
        payload: Dict[str, Any] = {"target_lsn": target_lsn}
        if tenant_id:
            payload["tenant_id"] = tenant_id
        if target_time:
            payload["target_time"] = target_time
        return self._request("POST", "/v1/sandboxes/wal/rewind", body=payload)

    def upgrade_to_thanaton(
        self,
        session_or_state: Optional[Any] = None,
        runtime: str = "silicon",
        memory_mb: int = 512,
        with_db: bool = False,
        **kwargs
    ) -> Sandbox:
        """Transitions execution from an in-memory Tier 0 session to an isolated Thanaton sandbox
        (copy deployment; design-partner preview), re-hydrating preserved session state
        (variables, memory) inside the new sandbox."""
        sbx = self.sandboxes.create(runtime=runtime, memory_mb=memory_mb, with_db=with_db, **kwargs)

        # Extract state from dict, EscalationRequiredException, or Session-like object
        state = {}
        if isinstance(session_or_state, dict):
            state = session_or_state
        elif hasattr(session_or_state, "serialized_state"):
            state = getattr(session_or_state, "serialized_state", {})
        elif hasattr(session_or_state, "env"):
            state = getattr(session_or_state, "env", {})

        if state:
            prelude_code = self._generate_state_hydration_code(state)
            sbx.run_code(prelude_code, language="python")

        return sbx

    @staticmethod
    def _generate_state_hydration_code(state: Dict[str, Any]) -> str:
        """Serializes session state dictionary into executable guest Python definitions."""
        lines = ["# Re-hydrated Tier 0 State from Eschaton Session"]
        for k, v in state.items():
            if not k.isidentifier():
                continue
            if isinstance(v, dict) and "type" in v and "value" in v:
                val = v["value"]
            else:
                val = v
            lines.append(f"{k} = {repr(val)}")
        return "\n".join(lines)

    def speculate(
        self,
        candidates: List[Any],
        test_command: str = "pytest",
        repo: Optional[str] = None,
        base_commit: Optional[str] = None,
        base_snapshot: Optional[str] = None,
        timeout_ms: int = 10000,
        strategy: str = "FASTEST_PASSING",
        auto_hot_swap: bool = False,
    ) -> Dict[str, Any]:
        """Physical-State MCTS: evaluates candidate code patches across parallel sandboxes
        and CoW database branches; any timing is reported by the provider if measured."""
        normalized_candidates = []
        for i, c in enumerate(candidates):
            if isinstance(c, str):
                normalized_candidates.append({"id": f"patch_{i+1}", "patch": c, "strategy": "default"})
            elif isinstance(c, dict):
                cand_id = c.get("id", f"patch_{i+1}")
                patch = c.get("patch", c.get("code", ""))
                strat = c.get("strategy", "default")
                normalized_candidates.append({"id": str(cand_id), "patch": patch, "strategy": strat})

        payload = {
            "repo": repo or "workspace",
            "base_commit": base_commit or "HEAD",
            "base_snapshot": base_snapshot or "db_base",
            "candidates": normalized_candidates,
            "test_command": test_command,
            "timeout_ms": timeout_ms,
            "strategy": strategy,
            "auto_hot_swap": auto_hot_swap,
        }

        return self._request("POST", "/api/v1/speculate", body=payload)

    # -------------------------------------------------------------
    # 5 Commercial Production Avenues (v2.0 Full Suite)
    # -------------------------------------------------------------

    def ci_accelerate(
        self,
        changed_symbols: Optional[List[str]] = None,
        test_suite_size: int = 500,
        enable_quarantine: bool = True,
        vm_snapshot_key: Optional[str] = None
    ) -> Dict[str, Any]:
        """Avenue 1: CI/CD Integration Test Accelerator v2.0
        Computes AST syntax delta impact slicing, quarantines flaky races under Kronos clock dilation,
        and restores pre-warmed COW sandbox database testbeds."""
        payload = {
            "changed_symbols": changed_symbols or ["service.DBConnect"],
            "test_suite_size": test_suite_size,
            "enable_quarantine": enable_quarantine,
            "vm_snapshot_key": vm_snapshot_key or "snap-ci-default"
        }
        raise NotImplementedError("ci/accelerate endpoint is not implemented by the control plane")

    def db_branch(
        self,
        tenant_id: str = "tenant-enterprise-prod",
        target_lsn: str = "16/B374D848",
        mask_pii: bool = True,
        reap_ttl_hours: int = 2
    ) -> Dict[str, Any]:
        """Avenue 2: Self-Hosted On-Prem Database Branching v2.0
        Forks isolated copy-on-write database branches directly from any PostgreSQL Log Sequence Number (LSN),
        enforces in-kernel dynamic PII masking, and runs ephemeral branch auto-reaping."""
        payload = {
            "tenant_id": tenant_id,
            "target_lsn": target_lsn,
            "mask_pii": mask_pii,
            "reap_ttl_hours": reap_ttl_hours
        }
        raise NotImplementedError("db/branch endpoint is not implemented by the control plane")

    def socket_handover(
        self,
        canary_weight_pct: int = 15,
        in_flight_requests: int = 25,
        listen_sockets: int = 8
    ) -> Dict[str, Any]:
        """Avenue 3: Socket Handover & Hot-Reload Fabric v2.0
        Coordinates stateful WebSocket session re-hydration, SCM_RIGHTS file descriptor passing,
        and eBPF SO_REUSEPORT adaptive canary shifting with rollback."""
        payload = {
            "canary_weight_pct": canary_weight_pct,
            "in_flight_requests": in_flight_requests,
            "listen_sockets": listen_sockets
        }
        raise NotImplementedError("socket/handover endpoint is not implemented by the control plane")

    def microvm_runner(
        self,
        guest_ram_mb: int = 64,
        sandboxes_count: int = 120,
        subcore_quota_milli: int = 100
    ) -> Dict[str, Any]:
        """Avenue 4: Serverless sandbox runner (design-partner preview)
        Restores guest memory from SABRE warm-pool superpages, enforces µSlice sub-core pacing
        across 120 co-located sandboxes, and streams analytical blocks via raw NVMe direct-I/O."""
        payload = {
            "guest_ram_mb": guest_ram_mb,
            "sandboxes_count": sandboxes_count,
            "subcore_quota_milli": subcore_quota_milli
        }
        raise NotImplementedError("runner/execute endpoint is not implemented by the control plane")

    def finops_optimize(
        self,
        traffic_tb: float = 10.0,
        volumes_count: int = 2
    ) -> Dict[str, Any]:
        """Avenue 5: Cloud Platform FinOps & Wire Matrix v2.0
        Bypasses AWS NAT Gateway fees via AntiNAT in-kernel masquerading, keeps traffic intra-AZ
        via AZAffinity locality routing, and active-prunes EBS gp2 storage to gp3."""
        payload = {
            "traffic_tb": traffic_tb,
            "volumes_count": volumes_count
        }
        raise NotImplementedError("finops/optimize endpoint is not implemented by the control plane")

    # -------------------------------------------------------------
    # 8 Frontier Research Breakthroughs (P0, P1, P2, P3 Full Suite)
    # -------------------------------------------------------------

    def catalyzer_fork(self, template_id: str = "tpl-python-3.12", sandbox_count: int = 120) -> Dict[str, Any]:
        """P0 Thanaton: Catalyzer Physical Frame Sharing (SOSP '24).
        Deduplicates immutable physical memory pages across sandboxes (memory-sharing benefit: Not measured / not published)."""
        payload = {"template_id": template_id, "sandbox_count": sandbox_count}
        raise NotImplementedError("frontier/catalyzer/fork endpoint is not implemented by the control plane")

    def ktls_sockmap_handover(self, conn_id: str = "sockmap-live-tls-01", target_gen: str = "gen-v2") -> Dict[str, Any]:
        """P0 Acheron: In-Kernel kTLS + eBPF SockMap Splicing (NSDI '25 / USENIX ATC '25).
        Migrates active TLS 1.3 TCP streams inside kernel; dropped packets / TLS renegotiation: Not measured (no fixed figure published)."""
        payload = {"conn_id": conn_id, "target_gen": target_gen}
        raise NotImplementedError("frontier/ktls/handover endpoint is not implemented by the control plane")

    def deltabranch_fork(self, tenant_id: str = "tenant-core-prod", branch_count: int = 20, lsn: int = 5000) -> Dict[str, Any]:
        """P1 Mnemon-DB: B-Tree Delta Trails & Warm Buffer Pool Grafting (VLDB '25 / SIGMOD '24 Neon).
        Zero-copy database branches graft parent shared buffer pools for forks; disk I/O: Not measured (no fixed figure published)."""
        payload = {"tenant_id": tenant_id, "branch_count": branch_count, "lsn": lsn}
        raise NotImplementedError("frontier/deltabranch/fork endpoint is not implemented by the control plane")

    def rdt_partition_cache(self, sandbox_count: int = 120, arch: str = "auto") -> Dict[str, Any]:
        """P1 Hyperion: NUMA-Aware Intel RDT / ARM MPAM L3 Cache Partitioning (EuroSys '25 Cachier).
        Aims to limit stall latency by carving dedicated L3 cache ways and memory bandwidth; stall latency: Not measured (no fixed figure published)."""
        payload = {"sandbox_count": sandbox_count, "arch": arch}
        raise NotImplementedError("frontier/rdt/partition endpoint is not implemented by the control plane")

    def nvme_predicate_pushdown(self, tenant_id: str = "tenant-analytics", rows: int = 500000, value: int = 42) -> Dict[str, Any]:
        """P2 Lethe: In-Storage eBPF Predicate Pushdown via io_uring_cmd (SIGMOD '25 PushdownStorage).
        Direct columnar block filtering pushes SQL WHERE evaluation into NVMe controllers (> throughput)."""
        payload = {"tenant_id": tenant_id, "rows": rows, "value": value}
        raise NotImplementedError("frontier/nvme/pushdown endpoint is not implemented by the control plane")

    def specfuzz_synthesize(self, vector_count: int = 100000) -> Dict[str, Any]:
        """P2: Coverage-Guided Evolutionary Micro-Fuzzing with 64KB AFL Bitmap (OSDI '24 SpecFuzz).
        Synthesizes evolutionary test vectors in < ."""
        payload = {"vector_count": vector_count}
        raise NotImplementedError("frontier/specfuzz/synthesize endpoint is not implemented by the control plane")

    def vdso_deterministic_schedule(self, sandbox_id: str = "sbx-kronos-01", seed: int = 9876543210, thread_count: int = 8) -> Dict[str, Any]:
        """P3 Kronos: VDSO Unmapping & Concurrency Thread Permuter (OSDI '24 Hermit).
        Forces all time reads through hypervisor trap table and permutes mutex sequences for race reproduction."""
        payload = {"sandbox_id": sandbox_id, "seed": seed, "thread_count": thread_count}
        raise NotImplementedError("frontier/vdso/schedule endpoint is not implemented by the control plane")

    def rdma_cluster_commit(self, node_count: int = 100, tx_count: int = 10) -> Dict[str, Any]:
        """P3 atomic Coordinator: RDMA One-Sided Cluster Coordination (OSDI '24 FaRM v3 / FastCommit).
        Executes distributed two-phase commits across cloud nodes; timing is reported only if measured by the provider."""
        payload = {"node_count": node_count, "tx_count": tx_count}
        raise NotImplementedError("frontier/rdma/commit endpoint is not implemented by the control plane")

    def create_snapshot(self, project_id: str, name: Optional[str] = None) -> Dict[str, Any]:
        """Create a zero-copy NVMe volume snapshot of a sandbox project."""
        payload = {"name": name} if name else {}
        return self._request("POST", f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/snapshots", body=payload)

    def list_snapshots(self, project_id: str) -> List[Dict[str, Any]]:
        """List all volume snapshots for a sandbox project."""
        resp = self._request("GET", f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/snapshots")
        return resp.get("snapshots", [])

    def restore_snapshot(self, project_id: str, snapshot_id: str) -> Dict[str, Any]:
        """Restore a sandbox project to a historical volume snapshot."""
        return self._request("POST", f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/snapshots/{urllib.parse.quote(snapshot_id, safe='')}/restore")

    def get_fleet_overview(self) -> Dict[str, Any]:
        """Retrieve unified multi-engine fleet overview for admin governance."""
        return self._request("GET", "/api/v1/admin/fleet/overview")

    def execute_suite(self,
        source_code: str,
        language_id: int = 202,
        test_cases: Optional[List[Dict[str, Any]]] = None,
        database: Optional[str] = None,
        checker_code: Optional[str] = None,
        checker_language_id: Optional[int] = None,
        verbose: Optional[int] = None,
        suite: str = "Apex",
    ) -> Dict[str, Any]:
        """Execute code across an Eschaton evaluation suite, chosen by the caller.
        """
        payload: Dict[str, Any] = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": suite,
            "test_cases": test_cases or [{"id": 1, "stdin": "", "expected_output": ""}],
        }
        if database:
            payload["database"] = database
        if checker_code:
            payload["checker_code"] = checker_code
            payload["checker_language_id"] = checker_language_id or language_id
        if verbose is not None:
            payload["verbose"] = verbose
        return self._request("POST", "/v1/execute", body=payload)

    def complexity_profile(self,
        source_code: str,
        language_id: int = 202,
        stdin: str = "100",
    ) -> Dict[str, Any]:
        """Deterministic instruction counting & algorithmic complexity via Valgrind Lackey."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "Complexity",
            "test_cases": [{"id": 1, "stdin": stdin}],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def sanitize_check(self,
        source_code: str,
        language_id: int = 202,
        stdin: str = "",
    ) -> Dict[str, Any]:
        """ AddressSanitizer (ASan) + UBSan memory safety & leak profiling."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "Sanitizer",
            "test_cases": [{"id": 1, "stdin": stdin}],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def dbms_eval(self,
        source_code: str,
        schema_sql: str,
        database: str = "sqlite",
        expected_output: Optional[str] = None,
        stdin: str = "",
    ) -> Dict[str, Any]:
        """Automated SQL database grading with ephemeral schema injection across SQLite, Postgres, MySQL, Oracle."""
        actual_source = source_code
        if database == "sqlite" and not ("import sqlite3" in source_code or "def " in source_code):
            actual_source = (
                "import sqlite3\n"
                "conn = sqlite3.connect('app.db')\n"
                f"query = {source_code!r}\n"
                "for row in conn.execute(query):\n"
                "    print('|'.join(str(c) for c in row))\n"
            )
        tc: Dict[str, Any] = {"id": 1, "schema_sql": schema_sql, "stdin": stdin}
        if expected_output:
            tc["expected_output"] = expected_output
        payload = {
            "language_id": 204,
            "source_code": actual_source,
            "suite": "DBMS",
            "database": database,
            "test_cases": [tc],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def fileio_eval(self,
        source_code: str,
        input_filename: str = "input.txt",
        input_content: str = "DATA",
        output_filename: str = "output.txt",
        expected_output: Optional[str] = None,
        language_id: int = 204,
    ) -> Dict[str, Any]:
        """Isolated filesystem sandbox grading with custom input and output files."""
        tc: Dict[str, Any] = {
            "id": 1,
            "files": {input_filename: input_content},
            "output_file": output_filename,
        }
        if expected_output:
            tc["expected_output"] = expected_output
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "FileIO",
            "test_cases": [tc],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def special_judge(self,
        source_code: str,
        checker_code: str,
        language_id: int = 202,
        checker_language_id: int = 202,
        stdin: str = "5.0",
        expected_output: str = "2.5",
    ) -> Dict[str, Any]:
        """Custom competitive programming checker binary validator for floating point tolerances & permutations."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "SpecialJudge",
            "checker_code": checker_code,
            "checker_language_id": checker_language_id,
            "test_cases": [{"id": 1, "stdin": stdin, "expected_output": expected_output}],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def batch_execute(self,
        source_code: str,
        tests: List[Dict[str, Any]],
        language_id: int = 54,
        suite: str = "Apex",
    ) -> Dict[str, Any]:
        """Run a batch of test cases through a caller-selected evaluation suite."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": suite,
            "test_cases": tests,
        }
        return self._request("POST", "/v1/execute", body=payload)

    # ------------------------------------------------------------------
    # Phase 2: Cohorts, Bounded Grading Queue, Runtime Profiles & Mesh
    # ------------------------------------------------------------------

    def prewarm_cohort(
        self,
        count: int,
        name: Optional[str] = None,
        template: str = "python",
        runtime: str = "python",
        db_engine: Optional[str] = None,
        profile: Optional[str] = None,
        external_ids: Optional[List[str]] = None,
        webhook_url: Optional[str] = None,
        webhook_secret: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"count": count, "template": template, "runtime": runtime}
        if name:
            payload["name"] = name
        if db_engine:
            payload["db_engine"] = db_engine
        if profile:
            payload["profile"] = profile
        if external_ids is not None:
            payload["external_ids"] = external_ids
        if webhook_url:
            payload["webhook_url"] = webhook_url
        if webhook_secret:
            payload["webhook_secret"] = webhook_secret
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request("POST", "/v1/cohorts/prewarm", body=payload, headers=headers)

    def get_cohort(self, cohort_id: str) -> Dict[str, Any]:
        return self._request("GET", f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}")

    def get_cohort_fleet(self, cohort_id: str) -> Dict[str, Any]:
        return self._request("GET", f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}/fleet")

    def cohort_slot_action(self, cohort_id: str, slot_id: str, action: str) -> Dict[str, Any]:
        return self._request(
            "POST",
            f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}/slots/{urllib.parse.quote(slot_id, safe='')}/{urllib.parse.quote(action, safe='')}",
        )

    def teardown_cohort(self, cohort_id: str) -> Dict[str, Any]:
        return self._request("POST", f"/v1/cohorts/{urllib.parse.quote(cohort_id, safe='')}/teardown")

    def submit_job(
        self,
        kind: str = "code",
        payload: Optional[Dict[str, Any]] = None,
        cohort_id: Optional[str] = None,
        external_id: Optional[str] = None,
        target_url: Optional[str] = None,
        webhook_url: Optional[str] = None,
        webhook_secret: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"kind": kind}
        if payload is not None:
            body["payload"] = payload
        if cohort_id:
            body["cohort_id"] = cohort_id
        if external_id:
            body["external_id"] = external_id
        if target_url:
            body["target_url"] = target_url
        if webhook_url:
            body["webhook_url"] = webhook_url
        if webhook_secret:
            body["webhook_secret"] = webhook_secret
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request("POST", "/v1/jobs/submit", body=body, headers=headers)

    def get_job(self, job_id: str) -> Dict[str, Any]:
        return self._request("GET", f"/v1/jobs/{urllib.parse.quote(job_id, safe='')}")

    def get_jobs_leaderboard(self, cohort_id: Optional[str] = None, limit: Optional[int] = None) -> Dict[str, Any]:
        params = {}
        if cohort_id:
            params["cohort_id"] = cohort_id
        if limit is not None:
            params["limit"] = str(limit)
        qs = f"?{urllib.parse.urlencode(params)}" if params else ""
        return self._request("GET", f"/v1/jobs/leaderboard{qs}")

    def get_runtime_profile(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        headers = {"X-Admin-Secret": admin_secret} if admin_secret else None
        return self._request("GET", "/v1/admin/profile", headers=headers)

    def set_runtime_profile(
        self,
        profile: str,
        cohort_id: Optional[str] = None,
        admin_secret: Optional[str] = None,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"profile": profile}
        if cohort_id:
            body["cohort_id"] = cohort_id
        headers = {"X-Admin-Secret": admin_secret} if admin_secret else None
        return self._request("POST", "/v1/admin/profile", body=body, headers=headers)

    def list_mesh_nodes(self, kind: Optional[str] = None, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        headers = {"X-Admin-Secret": admin_secret} if admin_secret else None
        qs = f"?kind={urllib.parse.quote(kind, safe='')}" if kind else ""
        return self._request("GET", f"/v1/internal/nodes{qs}", headers=headers)

    def get_slot_live_metrics(self, slug: str) -> Dict[str, Any]:
        return self._request("GET", f"/api/v1/projects/{urllib.parse.quote(slug, safe='')}/metrics")

    def reset_project_workspace(self, slug: str) -> Dict[str, Any]:
        return self._request("POST", f"/api/v1/projects/{urllib.parse.quote(slug, safe='')}/reset-workspace")

    def preflight_check(self, source_code: str, language_id: Any = 204, suite: str = "Apex") -> Dict[str, Any]:
        """Run AST preflight check via Eschaton."""
        if self.eschaton is None:
            raise RuntimeError("EschatonClient is unavailable")
        return self.eschaton.preflight_check(source_code=source_code, language_id=language_id, suite=suite)

    def execute_routed(
        self,
        source_code: str,
        language_id: Any = 204,
        suite: str = "Apex",
        test_cases: Optional[List[Dict[str, Any]]] = None,
        db_backend: Optional[str] = None,
        tenant_id: Optional[str] = None,
        sql: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Route execution across Eschaton, Thanaton sandbox, or Mnemon based on preflight verdict."""
        if self.eschaton is None:
            raise RuntimeError("EschatonClient is unavailable")
        return self.eschaton.execute_routed(
            source_code=source_code,
            language_id=language_id,
            suite=suite,
            test_cases=test_cases,
            db_backend=db_backend,
            tenant_id=tenant_id,
            sql=sql,
            thanaton_client=self,
            mnemon_client=self.mnemon,
        )

    def reliability(self, limit: int = 25) -> Dict[str, Any]:
        """Fetch tenant-scoped platform reliability (GET /v1/user/reliability)."""
        clamped = max(1, min(100, int(limit)))
        return self._request("GET", f"/v1/user/reliability?limit={clamped}")

    def get_account(self) -> Dict[str, Any]:
        """Fetch authenticated tenant account status (GET /v1/account)."""
        return self._request("GET", "/v1/account")

    def get_account_usage(self) -> Dict[str, Any]:
        """Fetch authenticated tenant credit balance and daily quota usage (GET /v1/account/usage)."""
        return self._request("GET", "/v1/account/usage")

    def get_user_quotas(self) -> Dict[str, Any]:
        """Fetch tenant resource quotas (GET /api/v1/user/quotas)."""
        return self._request("GET", "/api/v1/user/quotas")

    def get_recent_logs(self, project: Optional[str] = None, limit: Optional[int] = None) -> Any:
        """Fetch recent tenant-scoped gateway logs (GET /api/v1/logs/recent).

        The server requires a project query parameter; pass project= (slug or id) to use it.
        """
        params: Dict[str, str] = {}
        if project: params["project"] = project
        if limit is not None: params["limit"] = str(limit)
        qs = "?" + urllib.parse.urlencode(params) if params else ""
        return self._request("GET", f"/api/v1/logs/recent{qs}")

    def get_endpoints(self) -> Any:
        """Discover public gateway endpoint catalog (GET /v1/endpoints)."""
        return self._request("GET", "/v1/endpoints")

    def get_rate_card(self) -> Any:
        """Fetch billing rate card (GET /v1/billing/rate-card)."""
        return self._request("GET", "/v1/billing/rate-card")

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
        return self._request("POST", "/v1/telemetry/client-logs", body=payload)

    def doctor(self, *, refresh: bool = False, include_endpoints: bool = False) -> Dict[str, Any]:
        """Run the 7-step non-admin, zero-credit diagnostic matrix."""
        from nephis.diagnostics import run_doctor
        return run_doctor(self.base_url, self.api_key or "", refresh=refresh, include_endpoints=include_endpoints)


ThanatonClient = Client
Thanaton = Client

