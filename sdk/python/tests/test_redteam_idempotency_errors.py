"""Red-team, idempotency, and real loopback HTTP error-propagation tests for Python SDKs.

Covers both `thanaton.Client` and `nephis.NephisClient` using real loopback
`http.server.ThreadingHTTPServer` instances (zero mocks, zero fake 200 OK).
Compatible with both `python -m pytest` and `python3 -m unittest`.
"""

import http.server
import json
import os
import socket
import sys
import threading
import unittest
from pathlib import Path
from typing import Any, Dict, List, Tuple

SDK_ROOT = Path(__file__).resolve().parents[1]
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))

from thanaton.client import Client as ThanatonClient
from thanaton.exceptions import (
    APIError as ThanatonAPIError,
    AuthenticationError as ThanatonAuthError,
    ThanatonConnectionError,
    ThanatonError,
    ThanatonRateLimitError,
)
from nephis.client import Client as NephisClient
from nephis.exceptions import (
    APIError as NephisAPIError,
    AnankeConnectionError,
    AuthenticationError as NephisAuthError,
    NotImplementedAPIError as NephisNotImplementedError,
    RateLimitError as NephisRateLimitError,
)


class _LoopbackRecorderServer:
    """Real loopback HTTP server recording every request and returning configured responses."""

    def __init__(self) -> None:
        self.requests: List[Dict[str, Any]] = []
        self.next_response: Tuple[int, Dict[str, str], bytes] = (
            200,
            {"Content-Type": "application/json", "X-Request-ID": "req-loopback-ok"},
            b'{"ok": true}',
        )
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _handle(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                raw_body = self.rfile.read(length) if length > 0 else b""
                try:
                    parsed_body = json.loads(raw_body.decode("utf-8")) if raw_body else None
                except Exception:
                    parsed_body = raw_body.decode("utf-8", errors="replace")

                parent.requests.append(
                    {
                        "method": self.command,
                        "path": self.path,
                        "headers": {k.lower(): v for k, v in self.headers.items()},
                        "body": parsed_body,
                    }
                )
                status, resp_headers, payload = parent.next_response
                self.send_response(status)
                for hk, hv in resp_headers.items():
                    self.send_header(hk, hv)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def do_GET(self) -> None:
                self._handle()

            def do_POST(self) -> None:
                self._handle()

            def do_PUT(self) -> None:
                self._handle()

            def do_DELETE(self) -> None:
                self._handle()

        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()

    @property
    def request_count(self) -> int:
        return len(self.requests)

    def reset(self) -> None:
        self.requests.clear()
        self.next_response = (
            200,
            {"Content-Type": "application/json", "X-Request-ID": "req-loopback-ok"},
            b'{"ok": true}',
        )

    def close(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=2.0)


def _get_unused_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


BAD_TRAVERSAL_PATHS = [
    "../secret.py",
    "src/../../etc/passwd",
    "/etc/passwd",
    "app.py\x00.txt",
    "src\r\n/evil.py",
    "..\\windows\\win.ini",
    "%2e%2e/secret.py",
    "%2fetc%2fpasswd",
    "~/ssh/id_rsa",
    "C:\\Windows\\System32\\cmd.exe",
    "__proto__/pollute.js",
    "src/__proto__/x.js",
    "constructor/payload.js",
    "a/prototype/b.js",
    ".git/config",
    "node_modules/evil/index.js",
    ".grader/rubric.py",
    "grader/solution.py",
    " leading-space.py",
    "",
]


class TestPythonSDKRedTeamAndIdempotency(unittest.TestCase):
    server: _LoopbackRecorderServer

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = _LoopbackRecorderServer()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.close()

    def setUp(self) -> None:
        self.server.reset()
        self.thanaton = ThanatonClient(base_url=self.server.base_url, api_key="tk_test_redteam", timeout=5)
        self.nephis = NephisClient(base_url=self.server.base_url, api_key="nk_test_redteam", timeout=5)

    # ------------------------------------------------------------------
    # 1. Invalid mode rejection BEFORE network calls
    # ------------------------------------------------------------------
    def test_invalid_lab_profile_rejected_before_network_call(self) -> None:
        for bad in ("microvm", "firecracker", "shared", "../dedicated", "", 123, ["dedicated"]):
            with self.assertRaises(ValueError):
                self.thanaton.create_lab_branch("lab-1", name="b1", lab_profile=bad)  # type: ignore[arg-type]
            with self.assertRaises(ValueError):
                self.nephis.create_lab_branch("lab-1", name="b1", lab_profile=bad)  # type: ignore[arg-type]
        self.assertEqual(self.server.request_count, 0, "Invalid lab_profile must fail before any HTTP request")

    def test_invalid_grader_mode_rejected_before_network_call(self) -> None:
        for bad in ("shell", "eval", "docker", "arbitrary", "", 42):
            with self.assertRaises(ValueError):
                self.thanaton.grade_lab_branch("lab-1", "b1", grader_mode=bad)  # type: ignore[arg-type]
            with self.assertRaises(ValueError):
                self.nephis.grade_lab_branch("lab-1", "b1", grader_mode=bad)  # type: ignore[arg-type]
        self.assertEqual(self.server.request_count, 0, "Invalid grader_mode must fail before any HTTP request")

    def test_invalid_frontend_mode_rejected_before_network_call(self) -> None:
        for bad in ("iframe", "nextjs", "vm", "browser_zero", "", 99):
            with self.assertRaises(ValueError):
                self.thanaton.grade_lab_branch("lab-1", "b1", frontend_mode=bad)  # type: ignore[arg-type]
            with self.assertRaises(ValueError):
                self.nephis.grade_lab_branch("lab-1", "b1", frontend_mode=bad)  # type: ignore[arg-type]
        self.assertEqual(self.server.request_count, 0, "Invalid frontend_mode must fail before any HTTP request")

    def test_invalid_isolation_mode_rejected_before_network_call(self) -> None:
        for bad in ("vm", "microvm", "container", "shared", ""):
            with self.assertRaises(ValueError):
                self.thanaton.create_lab_branch("lab-1", name="b1", isolation_mode=bad)
            with self.assertRaises(ValueError):
                self.thanaton.create_project_branch("proj-1", name="b1", isolation_mode=bad)
            with self.assertRaises(ValueError):
                self.nephis.create_lab_branch("lab-1", name="b1", isolation_mode=bad)
        self.assertEqual(self.server.request_count, 0, "Invalid isolation_mode must fail before any HTTP request")

    def test_invalid_execution_mode_rejected_before_network_call(self) -> None:
        for bad in ("vm", "microvm", "firecracker", "host", ""):
            with self.assertRaises(ValueError):
                self.thanaton.create_lab_branch("lab-1", name="b1", execution_mode=bad)
            with self.assertRaises(ValueError):
                self.thanaton.create_project_branch("proj-1", name="b1", execution_mode=bad)
            with self.assertRaises(ValueError):
                self.nephis.create_lab_branch("lab-1", name="b1", execution_mode=bad)
        self.assertEqual(self.server.request_count, 0, "Invalid execution_mode must fail before any HTTP request")

    # ------------------------------------------------------------------
    # 2. Idempotency-Key header propagation on create_branch / reset_branch / grade
    # ------------------------------------------------------------------
    def test_idempotency_key_propagation_thanaton_and_nephis(self) -> None:
        # Thanaton explicit keys
        self.thanaton.create_project_branch("proj-1", name="feat-1", idempotency_key="idem-proj-cb-1")
        self.thanaton.create_lab_branch("lab-1", name="stu-1", idempotency_key="idem-lab-cb-1")
        self.thanaton.reset_lab_branch("lab-1", "stu-1", hard=True, idempotency_key="idem-lab-reset-1")
        self.thanaton.grade_lab_branch(
            "lab-1",
            "stu-1",
            grader_mode="external_diff",
            frontend_mode="browser_react",
            files_diff={"src/App.tsx": "export default () => <div/>;"},
            idempotency_key="idem-lab-grade-1",
        )
        # Nephis explicit keys
        self.nephis.create_lab_branch("lab-1", name="stu-2", idempotency_key="idem-nephis-cb-2")
        self.nephis.reset_lab_branch("lab-1", "stu-2", hard=True, idempotency_key="idem-nephis-reset-2")
        self.nephis.grade_lab_branch(
            "lab-1",
            "stu-2",
            grader_mode="pytest",
            idempotency_key="idem-nephis-grade-2",
        )

        expected_keys = [
            "idem-proj-cb-1",
            "idem-lab-cb-1",
            "idem-lab-reset-1",
            "idem-lab-grade-1",
            "idem-nephis-cb-2",
            "idem-nephis-reset-2",
            "idem-nephis-grade-2",
        ]
        self.assertEqual(len(self.server.requests), len(expected_keys))
        for req, expected_key in zip(self.server.requests, expected_keys):
            self.assertEqual(req["headers"].get("idempotency-key"), expected_key)
            if isinstance(req["body"], dict):
                self.assertNotIn("idempotency_key", req["body"])

    def test_idempotency_key_auto_generated_when_omitted(self) -> None:
        self.thanaton.create_lab_branch("lab-1", name="auto-1")
        self.nephis.reset_lab_branch("lab-1", "auto-1")
        self.assertEqual(len(self.server.requests), 2)
        for req in self.server.requests:
            key = req["headers"].get("idempotency-key", "")
            self.assertGreaterEqual(len(key), 16, "POST requests must auto-populate Idempotency-Key")

    # ------------------------------------------------------------------
    # 3. files_diff path-traversal & oversized payload rejection
    # ------------------------------------------------------------------
    def test_files_diff_traversal_and_prototype_pollution_rejected_before_network(self) -> None:
        for bad_path in BAD_TRAVERSAL_PATHS:
            with self.assertRaises(ValueError, msg=f"Thanaton grade should reject {bad_path!r}"):
                self.thanaton.grade_lab_branch("lab-1", "b1", files_diff={bad_path: "x"})
            with self.assertRaises(ValueError, msg=f"Nephis grade should reject {bad_path!r}"):
                self.nephis.grade_lab_branch("lab-1", "b1", files_diff={bad_path: "x"})
            with self.assertRaises(ValueError, msg=f"Thanaton create should reject {bad_path!r}"):
                self.thanaton.create_lab_branch("lab-1", name="b1", files_diff={bad_path: "x"})
            with self.assertRaises(ValueError, msg=f"Thanaton reset should reject {bad_path!r}"):
                self.thanaton.reset_lab_branch("lab-1", "b1", files_diff={bad_path: "x"})
        self.assertEqual(self.server.request_count, 0, "files_diff traversal must fail before network")

    def test_files_diff_oversized_and_malformed_payloads_rejected_before_network(self) -> None:
        # > 10 MiB total payload
        oversized = {"src/big.txt": "A" * (10 * 1024 * 1024 + 1)}
        with self.assertRaises(ValueError):
            self.thanaton.grade_lab_branch("lab-1", "b1", files_diff=oversized)
        with self.assertRaises(ValueError):
            self.nephis.grade_lab_branch("lab-1", "b1", files_diff=oversized)

        # > 500 entries
        too_many = {f"src/file_{i}.py": "pass" for i in range(501)}
        with self.assertRaises(ValueError):
            self.thanaton.grade_lab_branch("lab-1", "b1", files_diff=too_many)
        with self.assertRaises(ValueError):
            self.nephis.grade_lab_branch("lab-1", "b1", files_diff=too_many)

        # Non-string value & non-dict payload
        with self.assertRaises(ValueError):
            self.thanaton.grade_lab_branch("lab-1", "b1", files_diff={"src/a.py": 123})  # type: ignore[dict-item]
        with self.assertRaises(ValueError):
            self.nephis.grade_lab_branch("lab-1", "b1", files_diff=["src/a.py"])  # type: ignore[arg-type]

        self.assertEqual(self.server.request_count, 0)

    # ------------------------------------------------------------------
    # 4. Real loopback HTTP error propagation (ZERO synthetic success)
    # ------------------------------------------------------------------
    def test_http_401_raises_authentication_error(self) -> None:
        self.server.next_response = (
            401,
            {"Content-Type": "application/json", "X-Request-ID": "req-401"},
            b'{"error_code": "UNAUTHORIZED", "error": "Invalid API key"}',
        )
        with self.assertRaises(ThanatonAuthError) as t_ctx:
            self.thanaton.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(t_ctx.exception.status_code, 401)
        self.assertEqual(t_ctx.exception.request_id, "req-401")

        with self.assertRaises(NephisAuthError) as n_ctx:
            self.nephis.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(n_ctx.exception.status_code, 401)
        self.assertEqual(n_ctx.exception.request_id, "req-401")

    def test_http_403_raises_authentication_error(self) -> None:
        self.server.next_response = (
            403,
            {"Content-Type": "application/json", "X-Request-ID": "req-403"},
            b'{"error_code": "FORBIDDEN", "error": "fork_grade grant required"}',
        )
        with self.assertRaises(ThanatonAuthError) as t_ctx:
            self.thanaton.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(t_ctx.exception.status_code, 403)

        with self.assertRaises(NephisAuthError) as n_ctx:
            self.nephis.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(n_ctx.exception.status_code, 403)

    def test_http_429_propagates_retry_after(self) -> None:
        self.server.next_response = (
            429,
            {"Content-Type": "application/json", "Retry-After": "42", "X-Request-ID": "req-429"},
            b'{"error_code": "RATE_LIMITED", "error": "Too many grade requests"}',
        )
        with self.assertRaises(ThanatonRateLimitError) as t_ctx:
            self.thanaton.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(t_ctx.exception.status_code, 429)
        self.assertEqual(t_ctx.exception.retry_after, 42)

        with self.assertRaises(NephisRateLimitError) as n_ctx:
            self.nephis.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(n_ctx.exception.status_code, 429)
        self.assertEqual(n_ctx.exception.retry_after, 42)

    def test_http_500_raises_typed_api_error(self) -> None:
        self.server.next_response = (
            500,
            {"Content-Type": "application/json", "X-Request-ID": "req-500"},
            b'{"error_code": "INTERNAL_ERROR", "error": "grader worker crashed"}',
        )
        with self.assertRaises(ThanatonAPIError) as t_ctx:
            self.thanaton.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(t_ctx.exception.status_code, 500)

        with self.assertRaises(NephisAPIError) as n_ctx:
            self.nephis.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(n_ctx.exception.status_code, 500)

    def test_http_501_feature_disabled_raises_typed_error(self) -> None:
        self.server.next_response = (
            501,
            {"Content-Type": "application/json", "X-Request-ID": "req-501"},
            b'{"error_code": "FEATURE_DISABLED", "error": "MicroVM runtime disabled"}',
        )
        with self.assertRaises(ThanatonAPIError) as t_ctx:
            self.thanaton.create_lab_branch("lab-1", name="b1")
        self.assertEqual(t_ctx.exception.status_code, 501)
        self.assertEqual(t_ctx.exception.error_code, "FEATURE_DISABLED")

        with self.assertRaises(NephisNotImplementedError) as n_ctx:
            self.nephis.create_lab_branch("lab-1", name="b1")
        self.assertEqual(n_ctx.exception.status_code, 501)
        self.assertEqual(n_ctx.exception.error_code, "FEATURE_DISABLED")

    def test_malformed_json_raises_typed_api_error_never_synthetic_success(self) -> None:
        self.server.next_response = (
            200,
            {"Content-Type": "application/json", "X-Request-ID": "req-bad-json"},
            b"{broken-json-response",
        )
        with self.assertRaises(ThanatonAPIError) as t_ctx:
            self.thanaton.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(t_ctx.exception.error_code, "INVALID_JSON")

        with self.assertRaises(NephisAPIError) as n_ctx:
            self.nephis.grade_lab_branch("lab-1", "b1", command="pytest")
        self.assertEqual(n_ctx.exception.error_code, "INVALID_JSON")

    def test_connection_refused_raises_typed_connection_error(self) -> None:
        dead_port = _get_unused_loopback_port()
        dead_url = f"http://127.0.0.1:{dead_port}"
        t_client = ThanatonClient(base_url=dead_url, api_key="tk_test", timeout=5)
        n_client = NephisClient(base_url=dead_url, api_key="nk_test", timeout=5)

        with self.assertRaises(ThanatonConnectionError):
            t_client.create_lab_branch("lab-1", name="b1")

        with self.assertRaises(AnankeConnectionError):
            n_client.create_lab_branch("lab-1", name="b1")


if __name__ == "__main__":
    unittest.main()
