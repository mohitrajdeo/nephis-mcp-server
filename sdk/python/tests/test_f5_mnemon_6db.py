import importlib.machinery
import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import MagicMock, patch

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
SDK_PY_DIR = REPO_ROOT / "sdk" / "python"
if str(SDK_PY_DIR) not in sys.path:
    sys.path.insert(0, str(SDK_PY_DIR))

# Provide minimal stub for sibling nephis._obs only when absent in an isolated zip pack
try:
    import nephis._obs  # noqa: F401
except ModuleNotFoundError:
    nephis_mod = types.ModuleType("nephis")
    obs_mod = types.ModuleType("nephis._obs")
    obs_mod.attach_warnings = lambda data, warnings: data
    obs_mod.emit_debug_event = lambda *a, **kw: None
    obs_mod.extract_error_fields = lambda resp: {}
    obs_mod.extract_warnings = lambda resp: []
    obs_mod.generate_request_id = lambda prefix="req": f"{prefix}-test-1234"
    obs_mod.get_header_ci = lambda headers, key: next(
        (v for k, v in (headers or {}).items() if k.lower() == key.lower()), None
    )
    obs_mod.remediation_for_status = lambda status: ""
    nephis_mod._obs = obs_mod
    sys.modules["nephis"] = nephis_mod
    sys.modules["nephis._obs"] = obs_mod

from mnemon.client import MnemonClient, assert_isolation_mode, normalize_isolation_mode


def _mock_response(data, status_code=201):
    resp = MagicMock()
    resp.ok = 200 <= status_code < 300
    resp.status_code = status_code
    resp.headers = {"X-Request-ID": "mnemon-test-1234"}
    resp.json.return_value = data
    resp.text = str(data)
    return resp


class TestF5PythonSDK6DBBranching(unittest.TestCase):
    def test_isolation_mode_normalization(self):
        self.assertIsNone(normalize_isolation_mode(None))
        self.assertEqual(normalize_isolation_mode("logical"), "logical")
        self.assertEqual(normalize_isolation_mode("database"), "logical")
        self.assertEqual(normalize_isolation_mode("PROCESS"), "process")
        assert_isolation_mode("database")
        with self.assertRaises(ValueError):
            normalize_isolation_mode("microvm")

    def test_branch_database_routes_all_6_engines(self):
        client = MnemonClient(api_url="https://db.example.test", api_key="test-key")
        cases = [
            ("postgres", "/v1/tenants/branch", "tenant_id", "postgres"),
            ("postgresql", "/v1/tenants/branch", "tenant_id", "postgres"),
            ("mysql", "/v1/tenants/branch", "tenant_id", "mysql"),
            ("mariadb", "/v1/tenants/branch", "tenant_id", "mysql"),
            ("mongodb", "/v1/mongodb/tenants/branch", "parent_tenant", None),
            ("redis", "/v1/redis/tenants/branch", "parent_tenant", None),
            ("sqlite", "/v1/sqlite/tenants/branch", "parent_tenant", None),
            ("qdrant", "/v1/qdrant/tenants/branch", "parent_tenant", None),
        ]
        for engine, expected_path, parent_key, expected_engine in cases:
            with self.subTest(engine=engine):
                with patch.object(
                    client,
                    "_send",
                    return_value=_mock_response({"branch_id": "br-1", "isolation_mode": "logical"}),
                ) as mock_send:
                    res = client.branch_database(
                        tenant_id="ten-1",
                        new_branch="br-1",
                        engine=engine,
                        isolation_mode="database",
                    )
                    self.assertEqual(res["branch_id"], "br-1")
                    method, url = mock_send.call_args[0][:2]
                    kwargs = mock_send.call_args[1]
                    self.assertEqual(method, "POST")
                    self.assertEqual(url, f"https://db.example.test{expected_path}")
                    self.assertEqual(kwargs["json"][parent_key], "ten-1")
                    self.assertEqual(kwargs["json"]["new_branch"], "br-1")
                    self.assertEqual(kwargs["json"]["isolation_mode"], "logical")
                    if expected_engine is not None:
                        self.assertEqual(kwargs["json"]["engine"], expected_engine)
                    self.assertIn("Idempotency-Key", kwargs["headers"])

    def test_branch_database_rejects_unknown_engine(self):
        client = MnemonClient(api_url="https://db.example.test", api_key="test-key")
        with self.assertRaises(ValueError):
            client.branch_database("ten-1", "br-1", engine="oracle")

    def test_create_project_branch_sends_idempotency_and_normalizes_database(self):
        client = MnemonClient(api_url="https://db.example.test", api_key="test-key")
        with patch.object(
            client,
            "_send",
            return_value=_mock_response({"branch_id": "br_proj_dev", "isolation_mode": "logical"}),
        ) as mock_send:
            client.create_project_branch("proj-1", name="dev", isolation_mode="database")
            kwargs = mock_send.call_args[1]
            self.assertEqual(kwargs["json"]["isolation_mode"], "logical")
            self.assertIn("Idempotency-Key", kwargs["headers"])

    def test_cli_launcher_matches_all_6_engine_branch_paths(self):
        cli_path = REPO_ROOT / "cli" / "mnemon"
        # Stub _cli_util if not present in isolated zip pack
        if "_cli_util" not in sys.modules:
            util_mod = types.ModuleType("_cli_util")
            util_mod.extract_global_flags = lambda argv, keep_json=True: (argv, {})
            sys.modules["_cli_util"] = util_mod
        loader = importlib.machinery.SourceFileLoader("mnemon_cli_launcher", str(cli_path))
        spec = importlib.util.spec_from_loader(loader.name, loader)
        mod = importlib.util.module_from_spec(spec)
        loader.exec_module(mod)

        for p in (
            "/v1/tenants/branch",
            "/v1/mongodb/tenants/branch",
            "/v1/redis/tenants/branch",
            "/v1/sqlite/tenants/branch",
            "/v1/qdrant/tenants/branch",
            "/v1/projects/proj-123/branches",
        ):
            self.assertTrue(mod._is_branch_create_path(p), f"expected match for {p}")
        self.assertFalse(mod._is_branch_create_path("/v1/projects/proj-123/pooler"))

        rem, mode = mod.extract_isolation_mode(["branch", "t1", "b1", "--isolation-mode", "database"])
        self.assertEqual(rem, ["branch", "t1", "b1"])
        self.assertEqual(mode, "logical")


if __name__ == "__main__":
    unittest.main()
