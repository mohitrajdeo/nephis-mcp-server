"""Offline unit & contract tests for the 2026-12-14 Deep Control-Plane + Tools Audit fixes.

Verifies:
  1. URL-encoding of path/query parameters in nephis, thanaton, and mnemon Python SDKs & CLIs.
  2. SQL identifier and action allowlist validation in nephis.cli.cmd_rls_policy.
  3. Zero fabricated fallback URL and ttl_seconds contract in nephis.cli.cmd_preview.
  4. MnemonClient.list_databases does NOT mask HTTP 401/403 by falling back to /v1/status.
  5. Live E2E test suites skip/fail explicitly when NEPHIS_API_KEY is unset (no fake pass).
  6. Control-plane fixes in nephis-gateway/account_handlers.go and thanaton-control-plane/pkg/api/logs_analytics_fleet.go.
"""

import argparse
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[3]


class TestAuditE2EContracts(unittest.TestCase):
    def test_nephis_sandbox_manager_url_encodes_sandbox_id(self) -> None:
        from nephis.client import Client

        client = Client(base_url="https://nephis.theeducode.com", api_key="test_key")
        captured = []

        def fake_req(method, path, body=None, **kwargs):
            captured.append((method, path))
            return {"id": "sb_1", "state": "running"}

        client._request = fake_req  # type: ignore[assignment]
        client.sandboxes.get("../admin/secret?x=1")
        client.sandboxes.destroy("sb/../../escape")

        self.assertEqual(captured[0], ("GET", "/v1/sandboxes/..%2Fadmin%2Fsecret%3Fx%3D1"))
        self.assertEqual(captured[1], ("DELETE", "/v1/sandboxes/sb%2F..%2F..%2Fescape"))

    def test_nephis_and_thanaton_sandbox_url_encodes_self_id(self) -> None:
        from nephis.sandbox import Sandbox as NephisSandbox
        from thanaton.sandbox import Sandbox as ThanatonSandbox

        class _StubClient:
            def __init__(self):
                self.calls = []

            def _request(self, method, path, body=None, **kwargs):
                self.calls.append((method, path))
                return {"id": "sb", "stdout": "", "stderr": "", "exit_code": 0}

        c1 = _StubClient()
        sb1 = NephisSandbox(c1, {"id": "sb/../../x"})
        sb1.freeze()
        sb1.unfreeze()
        self.assertEqual(c1.calls[0], ("POST", "/v1/sandboxes/sb%2F..%2F..%2Fx/freeze"))
        self.assertEqual(c1.calls[1], ("POST", "/v1/sandboxes/sb%2F..%2F..%2Fx/wake"))

        c2 = _StubClient()
        sb2 = ThanatonSandbox(c2, {"id": "sb?a=1#frag"})
        sb2.freeze()
        self.assertEqual(c2.calls[0], ("POST", "/v1/sandboxes/sb%3Fa%3D1%23frag/freeze"))

    def test_thanaton_client_url_encodes_project_and_deployment_params(self) -> None:
        from thanaton.client import ThanatonClient

        client = ThanatonClient(base_url="https://nephis.theeducode.com", api_key="test_key")
        captured = []

        def fake_req(method, path, body=None, **kwargs):
            captured.append((method, path))
            return {}

        client._request = fake_req  # type: ignore[assignment]
        client.projects.stop("proj/../evil")
        client.projects.list_deployments("proj&admin=1")
        client.projects.deployment_status("dep#frag")

        self.assertEqual(captured[0], ("POST", "/api/v1/projects/proj%2F..%2Fevil/stop"))
        self.assertEqual(captured[1], ("GET", "/api/v1/projects/deployments?project_id=proj%26admin%3D1"))
        self.assertEqual(captured[2], ("GET", "/api/v1/deployments/status?id=dep%23frag"))

    def test_nephis_cli_rls_policy_rejects_sql_injection(self) -> None:
        from nephis import cli as nephis_cli

        bad_table = argparse.Namespace(
            tenant_id="tn_1",
            table='users"; DROP TABLE users; --',
            policy_name=None,
            expression=None,
            action="ALL",
        )
        with self.assertRaises(SystemExit) as ctx1:
            nephis_cli.cmd_rls_policy(bad_table)
        self.assertEqual(ctx1.exception.code, 1)

        bad_action = argparse.Namespace(
            tenant_id="tn_1",
            table="users",
            policy_name="p1",
            expression=None,
            action="ALL; DROP TABLE users",
        )
        with self.assertRaises(SystemExit) as ctx2:
            nephis_cli.cmd_rls_policy(bad_action)
        self.assertEqual(ctx2.exception.code, 1)

    def test_nephis_cli_preview_uses_ttl_seconds_and_no_fake_preview_url(self) -> None:
        src = (REPO_ROOT / "sdk" / "python" / "nephis" / "cli.py").read_text(encoding="utf-8")
        self.assertIn('"ttl_seconds": int(ttl_minutes) * 60', src)
        self.assertNotIn('-staging-thanaton.theeducode.com', src)

    def test_mnemon_list_databases_does_not_mask_401(self) -> None:
        from mnemon.client import MnemonClient, MnemonException

        client = MnemonClient(api_url="https://db.theeducode.com", api_key="bad_key")
        fake_resp = mock.Mock(ok=False, status_code=401, text='{"error":"invalid api key"}')
        with mock.patch("mnemon.client._session.get", return_value=fake_resp) as mock_get:
            with self.assertRaises(MnemonException) as ctx:
                client.list_databases()
            self.assertEqual(ctx.exception.status_code, 401)
            # Must NOT fall back to /api/v1/projects or /v1/status on 401!
            self.assertEqual(mock_get.call_count, 1)

    def test_control_plane_fixes_present(self) -> None:
        acct_go = (REPO_ROOT / "nephis-gateway" / "account_handlers.go").read_text(encoding="utf-8")
        self.assertRegex(
            acct_go,
            r"func \(s \*GatewayServer\) handleAccountUsage[\s\S]{0,400}r\.Method != http\.MethodGet",
        )

        logs_go = (REPO_ROOT / "thanaton-control-plane" / "pkg" / "api" / "logs_analytics_fleet.go").read_text(encoding="utf-8")
        self.assertRegex(
            logs_go,
            r"handleThanatonMetricsStream[\s\S]{0,2000}X-Accel-Buffering\", \"no\"",
        )

    def test_live_e2e_python_suites_skip_cleanly_without_api_key(self) -> None:
        env = os.environ.copy()
        env.pop("NEPHIS_API_KEY", None)
        env["PYTHONPATH"] = str(REPO_ROOT / "sdk" / "python")
        for test_file in (
            REPO_ROOT / "sdk" / "python" / "tests" / "test_e2e_live.py",
            REPO_ROOT / "cli" / "test_cli_e2e_live.py",
        ):
            res = subprocess.run(
                [sys.executable, "-m", "unittest", str(test_file)],
                cwd=str(REPO_ROOT),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=30,
            )
            self.assertEqual(res.returncode, 0, f"Expected clean skip when NEPHIS_API_KEY unset: {res.stderr}")
            self.assertIn("skipped=", res.stderr)


if __name__ == "__main__":
    unittest.main()
