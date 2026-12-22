"""Offline unit tests for F1 Eschaton Judge0 Drop-In & Execution API 5-layer audit."""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "sdk" / "python"))

import types

if "nephis" not in sys.modules:
    try:
        import nephis._obs  # noqa: F401
    except ModuleNotFoundError:
        nephis_pkg = types.ModuleType("nephis")
        obs_mod = types.ModuleType("nephis._obs")
        obs_mod.attach_warnings = lambda parsed, warnings: None
        obs_mod.emit_debug_event = lambda hook, ev: hook(ev) if hook else None
        obs_mod.extract_error_fields = lambda code, body, headers=None, sent_request_id="", service="eschaton": {
            "request_id": sent_request_id,
            "error_code": f"HTTP_{code}",
            "retry_after": None,
            "remediation": "",
            "warnings": [],
        }
        obs_mod.extract_warnings = lambda headers=None, body=None: []
        obs_mod.generate_request_id = lambda prefix="eschaton": f"{prefix}-test-req"
        obs_mod.get_header_ci = lambda headers, key: next((v for k, v in (headers or {}).items() if k.lower() == key.lower()), "")
        obs_mod.remediation_for_status = lambda status, body="", service="eschaton": ""
        nephis_pkg._obs = obs_mod
        sys.modules["nephis"] = nephis_pkg
        sys.modules["nephis._obs"] = obs_mod

from eschaton.client import EschatonClient, EschatonError, _LANGUAGE_ALIASES, _resolve_language_id
from eschaton import cli as eschaton_cli


class _FakeHTTPResponse:
    def __init__(self, status: int, body: dict | list, headers: dict | None = None):
        self.status = status
        self._raw = json.dumps(body).encode("utf-8")
        self.headers = headers or {"X-Request-ID": "tr-test-123"}

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class TestPythonSDKFixes(unittest.TestCase):
    def setUp(self):
        self.client = EschatonClient(base_url="https://nephis.theeducode.com", api_key="esk_test_123")

    def test_language_aliases_cover_29_language_families(self):
        for alias, expected_id in [
            ("c", 201),
            ("cpp", 202),
            ("python", 204),
            ("java", 205),
            ("javascript", 63),
            ("typescript", 74),
            ("go", 209),
            ("rust", 210),
            ("csharp", 208),
            ("php", 211),
            ("bash", 212),
            ("sql", 213),
            ("sql_direct", 250),
            ("kotlin", 214),
            ("java_oracle", 215),
            ("ruby", 216),
            ("dart", 217),
            ("scala", 218),
            ("elixir", 219),
            ("r", 220),
            ("swift", 223),
        ]:
            self.assertEqual(_resolve_language_id(alias), expected_id, f"alias {alias}")
        self.assertNotIn("zig", _LANGUAGE_ALIASES)

    def test_expected_output_empty_string_is_preserved(self):
        captured = {}

        def fake_req(method, path, body=None, **kwargs):
            captured["method"] = method
            captured["path"] = path
            captured["body"] = body
            return {"Results": [{"passed": True, "stdout": ""}]}

        with mock.patch.object(self.client, "_request", side_effect=fake_req):
            self.client.dbms_eval("SELECT 1", schema_sql="", expected_output="")
            self.assertEqual(captured["body"]["test_cases"][0]["expected_output"], "")

            self.client.fileio_eval("pass", language_id="python", expected_output="")
            self.assertEqual(captured["body"]["language_id"], 204)
            self.assertEqual(captured["body"]["test_cases"][0]["expected_output"], "")

            self.client.special_judge("int main(){}", "int main(){}", language_id="cpp", checker_language_id="python")
            self.assertEqual(captured["body"]["language_id"], 202)
            self.assertEqual(captured["body"]["checker_language_id"], 204)

    def test_list_languages_only_falls_back_on_404(self):
        with mock.patch.object(
            self.client,
            "_request",
            side_effect=EschatonError("unauthorized", status_code=401),
        ) as m:
            with self.assertRaises(EschatonError) as ctx:
                self.client.list_languages()
            self.assertEqual(ctx.exception.status_code, 401)
            self.assertEqual(m.call_count, 1)

        with mock.patch.object(
            self.client,
            "_request",
            side_effect=[EschatonError("not found", status_code=404), [{"id": 204, "name": "Python"}]],
        ) as m:
            res = self.client.list_languages()
            self.assertEqual(len(res), 1)
            self.assertEqual(m.call_count, 2)

    def test_execute_routed_uses_thanaton_sandbox(self):
        fake_thanaton = mock.MagicMock()
        fake_thanaton.run_code.return_value = {"stdout": "ok", "exit_code": 0}
        with mock.patch.object(
            self.client,
            "preflight_check",
            return_value={
                "allowed": False,
                "verdict": "blocked",
                "recommended_backend": "thanaton_sandbox",
            },
        ):
            out = self.client.execute_routed("import os\nprint(1)", language_id="python", thanaton_client=fake_thanaton)
            self.assertEqual(out["routed_to"], "thanaton_sandbox")
            fake_thanaton.run_code.assert_called_once()

    def test_judge0_dropin_methods_and_memory_profile(self):
        calls = []

        def fake_req(method, path, body=None, **kwargs):
            calls.append((method, path, body))
            return {"token": "tok_1"}

        with mock.patch.object(self.client, "_request", side_effect=fake_req):
            self.client.memory_profile("int main(){}", language_id="cpp")
            self.client.submit_submission("print(1)", language_id="python", stdin="", wait=True)
            self.client.get_submission("tok_1", base64_encoded=True, fields="stdout,status")
            self.client.submit_batch([{"source_code": "print(1)", "language_id": "python"}], wait=False)
            self.client.get_batch_submissions(["tok_1", "tok_2"])
            self.client.list_statuses()
            self.client.about()

        self.assertEqual(calls[0][1], "/v1/execute")
        self.assertEqual(calls[0][2]["suite"], "MemoryProfile")
        self.assertEqual(calls[1][1], "/v1/submissions?base64_encoded=false&wait=true")
        self.assertEqual(calls[1][2]["language_id"], 204)
        self.assertEqual(calls[2][1], "/v1/submissions/tok_1?base64_encoded=true&fields=stdout,status")
        self.assertEqual(calls[3][1], "/v1/submissions/batch?base64_encoded=false&wait=false")
        self.assertEqual(calls[4][1], "/v1/submissions/batch?tokens=tok_1,tok_2&base64_encoded=false")
        self.assertEqual(calls[5][1], "/v1/statuses")
        self.assertEqual(calls[6][1], "/v1/about")


