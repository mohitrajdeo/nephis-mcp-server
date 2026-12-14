"""Offline unit tests for Python SDK security, URL-encoding, and reliability fixes."""

import json
import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace
from unittest import mock

from mnemon import cli as mnemon_cli
from mnemon.client import MnemonClient
from nephis.finops import FinOpsManager
from nephis.license import LicenseAuthority
from nephis.webhooks import WebhookManager


class _PathCaptureHandler(BaseHTTPRequestHandler):
    paths = []

    def _handle(self):
        _PathCaptureHandler.paths.append((self.command, self.path))
        length = int(self.headers.get("Content-Length", "0"))
        if length:
            self.rfile.read(length)
        body = json.dumps({"ok": True}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = _handle
    do_POST = _handle
    do_DELETE = _handle

    def log_message(self, format, *args):
        return


class MnemonClientEncodingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), _PathCaptureHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        _PathCaptureHandler.paths.clear()

    def test_path_params_are_percent_encoded(self):
        client = MnemonClient(
            api_url=f"http://127.0.0.1:{self.port}",
            api_key="test_key_123456",
            admin_secret="test_admin_secret",
        )
        tricky_tenant = "t1/../admin"
        tricky_branch = "b1/../../x"
        client.reconcile_schema(tricky_tenant, tricky_branch)
        client.get_query_advisor(tricky_tenant)
        client.get_vector_quantization_stats(tricky_tenant)
        client.quarantine_tenant(tricky_tenant)
        client.unquarantine_tenant(tricky_tenant)
        client.get_ip_allowlist(tricky_tenant)

        self.assertEqual(len(_PathCaptureHandler.paths), 6)
        for _method, path in _PathCaptureHandler.paths:
            self.assertNotIn("/../", path, f"Unencoded traversal in path: {path}")
            self.assertIn("t1%2F..%2Fadmin", path)
        self.assertIn("b1%2F..%2F..%2Fx", _PathCaptureHandler.paths[0][1])


class MnemonCliPsqlExitPropagationTests(unittest.TestCase):
    def test_psql_missing_exits_nonzero(self):
        args = SimpleNamespace(user="postgres", tenant_id="t1")
        with mock.patch("subprocess.run", side_effect=FileNotFoundError("psql")):
            with self.assertRaises(SystemExit) as ctx:
                mnemon_cli.cmd_psql(args)
        self.assertEqual(ctx.exception.code, 1)

    def test_psql_nonzero_returncode_propagates(self):
        args = SimpleNamespace(user="postgres", tenant_id="t1")
        fake_proc = subprocess.CompletedProcess(args=["psql"], returncode=2)
        with mock.patch("subprocess.run", return_value=fake_proc):
            with self.assertRaises(SystemExit) as ctx:
                mnemon_cli.cmd_psql(args)
        self.assertEqual(ctx.exception.code, 2)


class WebhooksAndFinOpsHardeningTests(unittest.TestCase):
    def _permissive_authority(self):
        auth = LicenseAuthority()
        auth.assert_feature = lambda _feat: None
        return auth

    def test_webhook_send_rejects_missing_secret(self):
        mgr = WebhookManager(client=None, authority=self._permissive_authority())
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("NEPHIS_WEBHOOK_SECRET", None)
            with self.assertRaises(ValueError):
                mgr.send("https://example.com/hook", '{"ok":true}')

    def test_webhook_send_passes_timeout(self):
        mgr = WebhookManager(client=None, authority=self._permissive_authority())
        proc = subprocess.CompletedProcess(args=["hookq"], returncode=0, stdout="sent", stderr="")
        with mock.patch("subprocess.run", return_value=proc) as run_mock:
            res = mgr.send("https://example.com/hook", '{"ok":true}', secret="s3cr3t", timeout=12.5)
        self.assertTrue(res["success"])
        self.assertEqual(run_mock.call_args.kwargs["timeout"], 12.5)

    def test_finops_prune_passes_timeout(self):
        mgr = FinOpsManager(client=None, authority=self._permissive_authority())
        proc = subprocess.CompletedProcess(args=["zombieprune"], returncode=0, stdout="ok", stderr="")
        with mock.patch("subprocess.run", return_value=proc) as run_mock:
            res = mgr.prune(regions="us-east-1", confirm=False, timeout=45.0)
        self.assertEqual(res["exit_code"], 0)
        self.assertEqual(run_mock.call_args.kwargs["timeout"], 45.0)


if __name__ == "__main__":
    unittest.main()
