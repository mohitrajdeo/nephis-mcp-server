"""Offline loopback HTTP, error propagation, secret hygiene, and contract parity tests for Wave 9 SDK methods."""

from __future__ import annotations

import json
import os
import re
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Tuple

from mnemon.client import MnemonClient, MnemonException
from nephis.client import Client as NephisClient
from nephis.exceptions import APIError, RateLimitError, ServiceUnavailableError
from thanaton.client import Client as ThanatonClient
from thanaton.exceptions import (
    SandboxNotFoundError as ThanatonSandboxNotFoundError,
    ThanatonCapacityError,
    ThanatonRateLimitError,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
OPENAPI_PATH = REPO_ROOT / "nephis-gateway" / "static" / "openapi.json"
THANATON_XRAY_GO = REPO_ROOT / "thanaton-control-plane" / "pkg" / "api" / "lab_xray_and_compare.go"
THANATON_ISOLATION_GO = REPO_ROOT / "thanaton-control-plane" / "pkg" / "api" / "sandbox_isolation.go"
MNEMON_WARM_POOL_GO = REPO_ROOT / "mnemon-control-plane" / "pkg" / "api" / "warm_pool_handlers.go"
MNEMON_ROW_DIFF_GO = REPO_ROOT / "mnemon-control-plane" / "pkg" / "api" / "branch_row_diff_handlers.go"

TEST_API_KEY = "mrd_live_secret_do_not_log_999"
TEST_ADMIN_SECRET = "adm_secret_do_not_log_999"


class _LoopbackHandler(BaseHTTPRequestHandler):
    recorded: List[Dict[str, Any]] = []
    next_error: Dict[str, Any] = {}

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _handle(self, method: str) -> None:
        length = int(self.headers.get("Content-Length") or "0")
        raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else ""
        parsed_body = None
        if raw_body:
            try:
                parsed_body = json.loads(raw_body)
            except Exception:
                parsed_body = raw_body

        req_id = self.headers.get("X-Request-ID") or "srv-generated-req-id"
        self.__class__.recorded.append(
            {
                "method": method,
                "path": self.path,
                "headers": {k.lower(): v for k, v in self.headers.items()},
                "body": parsed_body,
            }
        )

        err_cfg = self.__class__.next_error.get("config")
        if err_cfg is not None:
            status = int(err_cfg["status"])
            payload = json.dumps(err_cfg["body"]).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("X-Request-ID", err_cfg.get("request_id", req_id))
            if err_cfg.get("retry_after") is not None:
                self.send_header("Retry-After", str(err_cfg["retry_after"]))
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        path_only = self.path.split("?")[0]
        response_payload: Dict[str, Any]
        if path_only.endswith("/xray"):
            response_payload = {
                "lab_id": "lab-1",
                "lab_name": "Auth Lab",
                "lab_slug": "auth-lab",
                "service_role": "api",
                "project_id": "prj-1",
                "branch": "student-a",
                "branch_id": "br-1",
                "status": "running",
                "autofreeze_state": "awake",
                "idle_ram_bytes": None,
                "files_diff": {"app.py": "print('ok')"},
                "file_count": 1,
                "files_diff_bytes": 11,
                "db_binding": None,
                "isolation_mode": "logical",
                "execution_mode": "sandbox",
                "lab_profile": "checkpoint_lean",
                "last_reset_ms": None,
                "parent_lineage": [],
                "checkpoints_count": 2,
                "observed_at": "2026-12-16T10:00:00Z",
            }
        elif path_only.endswith("/compare-probe"):
            response_payload = {
                "lab_id": "lab-1",
                "branch": "student-a",
                "mode": (parsed_body or {}).get("mode", "http"),
                "main": {"branch": "main", "branch_id": "br-main", "reachable": True, "status_code": 200, "duration_ms": 4},
                "target": {"branch": "student-a", "branch_id": "br-1", "reachable": True, "status_code": 200, "duration_ms": 5},
                "diff": {"identical": True, "status_delta": False, "latency_delta_ms": 1, "format": "json"},
                "observed_at": "2026-12-16T10:00:00Z",
            }
        elif path_only.endswith("/isolation"):
            response_payload = {
                "sandbox_id": "sbx-1",
                "available": True,
                "execution_mode": "sandbox",
                "autofreeze_state": "awake",
                "idle_ram_bytes": None,
                "files_diff_bytes": 0,
                "files_diff_count": 0,
                "overlayfs": "enforced",
                "pivot_root": "enforced",
                "landlock_abi": "v3",
                "seccomp_bpf": "enforced",
                "netns": "enforced",
                "cgroup_v2": {"available": True, "memory_current_bytes": 1024, "memory_high_bytes": None, "memory_max_bytes": 65536, "pids_current": 2, "pids_max": 64},
                "egress_blocked_count": 0,
                "rings": [{"key": "cgroup_v2", "ring_index": 1, "label": "Cgroup v2", "status": "enforced", "value": "ok"}],
                "observed_at": "2026-12-16T10:00:00Z",
            }
        elif path_only.endswith("/checkpoints"):
            response_payload = {
                "lab_id": "lab-1",
                "branch": "student-a",
                "checkpoints": [{"id": "cp-1-branch_created", "sequence": 1, "kind": "branch_created", "timestamp": "2026-12-16T10:00:00Z", "summary": "Created", "file_count": 0}],
                "count": 1,
                "observed_at": "2026-12-16T10:00:00Z",
            }
        elif path_only.endswith("/warm-pool"):
            response_payload = {
                "project_id": "mn_prj_1",
                "parent_branch": "main",
                "engine": "postgres",
                "isolation_mode": "logical",
                "ready": 3,
                "leased": 1,
                "warming": 0,
                "total_capacity": 4,
                "avg_acquire_ms": None,
                "last_acquire_ms": None,
                "slot_pressure": 0.25,
                "pool_hits": 10,
                "pool_misses": 1,
                "drops_pending": 0,
                "drops_done": 4,
                "slots": [],
                "engines": {},
                "circuit_tripped": False,
            }
        elif path_only.endswith("/row-diff"):
            response_payload = {
                "project_id": "mn_prj_1",
                "engine": "postgres",
                "parent_branch": "main",
                "branch": "student-a",
                "target": "users",
                "limit": 50,
                "truncated": False,
                "key_column": "id",
                "columns": ["id", "name"],
                "summary": {"inserted": 1, "modified": 0, "deleted": 0, "unchanged": 2, "total_compared": 3},
                "parent_duration_ms": 1.2,
                "branch_duration_ms": 1.4,
                "entries": [{"key": "3", "status": "inserted", "left_row": None, "right_row": {"id": 3, "name": "Ada"}, "changed_columns": ["id", "name"]}],
                "sqlgate": {"allowed": True, "circuit_tripped": False, "mode": "read_only_bounded"},
            }
        elif path_only.startswith("/v1/admin/traces/"):
            response_payload = {
                "request_id": path_only.rsplit("/", 1)[-1],
                "status": "found",
                "spans": [{"service": "nephis-gateway", "status_code": 200, "duration_ms": 4}],
            }
        elif path_only == "/v1/admin/quotas/leases":
            response_payload = {
                "leases": [{"lease_id": "lease-1", "tenant_id": "ten-1", "resource": "sandboxes", "active": 2, "limit": 5}],
                "count": 1,
            }
        elif path_only == "/v1/webhooks/deliveries":
            response_payload = {
                "deliveries": [{"id": "del-1", "lab_id": "lab-1", "status_code": 200, "attempts": 1}],
                "count": 1,
            }
        else:
            response_payload = {"ok": True}

        encoded = json.dumps(response_payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("X-Request-ID", req_id)
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")


class TestWave9PythonSDKParity(unittest.TestCase):
    server: ThreadingHTTPServer
    thread: threading.Thread
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _LoopbackHandler)
        port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self) -> None:
        _LoopbackHandler.recorded.clear()
        _LoopbackHandler.next_error.clear()
        self.debug_events: List[Dict[str, Any]] = []

    def _assert_no_secrets_logged(self, text: str) -> None:
        self.assertNotIn(TEST_API_KEY, text)
        self.assertNotIn(TEST_ADMIN_SECRET, text)

    def test_nephis_client_all_nine_wave9_methods_and_request_id(self) -> None:
        c = NephisClient(
            base_url=self.base_url,
            api_key=TEST_API_KEY,
            request_id="req-wave9-py-001",
            debug_hook=self.debug_events.append,
        )

        xray = c.get_lab_branch_xray("lab-1", "student-a", service_role="api")
        self.assertEqual(xray["lab_id"], "lab-1")
        self.assertEqual(c.last_request_id, "req-wave9-py-001")

        probe = c.compare_lab_probe("lab-1", {"branch": "student-a", "mode": "http", "method": "GET", "path": "/health"})
        self.assertEqual(probe["diff"]["identical"], True)

        iso = c.get_sandbox_isolation("sbx-1")
        self.assertEqual(iso["sandbox_id"], "sbx-1")
        self.assertTrue(iso["available"])

        cps = c.get_lab_branch_checkpoints("lab-1", "student-a", service_role="api")
        self.assertEqual(cps["count"], 1)

        pool = c.get_warm_pool("mn_prj_1", parent_branch="main")
        self.assertEqual(pool["project_id"], "mn_prj_1")
        self.assertIsNone(pool["avg_acquire_ms"])

        diff = c.get_branch_row_diff("mn_prj_1", "student-a", {"table": "users", "limit": 50})
        self.assertEqual(diff["summary"]["inserted"], 1)

        trace = c.get_admin_trace("req-trace-42", admin_secret=TEST_ADMIN_SECRET)
        self.assertEqual(trace["request_id"], "req-trace-42")

        leases = c.get_quota_leases(tenant_id="ten-1", admin_secret=TEST_ADMIN_SECRET)
        self.assertEqual(leases["count"], 1)

        deliveries = c.get_webhook_deliveries(lab_id="lab-1", status="delivered", limit=25, admin_secret=TEST_ADMIN_SECRET)
        self.assertEqual(deliveries["count"], 1)

        got_routes: List[Tuple[str, str]] = [(r["method"], r["path"]) for r in _LoopbackHandler.recorded]
        self.assertEqual(
            got_routes,
            [
                ("GET", "/api/v1/labs/lab-1/branches/student-a/xray?service_role=api"),
                ("POST", "/api/v1/labs/lab-1/compare-probe"),
                ("GET", "/api/v1/sandboxes/sbx-1/isolation"),
                ("GET", "/api/v1/labs/lab-1/branches/student-a/checkpoints?service_role=api"),
                ("GET", "/v1/projects/mn_prj_1/warm-pool?parent_branch=main"),
                ("POST", "/v1/projects/mn_prj_1/branches/student-a/row-diff"),
                ("GET", "/v1/admin/traces/req-trace-42"),
                ("GET", "/v1/admin/quotas/leases?tenant_id=ten-1"),
                ("GET", "/v1/webhooks/deliveries?lab_id=lab-1&status=delivered&limit=25"),
            ],
        )

        for rec in _LoopbackHandler.recorded:
            self.assertEqual(rec["headers"].get("x-request-id"), "req-wave9-py-001")
        for rec in _LoopbackHandler.recorded[-3:]:
            self.assertEqual(rec["headers"].get("x-admin-secret"), TEST_ADMIN_SECRET)

        self._assert_no_secrets_logged(json.dumps(self.debug_events))

    def test_mnemon_and_thanaton_clients_parity(self) -> None:
        mc = MnemonClient(
            api_url=self.base_url,
            api_key=TEST_API_KEY,
            request_id="req-mnemon-w9",
            debug_hook=self.debug_events.append,
        )
        pool = mc.get_warm_pool("mn_prj_1", parent_branch="main")
        self.assertEqual(pool["ready"], 3)
        self.assertEqual(mc.last_request_id, "req-mnemon-w9")

        diff = mc.get_branch_row_diff("mn_prj_1", "student-a", {"table": "users", "limit": 25})
        self.assertEqual(diff["target"], "users")
        self.assertEqual(mc.last_request_id, "req-mnemon-w9")

        tc = ThanatonClient(
            base_url=self.base_url,
            api_key=TEST_API_KEY,
            request_id="req-thanaton-w9",
            debug_hook=self.debug_events.append,
        )
        self.assertEqual(tc.get_lab_branch_xray("lab-1", "student-a")["lab_id"], "lab-1")
        self.assertEqual(tc.compare_lab_probe("lab-1", {"branch": "student-a", "mode": "sql", "sql": "SELECT 1"})["mode"], "sql")
        self.assertEqual(tc.get_sandbox_isolation("sbx-1")["sandbox_id"], "sbx-1")
        self.assertEqual(tc.get_lab_branch_checkpoints("lab-1", "student-a")["count"], 1)
        self.assertEqual(tc.get_admin_trace("req-t1", admin_secret=TEST_ADMIN_SECRET)["request_id"], "req-t1")
        self.assertEqual(tc.get_quota_leases(admin_secret=TEST_ADMIN_SECRET)["count"], 1)
        self.assertEqual(tc.get_webhook_deliveries(admin_secret=TEST_ADMIN_SECRET)["count"], 1)

        self._assert_no_secrets_logged(json.dumps(self.debug_events))

    def test_validation_and_admin_fail_closed_before_network(self) -> None:
        old_env = {k: os.environ.pop(k, None) for k in ("NEPHIS_ADMIN_SECRET", "THANATON_ADMIN_SECRET", "X_ADMIN_SECRET", "ADMIN_API_KEY")}
        try:
            c = NephisClient(base_url=self.base_url, api_key=TEST_API_KEY)
            with self.assertRaises(ValueError):
                c.get_lab_branch_xray("", "student-a")
            with self.assertRaises(ValueError):
                c.compare_lab_probe("lab-1", {"branch": "main"})
            with self.assertRaises(ValueError):
                c.compare_lab_probe("lab-1", {"branch": "student-a", "mode": "grpc"})
            with self.assertRaises(ValueError):
                c.get_sandbox_isolation("   ")
            with self.assertRaises(ValueError):
                c.get_lab_branch_checkpoints("lab-1", "")
            with self.assertRaises(ValueError):
                c.get_warm_pool("")
            with self.assertRaises(ValueError):
                c.get_branch_row_diff("mn_prj_1", "")
            with self.assertRaises(PermissionError):
                c.get_admin_trace("req-1")
            with self.assertRaises(PermissionError):
                c.get_quota_leases()
            with self.assertRaises(PermissionError):
                c.get_webhook_deliveries()
            self.assertEqual(len(_LoopbackHandler.recorded), 0)
        finally:
            for k, v in old_env.items():
                if v is not None:
                    os.environ[k] = v

    def test_error_propagation_503_404_429_preserves_request_id_and_hides_secrets(self) -> None:
        c = NephisClient(base_url=self.base_url, api_key=TEST_API_KEY, request_id="req-err-nephis")
        mc = MnemonClient(api_url=self.base_url, api_key=TEST_API_KEY, request_id="req-err-mnemon")
        tc = ThanatonClient(base_url=self.base_url, api_key=TEST_API_KEY, request_id="req-err-thanaton")

        # 503 on get_sandbox_isolation (fail-closed non-Linux / cgroupfs missing)
        _LoopbackHandler.next_error["config"] = {
            "status": 503,
            "request_id": "srv-503-iso",
            "body": {"available": False, "error": "kernel isolation telemetry unavailable on non-Linux host"},
        }
        with self.assertRaises(ServiceUnavailableError) as ctx503:
            c.get_sandbox_isolation("sbx-1")
        self.assertEqual(ctx503.exception.status_code, 503)
        self.assertEqual(ctx503.exception.request_id, "srv-503-iso")
        self._assert_no_secrets_logged(str(ctx503.exception))

        # 404 on get_lab_branch_xray
        _LoopbackHandler.next_error["config"] = {
            "status": 404,
            "request_id": "srv-404-xray",
            "body": {"error": "lab branch not found"},
        }
        with self.assertRaises(APIError) as ctx404:
            c.get_lab_branch_xray("lab-missing", "student-z")
        self.assertEqual(ctx404.exception.status_code, 404)
        self.assertEqual(ctx404.exception.request_id, "srv-404-xray")
        self._assert_no_secrets_logged(str(ctx404.exception))

        # 429 on compare_lab_probe with Retry-After
        _LoopbackHandler.next_error["config"] = {
            "status": 429,
            "request_id": "srv-429-probe",
            "retry_after": 12,
            "body": {"error": "rate limit exceeded"},
        }
        with self.assertRaises(RateLimitError) as ctx429:
            c.compare_lab_probe("lab-1", {"branch": "student-a", "mode": "http", "path": "/"})
        self.assertEqual(ctx429.exception.status_code, 429)
        self.assertEqual(ctx429.exception.retry_after, 12)
        self.assertEqual(ctx429.exception.request_id, "srv-429-probe")
        self._assert_no_secrets_logged(str(ctx429.exception))

        # MnemonClient 503 / 404 / 429 propagation
        for status_code, retry_after in ((503, None), (404, None), (429, 7)):
            _LoopbackHandler.next_error["config"] = {
                "status": status_code,
                "request_id": f"srv-mn-{status_code}",
                "retry_after": retry_after,
                "body": {"error": f"mnemon error {status_code}"},
            }
            with self.assertRaises(MnemonException) as mctx:
                mc.get_warm_pool("mn_prj_1")
            self.assertEqual(mctx.exception.status_code, status_code)
            self.assertEqual(mctx.exception.request_id, f"srv-mn-{status_code}")
            if retry_after is not None:
                self.assertEqual(mctx.exception.retry_after, retry_after)
            self._assert_no_secrets_logged(str(mctx.exception))

        # ThanatonClient 503 / 404 / 429 propagation
        for status_code, exc_cls, retry_after in (
            (503, ThanatonCapacityError, None),
            (404, ThanatonSandboxNotFoundError, None),
            (429, ThanatonRateLimitError, 9),
        ):
            _LoopbackHandler.next_error["config"] = {
                "status": status_code,
                "request_id": f"srv-th-{status_code}",
                "retry_after": retry_after,
                "body": {"error": f"thanaton error {status_code}"},
            }
            with self.assertRaises(exc_cls) as tctx:
                tc.get_sandbox_isolation("sbx-1")
            self.assertEqual(tctx.exception.status_code, status_code)
            self.assertEqual(tctx.exception.request_id, f"srv-th-{status_code}")
            self._assert_no_secrets_logged(str(tctx.exception))
            _LoopbackHandler.next_error.clear()

    def test_go_reference_and_openapi_contract_parity(self) -> None:
        # Verify OpenAPI 3.1.0 remains intact
        spec = json.loads(OPENAPI_PATH.read_text(encoding="utf-8"))
        self.assertEqual(spec["openapi"], "3.1.0")
        self.assertIn("/v1/quotas", spec["paths"])
        self.assertIn("/api/v1/labs/{id}/webhooks/receipts", spec["paths"])

        # Verify Go control-plane handler comments & structs match SDK routes
        xray_go = THANATON_XRAY_GO.read_text(encoding="utf-8")
        iso_go = THANATON_ISOLATION_GO.read_text(encoding="utf-8")
        warm_go = MNEMON_WARM_POOL_GO.read_text(encoding="utf-8")
        diff_go = MNEMON_ROW_DIFF_GO.read_text(encoding="utf-8")

        self.assertIn("GET /api/v1/labs/{id}/branches/{branch}/xray", xray_go)
        self.assertIn("POST /api/v1/labs/{id}/compare-probe", xray_go)
        self.assertIn("GET /api/v1/labs/{id}/branches/{branch}/checkpoints", xray_go)
        self.assertIn("GET /api/v1/sandboxes/{id}/isolation", iso_go)
        self.assertIn("GET /v1/projects/{id}/warm-pool", warm_go)
        self.assertIn("POST /v1/projects/{id}/branches/{branch}/row-diff", diff_go)

        # Verify key JSON tags in Go structs are mirrored in Python Wave 9 TypedDicts
        from nephis import wave9_types

        for struct_name, td_cls in (
            ("BranchXRayResponse", wave9_types.BranchXRayResponse),
            ("CompareProbeResponse", wave9_types.CompareProbeResponse),
            ("SandboxIsolationResponse", wave9_types.SandboxIsolationResponse),
            ("WarmPoolStatusResponse", wave9_types.WarmPoolStatusResponse),
            ("RowDiffResponse", wave9_types.RowDiffResponse),
        ):
            go_src = xray_go + "\n" + iso_go + "\n" + warm_go + "\n" + diff_go
            m = re.search(rf"type\s+{struct_name}\s+struct\s*\{{(.*?)\n\}}", go_src, re.S)
            self.assertIsNotNone(m, f"Go struct {struct_name} not found")
            go_json_fields = set(re.findall(r'`json:"([a-z0-9_]+)(?:,omitempty)?"`', m.group(1)))
            py_fields = set(td_cls.__annotations__.keys())
            missing = go_json_fields - py_fields
            self.assertEqual(missing, set(), f"Python {struct_name} missing Go JSON fields: {missing}")


if __name__ == "__main__":
    unittest.main()
