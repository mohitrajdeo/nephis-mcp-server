"""Cohort prewarming, reservations, grading jobs, and mesh node client mixin."""

import os
import urllib.parse
from typing import Any, Dict, List, Optional


class CohortsMixin:
    """Cohort lifecycle, capacity reservations, job queue, and mesh methods for Client."""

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

    def create_cohort_reservation(
        self,
        reservation: Optional[Dict[str, Any]] = None,
        *,
        expected_students: Optional[int] = None,
        exam_start: Optional[str] = None,
        duration_min: Optional[int] = None,
        target_mesh_kind: Optional[str] = None,
        lead_time_min: Optional[int] = None,
        lab_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a cohort capacity reservation via POST /v1/cohorts/reservations.

        Requires all 6 fields: expected_students, exam_start, duration_min,
        target_mesh_kind, lead_time_min, and lab_id.
        """
        if reservation is not None and not isinstance(reservation, dict):
            raise ValueError("reservation must be a dict")
        payload: Dict[str, Any] = dict(reservation or {})
        for k, v in (
            ("expected_students", expected_students),
            ("exam_start", exam_start),
            ("duration_min", duration_min),
            ("target_mesh_kind", target_mesh_kind),
            ("lead_time_min", lead_time_min),
            ("lab_id", lab_id),
        ):
            if v is not None:
                payload[k] = v
        required_fields = (
            "expected_students",
            "exam_start",
            "duration_min",
            "target_mesh_kind",
            "lead_time_min",
            "lab_id",
        )
        missing = [
            f
            for f in required_fields
            if f not in payload
            or payload[f] is None
            or (isinstance(payload[f], str) and not payload[f].strip())
        ]
        if missing:
            raise ValueError(
                f"create_cohort_reservation missing required fields: {', '.join(missing)}. "
                f"Required: {', '.join(required_fields)}."
            )
        headers = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._request("POST", "/v1/cohorts/reservations", body=payload, headers=headers)

