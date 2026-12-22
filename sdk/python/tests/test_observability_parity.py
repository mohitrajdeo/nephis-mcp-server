import http.server
import io
import json
import os
import socketserver
import sys
import tempfile
import threading
from pathlib import Path
from unittest import mock

import pytest

SDK_PY_ROOT = str(Path(__file__).resolve().parents[1])
if SDK_PY_ROOT not in sys.path:
    sys.path.insert(0, SDK_PY_ROOT)


class _MockScenario:
    def __init__(self):
        self.recorded = []
        self.admin_calls = []
        self.health_status = 200
        self.health_body = {"status": "ok", "score": 100, "upstream_brain": "ok", "supported_languages_count": 60}
        self.readyz_status = 200
        self.readyz_body = {"ready": True, "upstreams": {"thanaton": "ok", "mnemon": "ok", "event-journal": "ok"}}
        self.account_status = 200
        self.account_body = {"active": True, "is_credits_expired": False, "tier": "pro", "tenant_id": "t-1", "credits": 500}
        self.usage_status = 200
        self.usage_body = {"balance_credits": 500, "daily_limit_cr": 1000, "daily_usage_cr": 10}
        self.reliability_status = 200
        self.reliability_body = {
            "scope": "tenant",
            "tenant_id": "t-1",
            "request_id": "tr-rel-1",
            "overall_system_verdict": "UP",
            "cached": False,
            "system_status": [
                {"service": "mnemon", "status": "degraded", "status_reason": "tier2_check_failed", "tier1_passed": 3, "tier1_total": 3, "tier2_passed": 1, "tier2_total": 2, "latency_ms": 12}
            ],
            "tenant_request_summary": {"total_requests": 1, "success_2xx_3xx": 1, "client_error_4xx": 0, "server_error_5xx": 0, "success_rate_pct": 100.0, "p95_latency_ms": 12},
            "recent_requests": [],
            "upstream_analytics": {"total_events": 4},
            "active_system_alerts": [],
            "observed_at": "2026-12-12T00:00:00Z",
        }
        self.preflight_status = 200
        self.preflight_body = {"allowed": True, "verdict": "allowed", "recommended_backend": "eschaton"}
        self.quotas_status = 200
        self.quotas_body = {"tenant_id": "t-1", "tenant_name": "acme", "tier": "pro"}
        self.last_preflight_payload = None


def _start_mock_server(scenario: _MockScenario):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def _handle(self, method):
            length = int(self.headers.get("Content-Length") or 0)
            raw_in = self.rfile.read(length).decode("utf-8") if length else ""
            path_full = self.path
            path_only = path_full.split("?")[0]
            scenario.recorded.append(f"{method} {path_full}")
            if "/admin/" in path_only or "/fleet/" in path_only:
                scenario.admin_calls.append(path_only)

            def send(status, body, extra_headers=None):
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("X-Request-ID", "tr-py-mock-123")
                if extra_headers:
                    for k, v in extra_headers.items():
                        self.send_header(k, v)
                self.end_headers()
                if isinstance(body, str):
                    self.wfile.write(body.encode("utf-8"))
                else:
                    self.wfile.write(json.dumps(body).encode("utf-8"))

            if path_only in ("/healthz", "/health"):
                return send(scenario.health_status, scenario.health_body)
            if path_only == "/readyz":
                return send(scenario.readyz_status, scenario.readyz_body)
            if path_only == "/v1/account":
                return send(scenario.account_status, scenario.account_body)
            if path_only == "/v1/account/usage":
                return send(scenario.usage_status, scenario.usage_body)
            if path_only == "/v1/user/reliability":
                return send(scenario.reliability_status, scenario.reliability_body, {"X-Journal-Pending": "1"})
            if path_only == "/v1/execute/preflight":
                scenario.last_preflight_payload = json.loads(raw_in) if raw_in else {}
                return send(scenario.preflight_status, scenario.preflight_body)
            if path_only == "/api/v1/user/quotas":
                return send(scenario.quotas_status, scenario.quotas_body)
            if path_only == "/api/v1/analytics/overview":
                return send(200, {"project_id": "proj-1", "requests_per_minute": 5})
            if path_only == "/v1/endpoints":
                return send(200, {"endpoints": ["/healthz", "/readyz"]})
            if path_only == "/v1/billing/rate-card":
                return send(200, {"rates": []})
            if path_only == "/v1/telemetry/client-logs":
                return send(200, {"accepted": True})
            if path_only == "/v1/metrics/catalog":
                return send(200, {"catalog": []})
            if path_only == "/v1/metrics/branches":
                return send(200, {"branches": []})
            if path_only == "/v1/metrics/snapshots":
                return send(200, {"snapshots": []})
            if path_only == "/v1/projects/proj-1/metrics/overview":
                return send(200, {"project_id": "proj-1"})
            if path_only == "/v1/projects/proj-1":
                return send(200, {"id": "proj-1", "state": "UNKNOWN"})
            if path_only == "/v1/tenants/cgroups":
                return send(404, {"error": "not found"})
            if path_only == "/v1/rate-limit-test":
                return send(429, {"error": "rate limited", "error_code": "RATE_LIMIT"}, {"Retry-After": "4"})
            if path_only == "/v1/credits-test":
                return send(402, {"error": "no credits"})
            if path_only == "/v1/not-found-test":
                return send(404, {"error": "route missing"})
            return send(404, {"error": "not found"})

        def do_GET(self):
            self._handle("GET")

        def do_POST(self):
            self._handle("POST")

    srv = socketserver.TCPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return f"http://127.0.0.1:{port}", srv


