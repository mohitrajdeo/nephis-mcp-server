"""Wave C8 regression tests: thanaton client split, NephisClient unification, and B3 contract parity."""

import http.server
import json
import threading
import unittest

import nephis
import nephis.client
import nephis.exceptions as ne
import thanaton
import thanaton.admin_ops
import thanaton.client
import thanaton.cohorts
import thanaton.exceptions as te
import thanaton.labs
import thanaton.projects
import thanaton.sandboxes
import thanaton._validation


class _CaptureHandler(http.server.BaseHTTPRequestHandler):
    requests_log = []

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8") if length else "{}"
        self.__class__.requests_log.append(
            {"method": "POST", "path": self.path, "body": json.loads(raw)}
        )
        payload = json.dumps({"ok": True, "path": self.path}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format, *args):
        pass


class TestC8SplitAndUnification(unittest.TestCase):
    def test_nephis_client_unification_identity(self):
        self.assertIs(nephis.NephisClient, nephis.client.Client)
        self.assertIs(nephis.Client, nephis.NephisClient)
        self.assertTrue(issubclass(nephis.NephisClient, thanaton.client.Client))

    def test_thanaton_domain_modules_reexported(self):
        for name in (
            "Client",
            "ThanatonClient",
            "Thanaton",
            "ProjectManager",
            "BillingManager",
            "SandboxManager",
            "VolumeManager",
            "SecretsManager",
            "AgentEnvManager",
            "ISOLATION_MODES",
            "LAB_PROFILES",
            "FRONTEND_MODES",
            "GRADER_MODES",
            "LAB_GRANTS",
        ):
            self.assertTrue(hasattr(thanaton.client, name), f"thanaton.client missing {name}")
        self.assertTrue(hasattr(thanaton.sandboxes.AgentEnvManager, "delete"))

    def test_unified_exception_hierarchy(self):
        self.assertTrue(issubclass(ne.AnankeError, te.ThanatonError))
        self.assertTrue(issubclass(ne.APIError, te.APIError))
        self.assertTrue(issubclass(ne.AuthenticationError, te.AuthenticationError))
        self.assertTrue(issubclass(ne.InsufficientCreditsError, te.InsufficientCreditsError))
        self.assertTrue(issubclass(ne.RateLimitError, te.ThanatonRateLimitError))
        self.assertTrue(issubclass(ne.AnankeConnectionError, te.ThanatonConnectionError))

    def test_b3_contracts_preserved_on_both_clients(self):
        # 1. 403 ISOLATION_MODE_FORBIDDEN & 410 PITR_DROPPED remediations
        self.assertIn("ISOLATION_MODE_FORBIDDEN", ne.remediation_for_status(403))
        self.assertIn("ISOLATION_MODE_FORBIDDEN", te._remediation_for_status(403))
        self.assertIn("PITR_DROPPED", ne.remediation_for_status(410))
        self.assertIn("PITR_DROPPED", te._remediation_for_status(410))

        # 2. execution_mode: "sandbox" only
        for cls in (nephis.NephisClient, nephis.client.Client, thanaton.Client):
            c = cls(base_url="http://127.0.0.1:1", api_key="mrd_live_testkey123456")
            with self.assertRaises(ValueError):
                c.create_lab(name="bad", execution_mode="microvm")
            with self.assertRaises(ValueError):
                c.create_lab(name="bad2", execution_mode="firecracker")

            # 3. 6-field create_cohort_reservation (both dict and kwargs forms)
            with self.assertRaises(ValueError):
                c.create_cohort_reservation({"expected_students": 10})
            with self.assertRaises(ValueError):
                c.create_cohort_reservation(expected_students=10, lab_id="lab-1")

    def test_v1_branch_route_and_6field_reservation_over_loopback(self):
        _CaptureHandler.requests_log = []
        srv = http.server.HTTPServer(("127.0.0.1", 0), _CaptureHandler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            url = f"http://127.0.0.1:{port}"
            nc = nephis.NephisClient(base_url=url, api_key="mrd_live_testkey123456")
            tc = thanaton.Client(base_url=url, api_key="mrd_live_testkey123456")

            nc.create_project_branch_v1("proj-42", name="b1")
            tc.create_project_branch_v1("proj-42", name="b2")
            nc.create_cohort_reservation(
                expected_students=30,
                exam_start="2026-12-22T10:00:00Z",
                duration_min=90,
                target_mesh_kind="thanaton",
                lead_time_min=15,
                lab_id="lab-99",
            )
            tc.create_cohort_reservation(
                {
                    "expected_students": 25,
                    "exam_start": "2026-12-22T12:00:00Z",
                    "duration_min": 60,
                    "target_mesh_kind": "thanaton",
                    "lead_time_min": 10,
                    "lab_id": "lab-100",
                }
            )
        finally:
            srv.shutdown()
            srv.server_close()

        paths = [r["path"] for r in _CaptureHandler.requests_log]
        self.assertEqual(paths[0], "/v1/db/v1/projects/proj-42/branches")
        self.assertEqual(paths[1], "/v1/db/v1/projects/proj-42/branches")
        self.assertEqual(paths[2], "/v1/cohorts/reservations")
        self.assertEqual(paths[3], "/v1/cohorts/reservations")
        self.assertEqual(_CaptureHandler.requests_log[2]["body"]["lab_id"], "lab-99")
        self.assertEqual(_CaptureHandler.requests_log[3]["body"]["expected_students"], 25)


if __name__ == "__main__":
    unittest.main()
