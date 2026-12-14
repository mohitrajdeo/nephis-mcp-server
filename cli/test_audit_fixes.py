"""Offline unit tests for CLI launcher, HTTP utility, and lab validation fixes."""

import io
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

CLI_DIR = Path(__file__).resolve().parent
REPO_ROOT = CLI_DIR.parent
if str(CLI_DIR) not in sys.path:
    sys.path.insert(0, str(CLI_DIR))

import _cli_util  # noqa: E402
import thanaton_lab  # noqa: E402


class CliLauncherAndLineEndingTests(unittest.TestCase):
    def test_launchers_have_lf_and_resolve_sdk_python(self):
        for name in ("thanaton", "mnemon", "eschatonctl", "nephisctl"):
            p = CLI_DIR / name
            raw = p.read_bytes()
            self.assertNotIn(b"\r\n", raw, f"{name} must use LF line endings")
            text = raw.decode("utf-8")
            self.assertIn('current_dir.parent / "sdk" / "python"', text)


class CliUtilTimeoutAndErrorTests(unittest.TestCase):
    def test_invalid_nephis_timeout_raises_request_failed(self):
        with mock.patch.dict(os.environ, {"NEPHIS_TIMEOUT": "not-a-number"}):
            with self.assertRaises(_cli_util.RequestFailed) as ctx:
                _cli_util.request("GET", "/health", base="http://127.0.0.1:1")
        self.assertEqual(ctx.exception.status, 0)
        self.assertIn("invalid NEPHIS_TIMEOUT", ctx.exception.body)

    def test_non_positive_timeout_raises_request_failed(self):
        with self.assertRaises(_cli_util.RequestFailed) as ctx:
            _cli_util.request("GET", "/health", base="http://127.0.0.1:1", timeout=0)
        self.assertEqual(ctx.exception.status, 0)
        self.assertIn("positive finite number", ctx.exception.body)

    def test_socket_timeout_wrapped_as_request_failed(self):
        with mock.patch("urllib.request.urlopen", side_effect=TimeoutError("timed out")):
            with self.assertRaises(_cli_util.RequestFailed) as ctx:
                _cli_util.request("GET", "/health", base="http://127.0.0.1:1", timeout=1.0)
        self.assertEqual(ctx.exception.status, 0)
        self.assertIn("timed out", ctx.exception.body)


class ThanatonLabValidationTests(unittest.TestCase):
    def test_parse_service_rejects_out_of_range_ports(self):
        for bad_port in (0, -1, 65536, 99999):
            with self.assertRaises(ValueError):
                thanaton_lab.parse_service(f"backend:python:{bad_port}")

    def test_parse_service_accepts_valid_ports(self):
        svc = thanaton_lab.parse_service("backend:python:8080")
        self.assertEqual(svc["port"], 8080)

    def test_quote_encodes_slash_for_grant_ids(self):
        self.assertEqual(thanaton_lab._quote("a/b?c"), "a%2Fb%3Fc")


if __name__ == "__main__":
    unittest.main()
