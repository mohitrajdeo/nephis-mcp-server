import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import MagicMock, patch

import pytest

from nephis import NephisClient
from mnemon.client import MnemonClient, build_database_env, database_env_var_name


def _serve(recorded):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8") if length else "{}"
            recorded.append((self.path, json.loads(raw)))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            if self.path == "/v1/sandboxes":
                self.wfile.write(json.dumps({
                    "id": "sbx-1", "tenant_id": "t1", "runtime": "silicon",
                    "has_db": False, "state": "running", "created_at": "",
                    "last_active_at": "", "boot_duration_ms": 0,
                }).encode("utf-8"))
            else:
                self.wfile.write(b"{}")

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def test_branch_and_lab_routes_send_isolation_mode():
    recorded = []
    srv = _serve(recorded)
    try:
        client = NephisClient(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="mrd_live_testkey123456")
        client.create_project_branch("prj_1", name="feat", isolation_mode="process", execution_mode="sandbox", databases=["postgres"])
        client.create_project_branch_v1("prj_1", name="feat", isolation_mode="logical")
        client.create_lab_branch("lab_1", name="feat", isolation_mode="logical", grants=["fork_read", "fork_grade"])
        client.grade_lab_branch("lab_1", "feat", command="pytest -q")
        assert [p for p, _ in recorded] == [
            "/api/v1/projects/prj_1/branches",
            "/v1/projects/prj_1/branches",
            "/api/v1/labs/lab_1/branches",
            "/api/v1/labs/lab_1/branches/feat/grade",
        ]
        assert recorded[0][1]["isolation_mode"] == "process"
        assert recorded[0][1]["execution_mode"] == "sandbox"
        assert recorded[0][1]["databases"] == ["postgres"]
        assert recorded[1][1]["isolation_mode"] == "logical"
        assert recorded[2][1]["grants"] == ["fork_read", "fork_grade"]
        assert recorded[3][1] == {"command": "pytest -q"}
    finally:
        srv.shutdown()
        srv.server_close()


def test_invalid_isolation_grants_and_execution_mode_fail_before_request():
    recorded = []
    srv = _serve(recorded)
    try:
        client = NephisClient(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="mrd_live_testkey123456")
        with pytest.raises(ValueError, match="invalid isolation_mode"):
            client.create_lab_branch("lab_1", name="x", isolation_mode="database")
        with pytest.raises(ValueError, match="fork_read"):
            client.create_lab_branch("lab_1", name="x", grants=["bogus"])
        with pytest.raises(ValueError, match='execution_mode must be "sandbox"'):
            client.create_project_branch("prj_1", name="x", execution_mode="vm")
        with pytest.raises(ValueError, match='execution_mode must be "sandbox"'):
            client.sandboxes.create(execution_mode="vm")
        assert recorded == []
    finally:
        srv.shutdown()
        srv.server_close()


def test_sandbox_create_defaults_silicon_and_sandbox_execution_mode():
    recorded = []
    srv = _serve(recorded)
    try:
        client = NephisClient(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="mrd_live_testkey123456")
        client.sandboxes.create()
        assert recorded[0][0] == "/v1/sandboxes"
        assert recorded[0][1]["runtime"] == "silicon"
        assert recorded[0][1]["execution_mode"] == "sandbox"
    finally:
        srv.shutdown()
        srv.server_close()


@patch("mnemon.client._session.post")
def test_mnemon_create_project_branch_uses_v1_route(mock_post):
    mock_resp = MagicMock()
    mock_resp.ok = True
    mock_resp.json.return_value = {"branch": "feat", "isolation_mode": "process"}
    mock_post.return_value = mock_resp
    client = MnemonClient(api_url="http://localhost:9090", api_key="test-key")
    res = client.create_project_branch("mn_prj_1", name="feat", isolation_mode="process", databases=["qdrant", "sqlite"])
    assert res["isolation_mode"] == "process"
    args, kwargs = mock_post.call_args
    assert args[0] == "http://localhost:9090/v1/projects/mn_prj_1/branches"
    assert kwargs["json"]["isolation_mode"] == "process"
    assert kwargs["json"]["databases"] == ["qdrant", "sqlite"]


