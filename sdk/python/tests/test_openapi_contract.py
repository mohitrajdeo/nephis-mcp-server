import json
import os
import unittest
from pathlib import Path

from nephis.client import Client, FRONTEND_MODES, GRADER_MODES, LAB_GRANTS, LAB_PROFILES
from thanaton.client import FRONTEND_MODES as THANATON_FRONTEND_MODES

REPO_ROOT = Path(__file__).resolve().parents[3]
OPENAPI_PATH = REPO_ROOT / "nephis-gateway" / "static" / "openapi.json"


class TestPythonSDKOpenAPI31Contract(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        with OPENAPI_PATH.open("r", encoding="utf-8") as f:
            cls.spec = json.load(f)

    def test_openapi_version_and_enums_match_python_sdk(self) -> None:
        self.assertEqual(self.spec["openapi"], "3.1.0")
        schemas = self.spec["components"]["schemas"]
        self.assertEqual(tuple(schemas["LabProfile"]["enum"]), LAB_PROFILES)
        self.assertEqual(tuple(schemas["FrontendMode"]["enum"]), FRONTEND_MODES)
        self.assertEqual(tuple(schemas["FrontendMode"]["enum"]), THANATON_FRONTEND_MODES)
        self.assertEqual(tuple(schemas["GraderMode"]["enum"]), GRADER_MODES)
        self.assertEqual(set(LAB_GRANTS), {"fork_read", "fork_grade"})

    def test_python_sdk_methods_match_openapi_paths_verbs_and_idempotency(self) -> None:
        captured = []

        class RecordingClient(Client):
            def _request(self, method, path, body=None, extra_headers=None, **kwargs):
                captured.append((method.lower(), path, body, extra_headers))
                return {"ok": True}

        c = RecordingClient(api_key="mrd_live_contract_test", base_url="http://127.0.0.1:8080")
        c.create_lab_branch("lab-1", name="b1", lab_profile="checkpoint_lean", idempotency_key="idem-1")
        c.reset_lab_branch("lab-1", "b1", hard=True, idempotency_key="idem-2")
        c.update_lab_branch_files_diff("lab-1", "b1", {"src/app.py": "print(1)"}, student_writable_paths=["src/"], idempotency_key="idem-3")
        c.grade_lab_branch("lab-1", "b1", frontend_mode="browser_react", grader_mode="playwright", async_mode=True, idempotency_key="idem-4")
        c.get_grade_job("lab-1", "b1", "job-99")
        c.get_lab_webhook_receipts("lab-1")
        c.prewarm_cohort(10, name="midterm", idempotency_key="idem-5")
        c.create_cohort_reservation({"expected_students": 50, "exam_start": "2026-12-20T10:00:00Z", "duration_min": 120, "target_mesh_kind": "sandbox", "lead_time_min": 15, "lab_id": "lab_1"}, idempotency_key="idem-6")

        expected = [
            ("post", "/api/v1/labs/{id}/branches", "idem-1"),
            ("post", "/api/v1/labs/{id}/branches/{branch}/reset", "idem-2"),
            ("put", "/api/v1/labs/{id}/branches/{branch}/files-diff", "idem-3"),
            ("post", "/api/v1/labs/{id}/branches/{branch}/grade", "idem-4"),
            ("get", "/api/v1/labs/{id}/branches/{branch}/grade/{job_id}", None),
            ("get", "/api/v1/labs/{id}/webhooks/receipts", None),
            ("post", "/v1/cohorts/prewarm", "idem-5"),
            ("post", "/v1/cohorts/reservations", "idem-6"),
        ]

        paths = self.spec["paths"]
        self.assertEqual(len(captured), len(expected))
        for (got_method, got_path, _body, got_headers), (want_method, spec_path, want_idem) in zip(captured, expected):
            self.assertEqual(got_method, want_method)
            self.assertIn(spec_path, paths, f"OpenAPI spec missing {spec_path}")
            self.assertIn(want_method, paths[spec_path], f"OpenAPI spec {spec_path} missing {want_method}")
            if want_idem is not None:
                self.assertEqual((got_headers or {}).get("Idempotency-Key"), want_idem)

    def test_python_sdk_rejects_invalid_frontend_and_grader_modes(self) -> None:
        c = Client(api_key="mrd_live_contract_test", base_url="http://127.0.0.1:8080")
        with self.assertRaises(ValueError):
            c.grade_lab_branch("lab-1", "b1", frontend_mode="invalid_mode")
        with self.assertRaises(ValueError):
            c.grade_lab_branch("lab-1", "b1", grader_mode="invalid_grader")


if __name__ == "__main__":
    unittest.main()
