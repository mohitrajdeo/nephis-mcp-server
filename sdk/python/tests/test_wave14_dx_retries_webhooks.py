"""Offline unit tests for Wave 14-07 Python SDK DX:
- Exponential backoff + jitter + Retry-After honoring for 429/502/503/504
- Idempotency-safe POST/PATCH retry gating across NephisClient, ThanatonClient, MnemonClient, EschatonClient
- Pure-Python HMAC-SHA256 verify_webhook_signature (legacy sha256= & timestamped v1= / t=...,v1=, tampered, expired replay)
- Unified NephisClient facade (labs, db, grade, cohorts, webhooks.verify)
- Stale surface purge (HARDWARE_MICROVM -> SANDBOX, microvm_runner/PITR/webhook_secret removed)
- Offline SkipTest guard in live_config.get_live_api_key()
"""

import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

_TESTS_DIR = str(Path(__file__).resolve().parent)
if _TESTS_DIR not in sys.path:
    sys.path.insert(0, _TESTS_DIR)

import live_config
from eschaton.client import EschatonClient
from mnemon.client import MnemonClient
from nephis import (
    NephisClient,
    RetryConfig,
    WebhookManager,
    sign_webhook_payload,
    verify_webhook_signature,
)
from nephis.client import Client as LowLevelNephisClient
from nephis.context import SpeculationContext
from nephis import mcp as nephis_mcp
from thanaton.client import Client as ThanatonClient


class _ScriptedHandler(BaseHTTPRequestHandler):
    responses = []
    recorded = []

    def _handle(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8") if length else ""
        _ScriptedHandler.recorded.append(
            {
                "method": self.command,
                "path": self.path,
                "headers": {k.lower(): v for k, v in self.headers.items()},
                "body": body,
            }
        )
        if _ScriptedHandler.responses:
            status, extra_headers, payload = _ScriptedHandler.responses.pop(0)
        else:
            status, extra_headers, payload = 200, {}, {"ok": True}
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    do_GET = _handle
    do_POST = _handle
    do_PATCH = _handle
    do_DELETE = _handle

    def log_message(self, format, *args):
        return


class Wave14RetryAndIdempotencyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), _ScriptedHandler)
        cls.port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        _ScriptedHandler.responses.clear()
        _ScriptedHandler.recorded.clear()

    def test_nephis_client_retries_429_honoring_retry_after_and_503(self):
        sleeps = []
        cfg = RetryConfig(
            max_retries=3,
            base_delay=0.1,
            max_delay=5.0,
            max_retry_after=5.0,
            jitter=0.0,
            sleep_fn=sleeps.append,
        )
        _ScriptedHandler.responses.extend(
            [
                (429, {"Retry-After": "1.5"}, {"error": "rate limited"}),
                (503, {}, {"error": "upstream busy"}),
                (200, {}, {"status": "recovered"}),
            ]
        )
        client = LowLevelNephisClient(base_url=self.base_url, api_key="nep_test_key", retry_config=cfg)
        res = client._request("GET", "/v1/user/metrics")
        self.assertEqual(res["status"], "recovered")
        self.assertEqual(len(_ScriptedHandler.recorded), 3)
        self.assertEqual(sleeps[0], 1.5)
        self.assertAlmostEqual(sleeps[1], 0.2, places=4)

    def test_post_and_patch_only_retry_when_idempotency_key_present(self):
        sleeps = []
        cfg = RetryConfig(max_retries=2, base_delay=0.05, jitter=0.0, sleep_fn=sleeps.append)
        client = ThanatonClient(base_url=self.base_url, api_key="nep_test_key", retry_config=cfg)

        # 1. PATCH without Idempotency-Key must NOT retry on 503
        _ScriptedHandler.responses.extend([(503, {}, {"error": "busy"}), (200, {}, {"ok": True})])
        with self.assertRaises(Exception):
            client._request("PATCH", "/v1/projects/p1", body={"name": "x"})
        self.assertEqual(len(_ScriptedHandler.recorded), 1)
        self.assertEqual(sleeps, [])

        # 2. PATCH WITH Idempotency-Key MUST retry on 503 and succeed
        _ScriptedHandler.recorded.clear()
        _ScriptedHandler.responses.clear()
        _ScriptedHandler.responses.extend([(503, {}, {"error": "busy"}), (200, {}, {"patched": True})])
        res = client._request("PATCH", "/v1/projects/p1", body={"name": "x"}, headers={"Idempotency-Key": "idem-patch-1"})
        self.assertTrue(res["patched"])
        self.assertEqual(len(_ScriptedHandler.recorded), 2)
        self.assertEqual(_ScriptedHandler.recorded[0]["headers"]["idempotency-key"], "idem-patch-1")
        self.assertEqual(_ScriptedHandler.recorded[1]["headers"]["idempotency-key"], "idem-patch-1")

        # 3. POST with explicit empty Idempotency-Key must NOT retry on 503
        _ScriptedHandler.recorded.clear()
        _ScriptedHandler.responses.clear()
        sleeps.clear()
        _ScriptedHandler.responses.extend([(503, {}, {"error": "busy"}), (200, {}, {"ok": True})])
        with self.assertRaises(Exception):
            client._request("POST", "/v1/projects", body={"name": "x"}, headers={"Idempotency-Key": ""})
        self.assertEqual(len(_ScriptedHandler.recorded), 1)
        self.assertEqual(sleeps, [])

    def test_mnemon_and_eschaton_retry_429_and_502(self):
        sleeps = []
        cfg = RetryConfig(max_retries=2, base_delay=0.05, jitter=0.0, sleep_fn=sleeps.append)

        # MnemonClient GET 429 -> 200
        _ScriptedHandler.responses.extend(
            [(429, {"Retry-After": "0.75"}, {"error": "throttled"}), (200, {}, {"projects": []})]
        )
        mc = MnemonClient(api_url=self.base_url, api_key="nep_test_key", retry_config=cfg)
        resp = mc._send("GET", f"{self.base_url}/v1/projects")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(sleeps[-1], 0.75)

        # EschatonClient POST with Idempotency-Key 502 -> 200
        _ScriptedHandler.responses.clear()
        _ScriptedHandler.recorded.clear()
        _ScriptedHandler.responses.extend([(502, {}, {"error": "bad gateway"}), (200, {}, {"stdout": "ok"})])
        ec = EschatonClient(base_url=self.base_url, api_key="nep_test_key", retry_config=cfg)
        out = ec._request("POST", "/v1/execute", body={"source_code": "print(1)"}, idempotency_key="es-idem-1")
        self.assertEqual(out["stdout"], "ok")
        self.assertEqual(len(_ScriptedHandler.recorded), 2)


