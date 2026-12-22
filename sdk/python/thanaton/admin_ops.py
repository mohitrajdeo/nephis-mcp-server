"""Account, auth keys, GitHub, observability, health, and admin control-plane mixin."""

import os
import urllib.parse
from typing import Any, Dict, List, Optional


class AdminOpsMixin:
    """Account, self-service auth, observability, health, and admin methods for Client."""

    def health(self) -> Dict[str, Any]:
        """Probe public gateway health (GET /healthz)."""
        if hasattr(self, "diagnostics") and hasattr(self.diagnostics, "health"):
            return self.diagnostics.health()
        return self._request("GET", "/healthz")

    def readyz(self, refresh: bool = False) -> Dict[str, Any]:
        """Probe gateway readiness (GET /readyz). Never discards 503 JSON payloads."""
        if hasattr(self, "diagnostics") and hasattr(self.diagnostics, "readyz"):
            return self.diagnostics.readyz(refresh=refresh)
        return self._request("GET", "/readyz?refresh=1" if refresh else "/readyz")

    @staticmethod
    def _admin_secret_or_raise(path: str, admin_secret: Optional[str] = None) -> Dict[str, str]:
        secret = admin_secret or os.environ.get("THANATON_ADMIN_SECRET") or os.environ.get("NEPHIS_ADMIN_SECRET")
        if not secret:
            raise NotImplementedError(
                f"Capability '{path}' requires admin credentials (admin_secret / THANATON_ADMIN_SECRET); no operation was performed."
            )
        return {"X-Admin-Secret": secret}

    def whoami(self) -> Dict[str, Any]:
        """Display active account identity and quotas."""
        return self._request("GET", "/api/v1/auth/whoami")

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

    def _admin_headers(self, admin_secret: Optional[str] = None) -> Dict[str, str]:
        secret = (
            (admin_secret or "").strip()
            or getattr(self, "admin_secret", None)
            or os.environ.get("NEPHIS_ADMIN_SECRET", "").strip()
            or os.environ.get("THANATON_ADMIN_SECRET", "").strip()
            or os.environ.get("X_ADMIN_SECRET", "").strip()
        )
        return {"X-Admin-Secret": secret, "X-Admin-Key": secret} if secret else {}

    def get_admin_waf_pow(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Inspect gateway WAF Proof-of-Work difficulty (GET /v1/internal/admin/waf/pow-difficulty)."""
        return self._request("GET", "/v1/internal/admin/waf/pow-difficulty", headers=self._admin_headers(admin_secret))

    def set_admin_waf_pow(
        self,
        difficulty: Optional[int] = None,
        enabled: Optional[bool] = None,
        admin_secret: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Update gateway WAF Proof-of-Work difficulty (POST /v1/internal/admin/waf/pow-difficulty)."""
        payload: Dict[str, Any] = {}
        if difficulty is not None:
            d = int(difficulty)
            if d < 0 or d > 8:
                raise ValueError("difficulty must be between 0 and 8")
            payload["difficulty"] = d
            payload["pow_difficulty"] = d
        if enabled is not None:
            payload["enabled"] = bool(enabled)
        if not payload:
            raise ValueError("Provide difficulty (0-8) and/or enabled")
        return self._request("POST", "/v1/internal/admin/waf/pow-difficulty", body=payload, headers=self._admin_headers(admin_secret))

    def get_admin_rate_card(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Inspect gateway dynamic rate-card overrides (GET /v1/internal/admin/finops/rate-card)."""
        return self._request("GET", "/v1/internal/admin/finops/rate-card", headers=self._admin_headers(admin_secret))

    def set_admin_rate_card(self, rates: Dict[str, Any], admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Update gateway dynamic rate-card overrides (POST /v1/internal/admin/finops/rate-card)."""
        if not isinstance(rates, dict) or not rates:
            raise ValueError("rates must be a non-empty dict of operation -> credit price")
        payload: Dict[str, Any] = dict(rates)
        payload["rates"] = rates
        return self._request("POST", "/v1/internal/admin/finops/rate-card", body=payload, headers=self._admin_headers(admin_secret))

    def get_maintenance_shield(self, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Inspect gateway maintenance shield status (GET /v1/internal/admin/maintenance/shield)."""
        return self._request("GET", "/v1/internal/admin/maintenance/shield", headers=self._admin_headers(admin_secret))

    def set_maintenance_shield(
        self,
        enabled: bool,
        message: Optional[str] = None,
        allowlist_ips: Optional[List[str]] = None,
        admin_secret: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Toggle gateway maintenance shield (POST /v1/internal/admin/maintenance/shield)."""
        active = bool(enabled)
        payload: Dict[str, Any] = {
            "active": active,
            "read_only_shield_active": active,
            "enabled": active,
        }
        if message is not None:
            payload["reason"] = str(message)
            payload["message"] = str(message)
        if allowlist_ips is not None:
            payload["allowlist_ips"] = [str(ip).strip() for ip in allowlist_ips if str(ip).strip()]
        return self._request("POST", "/v1/internal/admin/maintenance/shield", body=payload, headers=self._admin_headers(admin_secret))

    def get_admin_trace(self, request_id: str, admin_secret: Optional[str] = None) -> Dict[str, Any]:
        """Fetch cross-service request trace spans by X-Request-ID (GET /v1/admin/traces/{request_id})."""
        rid = str(request_id or "").strip()
        if not rid:
            raise ValueError("request_id must be a non-empty string")
        return self._request(
            "GET",
            f"/v1/admin/traces/{urllib.parse.quote(rid, safe='')}",
            headers=self._admin_headers(admin_secret),
        )

    def get_quota_leases(
        self,
        *,
        tenant_id: Optional[str] = None,
        admin_secret: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Inspect active concurrency quota leases across tenants (GET /v1/admin/quotas/leases)."""
        qs = f"?tenant_id={urllib.parse.quote(str(tenant_id).strip(), safe='')}" if tenant_id and str(tenant_id).strip() else ""
        return self._request(
            "GET",
            f"/v1/admin/quotas/leases{qs}",
            headers=self._admin_headers(admin_secret),
        )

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

    def user_metrics(self) -> Dict[str, Any]:
        """Fetch tenant-scoped usage metrics and execution analytics."""
        return self._request("GET", "/v1/user/metrics")

    def livez(self) -> Dict[str, Any]:
        """Probe gateway liveness (GET /livez)."""
        return self._request("GET", "/livez")

    def get_account_activity(
        self,
        api_key_id: Optional[str] = None,
        key_prefix: Optional[str] = None,
        service: Optional[str] = None,
        status: Optional[str] = None,
        since: Optional[str] = None,
        limit: int = 50,
        cursor: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Fetch tenant-scoped per-API-key audit activity (GET /v1/account/activity)."""
        params: Dict[str, str] = {"limit": str(max(1, min(int(limit), 200)))}
        if api_key_id:
            params["api_key_id"] = api_key_id
        if key_prefix:
            params["key_prefix"] = key_prefix
        if service:
            params["service"] = service
        if status:
            params["status"] = status
        if since:
            params["since"] = since
        if cursor:
            params["cursor"] = cursor
        return self._request("GET", "/v1/account/activity?" + urllib.parse.urlencode(params))

    def get_api_key_usage(
        self,
        api_key_id: Optional[str] = None,
        key_prefix: Optional[str] = None,
        since: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Fetch per-API-key measured usage rollups (GET /v1/account/api-keys/usage)."""
        params: Dict[str, str] = {}
        if api_key_id:
            params["api_key_id"] = api_key_id
        if key_prefix:
            params["key_prefix"] = key_prefix
        if since:
            params["since"] = since
        qs = "?" + urllib.parse.urlencode(params) if params else ""
        return self._request("GET", f"/v1/account/api-keys/usage{qs}")

    def get_pacing_metrics(self) -> Dict[str, Any]:
        """Fetch Eschaton pacing telemetry (GET /v1/metrics/pacing). Propagates 503 telemetry_unavailable honestly."""
        return self._request("GET", "/v1/metrics/pacing")

    def _require_admin_headers(self, admin_secret: Optional[str] = None) -> Dict[str, str]:
        secret = (
            (admin_secret or "").strip()
            or getattr(self, "admin_secret", None)
            or os.environ.get("NEPHIS_ADMIN_SECRET", "").strip()
            or os.environ.get("THANATON_ADMIN_SECRET", "").strip()
            or os.environ.get("X_ADMIN_SECRET", "").strip()
            or os.environ.get("ADMIN_API_KEY", "").strip()
        )
        if not secret:
            raise PermissionError(
                "Admin secret is required for gateway admin levers (pass admin_secret or set NEPHIS_ADMIN_SECRET)."
            )
        return {"X-Admin-Secret": secret, "X-Admin-Key": secret}

    def list_api_keys(self) -> Dict[str, Any]:
        return self._request("GET", "/v1/auth/keys")

    def create_api_key(
        self,
        name: str,
        environment: Optional[str] = None,
        rate_limit_rps: Optional[int] = None,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"name": name}
        if environment:
            body["environment"] = environment
        if rate_limit_rps is not None:
            body["rate_limit_rps"] = rate_limit_rps
        return self._request("POST", "/v1/auth/keys", body=body)

    def revoke_api_key(self, key_id: str) -> Dict[str, Any]:
        return self._request("DELETE", f"/v1/auth/keys/{urllib.parse.quote(key_id, safe='')}")

    def refresh_session(self) -> Dict[str, Any]:
        return self._request("POST", "/v1/auth/session/refresh")

    def create_stream_ticket(self, scope: str = "*") -> Dict[str, Any]:
        return self._request("POST", "/v1/auth/stream-ticket", body={"scope": scope})

    def list_github_repos(self) -> Any:
        return self._request("GET", "/v1/github/repos")

    def list_github_branches(self, owner: str, repo: str) -> Any:
        return self._request(
            "GET",
            f"/v1/github/repos/{urllib.parse.quote(owner, safe='')}/{urllib.parse.quote(repo, safe='')}/branches",
        )

