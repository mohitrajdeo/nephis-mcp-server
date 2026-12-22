"""Course-lab lifecycle, branching, grading, X-Ray, and diff client mixin."""

import time
import urllib.parse
import uuid
from typing import Any, Dict, List, Optional

from thanaton._validation import (
    FRONTEND_MODES,
    GRADER_MODES,
    ISOLATION_MODES,
    LAB_GRANTS,
    LAB_PROFILES,
    SQL_LOGICAL_PRACTICAL_GRADE_COMMAND,
    _assert_databases,
    _assert_execution_mode,
    _assert_frontend_mode,
    _assert_grader_mode,
    _assert_isolation_mode,
    _assert_lab_grants,
    _assert_lab_profile,
    _branch_payload,
    _validate_files_diff,
)


class LabsMixin:
    """Course-lab, branch grading, X-Ray, warm-pool, and row-diff methods for Client."""

    def create_lab(
        self,
        name: str,
        *,
        branch_name: Optional[str] = None,
        slug: Optional[str] = None,
        execution_mode: str = "sandbox",
        lab_profile: Optional[str] = None,
        idle_freeze_seconds: Optional[int] = None,
        databases: Optional[List[str]] = None,
        starter_files: Optional[Dict[str, str]] = None,
        student_writable_paths: Optional[List[str]] = None,
        grade_command: Optional[str] = None,
        command: Optional[str] = None,
        http_path: Optional[str] = None,
        http_assertions: Optional[List[Dict[str, Any]]] = None,
        sql_assertions: Optional[List[Dict[str, Any]]] = None,
        webhook_url: Optional[str] = None,
        grader_dir: Optional[str] = None,
        seed_sql: Optional[str] = None,
        seed_mysql_sql: Optional[str] = None,
        seed_sql_mysql: Optional[str] = None,
        starter_archive_storage_key: Optional[str] = None,
        storage_key: Optional[str] = None,
        spec: Optional[Dict[str, Any]] = None,
        services: Optional[List[Dict[str, Any]]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a Course-Lab via POST /api/v1/labs with Wave 1 grading, seed SQL, and archive offload fields."""
        _assert_execution_mode(execution_mode)
        _assert_databases(databases)
        norm_profile = _assert_lab_profile(lab_profile)
        payload: Dict[str, Any] = {
            "name": name,
            "execution_mode": execution_mode,
        }
        if branch_name is not None:
            payload["branch_name"] = branch_name
        if slug is not None:
            payload["slug"] = slug
        if norm_profile is not None:
            payload["lab_profile"] = norm_profile
        if idle_freeze_seconds is not None:
            payload["idle_freeze_seconds"] = int(idle_freeze_seconds)
        if databases is not None:
            payload["databases"] = databases
        if starter_files is not None:
            payload["starter_files"] = starter_files
        if student_writable_paths is not None:
            payload["student_writable_paths"] = student_writable_paths
        if grade_command is not None:
            payload["grade_command"] = grade_command
        if command is not None:
            payload["command"] = command
        if http_path is not None:
            payload["http_path"] = http_path
        if http_assertions is not None:
            payload["http_assertions"] = http_assertions
        if sql_assertions is not None:
            payload["sql_assertions"] = sql_assertions
        if webhook_url is not None:
            payload["webhook_url"] = webhook_url
        if grader_dir is not None:
            payload["grader_dir"] = grader_dir
        if seed_sql is not None:
            payload["seed_sql"] = seed_sql
        effective_mysql_seed = seed_mysql_sql if seed_mysql_sql is not None else seed_sql_mysql
        if effective_mysql_seed is not None:
            payload["seed_mysql_sql"] = effective_mysql_seed
        effective_archive_key = starter_archive_storage_key if starter_archive_storage_key is not None else storage_key
        if effective_archive_key is not None:
            payload["starter_archive_storage_key"] = effective_archive_key
        if spec is not None:
            payload["spec"] = spec
        if services is not None:
            payload["services"] = services
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request("POST", "/api/v1/labs", body=payload, headers=headers)

    def create_lab_branch(
        self,
        lab_id: str,
        name: Optional[str] = None,
        parent_branch: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
        grants: Optional[List[str]] = None,
        lab_profile: str = "checkpoint_lean",
        files_diff: Optional[Dict[str, Optional[str]]] = None,
        idempotency_key: Optional[str] = None,
        branch_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a lab branch via POST /api/v1/labs/{id}/branches.

        grants may contain "fork_read" and/or "fork_grade".
        """
        payload = _branch_payload(name, parent_branch, isolation_mode, execution_mode, databases, grants, lab_profile=lab_profile, branch_name=branch_name)
        clean_diff = _validate_files_diff(files_diff)
        if clean_diff is not None:
            payload["files_diff"] = clean_diff
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches",
            body=payload,
            headers=headers,
        )

    def reset_lab_branch(
        self,
        lab_id: str,
        branch: str,
        *,
        hard: Optional[bool] = None,
        snapshot_id: Optional[str] = None,
        files_diff: Optional[Dict[str, Optional[str]]] = None,
        idempotency_key: Optional[str] = None,
        **extra: Any,
    ) -> Dict[str, Any]:
        """Reset a lab branch to its clean checkpoint via POST /api/v1/labs/{id}/branches/{branch}/reset."""
        payload: Dict[str, Any] = dict(extra)
        if "files_diff" in payload and files_diff is None:
            files_diff = payload.pop("files_diff")
        clean_diff = _validate_files_diff(files_diff)
        if clean_diff is not None:
            payload["files_diff"] = clean_diff
        if hard is not None:
            payload["hard"] = bool(hard)
        if snapshot_id is not None:
            payload["snapshot_id"] = snapshot_id
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches/{urllib.parse.quote(branch, safe='')}/reset",
            body=payload,
            headers=headers,
        )

    def grade_lab_branch(
        self,
        lab_id: str,
        branch: str,
        command: Optional[str] = None,
        http_path: Optional[str] = None,
        http_assertions: Optional[Any] = None,
        sql_assertions: Optional[Any] = None,
        files_diff: Optional[Dict[str, str]] = None,
        async_mode: bool = False,
        mode: Optional[str] = None,
        webhook_url: Optional[str] = None,
        frontend_mode: Optional[str] = None,
        grader_mode: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        **extra: Any,
    ) -> Dict[str, Any]:
        """Grade a lab branch via POST /api/v1/labs/{id}/branches/{branch}/grade.

        Provide at least one of command, http_path, http_assertions,
        sql_assertions, or files_diff; the backend validates the allowed
        test-runner set for command. Pass ``async_mode=True`` or ``mode="async"``
        to enqueue grading asynchronously and poll with ``get_grade_job``.
        """
        payload: Dict[str, Any] = dict(extra)
        if "frontend_mode" in payload and frontend_mode is None:
            frontend_mode = payload.pop("frontend_mode")
        if "grader_mode" in payload and grader_mode is None:
            grader_mode = payload.pop("grader_mode")
        clean_diff = _validate_files_diff(files_diff)
        norm_frontend = _assert_frontend_mode(frontend_mode)
        norm_grader = _assert_grader_mode(grader_mode)
        if command is not None:
            payload["command"] = command
        if http_path is not None:
            payload["http_path"] = http_path
        if http_assertions is not None:
            payload["http_assertions"] = http_assertions
        if sql_assertions is not None:
            payload["sql_assertions"] = sql_assertions
        if clean_diff is not None:
            payload["files_diff"] = clean_diff
        if norm_frontend is not None:
            payload["frontend_mode"] = norm_frontend
        if norm_grader is not None:
            payload["grader_mode"] = norm_grader
        if webhook_url is not None:
            payload["webhook_url"] = webhook_url
        is_async = bool(async_mode) or (isinstance(mode, str) and mode.lower() == "async") or bool(payload.get("async"))
        if is_async:
            payload["async"] = True
            payload["mode"] = "async"
        qs = "?mode=async" if is_async else ""
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches/{urllib.parse.quote(branch, safe='')}/grade{qs}",
            body=payload,
            headers=headers,
        )

    def get_grade_job(self, lab_id: str, branch: str, job_id: str) -> Dict[str, Any]:
        """Poll an async grading job via GET /api/v1/labs/{id}/branches/{branch}/grade/{job_id}."""
        if not job_id or not str(job_id).strip():
            raise ValueError("job_id must be a non-empty string")
        return self._request(
            "GET",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches/{urllib.parse.quote(branch, safe='')}/grade/{urllib.parse.quote(str(job_id), safe='')}",
        )

    def wait_for_grade_job(
        self,
        lab_id: str,
        branch: str,
        job_id: str,
        poll_interval: float = 0.5,
        timeout: float = 120.0,
    ) -> Dict[str, Any]:
        """Poll an async grading job until it reaches 'completed' or 'failed'."""
        deadline = time.monotonic() + max(1.0, float(timeout))
        sleep_s = max(0.05, float(poll_interval))
        while True:
            job = self.get_grade_job(lab_id, branch, job_id)
            if job.get("status") in ("completed", "failed"):
                return job
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Timed out waiting for grade job {job_id} (last status={job.get('status')})")
            time.sleep(sleep_s)

    def get_lab_branch_xray(
        self,
        lab_id: str,
        branch: str,
        *,
        service_role: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Fetch single-call X-Ray state for a lab branch (GET /api/v1/labs/{id}/branches/{branch}/xray)."""
        lid = str(lab_id or "").strip()
        br = str(branch or "").strip()
        if not lid:
            raise ValueError("lab_id must be a non-empty string")
        if not br:
            raise ValueError("branch must be a non-empty string")
        qs = f"?service_role={urllib.parse.quote(str(service_role).strip(), safe='')}" if service_role and str(service_role).strip() else ""
        return self._request(
            "GET",
            f"/api/v1/labs/{urllib.parse.quote(lid, safe='')}/branches/{urllib.parse.quote(br, safe='')}/xray{qs}",
        )

    def compare_lab_probe(self, lab_id: str, req: Dict[str, Any]) -> Dict[str, Any]:
        """Run an SSRF-safe dual HTTP or read-only SQL compare-probe (POST /api/v1/labs/{id}/compare-probe)."""
        lid = str(lab_id or "").strip()
        if not lid:
            raise ValueError("lab_id must be a non-empty string")
        if not isinstance(req, dict):
            raise ValueError("req must be a dict payload")
        branch = str(req.get("branch") or "").strip()
        if not branch or branch.lower() == "main":
            raise ValueError("req['branch'] must be a non-empty, non-main target branch")
        mode = req.get("mode")
        if mode is not None and str(mode).strip().lower() not in ("http", "sql"):
            raise ValueError(f"Invalid compare_lab_probe mode {mode!r}. Allowed: 'http', 'sql'")
        return self._request(
            "POST",
            f"/api/v1/labs/{urllib.parse.quote(lid, safe='')}/compare-probe",
            body=dict(req),
        )

    def get_lab_branch_checkpoints(
        self,
        lab_id: str,
        branch: str,
        *,
        service_role: Optional[str] = None,
    ) -> Dict[str, Any]:
        """List recorded replay & diff milestones for a lab branch (GET /api/v1/labs/{id}/branches/{branch}/checkpoints)."""
        lid = str(lab_id or "").strip()
        br = str(branch or "").strip()
        if not lid:
            raise ValueError("lab_id must be a non-empty string")
        if not br:
            raise ValueError("branch must be a non-empty string")
        qs = f"?service_role={urllib.parse.quote(str(service_role).strip(), safe='')}" if service_role and str(service_role).strip() else ""
        return self._request(
            "GET",
            f"/api/v1/labs/{urllib.parse.quote(lid, safe='')}/branches/{urllib.parse.quote(br, safe='')}/checkpoints{qs}",
        )

    def get_webhook_deliveries(
        self,
        *,
        lab_id: Optional[str] = None,
        status: Optional[str] = None,
        limit: Optional[int] = None,
        admin_secret: Optional[str] = None,
    ) -> Dict[str, Any]:
        """List recent signed webhook delivery attempts (GET /v1/webhooks/deliveries)."""
        params: Dict[str, str] = {}
        if lab_id and str(lab_id).strip():
            params["lab_id"] = str(lab_id).strip()
        if status and str(status).strip():
            params["status"] = str(status).strip()
        if limit is not None:
            params["limit"] = str(int(limit))
        qs = f"?{urllib.parse.urlencode(params)}" if params else ""
        return self._request(
            "GET",
            f"/v1/webhooks/deliveries{qs}",
            headers=self._admin_headers(admin_secret),
        )

    def update_lab_branch_files_diff(
        self,
        lab_id: str,
        branch: str,
        files_diff: Dict[str, Optional[str]],
        *,
        student_writable_paths: Optional[List[str]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Apply files_diff to a lab branch via PUT /api/v1/labs/{id}/branches/{branch}/files-diff."""
        if not isinstance(files_diff, dict):
            raise ValueError("files_diff must be a dict mapping relative file paths to contents or None.")
        payload: Dict[str, Any] = {"files_diff": files_diff}
        if student_writable_paths is not None:
            payload["student_writable_paths"] = list(student_writable_paths)
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request(
            "PUT",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/branches/{urllib.parse.quote(branch, safe='')}/files-diff",
            body=payload,
            extra_headers=headers,
        )

    def get_lab_webhook_receipts(self, lab_id: str) -> Dict[str, Any]:
        """List signed webhook delivery receipts via GET /api/v1/labs/{id}/webhooks/receipts."""
        return self._request(
            "GET",
            f"/api/v1/labs/{urllib.parse.quote(lab_id, safe='')}/webhooks/receipts",
        )

    def get_warm_pool(
        self,
        project_id: str,
        *,
        parent_branch: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Inspect Mnemon WarmSchemaPool status for a project (GET /v1/projects/{id}/warm-pool)."""
        pid = str(project_id or "").strip()
        if not pid:
            raise ValueError("project_id must be a non-empty string")
        qs = f"?parent_branch={urllib.parse.quote(str(parent_branch).strip(), safe='')}" if parent_branch and str(parent_branch).strip() else ""
        return self._request(
            "GET",
            f"/v1/projects/{urllib.parse.quote(pid, safe='')}/warm-pool{qs}",
        )

    def get_branch_row_diff(
        self,
        project_id: str,
        branch: str,
        req: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Compute bounded read-only row diff between parent and target branch (POST /v1/projects/{id}/branches/{branch}/row-diff)."""
        pid = str(project_id or "").strip()
        br = str(branch or "").strip()
        if not pid:
            raise ValueError("project_id must be a non-empty string")
        if not br:
            raise ValueError("branch must be a non-empty string")
        if req is not None and not isinstance(req, dict):
            raise ValueError("req must be a dict payload or None")
        return self._request(
            "POST",
            f"/v1/projects/{urllib.parse.quote(pid, safe='')}/branches/{urllib.parse.quote(br, safe='')}/row-diff",
            body=dict(req or {}),
        )

