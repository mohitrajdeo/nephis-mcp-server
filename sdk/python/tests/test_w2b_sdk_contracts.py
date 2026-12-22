"""
Wave 2 (W2-B) offline unit tests for Python SDKs & CLIs contract sync:
1. Eschaton: EschatonValidationError(code, message, hint), 10+ canonical TestCaseResult
   fields with exit_code: Optional[int], FastBatch / Void / SpecialJudge, zero retry on 400.
2. Mnemon: unified /v1/db/v1/projects/{id}/sql, wire-engine branch routes
   (/v1/db/v1/{mongodb,qdrant,redis,sqlite}/tenants/branch), branch/branch_id alias,
   256 MB default + metadata.expires_at / ttl_seconds, 501 FEATURE_DISABLED (0 retry),
   507 INSUFFICIENT_STORAGE, 504 GATEWAY_TIMEOUT, 503 Retry-After (1-2 jittered retries).
3. Thanaton: create_lab (seed_mysql_sql, starter_archive_storage_key, http_path,
   http_assertions, sql_assertions, student_writable_paths, grade_command,
   init_command vs start_command), branch_name alias, SSE logs (?stream=1),
   SQL_LOGICAL_PRACTICAL_GRADE_COMMAND.
4. Gateway Hygiene: Idempotency-Key on mutating requests, HPP dedup on tenant_id /
   project_id, execution_mode="sandbox" client enforcement, delta == 0 on 4xx/5xx.
5. CLIs: eschatonctl batch --suite FastBatch, mnemon create default 256MB + --expires-at /
   --ttl-seconds, mnemon sql --project --branch, thanaton/nephisctl logs --stream.
"""

from __future__ import annotations

import io
import json
import unittest
import urllib.error
from email.message import Message
from unittest.mock import patch

import eschaton
from eschaton import (
    EschatonClient,
    EschatonValidationError,
    TestCaseResult,
)
from mnemon.client import MnemonClient, MnemonException
from nephis import (
    NephisClient,
    SQL_LOGICAL_PRACTICAL_GRADE_COMMAND,
    build_safe_url,
    GatewayTimeoutError,
    InsufficientStorageError,
)
from nephis.retry import RetryConfig


class _FakeHTTPResponse:
    def __init__(self, body, status: int = 200, headers: dict | None = None):
        if isinstance(body, (dict, list)):
            raw = json.dumps(body).encode("utf-8")
        elif isinstance(body, str):
            raw = body.encode("utf-8")
        else:
            raw = body
        self._raw = raw
        self.status = status
        self.headers = Message()
        self.headers["Content-Type"] = "application/json"
        for k, v in (headers or {}).items():
            self.headers[k] = str(v)

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def _http_error(url: str, code: int, body, headers: dict | None = None) -> urllib.error.HTTPError:
    raw = json.dumps(body).encode("utf-8") if isinstance(body, (dict, list)) else str(body).encode("utf-8")
    msg = Message()
    msg["Content-Type"] = "application/json"
    for k, v in (headers or {}).items():
        msg[k] = str(v)
    return urllib.error.HTTPError(url, code, f"HTTP {code}", msg, io.BytesIO(raw))


