"""Offline unit tests for the sdk/cli launchers, lab commands, error contracts, and man pages.

These tests run completely offline without requiring sdk/python or any live
network calls. Every HTTP error test verifies that raw backend status codes
and response bodies propagate verbatim (never masked or turned into fake success).
"""

import contextlib
import importlib.machinery
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

CLI_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(CLI_DIR)
MAN1_DIR = os.path.join(REPO_ROOT, "man", "man1")
if CLI_DIR not in sys.path:
    sys.path.insert(0, CLI_DIR)

import _cli_util
import eschatonctl_man
import mnemon_man
import thanaton_lab
import thanaton_man


def _load_launcher(name, filename):
    loader = importlib.machinery.SourceFileLoader(name, os.path.join(CLI_DIR, filename))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


mnemon_launcher = _load_launcher("sdk_cli_mnemon", "mnemon")
thanaton_launcher = _load_launcher("sdk_cli_thanaton", "thanaton")
eschaton_launcher = _load_launcher("sdk_cli_eschatonctl", "eschatonctl")


class IsolationModeExtractionTest(unittest.TestCase):
    def test_space_form(self):
        argv, mode = mnemon_launcher.extract_isolation_mode(
            ["branch", "db", "br", "--isolation-mode", "process"]
        )
        self.assertEqual(argv, ["branch", "db", "br"])
        self.assertEqual(mode, "process")

    def test_equals_form_and_case(self):
        argv, mode = mnemon_launcher.extract_isolation_mode(
            ["branch", "db", "br", "--isolation-mode=LOGICAL"]
        )
        self.assertEqual(argv, ["branch", "db", "br"])
        self.assertEqual(mode, "logical")

    def test_database_alias_normalizes_to_logical(self):
        argv, mode = mnemon_launcher.extract_isolation_mode(
            ["branch", "db", "br", "--isolation-mode", "database"]
        )
        self.assertEqual(argv, ["branch", "db", "br"])
        self.assertEqual(mode, "logical")

    def test_absent(self):
        argv, mode = mnemon_launcher.extract_isolation_mode(["branches"])
        self.assertEqual(argv, ["branches"])
        self.assertIsNone(mode)

    def test_invalid_value(self):
        for bad in ("vm", "microvm", "shared"):
            with self.assertRaises(ValueError):
                mnemon_launcher.extract_isolation_mode(
                    ["branch", "db", "br", "--isolation-mode", bad]
                )

    def test_missing_value(self):
        with self.assertRaises(ValueError):
            mnemon_launcher.extract_isolation_mode(
                ["branch", "db", "br", "--isolation-mode"]
            )


