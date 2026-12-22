import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

from eschaton import EschatonClient, EschatonError
from nephis import NephisClient
from thanaton.client import Client as ThanatonClient
from thanaton.exceptions import ThanatonError, ThanatonRateLimitError


def _start_recording_server(recorded, status_override=None):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8") if length else "{}"
            body = json.loads(raw)
            recorded.append((self.path, body, dict(self.headers)))
            if status_override is not None:
                code, resp_obj, extra_hdrs = status_override
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                for k, v in (extra_hdrs or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(json.dumps(resp_obj).encode("utf-8"))
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("X-Request-ID", "req_offline_ok")
            self.end_headers()
            if self.path == "/v1/execute":
                self.wfile.write(json.dumps({
                    "suite": body.get("suite"),
                    "Results": [{"test_case_id": 1, "passed": True, "stdout": "ok\n", "stderr": ""}],
                }).encode("utf-8"))
            else:
                self.wfile.write(json.dumps({
                    "ok": True,
                    "path": self.path,
                    "lab_profile": body.get("lab_profile"),
                }).encode("utf-8"))

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class TestUnifiedLeanSDK(unittest.TestCase):
    def test_eschaton_execute_no_nameerror_and_suite_normalization(self):
        recorded = []
        srv = _start_recording_server(recorded)
        try:
            client = EschatonClient(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="esk_live_offline_test")
            res1 = client.execute("print(42)", language_id="python", stdin="in", expected_output="42")
            self.assertEqual(res1["suite"], "Apex")
            self.assertEqual(recorded[0][0], "/v1/execute")
            self.assertEqual(recorded[0][1]["language_id"], 204)
            self.assertEqual(recorded[0][1]["suite"], "Apex")
            self.assertEqual(recorded[0][1]["test_cases"], [{"id": 1, "stdin": "in", "expected_output": "42"}])

            res2 = client.execute("print(1)", language_id=204, suite="Void")
            self.assertEqual(res2["suite"], "Void")
            self.assertEqual(recorded[1][1]["suite"], "Void")

            res3 = client.execute("print(2)", language_id=204, suite="")
            self.assertEqual(res3["suite"], "Apex")
            self.assertEqual(recorded[2][1]["suite"], "Apex")
        finally:
            srv.shutdown()
            srv.server_close()

    def test_course_lab_helpers_nephis_and_thanaton(self):
        for cls in (NephisClient, ThanatonClient):
            recorded = []
            srv = _start_recording_server(recorded)
            try:
                client = cls(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="mrd_live_offline_test_01")
                # Default lab_profile="checkpoint_lean"
                client.create_lab_branch("lab_1", name="student-1")
                # Explicit lab_profile normalization
                client.create_lab_branch("lab_1", name="student-2", lab_profile="Browser_Zero", isolation_mode="logical")
                # Reset lab branch
                client.reset_lab_branch("lab_1", "student-1", hard=True, snapshot_id="snap_01")
                # Grade lab branch with files_diff
                client.grade_lab_branch(
                    "lab_1",
                    "student-1",
                    command="pytest -q",
                    files_diff={"app.py": "print('fixed')\n"},
                )

                self.assertEqual(
                    [p for p, _, _ in recorded],
                    [
                        "/api/v1/labs/lab_1/branches",
                        "/api/v1/labs/lab_1/branches",
                        "/api/v1/labs/lab_1/branches/student-1/reset",
                        "/api/v1/labs/lab_1/branches/student-1/grade",
                    ],
                )
                self.assertEqual(recorded[0][1]["lab_profile"], "checkpoint_lean")
                self.assertEqual(recorded[1][1]["lab_profile"], "browser_zero")
                self.assertEqual(recorded[2][1], {"hard": True, "snapshot_id": "snap_01"})
                self.assertEqual(
                    recorded[3][1],
                    {"command": "pytest -q", "files_diff": {"app.py": "print('fixed')\n"}},
                )
            finally:
                srv.shutdown()
                srv.server_close()

    def test_invalid_lab_profile_and_files_diff_fail_locally(self):
        client = NephisClient(base_url="http://127.0.0.1:9", api_key="mrd_live_offline_test_02")
        with self.assertRaises(ValueError):
            client.create_lab_branch("lab_1", name="s1", lab_profile="firecracker")
        with self.assertRaises(ValueError):
            client.create_lab_branch("lab_1", name="s1", execution_mode="vm")
        with self.assertRaises(ValueError):
            client.grade_lab_branch("lab_1", "s1", files_diff=["not-a-dict"])  # type: ignore[arg-type]

    def test_error_normalization_eschaton_and_thanaton(self):
        # Verify ThanatonError no longer shares a mutable class-level warnings list
        e1 = ThanatonError("err1", status_code=429, error_code="MAX_CONCURRENT_BRANCHES_EXCEEDED", request_id="req_1", retry_after=2)
        e2 = ThanatonError("err2", status_code=400, error_code="BAD_REQUEST")
        e1.warnings.append("w1")
        self.assertEqual(e2.warnings, [])
        self.assertEqual(e1.status_code, 429)
        self.assertEqual(e1.retry_after, 2)
        self.assertIn("max_concurrent_branches", e1.remediation)

        # Verify HTTP 429 error normalization over wire for both EschatonClient and NephisClient
        recorded = []
        srv = _start_recording_server(
            recorded,
            status_override=(
                429,
                {"error": "max_concurrent_branches limit exceeded", "error_code": "MAX_CONCURRENT_BRANCHES_EXCEEDED"},
                {"Retry-After": "3", "X-Request-ID": "req_429_test"},
            ),
        )
        try:
            ec = EschatonClient(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="esk_live_test")
            with self.assertRaises(EschatonError) as ctx_e:
                ec.execute("print(1)", language_id=204)
            self.assertEqual(ctx_e.exception.status_code, 429)
            self.assertEqual(ctx_e.exception.request_id, "req_429_test")
            self.assertEqual(ctx_e.exception.retry_after, 3)
            self.assertEqual(ctx_e.exception.error_code, "MAX_CONCURRENT_BRANCHES_EXCEEDED")

            nc = NephisClient(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="mrd_live_test")
            with self.assertRaises(ThanatonRateLimitError) as ctx_t:
                nc.create_lab_branch("lab_1", name="b1")
            self.assertEqual(ctx_t.exception.status_code, 429)
            self.assertEqual(ctx_t.exception.request_id, "req_429_test")
            self.assertEqual(ctx_t.exception.retry_after, 3)
            self.assertEqual(ctx_t.exception.error_code, "MAX_CONCURRENT_BRANCHES_EXCEEDED")
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
