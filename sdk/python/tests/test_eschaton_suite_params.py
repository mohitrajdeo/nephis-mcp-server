import sys
from pathlib import Path

tests_dir = Path(__file__).resolve().parent
sys.path.insert(0, str(tests_dir.parent))
sys.path.insert(0, str(tests_dir))

from eschaton import EschatonClient


class CapturingClient(EschatonClient):
    """Test double: records the outgoing payload instead of making HTTP calls."""

    def __init__(self):
        super().__init__(base_url="http://127.0.0.1:1", api_key="test-key")
        self.bodies = []

    def _request(self, method, path, body=None, idempotency_key=None):
        self.bodies.append(body or {})
        return {"captured": True}


def test_execute_uses_default_suite_without_nameerror():
    client = CapturingClient()
    result = client.execute("print(1)", language_id=204)
    assert result == {"captured": True}
    assert client.bodies[0]["suite"] == "Apex"


def test_execute_suite_honours_explicit_suite():
    client = CapturingClient()
    client.execute_suite("int main(){}", language_id=202, suite="Complexity")
    assert client.bodies[0]["suite"] == "Complexity"


def test_batch_execute_uses_default_suite():
    client = CapturingClient()
    client.batch_execute("print(1)", [{"id": 1, "stdin": ""}], language_id=204)
    assert client.bodies[0]["suite"] == "Apex"


def test_specialised_helpers_send_their_suites():
    client = CapturingClient()
    client.complexity_profile("int main(){}", language_id=202)
    client.sanitize_check("int main(){}", language_id=202)
    assert [body["suite"] for body in client.bodies] == ["Complexity", "Sanitizer"]