class IsolationRequestInjectionTest(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.original_request = mnemon_launcher._original_request
        mnemon_launcher._original_request = self._recorder
        mnemon_launcher._pending_isolation["mode"] = None

    def tearDown(self):
        mnemon_launcher._original_request = self.original_request
        mnemon_launcher._pending_isolation["mode"] = None

    def _recorder(self, method, path, body=None, *args, **kwargs):
        self.sent.append((method, path, body))
        return {"ok": True}

    def test_tenants_branch_post_gets_isolation_mode(self):
        mnemon_launcher._pending_isolation["mode"] = "process"
        body = {"tenant_id": "db", "parent_branch": "main", "new_branch": "br"}
        mnemon_launcher._request_with_isolation("POST", "/v1/tenants/branch", body=body)
        self.assertEqual(self.sent[0][2]["isolation_mode"], "process")
        self.assertNotIn("isolation_mode", body)

    def test_projects_branches_post_gets_isolation_mode(self):
        mnemon_launcher._pending_isolation["mode"] = "logical"
        body = {"name": "br", "parent_branch": "main"}
        mnemon_launcher._request_with_isolation("POST", "/v1/projects/prj_1/branches", body=body)
        self.assertEqual(self.sent[0][2]["isolation_mode"], "logical")

    def test_other_path_untouched(self):
        mnemon_launcher._pending_isolation["mode"] = "process"
        mnemon_launcher._request_with_isolation("POST", "/v1/tenants/sql", body={"query": "SELECT 1"})
        self.assertNotIn("isolation_mode", self.sent[0][2])

    def test_no_mode_untouched(self):
        mnemon_launcher._request_with_isolation("POST", "/v1/tenants/branch", body={"a": 1})
        self.assertEqual(self.sent[0][2], {"a": 1})


class ExecutionModeExtractionTest(unittest.TestCase):
    def test_up_sandbox_space_form(self):
        argv, mode = thanaton_launcher.extract_execution_mode(
            ["up", "--execution-mode", "sandbox", "--memory-mb", "512"]
        )
        self.assertEqual(argv, ["up", "--memory-mb", "512"])
        self.assertEqual(mode, "sandbox")

    def test_up_equals_form(self):
        argv, mode = thanaton_launcher.extract_execution_mode(
            ["up", "--execution-mode=SANDBOX"]
        )
        self.assertEqual(argv, ["up"])
        self.assertEqual(mode, "sandbox")

    def test_non_up_untouched(self):
        argv, mode = thanaton_launcher.extract_execution_mode(
            ["ps", "--execution-mode", "sandbox"]
        )
        self.assertEqual(argv, ["ps", "--execution-mode", "sandbox"])
        self.assertIsNone(mode)

    def test_dropped_modes_rejected(self):
        for dropped in ("vm", "microvm", "firecracker"):
            with self.assertRaises(ValueError) as ctx:
                thanaton_launcher.extract_execution_mode(
                    ["up", "--execution-mode", dropped]
                )
            self.assertIn("dropped", str(ctx.exception))

    def test_unknown_mode_rejected(self):
        with self.assertRaises(ValueError):
            thanaton_launcher.extract_execution_mode(
                ["up", "--execution-mode", "container"]
            )


class ExecutionModeClientTest(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.original_get_client = thanaton_launcher._original_get_client
        sent = self.sent

        class FakeClient:
            def _request(self, method, path, body=None, **kwargs):
                sent.append((method, path, body))
                return {"ok": True}

        self.fake_client = FakeClient()
        thanaton_launcher._original_get_client = lambda *a, **k: self.fake_client
        thanaton_launcher._pending_execution_mode["mode"] = None

    def tearDown(self):
        thanaton_launcher._original_get_client = self.original_get_client
        thanaton_launcher._pending_execution_mode["mode"] = None

    def test_default_execution_mode_is_sandbox(self):
        client = thanaton_launcher._get_client_with_execution_mode()
        client._request("POST", "/v1/sandboxes", body={"runtime": "silicon"})
        self.assertEqual(self.sent[0][2]["execution_mode"], "sandbox")

    def test_projects_path_gets_sandbox(self):
        client = thanaton_launcher._get_client_with_execution_mode()
        client._request("POST", "/api/v1/projects", body={"name": "demo"})
        self.assertEqual(self.sent[0][2]["execution_mode"], "sandbox")

    def test_non_sandbox_path_untouched(self):
        client = thanaton_launcher._get_client_with_execution_mode()
        client._request("GET", "/v1/sandboxes", body=None)
        self.assertIsNone(self.sent[0][2])


class LabPayloadTest(unittest.TestCase):
    def test_lab_create_always_sandbox(self):
        payload = thanaton_lab.build_lab_create_payload(
            "my-lab",
            slug="my-lab",
            databases=["postgres", "redis"],
            services=[{"role": "backend", "runtime": "nodejs", "port": 3000}],
        )
        self.assertEqual(payload["execution_mode"], "sandbox")
        self.assertEqual(payload["databases"], ["postgres", "redis"])
        self.assertEqual(payload["services"][0]["role"], "backend")

    def test_lab_create_rejects_invalid_or_duplicate_database(self):
        svc = [{"role": "backend", "runtime": "nodejs", "port": 3000}]
        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_create_payload("my-lab", databases=["oracle"], services=svc)
        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_create_payload("my-lab", databases=["postgres", "POSTGRES"], services=svc)

    def test_lab_create_requires_service(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_create_payload("my-lab", databases=["postgres"], services=[])

    def test_lab_branch_defaults(self):
        payload = thanaton_lab.build_lab_branch_payload("student-1")
        self.assertEqual(payload["execution_mode"], "sandbox")
        self.assertEqual(payload["isolation_mode"], "logical")
        self.assertEqual(payload["parent_branch_id"], "main")
        self.assertNotIn("ttl_seconds", payload)

    def test_lab_branch_process_and_ttl(self):
        payload = thanaton_lab.build_lab_branch_payload(
            "student-1", parent_branch_id="team-a", isolation_mode="process", ttl_seconds=3600
        )
        self.assertEqual(payload["isolation_mode"], "process")
        self.assertEqual(payload["parent_branch_id"], "team-a")
        self.assertEqual(payload["ttl_seconds"], 3600)

    def test_lab_branch_rejects_negative_ttl_and_main(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_branch_payload("student-1", ttl_seconds=-10)
        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_branch_payload("main")

    def test_lab_branch_database_alias(self):
        payload = thanaton_lab.build_lab_branch_payload(
            "student-1", isolation_mode="database"
        )
        self.assertEqual(payload["isolation_mode"], "logical")

    def test_lab_branch_invalid_isolation(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_branch_payload("student-1", isolation_mode="vm")

    def test_lab_branch_rejects_vm_execution(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_lab_branch_payload("student-1", execution_mode="vm")

    def test_parse_service(self):
        self.assertEqual(
            thanaton_lab.parse_service("backend:nodejs:3000"),
            {"role": "backend", "runtime": "nodejs", "auto_start": True, "port": 3000},
        )
        with self.assertRaises(ValueError):
            thanaton_lab.parse_service("owner:nodejs")
        with self.assertRaises(ValueError):
            thanaton_lab.parse_service("backend:nodejs:not-a-port")


class GradePayloadTest(unittest.TestCase):
    def test_requires_a_check(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_grade_payload()

    def test_http_path(self):
        payload = thanaton_lab.build_grade_payload(http_path="/health", expect_status=204)
        self.assertEqual(payload["http_path"], "/health")
        self.assertEqual(payload["expect_status"], 204)

    def test_assertions(self):
        payload = thanaton_lab.build_grade_payload(
            service_role="backend",
            http_assertions=[{"path": "/", "expect_status": 200}],
            sql_assertions=[{"engine": "postgres", "query": "SELECT 1", "contains": "1"}],
        )
        self.assertEqual(payload["service_role"], "backend")
        self.assertEqual(len(payload["http_assertions"]), 1)
        self.assertEqual(len(payload["sql_assertions"]), 1)


class GrantPayloadTest(unittest.TestCase):
    def test_default_scope_for_lab_is_fork_grade(self):
        self.assertEqual(thanaton_lab.default_grant_scope("lab_diag-q5_14835"), "fork_grade")

    def test_default_scope_for_plain_database_is_fork_read(self):
        self.assertEqual(thanaton_lab.default_grant_scope("prod-db"), "fork_read")

    def test_payload_defaults(self):
        payload = thanaton_lab.build_grant_payload("lab_x_1", "tenant-1")
        self.assertEqual(payload["scope"], "fork_grade")
        self.assertEqual(payload["visibility"], "granted")

    def test_public_visibility_defaults_grantee_to_wildcard(self):
        payload = thanaton_lab.build_grant_payload("lab_x_1", None, visibility="public")
        self.assertEqual(payload["grantee_tenant_id"], "*")
        self.assertEqual(payload["scope"], "fork_grade")

    def test_payload_explicit_scope(self):
        payload = thanaton_lab.build_grant_payload(
            "prod-db", "tenant-1", owner_tenant_id="owner-1", scope="fork_read",
            visibility="public", expires_at="2027-01-01T00:00:00Z",
        )
        self.assertEqual(payload["scope"], "fork_read")
        self.assertEqual(payload["owner_tenant_id"], "owner-1")
        self.assertEqual(payload["expires_at"], "2027-01-01T00:00:00Z")

    def test_invalid_scope(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_grant_payload("lab_x_1", "tenant-1", scope="admin")

    def test_invalid_visibility(self):
        with self.assertRaises(ValueError):
            thanaton_lab.build_grant_payload("lab_x_1", "tenant-1", visibility="world")

    def test_load_json_file(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump([{"path": "/"}], handle)
            path = handle.name
        try:
            self.assertEqual(thanaton_lab.load_json_file(path, "http_assertions"), [{"path": "/"}])
        finally:
            os.unlink(path)

    def test_load_json_file_rejects_object(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump({"path": "/"}, handle)
            path = handle.name
        try:
            with self.assertRaises(ValueError):
                thanaton_lab.load_json_file(path, "http_assertions")
        finally:
            os.unlink(path)


class CliUtilAndErrorPropagationTest(unittest.TestCase):
    def test_build_headers_includes_auth_and_admin_secret(self):
        headers = _cli_util.build_headers(key="nk_test_123", secret="adm_sec_456")
        self.assertEqual(headers["Authorization"], "Bearer nk_test_123")
        self.assertEqual(headers["X-API-Key"], "nk_test_123")
        self.assertEqual(headers["X-Admin-Secret"], "adm_sec_456")

    def test_error_formatting_preserves_raw_body_and_adds_hints(self):
        cases = [
            (400, '{"error":"execution_mode vm is dropped"}', "sandbox"),
            (401, '{"error":"unauthorized"}', "NEPHIS_API_KEY"),
            (402, '{"error":"UPGRADE_REQUIRED: isolation_mode process"}', "logical"),
            (403, '{"error":"grant scope fork_read does not permit grading"}', "fork_grade"),
            (404, '{"error":"lab not found"}', "not found"),
            (409, '{"error":"branch already exists"}', "exists"),
            (429, '{"error":"rate limit exceeded"}', "Rate limit"),
            (502, '{"error":"bad gateway"}', "Backend"),
            (0, "transport error: connection refused", "NEPHIS_BASE_URL"),
        ]
        for status, raw_body, expected_hint in cases:
            exc = _cli_util.RequestFailed("POST", "https://nephis.theeducode.com/api/v1/labs", status, raw_body)
            formatted = _cli_util.format_http_error(exc)
            self.assertIn(f"HTTP {status}", formatted)
            self.assertIn(raw_body, formatted)
            self.assertIn(expected_hint, formatted)

    def test_request_propagates_http_error_verbatim(self):
        err_body = b'{"error":"UPGRADE_REQUIRED: process isolation requires paid tier"}'
        http_err = urllib.error.HTTPError(
            url="https://nephis.theeducode.com/api/v1/labs/lab_1/branches",
            code=402,
            msg="Payment Required",
            hdrs={},
            fp=io.BytesIO(err_body),
        )
        with mock.patch("urllib.request.urlopen", side_effect=http_err):
            with self.assertRaises(_cli_util.RequestFailed) as ctx:
                _cli_util.request("POST", "/api/v1/labs/lab_1/branches", body={"name": "s1", "isolation_mode": "process"})
        self.assertEqual(ctx.exception.status, 402)
        self.assertIn("UPGRADE_REQUIRED", ctx.exception.body)

    def test_delete_requires_yes_flag(self):
        err_buf = io.StringIO()
        with contextlib.redirect_stderr(err_buf):
            with self.assertRaises(SystemExit) as ctx:
                thanaton_lab.main(["delete", "lab_123"])
        self.assertEqual(ctx.exception.code, 2)
        self.assertIn("--yes", err_buf.getvalue())

        err_buf = io.StringIO()
        with contextlib.redirect_stderr(err_buf):
            with self.assertRaises(SystemExit) as ctx:
                thanaton_lab.main(["branch", "delete", "lab_123", "student-1"])
        self.assertEqual(ctx.exception.code, 2)
        self.assertIn("--yes", err_buf.getvalue())


class ManPageAndLauncherDispatchTest(unittest.TestCase):
    def _render(self, module, command=None):
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            module.print_man_page(command)
        return buffer.getvalue()

    def test_mnemon_man_pages_aligned(self):
        general = self._render(mnemon_man, None)
        branch = self._render(mnemon_man, "branch")
        self.assertIn("--isolation-mode", branch)
        self.assertIn("logical", branch)
        self.assertIn("process", branch)
        self.assertIn("X-User-Tier", branch)
        self.assertNotIn("--mask-pii", branch)
        for code in ("400", "401", "402", "403", "404", "409", "429"):
            self.assertIn(code, general)

    def test_thanaton_man_pages_aligned_and_no_mojibake(self):
        general = self._render(thanaton_man, None)
        lab = self._render(thanaton_man, "lab")
        up = self._render(thanaton_man, "up")
        for text in (general, lab, up):
            self.assertNotIn("â€¢", text)
        self.assertIn("/api/v1/labs", lab)
        self.assertIn("fork_grade", lab)
        self.assertIn("fork_read", lab)
        self.assertIn("--ttl-seconds", lab)
        self.assertIn("--execution-mode", up)
        self.assertIn("sandbox", up)
        self.assertNotIn("thanaton up --execution-mode vm", up)
        self.assertNotIn("--json", up)
        for code in ("400", "401", "402", "403", "404", "409", "429"):
            self.assertIn(code, general)

    def test_eschatonctl_man_page_aligned(self):
        general = self._render(eschatonctl_man, None)
        self.assertIn("fork_read", general)
        self.assertIn("fork_grade", general)
        for code in ("400", "401", "402", "403", "404", "429"):
            self.assertIn(code, general)

    def test_launchers_dispatch_man_offline(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            mnemon_launcher.main_with_isolation(["man", "branch"])
        self.assertIn("--isolation-mode", buf.getvalue())

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            thanaton_launcher.dispatch(["man", "lab"])
        self.assertIn("THANATON-LAB(1)", buf.getvalue())

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            eschaton_launcher.dispatch(["man"])
        self.assertIn("ESCHATONCTL(1)", buf.getvalue())

    def test_roff_man1_pages_aligned(self):
        with open(os.path.join(MAN1_DIR, "thanaton.1"), encoding="utf-8") as f:
            t1 = f.read()
        self.assertIn("execution_mode", t1)
        self.assertIn("sandbox", t1)
        self.assertIn("fork_grade", t1)
        self.assertIn("fork_read", t1)
        self.assertIn("lab branch create", t1)
        self.assertNotIn("--runtime microvm", t1)

        with open(os.path.join(MAN1_DIR, "mnemon.1"), encoding="utf-8") as f:
            m1 = f.read()
        self.assertIn("isolation-mode", m1)
        self.assertIn("logical", m1)
        self.assertIn("process", m1)
        self.assertNotIn("mask-pii", m1)

        with open(os.path.join(MAN1_DIR, "eschatonctl.1"), encoding="utf-8") as f:
            e1 = f.read()
        self.assertIn("fork_read", e1)
        self.assertIn("fork_grade", e1)
        self.assertIn("EXIT STATUS", e1)


if __name__ == "__main__":
    unittest.main()
