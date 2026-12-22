"""Offline contract regression tests for Wave 18-02 SDK/MCP/Gateway alignment."""

from __future__ import annotations

import http.server
import json
import socketserver
import threading
import unittest
from unittest import mock

from nephis.client import Client as NephisCoreClient
from nephis import mcp as nephis_mcp
from thanaton._retry import has_idempotency_key, is_method_retryable
from thanaton.client import ThanatonClient


class _RecordingServer:
    def __init__(self) -> None:
        self.requests = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def _handle(self):
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length).decode("utf-8") if length > 0 else ""
                body = json.loads(raw) if raw else None
                outer.requests.append({
                    "method": self.command,
                    "path": self.path,
                    "headers": {k.lower(): v for k, v in self.headers.items()},
                    "body": body,
                })
                payload = json.dumps({"ok": True, "path": self.path, "method": self.command}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            do_GET = _handle
            do_POST = _handle
            do_PUT = _handle
            do_DELETE = _handle

            def log_message(self, format, *args):
                pass

        self._httpd = socketserver.TCPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self._httpd.server_address[1]}"
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()


class TestWave1802Contracts(unittest.TestCase):
    def setUp(self) -> None:
        self.srv = _RecordingServer()

    def tearDown(self) -> None:
        self.srv.close()

    def test_nephis_client_admin_levers_and_webhooks(self) -> None:
        c = NephisCoreClient(base_url=self.srv.base_url, api_key="nephis_live_test")
        c.get_admin_waf_pow(admin_secret="adm_sec")
        c.set_admin_waf_pow(difficulty=5, admin_secret="adm_sec")
        c.get_admin_rate_card(admin_secret="adm_sec")
        c.set_admin_rate_card({"compiled_cost_cr": 12, "reason": "wave18"}, admin_secret="adm_sec")
        c.get_maintenance_shield(admin_secret="adm_sec")
        c.set_maintenance_shield(True, message="upgrade window", admin_secret="adm_sec")
        c.get_webhook_deliveries(status="failed", limit=10, admin_secret="adm_sec")

        reqs = self.srv.requests
        self.assertEqual([(r["method"], r["path"]) for r in reqs], [
            ("GET", "/v1/internal/admin/waf/pow-difficulty"),
            ("POST", "/v1/internal/admin/waf/pow-difficulty"),
            ("GET", "/v1/internal/admin/finops/rate-card"),
            ("POST", "/v1/internal/admin/finops/rate-card"),
            ("GET", "/v1/internal/admin/maintenance/shield"),
            ("POST", "/v1/internal/admin/maintenance/shield"),
            ("GET", "/v1/webhooks/deliveries?status=failed&limit=10"),
        ])
        self.assertEqual(reqs[1]["body"]["difficulty"], 5)
        self.assertEqual(reqs[1]["body"]["pow_difficulty"], 5)
        self.assertEqual(reqs[3]["body"]["compiled_cost_cr"], 12)
        self.assertEqual(reqs[3]["body"]["reason"], "wave18")
        self.assertTrue(reqs[5]["body"]["active"])
        self.assertTrue(reqs[5]["body"]["read_only_shield_active"])
        self.assertEqual(reqs[5]["body"]["reason"], "upgrade window")

    def test_thanaton_client_admin_levers_and_webhooks(self) -> None:
        c = ThanatonClient(base_url=self.srv.base_url, api_key="nephis_live_test")
        c.get_admin_waf_pow(admin_secret="adm_sec")
        c.set_admin_waf_pow(difficulty=4, admin_secret="adm_sec")
        c.get_admin_rate_card(admin_secret="adm_sec")
        c.set_admin_rate_card({"interpreted_cost_cr": 3}, admin_secret="adm_sec")
        c.get_maintenance_shield(admin_secret="adm_sec")
        c.set_maintenance_shield(False, message="all clear", admin_secret="adm_sec")
        c.get_webhook_deliveries(status="delivered", limit=5, admin_secret="adm_sec")

        reqs = self.srv.requests
        self.assertEqual([(r["method"], r["path"]) for r in reqs], [
            ("GET", "/v1/internal/admin/waf/pow-difficulty"),
            ("POST", "/v1/internal/admin/waf/pow-difficulty"),
            ("GET", "/v1/internal/admin/finops/rate-card"),
            ("POST", "/v1/internal/admin/finops/rate-card"),
            ("GET", "/v1/internal/admin/maintenance/shield"),
            ("POST", "/v1/internal/admin/maintenance/shield"),
            ("GET", "/v1/webhooks/deliveries?status=delivered&limit=5"),
        ])
        self.assertEqual(reqs[1]["body"]["pow_difficulty"], 4)
        self.assertEqual(reqs[3]["body"]["interpreted_cost_cr"], 3)
        self.assertFalse(reqs[5]["body"]["active"])
        self.assertFalse(reqs[5]["body"]["read_only_shield_active"])
        self.assertEqual(reqs[5]["body"]["reason"], "all clear")

    def test_retry_accepts_x_idempotency_key(self) -> None:
        self.assertTrue(has_idempotency_key({"Idempotency-Key": "k1"}))
        self.assertTrue(has_idempotency_key({"X-Idempotency-Key": "k2"}))
        self.assertTrue(is_method_retryable("POST", {"X-Idempotency-Key": "k2"}))
        self.assertFalse(is_method_retryable("POST", {}))

    def test_nephis_mcp_headers_and_health_error_propagation(self) -> None:
        with mock.patch.object(nephis_mcp, "NEPHIS_URL", self.srv.base_url), \
             mock.patch.object(nephis_mcp, "API_KEY", "nephis_live_test"):
            nephis_mcp.api_call("POST", "/v1/test", {"hello": "world"}, extra_headers={"Idempotency-Key": "custom-idem"})
        req = self.srv.requests[-1]
        self.assertEqual(req["headers"].get("idempotency-key"), "custom-idem")
        self.assertTrue(req["headers"].get("x-request-id"))

        # Probe failure must set isError=True (GEMINI.md zero-fake mandate)
        with mock.patch("nephis.diagnostics._probe_gateway_raw", return_value={
            "data": None, "raw_body": "service unavailable", "network_error": None,
            "http_status": 503, "request_id": "req-503",
        }):
            resp = nephis_mcp.handle_request({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "ananke_readyz", "arguments": {}},
            })
        self.assertTrue(resp["result"]["isError"])


if __name__ == "__main__":
    unittest.main()
