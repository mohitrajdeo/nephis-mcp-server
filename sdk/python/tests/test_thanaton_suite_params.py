import sys
from pathlib import Path

tests_dir = Path(__file__).resolve().parent
sys.path.insert(0, str(tests_dir.parent))

from thanaton.client import Client


class CapturingClient(Client):
    """Records outgoing payloads without contacting a live endpoint."""

    def __init__(self):
        super().__init__(base_url="http://127.0.0.1:1", api_key="test-key")
        self.bodies = []

    def _request(self, method, path, body=None, **kwargs):
        self.bodies.append(body or {})
        return {"captured": True}


def test_execute_suite_accepts_suite_and_defaults_to_apex():
    client = CapturingClient()
    client.execute_suite("print(1)", language_id=204)
    client.execute_suite("print(2)", language_id=204, suite="Complexity")
    assert [body["suite"] for body in client.bodies] == ["Apex", "Complexity"]


def test_batch_execute_accepts_suite():
    client = CapturingClient()
    client.batch_execute("print(1)", [{"id": 1, "stdin": ""}], language_id=204, suite="Apex")
    assert client.bodies[0]["suite"] == "Apex"