class Wave14WebhooksAndFacadeTests(unittest.TestCase):
    def test_verify_webhook_signature_legacy_v1_tampered_and_replay(self):
        secret = "whsec_live_123456"
        body = b'{"event":"lab.branch.graded","passed":true}'
        now = 1700001000.0

        # 1. Legacy sha256=<hex>
        legacy_sig = sign_webhook_payload(body, secret, version="sha256")
        self.assertTrue(legacy_sig.startswith("sha256="))
        self.assertTrue(verify_webhook_signature(body, legacy_sig, secret))
        self.assertFalse(verify_webhook_signature(body + b"x", legacy_sig, secret))
        self.assertFalse(verify_webhook_signature(body, legacy_sig, "wrong-secret"))

        # 2. Combined timestamped t=<ts>,v1=<hex>
        v1_combined = sign_webhook_payload(body, secret, timestamp=1700000950, version="v1")
        self.assertTrue(verify_webhook_signature(body, v1_combined, secret, tolerance_seconds=300, now=now))

        # 3. Separate v1=<hex> + timestamp_header
        v1_only = v1_combined.split(",", 1)[1]
        self.assertTrue(
            verify_webhook_signature(body, v1_only, secret, timestamp_header="1700000950", tolerance_seconds=300, now=now)
        )
        # Missing timestamp for v1 must fail
        self.assertFalse(verify_webhook_signature(body, v1_only, secret, tolerance_seconds=300, now=now))

        # 4. Expired replay beyond tolerance_seconds must fail
        expired_sig = sign_webhook_payload(body, secret, timestamp=1700000000, version="v1")
        self.assertFalse(verify_webhook_signature(body, expired_sig, secret, tolerance_seconds=300, now=now))

    def test_unified_nephis_client_facade_behind_one_key(self):
        client = NephisClient(base_url="http://127.0.0.1:9", api_key="nep_unified_key")
        self.assertIsNotNone(client.labs)
        self.assertIsNotNone(client.db)
        self.assertIsNotNone(client.grade)
        self.assertIsNotNone(client.cohorts)
        self.assertIsInstance(client.webhooks, WebhookManager)

        body = '{"event":"lab.branch.ready"}'
        sig = client.webhooks.sign(body, secret="sec-1", timestamp=1700000000)
        self.assertTrue(client.webhooks.verify(body, sig, secret="sec-1", now=1700000005))

    def test_stale_surfaces_purged(self):
        ctx = SpeculationContext(tenant_id="t1")
        self.assertEqual(ctx.isolation_level, "SANDBOX")
        self.assertFalse(hasattr(LowLevelNephisClient, "microvm_runner"))
        self.assertFalse(hasattr(ThanatonClient, "microvm_runner"))
        self.assertFalse(hasattr(MnemonClient, "get_pitr_timelines"))
        self.assertFalse(hasattr(MnemonClient, "restore_pitr"))

        tool_names = {t["name"] for t in nephis_mcp.TOOLS}
        self.assertNotIn("nephis_microvm_runner", tool_names)
        self.assertNotIn("nephis_db_pitr_rewind", tool_names)

    def test_live_config_skips_cleanly_offline_when_key_unset(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("NEPHIS_API_KEY", None)
            os.environ.pop("THANATON_API_KEY", None)
            live_config._cached_key = None
            with self.assertRaises(unittest.SkipTest):
                live_config.get_live_api_key()


if __name__ == "__main__":
    unittest.main()
