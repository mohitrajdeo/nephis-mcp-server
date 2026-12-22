import sys
from pathlib import Path

tests_dir = Path(__file__).resolve().parent
sys.path.insert(0, str(tests_dir.parent))

from eschaton import EschatonClient


class FakeThanaton:
    def __init__(self):
        self.calls = []

    def run_code(self, code, language="python"):
        self.calls.append((code, language))
        return {"stdout": "vm-ok", "stderr": "", "exit_code": 0, "duration_ms": 12}


class FakeMnemon:
    def __init__(self):
        self.calls = []

    def query(self, tenant_id, sql):
        self.calls.append((tenant_id, sql))
        return {"rows": [{"ok": True}]}


def client_with_verdict(verdict):
    client = EschatonClient(base_url="http://localhost", api_key="esk_test")
    client.preflight_check = lambda source_code, language_id=71: verdict
    return client


def test_blocked_source_routes_to_thanaton_microvm():
    client = client_with_verdict({
        "allowed": False,
        "verdict": "blocked",
        "blocked_reason": "os module is not supported in-process",
        "recommended_backend": "thanaton_microvm",
    })
    thanaton = FakeThanaton()
    result = client.execute_routed("import os\nprint(os.getcwd())", 204, thanaton_client=thanaton)

    assert result["routed_to"] == "thanaton_sandbox"
    assert result["result"]["stdout"] == "vm-ok"
    assert thanaton.calls == [("import os\nprint(os.getcwd())", "python")]


def test_dbms_backend_mnemon_routes_to_real_database():
    client = client_with_verdict({"allowed": True, "verdict": "allowed", "recommended_backend": "eschaton"})
    mnemon = FakeMnemon()
    result = client.execute_routed(
        "SELECT 1",
        suite="DBMS",
        db_backend="mnemon",
        tenant_id="tenant-1",
        mnemon_client=mnemon,
    )

    assert result["routed_to"] == "mnemon"
    assert result["result"] == {"rows": [{"ok": True}]}
    assert mnemon.calls == [("tenant-1", "SELECT 1")]


def test_allowed_source_stays_in_eschaton():
    client = client_with_verdict({"allowed": True, "verdict": "allowed", "recommended_backend": "eschaton"})
    calls = []
    client.execute_suite = lambda **kwargs: calls.append(kwargs) or {"Results": [{"passed": True}]}

    result = client.execute_routed("print(42)", 204, suite="Void")

    assert result["routed_to"] == "eschaton"
    assert result["result"] == {"Results": [{"passed": True}]}
    assert calls[0]["suite"] == "Void"
