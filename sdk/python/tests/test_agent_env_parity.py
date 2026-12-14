import io
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "sdk" / "python"))

from thanaton import AgentEnvManager, Client  # noqa: E402


class DummyResponse:
    def __init__(self, payload, status=200, headers=None):
        self._data = json.dumps(payload).encode("utf-8")
        self.status = status
        self.headers = headers or {"X-Request-ID": "req-test-123"}

    def read(self):
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class TestAgentEnvParity(unittest.TestCase):
    def test_agent_env_manager_methods_and_headers(self):
        captured = []

        def fake_urlopen(req, timeout=None, context=None):
            captured.append(
                {
                    "method": req.get_method(),
                    "url": req.full_url,
                    "headers": {k.lower(): v for k, v in req.header_items()},
                    "body": json.loads(req.data.decode("utf-8")) if req.data else None,
                }
            )
            return DummyResponse({"env_id": "env-abc123", "checkpoint_id": "ckpt-1"})

        client = Client(base_url="https://nephis.theeducode.com", api_key="mrd_live_test_key")
        self.assertIsInstance(client.agent_env, AgentEnvManager)

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            up_res = client.agent_env.up(
                name="demo",
                databases=["postgres", "redis"],
                execution_mode="sandbox",
            )
            self.assertEqual(up_res["env_id"], "env-abc123")

            client.agent_env.get("env-abc123")
            client.agent_env.checkpoint("env-abc123")
            client.agent_env.rollback("env-abc123", "ckpt-1")
            client.agent_env.speculate(
                base_env_id="env-abc123",
                candidates=[{"id": "c1", "command": "pytest -q"}],
                verify_command="pytest -q",
            )

        self.assertEqual(len(captured), 5)
        self.assertEqual(captured[0]["method"], "POST")
        self.assertTrue(captured[0]["url"].endswith("/v1/agent-env/up"))
        self.assertIn("x-request-id", captured[0]["headers"])
        self.assertIn("idempotency-key", captured[0]["headers"])
        self.assertEqual(captured[1]["method"], "GET")
        self.assertTrue(captured[1]["url"].endswith("/v1/agent-env/env-abc123"))
        self.assertEqual(captured[2]["method"], "POST")
        self.assertTrue(captured[2]["url"].endswith("/v1/agent-env/env-abc123/checkpoint"))
        self.assertEqual(captured[3]["method"], "POST")
        self.assertTrue(captured[3]["url"].endswith("/v1/agent-env/env-abc123/rollback"))
        self.assertEqual(captured[3]["body"], {"checkpoint_id": "ckpt-1"})
        self.assertEqual(captured[4]["method"], "POST")
        self.assertTrue(captured[4]["url"].endswith("/v1/agent-env/speculate"))

    def test_agent_env_validation_rejects_invalid_inputs(self):
        client = Client(base_url="https://nephis.theeducode.com", api_key="mrd_live_test_key")
        with self.assertRaises(ValueError):
            client.agent_env.up(databases=["mariadb"])
        with self.assertRaises(ValueError):
            client.agent_env.up(execution_mode="microvm")
        with self.assertRaises(ValueError):
            client.agent_env.get("")
        with self.assertRaises(ValueError):
            client.agent_env.rollback("env-1", "")
        with self.assertRaises(ValueError):
            client.agent_env.speculate("env-1", [])
        with self.assertRaises(ValueError):
            client.agent_env.speculate("env-1", [{"command": "true"}] * 17)


if __name__ == "__main__":
    unittest.main()
