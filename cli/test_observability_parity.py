"""Offline CLI observability, X-Request-ID, --verbose/--debug/--json, error, logs & doctor parity tests."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

REPO_ROOT = Path(__file__).resolve().parent.parent
CLI_DIR = REPO_ROOT / "cli"
PY_SDK_DIR = REPO_ROOT / "sdk" / "python"


class _MockGatewayState:
    def __init__(self):
        self.requests: list[dict] = []
        self.readyz_status = 200
        self.logs_status = 200


def _make_handler(state: _MockGatewayState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def _record(self):
            req_id = self.headers.get("X-Request-ID") or self.headers.get("x-request-id") or ""
            state.requests.append({
                "method": self.command,
                "path": self.path,
                "request_id": req_id,
                "authorization": self.headers.get("Authorization", ""),
            })
            return req_id

        def _send_json(self, code: int, payload: dict, req_id: str, extra_headers: dict | None = None):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            if req_id:
                self.send_header("X-Request-ID", req_id)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            req_id = self._record()
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/healthz":
                self._send_json(200, {"status": "ok"}, req_id)
                return
            if path == "/readyz":
                if state.readyz_status != 200:
                    self._send_json(
                        state.readyz_status,
                        {"error": "dependency degraded", "error_code": "DEPS_UNREADY"},
                        req_id,
                    )
                    return
                self._send_json(200, {"status": "ready", "ready": True}, req_id)
                return
            if path in ("/v1/account", "/v1/auth/whoami"):
                self._send_json(200, {"id": "ten_demo", "user_id": "usr_demo", "tenant_id": "ten_demo", "email": "demo@example.com", "tier": "pro", "status": "active", "active": True, "is_credits_expired": False}, req_id)
                return
            if path == "/v1/account/usage":
                self._send_json(200, {"balance_credits": 500, "daily_limit_cr": 1000, "daily_usage_cr": 10}, req_id)
                return
            if path == "/v1/user/reliability":
                self._send_json(200, {"overall_system_verdict": "UP", "active_system_alerts": [], "tenant_request_summary": {"total": 10}}, req_id)
                return
            if path == "/api/v1/logs/recent":
                qs = parse_qs(parsed.query)
                if state.logs_status != 200:
                    self._send_json(
                        state.logs_status,
                        {
                            "error": "invalid api key",
                            "error_code": "AUTH_INVALID_KEY",
                            "remediation": "Refresh NEPHIS_API_KEY and retry.",
                        },
                        req_id,
                    )
                    return
                proj = (qs.get("project") or [""])[0]
                self._send_json(
                    200,
                    {
                        "project": proj,
                        "logs": [{"timestamp": "2026-12-14T10:00:00Z", "level": "INFO", "message": "boot ok"}],
                    },
                    req_id,
                    extra_headers={"X-Nephis-Warnings": "log retention window is 24h"},
                )
                return

            self._send_json(
                404,
                {"error": "route not found", "error_code": "NOT_FOUND"},
                req_id,
            )

        def do_POST(self):
            req_id = self._record()
            length = int(self.headers.get("Content-Length") or "0")
            if length > 0:
                self.rfile.read(length)
            parsed = urlparse(self.path)
            if parsed.path == "/v1/execute/preflight":
                self._send_json(200, {"allowed": True, "verdict": "allowed", "recommended_backend": "eschaton"}, req_id)
                return
            self._send_json(
                401,
                {
                    "error": "unauthorized",
                    "error_code": "UNAUTHORIZED",
                    "remediation": "Set NEPHIS_API_KEY and retry.",
                },
                req_id,
            )

    return Handler


class TestCliObservabilityParity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.state = _MockGatewayState()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(cls.state))
        cls.port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.state.requests.clear()
        self.state.readyz_status = 200
        self.state.logs_status = 200

    def _run_cli(self, launcher: str, args: list[str], extra_env: dict | None = None):
        env = os.environ.copy()
        env["PYTHONPATH"] = f"{PY_SDK_DIR}{os.pathsep}{CLI_DIR}{os.pathsep}{REPO_ROOT}"
        env["NEPHIS_BASE_URL"] = self.base_url
        env["NEPHIS_API_URL"] = self.base_url
        env["NEPHIS_GATEWAY_URL"] = self.base_url
        env["THANATON_API_URL"] = self.base_url
        env["ESCHATON_API_URL"] = self.base_url
        env["MNEMON_API_URL"] = self.base_url
        env["MNEMON_URL"] = self.base_url
        env["NEPHIS_API_KEY"] = "nep_test_cli_key_123456"
        env["ESCHATON_API_KEY"] = "nep_test_cli_key_123456"
        env["MNEMON_API_KEY"] = "nep_test_cli_key_123456"
        if extra_env:
            env.update(extra_env)
        return subprocess.run(
            [sys.executable, str(CLI_DIR / launcher), *args],
            capture_output=True,
            text=True,
            env=env,
            timeout=20,
        )

    def test_all_four_clis_support_logs_with_request_id_verbose_and_json(self):
        for launcher in ("nephisctl", "eschatonctl", "thanaton", "mnemon"):
            with self.subTest(launcher=launcher):
                self.state.requests.clear()
                proc = self._run_cli(launcher, ["--verbose", "--json", "logs", "--project", "demo-proj", "--limit", "5"])
                self.assertEqual(proc.returncode, 0, f"{launcher} failed: stdout={proc.stdout} stderr={proc.stderr}")
                payload = json.loads(proc.stdout)
                self.assertEqual(payload.get("project"), "demo-proj")
                self.assertTrue(self.state.requests, f"{launcher} did not hit mock gateway")
                self.assertTrue(
                    all(r["request_id"] for r in self.state.requests),
                    f"{launcher} missing X-Request-ID on requests: {self.state.requests}",
                )
                # Verbose trace and non-fatal warning both go to stderr, never corrupting JSON stdout
                self.assertIn("warning:", proc.stderr.lower())

    def test_all_four_clis_propagate_real_errors_stderr_and_exit_code(self):
        self.state.logs_status = 401
        for launcher in ("nephisctl", "eschatonctl", "thanaton", "mnemon"):
            with self.subTest(launcher=launcher):
                proc = self._run_cli(launcher, ["logs", "--project", "demo-proj"])
                self.assertNotEqual(proc.returncode, 0, f"{launcher} must fail with non-zero exit code on HTTP 401")
                self.assertIn("AUTH_INVALID_KEY", proc.stderr)
                self.assertIn("request_id", proc.stderr.lower())
                self.assertIn("remediation", proc.stderr.lower())

                proc_json = self._run_cli(launcher, ["--json", "logs", "--project", "demo-proj"])
                self.assertNotEqual(proc_json.returncode, 0)
                err_obj = json.loads(proc_json.stderr)
                self.assertEqual(err_obj.get("error_code"), "AUTH_INVALID_KEY")
                self.assertTrue(err_obj.get("request_id"))
                self.assertTrue(err_obj.get("remediation"))

    def test_all_four_clis_doctor_honest_pass_and_real_fail(self):
        for launcher in ("nephisctl", "eschatonctl", "thanaton", "mnemon"):
            with self.subTest(launcher=launcher, mode="healthy"):
                self.state.readyz_status = 200
                self.state.requests.clear()
                proc = self._run_cli(launcher, ["doctor", "--json"])
                self.assertEqual(proc.returncode, 0, f"{launcher} doctor failed: {proc.stdout} {proc.stderr}")
                report = json.loads(proc.stdout)
                self.assertEqual(report.get("overall_verdict"), "HEALTHY")
                self.assertTrue(all(r["request_id"] for r in self.state.requests))

            with self.subTest(launcher=launcher, mode="unready_503"):
                self.state.readyz_status = 503
                proc = self._run_cli(launcher, ["doctor", "--json"])
                self.assertNotEqual(proc.returncode, 0, f"{launcher} doctor must exit non-zero on 503 readyz")
                report = json.loads(proc.stdout)
                self.assertEqual(report.get("overall_verdict"), "FAIL")


if __name__ == "__main__":
    unittest.main()
