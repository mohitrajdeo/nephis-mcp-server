"""Offline contract tests for Python SDK Thanaton + Mnemon 6-DB & AgentEnv parity."""
import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

SDK_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if SDK_ROOT not in sys.path:
    sys.path.insert(0, SDK_ROOT)

from nephis.client import Client  # noqa: E402


class _RecordingHandler(BaseHTTPRequestHandler):
    recorded = []

    def log_message(self, format, *args):
        return

    def _handle(self, method: str):
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length).decode("utf-8") if length > 0 else ""
        body = json.loads(raw) if raw else None
        self.__class__.recorded.append((method, self.path, body))

        if method == "POST" and self.path == "/v1/agent-env/up":
            self._send(201, {
                "env_id": "env-sdk-1",
                "branch_name": "agent-1",
                "db_urls": {
                    "postgres": "postgres://10.0.1.25:15432/app",
                    "mysql": "mysql://10.0.1.25:13306/app",
                    "sqlite": "/var/lib/mnemon/sqlite/app/main.db",
                    "redis": "redis://10.0.1.25:16379/0",
                    "mongodb": "mongodb://10.0.1.25:27018/app",
                    "qdrant": "http://10.0.1.25:16333",
                },
            })
        elif method == "GET" and self.path == "/v1/agent-env/env-sdk-1":
            self._send(200, {"env_id": "env-sdk-1", "status": "ready"})
        elif method == "DELETE" and self.path == "/v1/agent-env/env-sdk-1":
            self._send(200, {"env_id": "env-sdk-1", "status": "deleted"})
        elif method == "POST" and self.path == "/v1/agent-env/env-sdk-1/checkpoint":
            self._send(201, {"checkpoint_id": "cp-1"})
        elif method == "POST" and self.path == "/v1/agent-env/env-sdk-1/rollback":
            self._send(200, {"status": "rolled_back"})
        else:
            self._send(404, {"error": "not found"})

    def _send(self, status: int, payload: dict):
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_DELETE(self):
        self._handle("DELETE")


class TestPythonSDKThanatonMnemonParity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _RecordingHandler.recorded = []
        cls.server = HTTPServer(("127.0.0.1", 0), _RecordingHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_agent_env_full_lifecycle_six_dbs(self):
        client = Client(api_key="mrd_live_testkey", base_url=f"http://127.0.0.1:{self.port}")
        all_six = ["postgres", "mysql", "sqlite", "redis", "mongodb", "qdrant"]

        up = client.agent_env.up(databases=all_six)
        self.assertEqual(up["env_id"], "env-sdk-1")
        self.assertEqual(len(up["db_urls"]), 6)

        got = client.agent_env.get("env-sdk-1")
        self.assertEqual(got["status"], "ready")

        cp = client.agent_env.checkpoint("env-sdk-1")
        self.assertEqual(cp["checkpoint_id"], "cp-1")

        rb = client.agent_env.rollback("env-sdk-1", "cp-1")
        self.assertEqual(rb["status"], "rolled_back")

        deleted = client.agent_env.delete("env-sdk-1")
        self.assertEqual(deleted["status"], "deleted")

        methods_paths = [(m, p) for m, p, _ in _RecordingHandler.recorded]
        self.assertIn(("POST", "/v1/agent-env/up"), methods_paths)
        self.assertIn(("GET", "/v1/agent-env/env-sdk-1"), methods_paths)
        self.assertIn(("DELETE", "/v1/agent-env/env-sdk-1"), methods_paths)

    def test_agent_env_rejects_empty_env_id(self):
        client = Client(api_key="mrd_live_testkey", base_url=f"http://127.0.0.1:{self.port}")
        with self.assertRaises(ValueError):
            client.agent_env.get("   ")
        with self.assertRaises(ValueError):
            client.agent_env.delete("")


if __name__ == "__main__":
    unittest.main()