def test_p0_1_thanaton_and_eschaton_preflight_accept_suite_and_language_alias():
    from thanaton.client import Client as ThanatonClient

    sc = _MockScenario()
    url, srv = _start_mock_server(sc)
    try:
        client = ThanatonClient(base_url=url, api_key="mrd_live_test")
        res = client.preflight_check("print(1)", "python", suite="Apex")
        assert res["allowed"] is True
        assert sc.last_preflight_payload == {"source_code": "print(1)", "language_id": 204, "suite": "Apex"}
    finally:
        srv.shutdown()
        srv.server_close()


def test_p0_3_diagnostics_manager_uses_nephis_diagnostics_and_cloud_methods():
    from nephis.client import Client as NephisClient

    sc = _MockScenario()
    url, srv = _start_mock_server(sc)
    try:
        client = NephisClient(base_url=url, api_key="mrd_live_test")
        with mock.patch("sys.platform", "linux"), mock.patch("subprocess.Popen") as popen_mock:
            client.authority._tier = "enterprise"
            client.diagnostics._authority = mock.Mock(unsafe=True)
            client.diagnostics.start_recorder("/sys/fs/cgroup/test")
            argv = popen_mock.call_args[0][0]
            assert "nephis.diagnostics" in argv
            assert "ananke.diagnostics" not in argv

        h = client.diagnostics.health()
        assert h["status"] == "ok"
        r = client.diagnostics.readyz(refresh=True)
        assert r["ready"] is True
        assert client.diagnostics.report_client_log("ERROR", "boom")["accepted"] is True
        doc = client.doctor()
        assert doc["overall_verdict"] == "HEALTHY"
        assert len(doc["checks"]) == 7
        assert sc.admin_calls == []
    finally:
        srv.shutdown()
        srv.server_close()


def test_p1_3_and_p1_4_exceptions_and_sdk_parity_methods():
    from nephis.client import Client as NephisClient
    from nephis.exceptions import InsufficientCreditsError, RateLimitError
    from thanaton.client import Client as ThanatonClient
    from thanaton.exceptions import APIError as ThanatonAPIError
    from mnemon.client import MnemonClient

    sc = _MockScenario()
    url, srv = _start_mock_server(sc)
    try:
        nc = NephisClient(base_url=url, api_key="mrd_live_test")
        rel = nc.reliability(limit=500)
        assert "GET /v1/user/reliability?limit=100" in sc.recorded
        assert "_warnings" in rel

        assert nc.get_endpoints()["endpoints"] == ["/healthz", "/readyz"]
        assert nc.get_rate_card()["rates"] == []
        assert nc.get_project_metrics("proj-1")["project_id"] == "proj-1"

        with pytest.raises(RateLimitError) as r_exc:
            nc._request("GET", "/v1/rate-limit-test")
        assert r_exc.value.status_code == 429
        assert r_exc.value.retry_after == 4
        assert r_exc.value.request_id == "tr-py-mock-123"

        with pytest.raises(InsufficientCreditsError) as c_exc:
            nc._request("GET", "/v1/credits-test")
        assert c_exc.value.status_code == 402
        assert c_exc.value.request_id == "tr-py-mock-123"

        tc = ThanatonClient(base_url=url, api_key="mrd_live_test")
        with pytest.raises(ThanatonAPIError) as t_exc:
            tc._request("GET", "/v1/not-found-test")
        assert t_exc.value.status_code == 404
        assert t_exc.value.request_id == "tr-py-mock-123"

        mc = MnemonClient(api_url=url, api_key="mrd_live_test")
        assert mc.get_metrics_catalog()["catalog"] == []
        assert mc.get_metrics_branches()["branches"] == []
        assert mc.get_metrics_snapshots()["snapshots"] == []
        assert mc.get_project_metrics("proj-1")["project_id"] == "proj-1"
    finally:
        srv.shutdown()
        srv.server_close()