class TestCLIFixes(unittest.TestCase):
    def test_lang_and_ext_maps_remove_zig_224_and_add_missing_languages(self):
        self.assertNotIn("zig", eschaton_cli.LANG_MAP)
        self.assertNotIn(".zig", eschaton_cli.EXT_MAP)
        self.assertNotIn(224, eschaton_cli.LANG_MAP.values())
        for lang, lid in [("php", 211), ("dart", 217), ("scala", 218), ("elixir", 219), ("r", 220), ("swift", 223)]:
            self.assertEqual(eschaton_cli.LANG_MAP[lang], lid)

    def test_resolve_code_and_lang_handles_none_lang(self):
        args = argparse.Namespace(file=None, code="print(1)", lang=None)
        code, lang_id = eschaton_cli.resolve_code_and_lang(args)
        self.assertEqual(code, "print(1)")
        self.assertEqual(lang_id, 204)

    def test_cmd_complexity_normalizes_legacy_c_cpp_ids(self):
        captured = {}

        def fake_dispatch(payload, **kwargs):
            captured["payload"] = payload

        with mock.patch.object(eschaton_cli, "dispatch_suite_payload", side_effect=fake_dispatch):
            args = argparse.Namespace(file=None, code="int main(){}", lang="c++23", input="10", key="k", json=True)
            eschaton_cli.cmd_complexity(args)
            self.assertEqual(captured["payload"]["language_id"], 202)
            self.assertEqual(captured["payload"]["suite"], "Complexity")

    def test_cmd_special_judge_handles_none_checker_lang(self):
        captured = {}

        def fake_dispatch(payload, **kwargs):
            captured["payload"] = payload

        with mock.patch.object(eschaton_cli, "dispatch_suite_payload", side_effect=fake_dispatch):
            args = argparse.Namespace(
                file=None,
                code="int main(){}",
                lang="cpp",
                checker="int main(){}",
                checker_file=None,
                checker_lang=None,
                input="1",
                expected="1",
                key="k",
                json=True,
            )
            eschaton_cli.cmd_special_judge(args)
            self.assertEqual(captured["payload"]["checker_language_id"], 202)


