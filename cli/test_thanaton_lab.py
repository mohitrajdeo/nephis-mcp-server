"""Offline unit tests for cli/thanaton_lab.py."""

import os
import sys
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# Provide a minimal stub for _cli_util so offline unit tests can import thanaton_lab
# without requiring the rest of the CLI package.
if "_cli_util" not in sys.modules:
    stub = types.ModuleType("_cli_util")
    stub.RequestFailed = type("RequestFailed", (Exception,), {})
    stub.admin_base_url = lambda: "http://127.0.0.1:4000"
    stub.fail = lambda exc: (_ for _ in ()).throw(exc)
    stub.print_result = lambda data, as_json=False: None
    stub.request = lambda method, path, body=None, base=None: {}
    sys.modules["_cli_util"] = stub

import thanaton_lab  # noqa: E402


class TestThanatonLabCLI(unittest.TestCase):
    def test_build_lab_create_payload_forces_sandbox(self):
        svc = thanaton_lab.parse_service("backend:node:3000")
        payload = thanaton_lab.build_lab_create_payload(
            "Hiring Lab",
            slug="hiring-lab",
            databases=["postgres", "redis"],
            services=[svc],
            init_command="npm ci",
        )
        self.assertEqual(payload["execution_mode"], "sandbox")
        self.assertEqual(payload["databases"], ["postgres", "redis"])
        self.assertEqual(payload["services"][0]["init_command"], "npm ci")

    def test_build_lab_branch_payload_normalizes_modes(self):
        payload = thanaton_lab.build_lab_branch_payload(
            "stu-1",
            parent_branch_id="main",
            isolation_mode="database",
            ttl_seconds=600,
        )
        self.assertEqual(payload["execution_mode"], "sandbox")
        self.assertEqual(payload["isolation_mode"], "logical")
        self.assertEqual(payload["ttl_seconds"], 600)

        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_branch_payload("stu-1", execution_mode="microvm")

    def test_build_grant_payload_supports_isolation_mode_and_defaults(self):
        lab_grant = thanaton_lab.build_grant_payload(
            "lab_hiring_1",
            visibility="public",
            isolation_mode="process",
        )
        self.assertEqual(lab_grant["grantee_tenant_id"], "*")
        self.assertEqual(lab_grant["scope"], "fork_grade")
        self.assertEqual(lab_grant["isolation_mode"], "process")

        db_grant = thanaton_lab.build_grant_payload(
            "mn_prj_123",
            grantee_tenant_id="tenant_stu_1",
        )
        self.assertEqual(db_grant["scope"], "fork_read")
        self.assertNotIn("isolation_mode", db_grant)

    def test_build_grade_payload_requires_assertion(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_grade_payload()
        payload = thanaton_lab.build_grade_payload(
            service_role="backend",
            command="pytest -q",
            http_path="/health",
            expect_status=200,
        )
        self.assertEqual(payload["command"], "pytest -q")
        self.assertEqual(payload["expect_status"], 200)


if __name__ == "__main__":
    unittest.main()