def test_doctor_verdict_matrix_503_zero_credit_missing_key_401():
    from nephis.diagnostics import run_doctor

    sc = _MockScenario()
    url, srv = _start_mock_server(sc)
    try:
        # 1. Missing API key -> DEGRADED, auth checks SKIP
        doc_nokey = run_doctor(url, "")
        assert doc_nokey["overall_verdict"] == "DEGRADED"
        statuses = {c["name"]: c["status"] for c in doc_nokey["checks"]}
        assert statuses["auth_and_account"] == "SKIP"
        assert statuses["credits_and_usage"] == "SKIP"
        assert statuses["reliability"] == "SKIP"
        assert statuses["preflight_engine"] == "PASS"

        # 2. 503 readyz + 0 credits -> FAIL
        sc.health_body = {"status": "degraded"}
        sc.readyz_status = 503
        sc.readyz_body = {"ready": False, "upstreams": {"event-journal": "unreachable"}}
        sc.usage_body = {"balance_credits": 0, "daily_limit_cr": 100, "daily_usage_cr": 0}
        doc_fail = run_doctor(url, "mrd_live_test", refresh=True)
        assert doc_fail["overall_verdict"] == "FAIL"
        f_statuses = {c["name"]: c["status"] for c in doc_fail["checks"]}
        assert f_statuses["gateway_healthz"] == "WARN"
        assert f_statuses["gateway_readyz"] == "FAIL"
        assert f_statuses["credits_and_usage"] == "FAIL"

        # 3. 401 auth -> FAIL
        sc.readyz_status = 200
        sc.readyz_body = {"ready": True}
        sc.account_status = 401
        sc.account_body = {"error": "invalid key"}
        doc_401 = run_doctor(url, "mrd_live_bad")
        assert doc_401["overall_verdict"] == "FAIL"
        auth_c = [c for c in doc_401["checks"] if c["name"] == "auth_and_account"][0]
        assert auth_c["status"] == "FAIL"
        assert auth_c["http_status"] == 401
        assert auth_c["request_id"] == "tr-py-mock-123"
    finally:
        srv.shutdown()
        srv.server_close()