class TestCrossLayerStaticContracts(unittest.TestCase):
    def test_stateless_eschaton_no_disk_or_db_persistence(self):
        judge0_go = (REPO_ROOT / "eschaton/brain/judge0.go").read_text(encoding="utf-8")
        self.assertNotIn("submissions.jsonl", judge0_go)
        self.assertNotIn("appendSynchronousJournalRecord", judge0_go)
        self.assertNotIn("lookupSubmissionFromJournal", judge0_go)

        jobs_queue_go = (REPO_ROOT / "nephis-gateway/jobs_queue.go").read_text(encoding="utf-8")
        self.assertNotIn('PutRecord("job"', jobs_queue_go)
        self.assertNotIn('GetRecord("job"', jobs_queue_go)

    def test_no_dropped_thanaton_microvm_returned_by_preflight(self):
        preflight_go = (REPO_ROOT / "nephis-gateway/preflight.go").read_text(encoding="utf-8")
        self.assertIn('"thanaton_sandbox"', preflight_go)
        self.assertNotIn('"thanaton_microvm"', preflight_go)

    def test_go_files_have_balanced_braces_and_valid_package(self):
        modified_go = [
            "eschaton/brain/judge0.go",
            "eschaton/brain/execute.go",
            "eschaton/brain/api_doc.go",
            "eschaton/brain/judge0_audit_test.go",
            "nephis-gateway/preflight.go",
            "nephis-gateway/jobs_queue.go",
            "nephis-gateway/execute_handlers.go",
            "nephis-gateway/f1_audit_test.go",
        ]
        for rel in modified_go:
            src = (REPO_ROOT / rel).read_text(encoding="utf-8")
            self.assertTrue(src.startswith("package main\n"), f"{rel} missing package main")
            # Proper single-pass Go lexical scan for strings, runes, raw strings, and comments
            curlies = 0
            parens = 0
            i = 0
            n = len(src)
            while i < n:
                ch = src[i]
                nxt = src[i + 1] if i + 1 < n else ""
                if ch == "/" and nxt == "/":
                    i += 2
                    while i < n and src[i] != "\n":
                        i += 1
                    continue
                if ch == "/" and nxt == "*":
                    i += 2
                    while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                        i += 1
                    i += 2
                    continue
                if ch == "`":
                    i += 1
                    while i < n and src[i] != "`":
                        i += 1
                    i += 1
                    continue
                if ch == '"' or ch == "'":
                    quote = ch
                    i += 1
                    while i < n:
                        if src[i] == "\\":
                            i += 2
                            continue
                        if src[i] == quote:
                            i += 1
                            break
                        i += 1
                    continue
                if ch == "{":
                    curlies += 1
                elif ch == "}":
                    curlies -= 1
                elif ch == "(":
                    parens += 1
                elif ch == ")":
                    parens -= 1
                self.assertGreaterEqual(curlies, 0, f"{rel}: negative curly depth at offset {i}")
                self.assertGreaterEqual(parens, 0, f"{rel}: negative paren depth at offset {i}")
                i += 1
            self.assertEqual(curlies, 0, f"{rel}: unbalanced curly braces ({curlies})")
            self.assertEqual(parens, 0, f"{rel}: unbalanced parens ({parens})")

    def test_portal_fixes_in_place(self):
        pg = (REPO_ROOT / "new-portal-v2/eschaton/src/app/playground/page.tsx").read_text(encoding="utf-8")
        self.assertNotIn("l.name.split('')[0]", pg)
        self.assertIn("l.name.split(' ')[0]", pg)
        self.assertIn("/playground/fork-lab?grant=", pg)

        piston = (REPO_ROOT / "new-portal-v2/eschaton/src/app/compare/piston/page.tsx").read_text(encoding="utf-8")
        self.assertNotIn('"suite": "Void"', piston)

        apex = (REPO_ROOT / "new-portal-v2/eschaton/src/app/playground/apex/page.tsx").read_text(encoding="utf-8")
        self.assertIn("Array.isArray(", apex)


if __name__ == "__main__":
    unittest.main()
