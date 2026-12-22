import sys
from pathlib import Path

tests_dir = Path(__file__).resolve().parent
sys.path.insert(0, str(tests_dir.parent))

from nephis import NephisClient


class CapturingClient(NephisClient):
    def __init__(self):
        super().__init__(base_url="http://127.0.0.1:1", api_key="test-key")
        self.calls = []

    def _request(self, method, path, body=None):
        self.calls.append((method, path, body))
        return {"events": [], "count": 0, "source": "thanaton-control-plane/postgres"}


def test_get_events_uses_gateway_route_and_preserves_response():
    client = CapturingClient()
    result = client.get_events(target="proj-1", limit=10)
    method, path, body = client.calls[0]
    assert method == "GET"
    assert path.startswith("/v1/events?")
    assert "target=proj-1" in path
    assert "limit=10" in path
    assert result["source"] == "thanaton-control-plane/postgres"
    assert result["events"] == []


def test_get_events_does_not_invent_a_target():
    client = CapturingClient()
    client.get_events()
    assert "target=" not in client.calls[0][1]
