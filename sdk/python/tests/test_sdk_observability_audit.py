"""Offline Python SDK observability, X-Request-ID, debug_hook, warnings & error parity tests."""
from __future__ import annotations

import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

PY_SDK_DIR = Path(__file__).resolve().parent.parent
if str(PY_SDK_DIR) not in sys.path:
    sys.path.insert(0, str(PY_SDK_DIR))

import nephis
import thanaton
from eschaton import EschatonClient, EschatonError
from mnemon import MnemonClient, MnemonException
from nephis.exceptions import APIError as NephisAPIError
from thanaton.exceptions import APIError as ThanatonAPIError, AuthenticationError as ThanatonAuthError, ThanatonRateLimitError


class _MockSdkState:
    def __init__(self):
        self.requests: list[dict] = []


def _make_handler(state: _MockSdkState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def _record(self):
            req_id = self.headers.get("X-Request-ID") or self.headers.get("x-request-id") or ""
            state.requests.append({
                "method": self.command,
                "path": self.path,
                "request_id": req_id,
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
            path = urlparse(self.path).path

            if path in ("/v1/account", "/v1/auth/whoami"):
                self._send_json(
                    200,
                    {"tenant_id": "ten_1", "warnings": ["body warning"]},
                    req_id,
                    extra_headers={"X-Nephis-Warnings": "header warning"},
                )
                return
            if path in ("/api/v1/projects", "/v1/projects", "/v1/tenants"):
                self._send_json(
                    200,
                    {"projects": [], "tenants": []},
                    req_id,
                    extra_headers={"X-Journal-Pending": "1"},
                )
                return
            if path == "/v1/auth-fail":
                self._send_json(
                    401,
                    {
                        "error": "invalid api key",
                        "error_code": "AUTH_INVALID_KEY",
                        "remediation": "Check NEPHIS_API_KEY and retry.",
                    },
                    req_id,
                )
                return
            if path == "/v1/rate-limit":
                self._send_json(
                    429,
                    {"error": "rate limited", "error_code": "RATE_LIMITED"},
                    req_id,
                    extra_headers={"Retry-After": "9"},
                )
                return
            self._send_json(
                404,
                {"error": "not found", "error_code": "RESOURCE_NOT_FOUND"},
                req_id,
            )

        def do_POST(self):
            req_id = self._record()
            length = int(self.headers.get("Content-Length") or "0")
            if length > 0:
                self.rfile.read(length)
            path = urlparse(self.path).path
            if path == "/v1/execute":
                self._send_json(
                    200,
                    {"verdict": "Accepted", "stdout": "ok\n"},
                    req_id,
                    extra_headers={"X-Nephis-Warnings": "eschaton warm pool miss"},
                )
                return
            self._send_json(
                401,
                {
                    "error": "bad token",
                    "error_code": "AUTH_FAILED",
                    "remediation": "Verify API key.",
                },
                req_id,
            )

        def do_DELETE(self):
            req_id = self._record()
            self._send_json(
                404,
                {
                    "error": "tenant not found",
                    "error_code": "TENANT_NOT_FOUND",
                    "remediation": "List existing tenants before deleting.",
                },
                req_id,
            )

    return Handler


class TestPythonSdkObservabilityAudit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.state = _MockSdkState()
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

    def test_nephis_client_request_id_debug_hook_warnings_and_errors(self):
        events = []
        client = nephis.Client(
            api_key="nep_secret_abc123456",
            base_url=self.base_url,
            request_id="py-nephis-req-1",
            debug_hook=events.append,
        )
        res = client._request("GET", "/v1/account")
        self.assertEqual(res["tenant_id"], "ten_1")
        self.assertEqual(client.last_request_id, "py-nephis-req-1")
        self.assertIn("header warning", client.last_warnings)
        self.assertIn("body warning", client.last_warnings)
        self.assertTrue(any(e.get("phase") == "request" for e in events))
        self.assertTrue(any(e.get("phase") == "response" for e in events))
        self.assertNotIn("nep_secret_abc123456", json.dumps(events))

        with self.assertRaises(ThanatonAuthError) as ctx:
            client._request("GET", "/v1/auth-fail")
        err = ctx.exception
        self.assertEqual(err.status_code, 401)
        self.assertEqual(err.error_code, "AUTH_INVALID_KEY")
        self.assertEqual(err.request_id, "py-nephis-req-1")
        self.assertIn(err.service, ("nephis", "thanaton"))
        self.assertEqual(err.remediation, "Check NEPHIS_API_KEY and retry.")

        with self.assertRaises(ThanatonRateLimitError) as rl_ctx:
            client._request("GET", "/v1/rate-limit")
        rl_err = rl_ctx.exception
        self.assertEqual(rl_err.status_code, 429)
        self.assertEqual(rl_err.error_code, "RATE_LIMITED")
        self.assertEqual(rl_err.request_id, "py-nephis-req-1")
        self.assertIn(rl_err.service, ("nephis", "thanaton"))
        self.assertTrue(rl_err.remediation)

    def test_thanaton_client_request_id_debug_hook_warnings_and_errors(self):
        events = []
        client = thanaton.Client(
            api_key="nep_secret_thanaton",
            base_url=self.base_url,
            request_id="py-thanaton-req-1",
            debug_hook=events.append,
        )
        client._request("GET", "/api/v1/projects")
        self.assertEqual(client.last_request_id, "py-thanaton-req-1")
        self.assertTrue(any("journal" in w.lower() for w in client.last_warnings))
        self.assertTrue(any(e.get("service") == "thanaton" for e in events))

        with self.assertRaises(ThanatonAuthError) as ctx:
            client._request("GET", "/v1/auth-fail")
        err = ctx.exception
        self.assertEqual(err.status_code, 401)
        self.assertEqual(err.error_code, "AUTH_INVALID_KEY")
        self.assertEqual(err.request_id, "py-thanaton-req-1")
        self.assertEqual(err.service, "thanaton")
        self.assertTrue(err.remediation)

    def test_eschaton_client_request_id_debug_hook_warnings_and_errors(self):
        events = []
        client = EschatonClient(
            api_key="nep_secret_eschaton",
            base_url=self.base_url,
            request_id="py-eschaton-req-1",
            debug_hook=events.append,
        )
        res = client._request("POST", "/v1/execute", body={"language_id": 204, "source_code": "print(1)"})
        self.assertEqual(res["verdict"], "Accepted")
        self.assertEqual(client.last_request_id, "py-eschaton-req-1")
        self.assertIn("eschaton warm pool miss", client.last_warnings)
        self.assertTrue(any(e.get("service") == "eschaton" for e in events))

        with self.assertRaises(EschatonError) as ctx:
            client._request("GET", "/v1/auth-fail")
        err = ctx.exception
        self.assertEqual(err.status_code, 401)
        self.assertEqual(err.error_code, "AUTH_INVALID_KEY")
        self.assertEqual(err.request_id, "py-eschaton-req-1")
        self.assertEqual(err.service, "eschaton")
        self.assertTrue(err.remediation)

    def test_mnemon_client_request_id_debug_hook_warnings_and_errors(self):
        events = []
        client = MnemonClient(
            api_key="nep_secret_mnemon",
            api_url=self.base_url,
            request_id="py-mnemon-req-1",
            debug_hook=events.append,
        )
        client.list_databases()
        self.assertEqual(client.last_request_id, "py-mnemon-req-1")
        self.assertTrue(any("journal" in w.lower() for w in client.last_warnings))
        self.assertTrue(any(e.get("service") == "mnemon" for e in events))

        with self.assertRaises(MnemonException) as ctx:
            client.delete_database("missing-tenant")
        err = ctx.exception
        self.assertEqual(err.status_code, 404)
        self.assertEqual(err.error_code, "TENANT_NOT_FOUND")
        self.assertEqual(err.request_id, "py-mnemon-req-1")
        self.assertEqual(err.service, "mnemon")
        self.assertEqual(err.remediation, "List existing tenants before deleting.")


if __name__ == "__main__":
    unittest.main()
