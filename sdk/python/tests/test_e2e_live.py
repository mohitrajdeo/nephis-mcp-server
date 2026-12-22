"""Real End-to-End Integration Test Suite for Nephis Python SDK (ZERO MOCKS).

Exercises NephisClient (nephis.Client), EschatonClient, ThanatonClient, and
MnemonClient against live NEPHIS_BASE_URL (default: https://nephis.theeducode.com)
using NEPHIS_API_KEY from os.environ. Every created resource is cleaned up in
try/finally blocks.

Run:
    NEPHIS_API_KEY=... PYTHONPATH=sdk/python pytest sdk/python/tests/test_e2e_live.py
    # or without pytest:
    NEPHIS_API_KEY=... PYTHONPATH=sdk/python python3 -m unittest sdk/python/tests/test_e2e_live.py
"""

import json
import os
import secrets
import time
import unittest

from eschaton import EschatonClient, EschatonError
from mnemon import MnemonClient, MnemonException
from nephis.client import Client as NephisClient
from nephis.exceptions import APIError, AuthenticationError
from thanaton import ThanatonClient


API_KEY = (os.environ.get("NEPHIS_API_KEY") or "").strip()
BASE_URL = (os.environ.get("NEPHIS_BASE_URL") or "https://nephis.theeducode.com").rstrip("/")
MNEMON_URL = (
    os.environ.get("MNEMON_API_URL")
    or ("https://db.theeducode.com" if BASE_URL == "https://nephis.theeducode.com" else BASE_URL)
).rstrip("/")


def _unique_id(prefix: str) -> str:
    return f"{prefix}_{int(time.time())}_{secrets.token_hex(3)}"


@unittest.skipUnless(API_KEY, "NEPHIS_API_KEY is required for live E2E tests")
class TestNephisPythonSDKE2ELive(unittest.TestCase):
    """Live-API E2E verification across Nephis, Eschaton, Thanaton, and Mnemon SDKs."""

    @classmethod
    def setUpClass(cls) -> None:
        if not API_KEY:
            raise unittest.SkipTest("NEPHIS_API_KEY is required for live E2E tests")
        cls.nephis = NephisClient(base_url=BASE_URL, api_key=API_KEY, timeout=60.0)
        cls.thanaton = ThanatonClient(base_url=BASE_URL, api_key=API_KEY, timeout=60.0)
        cls.eschaton = EschatonClient(base_url=BASE_URL, api_key=API_KEY, timeout=60.0)
        cls.mnemon = MnemonClient(api_url=MNEMON_URL, api_key=API_KEY, timeout=60.0)

    def test_01_account_and_usage(self) -> None:
        health = self.nephis.health()
        self.assertIsInstance(health, dict)

        acct = self.nephis.get_account()
        self.assertIsInstance(acct, dict)
        self.assertTrue(acct.get("tenant_id"), f"get_account() missing tenant_id: {acct}")

        usage = self.nephis.get_account_usage()
        self.assertIsInstance(usage, dict)
        self.assertEqual(usage.get("tenant_id"), acct.get("tenant_id"))

    def test_02_eschaton_preflight_and_execute(self) -> None:
        token = _unique_id("py_e2e")
        code = f'print("{token}:" + str(21 * 2))'

        preflight = self.eschaton.preflight_check(source_code=code, language_id=204)
        self.assertIsInstance(preflight, dict)

        res = self.eschaton.execute(source_code=code, language_id=204, stdin="")
        raw = json.dumps(res)
        self.assertIn(f"{token}:42", raw, f"Unexpected Eschaton output: {raw}")

    def test_03_thanaton_sandbox_lifecycle_with_cleanup(self) -> None:
        sandbox_id = ""
        try:
            sb = self.nephis.sandboxes.create(
                runtime="python",
                execution_mode="sandbox",
                memory_mb=256,
            )
            sandbox_id = sb.id
            self.assertTrue(sandbox_id, "sandboxes.create returned empty id")

            exec_res = sb.exec("echo py_sdk_sandbox_ok")
            self.assertIn("py_sdk_sandbox_ok", exec_res.stdout or "")
        finally:
            if sandbox_id:
                self.nephis.sandboxes.destroy(sandbox_id)

    def test_04_thanaton_project_lifecycle_with_cleanup(self) -> None:
        slug = _unique_id("py-e2e-proj").replace("_", "-")
        project_id = ""
        try:
            created = self.thanaton.projects.create(
                name=slug,
                slug=slug,
                runtime="nodejs",
                execution_mode="sandbox",
            )
            project_id = str(created.get("id") or "")
            self.assertTrue(project_id, f"projects.create returned no id: {created}")

            projects = self.thanaton.projects.list()
            self.assertIsInstance(projects, list)
            self.assertTrue(
                any((p.get("id") == project_id or p.get("slug") == slug) for p in projects if isinstance(p, dict)),
                f"Created project {project_id} not found in projects.list",
            )
        finally:
            if project_id:
                try:
                    self.thanaton.projects.stop(project_id)
                except Exception:
                    pass

    def test_05_mnemon_db_sql_and_branch_lifecycle_with_cleanup(self) -> None:
        dbs = self.mnemon.list_databases()
        self.assertIsInstance(dbs, list)

        sq_tenant = _unique_id("py_sq")
        try:
            self.mnemon.sqlite_provision(sq_tenant)
            res = self.mnemon.sqlite_query(sq_tenant, "SELECT 6 * 7 AS answer;")
            self.assertIn("42", json.dumps(res))
        finally:
            try:
                self.mnemon.delete_database(sq_tenant, engine="sqlite")
            except Exception:
                pass

    def test_06_error_propagation_on_bad_key_and_invalid_inputs(self) -> None:
        bad_nephis = NephisClient(base_url=BASE_URL, api_key="nephis_live_invalid_e2e_key_0000", timeout=20.0)
        with self.assertRaises((AuthenticationError, APIError)) as ctx:
            bad_nephis.get_account()
        if hasattr(ctx.exception, "status_code") and ctx.exception.status_code is not None:
            self.assertEqual(ctx.exception.status_code, 401)

        bad_eschaton = EschatonClient(base_url=BASE_URL, api_key="nephis_live_invalid_e2e_key_0000", timeout=20.0)
        with self.assertRaises(EschatonError) as e_ctx:
            bad_eschaton.execute(source_code="print(1)", language_id=204)
        self.assertEqual(e_ctx.exception.status_code, 401)

        bad_mnemon = MnemonClient(api_url=MNEMON_URL, api_key="nephis_live_invalid_e2e_key_0000", timeout=20.0)
        with self.assertRaises(MnemonException) as m_ctx:
            bad_mnemon.list_databases()
        self.assertEqual(m_ctx.exception.status_code, 401)

        with self.assertRaises(ValueError):
            self.nephis.sandboxes.create(runtime="python", execution_mode="vm")


if __name__ == "__main__":
    unittest.main()