def test_six_db_selective_env_mapping():
    assert database_env_var_name("postgres") == "DATABASE_URL"
    assert database_env_var_name("mysql") == "MYSQL_URL"
    assert database_env_var_name("mongodb") == "MONGO_URL"
    assert database_env_var_name("redis") == "REDIS_URL"
    assert database_env_var_name("sqlite") == "SQLITE_PATH"
    assert database_env_var_name("qdrant") == "QDRANT_URL"
    with pytest.raises(ValueError, match="Unsupported database engine"):
        database_env_var_name("oracle")

    bindings = [
        {"engine": "postgres", "env_var_name": "DATABASE_URL", "endpoint_url": "postgres://db/pg"},
        {"engine": "redis", "env_var_name": "REDIS_URL", "endpoint_url": "redis://db/rd"},
    ]
    assert build_database_env(bindings, ["redis"]) == {"REDIS_URL": "redis://db/rd"}
    with pytest.raises(ValueError, match="refusing to invent"):
        build_database_env(bindings, ["qdrant"])


def test_tier_isolation_402_and_fork_read_403_preserve_raw_errors_and_remediation():
    class ErrorHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8") if length else "{}"
            body = json.loads(raw)
            if self.path.endswith("/branches") and body.get("isolation_mode") == "process":
                self.send_response(402)
                self.send_header("Content-Type", "application/json")
                self.send_header("X-Request-Id", "req_py_402")
                self.end_headers()
                self.wfile.write(json.dumps({
                    "error": 'UPGRADE_REQUIRED: isolation_mode="process" requires a paid tier',
                    "error_code": "UPGRADE_REQUIRED",
                }).encode("utf-8"))
                return
            if self.path.endswith("/grade"):
                self.send_response(403)
                self.send_header("Content-Type", "application/json")
                self.send_header("X-Request-Id", "req_py_403")
                self.end_headers()
                self.wfile.write(json.dumps({
                    "error": "forbidden: fork_read grant cannot grade; fork_grade required",
                }).encode("utf-8"))
                return
            self.send_response(409)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "branch already exists"}).encode("utf-8"))

    from thanaton.exceptions import InsufficientCreditsError, AuthenticationError, APIError

    srv = HTTPServer(("127.0.0.1", 0), ErrorHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        client = NephisClient(base_url=f"http://127.0.0.1:{srv.server_address[1]}", api_key="mrd_live_testkey123456")
        with pytest.raises(InsufficientCreditsError) as exc402:
            client.create_lab_branch("lab_1", name="feat", isolation_mode="process")
        assert exc402.value.status_code == 402
        assert exc402.value.request_id == "req_py_402"
        assert "UPGRADE_REQUIRED" in exc402.value.response_body
        assert "isolation_mode='process'" in exc402.value.remediation

        with pytest.raises(AuthenticationError) as exc403:
            client.grade_lab_branch("lab_1", "feat", command="pytest -q")
        assert exc403.value.status_code == 403
        assert exc403.value.request_id == "req_py_403"
        assert "fork_read" in exc403.value.response_body
        assert "fork_grade" in exc403.value.remediation

        with pytest.raises(APIError) as exc409:
            client.create_project_branch("prj_1", name="dup", isolation_mode="logical")
        assert exc409.value.status_code == 409
        assert "conflict" in exc409.value.remediation.lower()
    finally:
        srv.shutdown()
        srv.server_close()


def test_cli_man_pages_and_mcp_schemas_expose_isolation_sandbox_and_grants():
    from thanaton import man as thanaton_man
    from mnemon import man as mnemon_man
    from eschaton import man as eschaton_man
    from nephis import mcp as nephis_mcp

    assert "branch" in thanaton_man.COMMAND_MANS
    assert "errors" in thanaton_man.COMMAND_MANS
    assert "isolation_mode" in thanaton_man.COMMAND_MANS["branch"]
    assert "fork_grade" in thanaton_man.COMMAND_MANS["branch"]
    assert "â€¢" not in thanaton_man.COMMAND_MANS["up"]

    assert "isolation" in mnemon_man.COMMAND_MANS
    assert "errors" in mnemon_man.COMMAND_MANS
    assert "402" in mnemon_man.COMMAND_MANS["errors"]

    assert "grade" in eschaton_man.COMMAND_MANS
    assert "errors" in eschaton_man.COMMAND_MANS
    assert "fork_read" in eschaton_man.COMMAND_MANS["grade"]

    tool_names = {t["name"] for t in nephis_mcp.TOOLS}
    assert "nephis_create_sandbox" in tool_names
    assert "nephis_create_lab_branch" in tool_names
    assert "nephis_grade_lab_branch" in tool_names

    sbx_tool = next(t for t in nephis_mcp.TOOLS if t["name"] == "nephis_create_sandbox")
    assert sbx_tool["inputSchema"]["properties"]["execution_mode"]["enum"] == ["sandbox"]
    assert sbx_tool["inputSchema"]["properties"]["isolation_mode"]["enum"] == ["logical", "process"]