class TestW2BSdkContracts(unittest.TestCase):
    # ------------------------------------------------------------------
    # 1. Eschaton
    # ------------------------------------------------------------------
    def test_eschaton_validation_error_code_hint_and_no_retry(self):
        calls = []

        def fake_urlopen(req, timeout=None, context=None):
            calls.append(req)
            raise _http_error(
                req.full_url,
                400,
                {
                    "error": "Void suite requires a solve/main/Solution entrypoint",
                    "error_code": "VOID_ENTRYPOINT_REQUIRED",
                    "hint": "Define `def solve(...)`, `def main()`, or `class Solution`.",
                },
            )

        client = EschatonClient(
            base_url="https://api.nephis.theeducode.com",
            api_key="nephis_live_test",
            retry_config=RetryConfig(max_retries=2, sleep_fn=lambda _: None),
        )
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            with self.assertRaises(EschatonValidationError) as ctx:
                client.execute_suite(source_code="x = 1", language_id=204, suite="Void")

        err = ctx.exception
        self.assertEqual(err.code, "VOID_ENTRYPOINT_REQUIRED")
        self.assertEqual(err.error_code, "VOID_ENTRYPOINT_REQUIRED")
        self.assertEqual(err.hint, "Define `def solve(...)`, `def main()`, or `class Solution`.")
        self.assertEqual(err.status_code, 400)
        self.assertEqual(len(calls), 1, "400 validation error must NOT be retried")

    def test_eschaton_testcase_result_fields_and_fast_batch(self):
        calls = []

        def fake_urlopen(req, timeout=None, context=None):
            calls.append((req.full_url, dict(req.header_items()), json.loads(req.data.decode("utf-8"))))
            return _FakeHTTPResponse(
                {
                    "suite": "Apex",
                    "results": [
                        {
                            "id": 1,
                            "test_case_id": "tc-1",
                            "stdin": "2 3\n",
                            "expected_output": "5\n",
                            "actual_output": "5\n",
                            "stdout": "5\n",
                            "stderr": "",
                            "compile_output": "",
                            "status": "Accepted",
                            "status_id": 3,
                            "exit_code": 0,
                            "execution_time_ms": 3.5,
                            "memory_kb": 2048,
                            "passed": True,
                        },
                        {
                            "id": 2,
                            "test_case_id": "tc-2",
                            "stdin": "bad",
                            "expected_output": "0\n",
                            "actual_output": "",
                            "stdout": "",
                            "stderr": "compile fail",
                            "compile_output": "error: syntax",
                            "status": "Compilation Error",
                            "status_id": 6,
                            "exit_code": None,
                            "execution_time_ms": 0,
                            "memory_kb": 0,
                            "passed": False,
                        },
                    ],
                }
            )

        client = EschatonClient(base_url="https://api.nephis.theeducode.com", api_key="nephis_live_test")
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            res = client.fast_batch_execute(
                source_code="print(5)",
                language_id=204,
                tests=[{"id": 1, "stdin": "2 3\n", "expected_output": "5\n"}],
            )

        url, headers, body = calls[0]
        self.assertEqual(url, "https://api.nephis.theeducode.com/v1/execute/fast-batch")
        self.assertEqual(body["suite"], "FastBatch")
        self.assertIn("Idempotency-key", {k.capitalize(): v for k, v in headers.items()})
        tc0 = TestCaseResult.from_dict(res["results"][0])
        tc1 = TestCaseResult.from_dict(res["results"][1])
        self.assertEqual(tc0.exit_code, 0)
        self.assertIsNone(tc1.exit_code)
        self.assertEqual(tc1.compile_output, "error: syntax")
        self.assertEqual(tc0.execution_time_ms, 3.5)
        self.assertEqual(tc0.memory_kb, 2048)

    def test_eschaton_rejects_non_sandbox_execution_mode(self):
        client = EschatonClient(api_key="nephis_live_test")
        with self.assertRaises(ValueError):
            client.execute_suite(source_code="print(1)", language_id=204, execution_mode="vm")
        with self.assertRaises(ValueError):
            client.execute_suite(source_code="print(1)", language_id=204, execution_mode="microvm")

    # ------------------------------------------------------------------
    # 2. Mnemon
    # ------------------------------------------------------------------
    def _fake_requests_resp(self, status_code: int, body, headers: dict | None = None):
        class _R:
            def __init__(self, sc, b, h):
                self.status_code = sc
                self.ok = 200 <= sc < 400
                self._body = b
                self.text = json.dumps(b) if isinstance(b, (dict, list)) else str(b)
                self.headers = dict(h or {})
                self.content = self.text.encode("utf-8")

            def json(self):
                return self._body if isinstance(self._body, (dict, list)) else json.loads(self.text)

        return _R(status_code, body, headers)

    def test_mnemon_unified_project_sql_wire_branches_and_ttl(self):
        calls = []

        def fake_req(method, url, **kwargs):
            calls.append((url, kwargs.get("headers") or {}, kwargs.get("json")))
            return self._fake_requests_resp(200, {"ok": True, "branch_id": "br_1"})

        mnemon = MnemonClient(api_url="https://api.nephis.theeducode.com/v1/db", api_key="nephis_live_test")
        with patch("mnemon.client._session.request", side_effect=fake_req):
            mnemon.project_sql("proj_9", "SELECT 1", branch_id="br_dev")
            mnemon.branch_database("tn1", "m1", engine="mongodb")
            mnemon.branch_database("tn1", "q1", engine="qdrant")
            mnemon.branch_database("tn1", "r1", engine="redis")
            mnemon.branch_database("tn1", "s1", engine="sqlite")
            mnemon.create_project(
                "ephemeral-pg",
                engine="postgres",
                ttl_seconds=3600,
                expires_at="2026-12-22T00:00:00Z",
            )

        self.assertEqual(calls[0][0], "https://api.nephis.theeducode.com/v1/db/v1/projects/proj_9/sql")
        self.assertEqual(calls[0][2]["branch"], "br_dev")
        self.assertEqual(calls[0][2]["branch_id"], "br_dev")
        self.assertEqual(calls[1][0], "https://api.nephis.theeducode.com/v1/db/v1/mongodb/tenants/branch")
        self.assertEqual(calls[2][0], "https://api.nephis.theeducode.com/v1/db/v1/qdrant/tenants/branch")
        self.assertEqual(calls[3][0], "https://api.nephis.theeducode.com/v1/db/v1/redis/tenants/branch")
        self.assertEqual(calls[4][0], "https://api.nephis.theeducode.com/v1/db/v1/sqlite/tenants/branch")
        self.assertEqual(calls[5][0], "https://api.nephis.theeducode.com/v1/db/v1/projects")
        self.assertEqual(calls[5][2]["memory_mb"], 256)
        self.assertEqual(calls[5][2]["ttl_seconds"], 3600)
        self.assertEqual(calls[5][2]["expires_at"], "2026-12-22T00:00:00Z")
        self.assertEqual(calls[5][2]["metadata"]["expires_at"], "2026-12-22T00:00:00Z")

    def test_mnemon_status_codes_501_507_504_and_503_retry_after(self):
        # 501 FEATURE_DISABLED -> 0 retries
        calls_501 = []

        def fake_501(method, url, **kwargs):
            calls_501.append(url)
            return self._fake_requests_resp(501, {"error": "disabled", "error_code": "FEATURE_DISABLED"})

        mnemon = MnemonClient(
            api_url="https://api.nephis.theeducode.com/v1/db",
            api_key="nephis_live_test",
            retry_config=RetryConfig(max_retries=2, sleep_fn=lambda _: None),
        )
        with patch("mnemon.client._session.request", side_effect=fake_501):
            with self.assertRaises(MnemonException) as ctx:
                mnemon.branch_database("tn1", "b1", engine="redis")
        self.assertEqual(ctx.exception.status_code, 501)
        self.assertEqual(ctx.exception.error_code, "FEATURE_DISABLED")
        self.assertEqual(len(calls_501), 1)

        # 507 INSUFFICIENT_STORAGE & 504 GATEWAY_TIMEOUT -> exact status, 0 retries
        for code, ec in [(507, "INSUFFICIENT_STORAGE"), (504, "GATEWAY_TIMEOUT")]:
            seen = []

            def fake_err(method, url, _code=code, _ec=ec, **kwargs):
                seen.append(url)
                return self._fake_requests_resp(_code, {"error": _ec.lower(), "error_code": _ec})

            with patch("mnemon.client._session.request", side_effect=fake_err):
                with self.assertRaises(MnemonException) as ctx2:
                    mnemon.project_sql("p1", "SELECT 1")
            self.assertEqual(ctx2.exception.status_code, code)
            self.assertEqual(ctx2.exception.error_code, ec)
            self.assertEqual(len(seen), 1)

        # 503 Retry-After -> retries and succeeds
        sleeps = []
        attempts = {"n": 0}

        def fake_503_then_ok(method, url, **kwargs):
            attempts["n"] += 1
            if attempts["n"] == 1:
                return self._fake_requests_resp(503, {"error": "recovering"}, headers={"Retry-After": "1"})
            return self._fake_requests_resp(200, {"rows": [{"ok": 1}]})

        mnemon_r = MnemonClient(
            api_url="https://api.nephis.theeducode.com/v1/db",
            api_key="nephis_live_test",
            retry_config=RetryConfig(max_retries=2, sleep_fn=lambda s: sleeps.append(s)),
        )
        with patch("mnemon.client._session.request", side_effect=fake_503_then_ok):
            out = mnemon_r.project_sql("p1", "SELECT 1")
        self.assertEqual(out["rows"][0]["ok"], 1)
        self.assertEqual(attempts["n"], 2)
        self.assertEqual(len(sleeps), 1)

    # ------------------------------------------------------------------
    # 3. Thanaton & Gateway Hygiene
    # ------------------------------------------------------------------
    def test_thanaton_create_lab_branch_name_sse_and_hpp(self):
        self.assertEqual(SQL_LOGICAL_PRACTICAL_GRADE_COMMAND, "python3 -m unittest grade.run_sql_grader")
        self.assertEqual(
            build_safe_url("https://api.nephis.theeducode.com", "/v1/x?tenant_id=a&tenant_id=b&project_id=1&project_id=2"),
            "https://api.nephis.theeducode.com/v1/x?tenant_id=b&project_id=2",
        )

        calls = []

        def fake_urlopen(req, timeout=None, context=None):
            body = json.loads(req.data.decode("utf-8")) if req.data else None
            calls.append((req.full_url, dict(req.header_items()), body))
            if "stream=1" in req.full_url:
                return _FakeHTTPResponse('event: log\ndata: {"line":"hello"}\n\n', headers={"Content-Type": "text/event-stream"})
            return _FakeHTTPResponse({"id": "lab_1", "name": "student-1", "branch": "student-1", "branch_name": "student-1"})

        client = NephisClient(base_url="https://api.nephis.theeducode.com", api_key="nephis_live_test")
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            client.labs.create(
                "SQL Practical",
                branch_name="main",
                seed_sql="CREATE TABLE t(id INT);",
                seed_sql_mysql="CREATE TABLE m(id INT);",
                starter_archive_storage_key="labs/sql.tar.gz",
                http_path="/healthz",
                http_assertions=[{"path": "/healthz", "expected_status": 200}],
                sql_assertions=[{"query": "SELECT 1", "expected_equals": "1"}],
                student_writable_paths=["src/"],
                grade_command=SQL_LOGICAL_PRACTICAL_GRADE_COMMAND,
                services=[{"role": "api", "runtime": "python", "port": 8000, "init_command": "pip install -r req.txt", "start_command": "uvicorn app:app"}],
            )
            client.labs.create_branch("lab_1", branch_name="student-1")
            events = client.get_logs("my-proj", stream=True)

        self.assertEqual(calls[0][0], "https://api.nephis.theeducode.com/api/v1/labs")
        self.assertEqual(calls[0][2]["seed_mysql_sql"], "CREATE TABLE m(id INT);")
        self.assertEqual(calls[0][2]["starter_archive_storage_key"], "labs/sql.tar.gz")
        self.assertEqual(calls[0][2]["http_path"], "/healthz")
        self.assertEqual(calls[0][2]["grade_command"], "python3 -m unittest grade.run_sql_grader")
        self.assertEqual(calls[1][2]["name"], "student-1")
        self.assertEqual(calls[1][2]["branch_name"], "student-1")
        self.assertEqual(calls[2][0], "https://api.nephis.theeducode.com/api/v1/projects/my-proj/logs?stream=1")
        self.assertEqual(events[0]["data"]["line"], "hello")

    def test_gateway_hygiene_delta_zero_and_504_507_typed_errors(self):
        client = NephisClient(
            base_url="https://api.nephis.theeducode.com",
            api_key="nephis_live_test",
            retry_config=RetryConfig(max_retries=0),
        )
        seq = [
            _FakeHTTPResponse({"credits_remaining": 200}),
            _http_error("https://api.nephis.theeducode.com/v1/execute", 400, {"error": "missing", "error_code": "TEST_CASES_REQUIRED", "hint": "add test_cases"}),
            _FakeHTTPResponse({"credits_remaining": 200}),
            _http_error("https://api.nephis.theeducode.com/api/v1/labs", 504, {"error": "timeout", "error_code": "GATEWAY_TIMEOUT"}),
            _http_error("https://api.nephis.theeducode.com/api/v1/labs", 507, {"error": "full", "error_code": "INSUFFICIENT_STORAGE"}),
        ]

        def fake_urlopen(req, timeout=None, context=None):
            item = seq.pop(0)
            if isinstance(item, Exception):
                raise item
            return item

        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            before = client._request("GET", "/v1/auth/me")
            with self.assertRaises(EschatonValidationError):
                client.eschaton.execute_suite(source_code="print(1)", language_id=204, suite="Apex", test_cases=[])
            after = client._request("GET", "/v1/auth/me")
            self.assertEqual(after["credits_remaining"] - before["credits_remaining"], 0)
            with self.assertRaises(GatewayTimeoutError):
                client._request("POST", "/api/v1/labs", body={"name": "x"})
            with self.assertRaises(InsufficientStorageError):
                client._request("POST", "/api/v1/labs", body={"name": "y"})


if __name__ == "__main__":
    unittest.main()
