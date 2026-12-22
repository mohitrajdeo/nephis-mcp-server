import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

from nephis import NephisClient


def test_agent_env_sdk_roundtrip():
    recorded = []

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
            if self.path == "/v1/agent-env/up":
                self.wfile.write(json.dumps({
                    "env_id": "env-123",
                    "preview_url": "https://env-123.thanaton.local",
                    "db_urls": {"postgres": "postgres://db/env123"},
                    "pty_ticket": "pty-abc",
                }).encode("utf-8"))
            elif self.path == "/v1/agent-env/env-123/checkpoint":
                self.wfile.write(json.dumps({"checkpoint_id": "ckpt-1", "env_id": "env-123"}).encode("utf-8"))
            elif self.path == "/v1/agent-env/env-123/rollback":
                self.wfile.write(json.dumps({"env_id": "env-123", "checkpoint_id": "ckpt-1", "status": "rolled_back"}).encode("utf-8"))
            elif self.path == "/v1/agent-env/speculate":
                self.wfile.write(json.dumps({"base_env_id": "env-123", "winner_branch_id": "dbr-win", "results": []}).encode("utf-8"))

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        client = NephisClient(base_url=f"http://127.0.0.1:{port}", api_key="mrd_live_testkey123456")
        up_res = client.agentEnv.up(name="py-test", databases=["postgres"])
        assert up_res["env_id"] == "env-123"
        ckpt_res = client.agentEnv.checkpoint("env-123")
        assert ckpt_res["checkpoint_id"] == "ckpt-1"
        rb_res = client.agentEnv.rollback("env-123", "ckpt-1")
        assert rb_res["status"] == "rolled_back"
        sp_res = client.agentEnv.speculate("env-123", [{"id": "c1", "command": "pytest"}], verify_command="pytest")
        assert sp_res["winner_branch_id"] == "dbr-win"
        assert [p for p, _ in recorded] == [
            "/v1/agent-env/up",
            "/v1/agent-env/env-123/checkpoint",
            "/v1/agent-env/env-123/rollback",
            "/v1/agent-env/speculate",
        ]
    finally:
        srv.shutdown()
        srv.server_close()


def test_agent_env_cli_help():
    proc = subprocess.run(
        [sys.executable, "-m", "nephis.cli", "agent-env", "--help"],
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert proc.returncode == 0
    for sub in ("up", "checkpoint", "rollback", "speculate"):
        assert sub in proc.stdout
