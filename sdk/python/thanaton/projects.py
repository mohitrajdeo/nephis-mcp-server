"""Project, deployment, fleet, and billing managers and client mixin."""

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional

from thanaton._obs import (
    build_safe_url,
    emit_debug_event,
    extract_error_fields,
    generate_request_id,
    get_header_ci,
)
from thanaton._validation import (
    _DEFAULT_SSL_CTX,
    _assert_execution_mode,
    _branch_payload,
)
from thanaton.exceptions import (
    APIError,
    AuthenticationError,
    ThanatonConnectionError,
    ThanatonTimeoutError,
)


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
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /api/v1/projects/{id}/branches.

        isolation_mode is "logical" or "process" (free tier: "logical" only,
        enforced by the backend); execution_mode is "sandbox" only;
        databases selectively binds engines for env injection; grants may
        contain "fork_read" and/or "fork_grade".
        """
        payload = _branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants)
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._client._request(
            "POST",
            f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/branches",
            body=payload,
            headers=headers,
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
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a Mnemon project branch via POST /v1/db/v1/projects/{id}/branches."""
        payload = _branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants)
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._client._request(
            "POST",
            f"/v1/db/v1/projects/{urllib.parse.quote(project_id, safe='')}/branches",
            body=payload,
            headers=headers,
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


class ProjectsMixin:
    """Project, deployment, fleet, and log streaming methods for Client."""

    def list_deployments(self, project_id: str) -> Dict[str, Any]:
        return self.projects.list_deployments(project_id)

    def get_deployment_status(self, deployment_id: str) -> Dict[str, Any]:
        return self.projects.deployment_status(deployment_id)

    def set_preview(self, project_id: str, deployment_id: str) -> Dict[str, Any]:
        return self.projects.set_preview(project_id, deployment_id)

    def get_project_metrics(self, project_id: str) -> Dict[str, Any]:
        return self.projects.get_metrics(project_id)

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

    def get_logs(
        self,
        project_slug: str,
        *,
        branch: Optional[str] = None,
        stream: bool = False,
        max_events: Optional[int] = None,
        on_event: Optional[Any] = None,
    ) -> Any:
        """Fetch project logs by slug (JSON by default; live tailing SSE when stream=True)."""
        if stream:
            return self.stream_project_logs(project_slug, branch=branch, max_events=max_events, on_event=on_event)
        qs = f"?{urllib.parse.urlencode({'branch': branch})}" if branch else ""
        return self._request("GET", f"/api/v1/projects/{urllib.parse.quote(project_slug, safe='')}/logs{qs}")

    def stream_project_logs(
        self,
        project_slug: str,
        *,
        branch: Optional[str] = None,
        max_events: Optional[int] = None,
        on_event: Optional[Any] = None,
    ) -> List[Dict[str, Any]]:
        """Stream live unbuffered project logs over SSE via GET /api/v1/projects/{slug}/logs?stream=1."""
        params: Dict[str, str] = {"stream": "1"}
        if branch:
            params["branch"] = branch
        path = f"/api/v1/projects/{urllib.parse.quote(project_slug, safe='')}/logs"
        url = build_safe_url(self.base_url, path, params)
        req_headers = {
            "Accept": "text/event-stream",
            "Cache-Control": "no-cache",
            "X-Request-ID": getattr(self, "default_request_id", None) or generate_request_id("thanaton"),
        }
        if self.api_key:
            req_headers["Authorization"] = f"Bearer {self.api_key}"
            req_headers["X-API-Key"] = self.api_key
        req = urllib.request.Request(url, headers=req_headers, method="GET")
        events: List[Dict[str, Any]] = []
        current_event = "message"
        data_lines: List[str] = []

        def _flush_event() -> bool:
            nonlocal current_event, data_lines
            if not data_lines:
                return False
            payload_str = "\n".join(data_lines)
            try:
                parsed_data: Any = json.loads(payload_str)
            except ValueError:
                parsed_data = payload_str
            ev = {"event": current_event, "data": parsed_data}
            events.append(ev)
            if callable(on_event):
                on_event(ev)
            current_event = "message"
            data_lines = []
            return bool(max_events and len(events) >= max_events)

        def _handle_line(line: str) -> bool:
            nonlocal current_event
            if line.startswith(":"):
                return False
            if line.startswith("event:"):
                current_event = line[len("event:"):].strip() or "message"
            elif line.startswith("data:"):
                data_lines.append(line[len("data:"):].strip())
            elif line.strip() == "":
                return _flush_event()
            return False

        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=_DEFAULT_SSL_CTX) as response:
                if hasattr(response, "__iter__") and not isinstance(response, (bytes, str)):
                    try:
                        for raw_line in response:
                            text_line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n") if isinstance(raw_line, (bytes, bytearray)) else str(raw_line).rstrip("\r\n")
                            if _handle_line(text_line):
                                break
                    except TypeError:
                        raw = response.read().decode("utf-8", errors="replace")
                        for line in raw.splitlines():
                            if _handle_line(line):
                                break
                else:
                    raw = response.read().decode("utf-8", errors="replace")
                    for line in raw.splitlines():
                        if _handle_line(line):
                            break
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="replace")
            info = extract_error_fields(e.code, err_body, headers=e.headers, sent_request_id=req_headers["X-Request-ID"], service="thanaton")
            raise APIError(
                status_code=e.code,
                message=err_body,
                request_id=info["request_id"],
                response_body=err_body,
                error_code=info["error_code"],
                remediation=info["remediation"],
                service="thanaton",
            ) from e
        if not (max_events and len(events) >= max_events):
            _flush_event()
        return events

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

    def get_fleet_overview(self) -> Dict[str, Any]:
        """Retrieve unified multi-engine fleet overview for admin governance."""
        return self._request("GET", "/api/v1/admin/fleet/overview")

    def create_project_branch(
        self,
        project_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a project branch via POST /api/v1/projects/{id}/branches."""
        return self.projects.create_branch(
            project_id, name=name, parent_branch=parent_branch,
            isolation_mode=isolation_mode, execution_mode=execution_mode,
            databases=databases, grants=grants, idempotency_key=idempotency_key,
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
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a Mnemon project branch via POST /v1/db/v1/projects/{id}/branches."""
        return self.projects.create_branch_v1(
            project_id, name=name, parent_branch=parent_branch,
            isolation_mode=isolation_mode, execution_mode=execution_mode,
            databases=databases, grants=grants, idempotency_key=idempotency_key,
        )

    def get_slot_live_metrics(self, slug: str) -> Dict[str, Any]:
        return self._request("GET", f"/api/v1/projects/{urllib.parse.quote(slug, safe='')}/metrics")

    def reset_project_workspace(self, slug: str) -> Dict[str, Any]:
        return self._request("POST", f"/api/v1/projects/{urllib.parse.quote(slug, safe='')}/reset-workspace")