def test_cli_status_whoami_metrics_stats_reliability_and_eschaton_preflight(capsys):
    from nephis import cli as nephis_cli
    from thanaton import cli as thanaton_cli
    from mnemon import cli as mnemon_cli
    from eschaton import cli as eschaton_cli

    sc = _MockScenario()
    url, srv = _start_mock_server(sc)
    try:
        # P0-5: nephisctl status honors NEPHIS_BASE_URL and fails on 503 readyz
        sc.readyz_status = 503
        sc.readyz_body = {"ready": False}
        with mock.patch.dict(os.environ, {"NEPHIS_BASE_URL": url}):
            with pytest.raises(SystemExit) as se:
                nephis_cli.cmd_status(mock.Mock(all_hosts=False, json=True))
            assert se.value.code == 1
        capsys.readouterr()

        # P1-5: nephisctl reliability renders request_id and status_reason
        sc.readyz_status = 200
        sc.readyz_body = {"ready": True}
        with mock.patch.dict(os.environ, {"NEPHIS_BASE_URL": url, "NEPHIS_API_KEY": "mrd_live_test"}):
            nephis_cli.cmd_reliability(mock.Mock(limit=10, json=False))
        rel_out = capsys.readouterr().out
        assert "tr-rel-1" in rel_out
        assert "tier2_check_failed" in rel_out

        # P0-6: thanaton whoami exits 1 on 401; thanaton metrics project <id> hits analytics/overview
        sc.quotas_status = 401
        with mock.patch.dict(os.environ, {"NEPHIS_BASE_URL": url, "NEPHIS_API_KEY": "mrd_live_test"}):
            with pytest.raises(SystemExit) as se:
                thanaton_cli.cmd_whoami(mock.Mock(json=False))
            assert se.value.code == 1
            capsys.readouterr()

            thanaton_cli.cmd_metrics(mock.Mock(scope="project", project_id="proj-1", secret=None))
            met_out = capsys.readouterr().out
            assert '"project_id": "proj-1"' in met_out

        # P2-1: thanaton telemetry & deployment-status handle null values without Noneus or TypeError
        fake_proj = mock.Mock()
        fake_proj.get_telemetry.return_value = {
            "sandbox_id": "sbx-1",
            "tenant_id": "t-1",
            "status": None,
            "source": "ebpf",
            "observed_events": 0,
            "timings": {"stage_us": None, "boot_us": None, "exec_us": None},
        }
        fake_proj.deployment_status.return_value = {"status": "READY", "build_ms": None, "size_bytes": None, "node": "n1"}
        with mock.patch.object(thanaton_cli, "get_client", return_value=mock.Mock(projects=fake_proj)):
            thanaton_cli.cmd_telemetry(mock.Mock(sandbox_id="sbx-1", json=False))
            tel_out = capsys.readouterr().out
            assert "Noneus" not in tel_out
            assert "—" in tel_out
            thanaton_cli.cmd_deployment_status(mock.Mock(id="dep-1", json=False))
            dep_out = capsys.readouterr().out
            assert "—" in dep_out

        # P0-7: mnemon stats without cgroups prints — and never 0.00 MB / 1
        with mock.patch.dict(os.environ, {"MNEMON_API_URL": url, "NEPHIS_API_KEY": "mrd_live_test"}):
            mnemon_cli.cmd_stats(mock.Mock(tenant_id="proj-1", json=False))
        stats_out = capsys.readouterr().out
        assert "— (not measured)" in stats_out
        assert "0.00 MB" not in stats_out

        # P2-4: mnemon cli has distinct cmd_studio and cmd_db_studio
        assert mnemon_cli.cmd_studio is not mnemon_cli.cmd_db_studio

        # P0-2 & P2-3: eschatonctl status & preflight
        sc.admin_calls.clear()
        with mock.patch.object(eschaton_cli, "GATEWAY_URL", url), \
             mock.patch.object(eschaton_cli, "ADMIN_KEY", ""), \
             mock.patch.object(eschaton_cli, "DEFAULT_API_KEY", ""):
            eschaton_cli.cmd_status(mock.Mock(json=False))
            assert sc.admin_calls == []
            capsys.readouterr()

            sc.readyz_status = 503
            with pytest.raises(SystemExit) as se:
                eschaton_cli.cmd_status(mock.Mock(json=False))
            assert se.value.code == 1
            capsys.readouterr()

        with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as tf:
            tf.write("print(1)\n")
            tf_path = tf.name
        try:
            with mock.patch.object(eschaton_cli, "GATEWAY_URL", url), \
                 mock.patch.object(sys, "argv", ["eschatonctl", "preflight", tf_path, "--json", "--suite", "Apex"]):
                eschaton_cli.main()
            pf_out = capsys.readouterr().out
            assert '"allowed": true' in pf_out
            assert sc.last_preflight_payload["suite"] == "Apex"
        finally:
            os.unlink(tf_path)
    finally:
        srv.shutdown()
        srv.server_close()


def test_p1_6_python_mcp_observability_tools():
    from nephis import mcp as py_mcp

    sc = _MockScenario()
    url, srv = _start_mock_server(sc)
    try:
        with mock.patch.dict(os.environ, {"NEPHIS_BASE_URL": url, "NEPHIS_API_KEY": "mrd_live_test"}):
            listed = py_mcp.handle_request({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
            names = [t["name"] for t in listed["result"]["tools"]]
            for expected in ("nephis_health", "nephis_readyz", "nephis_reliability", "nephis_doctor", "command_events"):
                assert expected in names

            doc = py_mcp.handle_request({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "nephis_doctor", "arguments": {}}})
            doc_json = json.loads(doc["result"]["content"][0]["text"])
            assert doc_json["overall_verdict"] == "HEALTHY"
    finally:
        srv.shutdown()
        srv.server_close()
