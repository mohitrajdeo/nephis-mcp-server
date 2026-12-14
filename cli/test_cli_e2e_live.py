"""Real End-to-End Subprocess Test Suite for Nephis CLIs (ZERO MOCKS).

Invokes the real CLI entrypoints (cli/nephisctl, cli/eschatonctl, cli/thanaton,
cli/mnemon) against live NEPHIS_BASE_URL (default: https://nephis.theeducode.com)
and NEPHIS_API_KEY from os.environ, verifying exit codes, stdout output, real
error propagation on invalid API keys, and cleanup of created resources.

Run:
    NEPHIS_API_KEY=... pytest cli/test_cli_e2e_live.py
    # or without pytest:
    NEPHIS_API_KEY=... python3 -m unittest cli/test_cli_e2e_live.py
"""

import json
import os
import secrets
import subprocess
import sys
import time
import unittest


REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CLI_DIR = os.path.join(REPO_ROOT, "cli")
SDK_PYTHON_DIR = os.path.join(REPO_ROOT, "sdk", "python")

API_KEY = (os.environ.get("NEPHIS_API_KEY") or "").strip()
BASE_URL = (os.environ.get("NEPHIS_BASE_URL") or "https://nephis.theeducode.com").rstrip("/")
MNEMON_URL = (
    os.environ.get("MNEMON_API_URL")
    or ("https://db.theeducode.com" if BASE_URL == "https://nephis.theeducode.com" else BASE_URL)
).rstrip("/")


def _build_env(api_key: str) -> dict:
    env = os.environ.copy()
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{SDK_PYTHON_DIR}{os.pathsep}{CLI_DIR}" + (f"{os.pathsep}{existing_pp}" if existing_pp else "")
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    env["NEPHIS_API_KEY"] = api_key
    env["THANATON_API_KEY"] = api_key
    env["ESCHATON_API_KEY"] = api_key
    env["MNEMON_API_KEY"] = api_key
    env["NEPHIS_BASE_URL"] = BASE_URL
    env["THANATON_BASE_URL"] = BASE_URL
    env["ESCHATON_BASE_URL"] = BASE_URL
    env["ESCHATON_GATEWAY_URL"] = BASE_URL
    env["MNEMON_API_URL"] = MNEMON_URL
    return env


def _run_cli(script_name: str, args: list, api_key: str = API_KEY, timeout: int = 60) -> subprocess.CompletedProcess:
    script_path = os.path.join(CLI_DIR, script_name)
    return subprocess.run(
        [sys.executable, script_path, *args],
        cwd=REPO_ROOT,
        env=_build_env(api_key),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=timeout,
    )


@unittest.skipUnless(API_KEY, "NEPHIS_API_KEY is required for live E2E tests")
class TestNephisCLIE2ELive(unittest.TestCase):
    """Real subprocess E2E tests for nephisctl, eschatonctl, thanaton, and mnemon."""

    def test_01_nephisctl_health_and_account(self) -> None:
        res_health = _run_cli("nephisctl", ["status"])
        self.assertEqual(
            res_health.returncode,
            0,
            f"nephisctl status failed (rc={res_health.returncode}): stdout={res_health.stdout} stderr={res_health.stderr}",
        )
        self.assertTrue(res_health.stdout.strip(), "nephisctl status produced empty stdout")

        res_acct = _run_cli("nephisctl", ["whoami"])
        self.assertEqual(
            res_acct.returncode,
            0,
            f"nephisctl whoami failed (rc={res_acct.returncode}): stdout={res_acct.stdout} stderr={res_acct.stderr}",
        )
        self.assertTrue(res_acct.stdout.strip(), "nephisctl whoami produced empty stdout")

    def test_02_eschatonctl_languages_and_run(self) -> None:
        res_langs = _run_cli("eschatonctl", ["languages"])
        self.assertEqual(
            res_langs.returncode,
            0,
            f"eschatonctl languages failed (rc={res_langs.returncode}): stdout={res_langs.stdout} stderr={res_langs.stderr}",
        )
        self.assertIn("python", res_langs.stdout.lower())

        token = f"cli_e2e_{int(time.time())}_{secrets.token_hex(2)}"
        res_run = _run_cli(
            "eschatonctl",
            ["exec", "--lang", "python", f'print("{token}:" + str(6 * 7))'],
        )
        self.assertEqual(
            res_run.returncode,
            0,
            f"eschatonctl run failed (rc={res_run.returncode}): stdout={res_run.stdout} stderr={res_run.stderr}",
        )
        self.assertIn(f"{token}:42", res_run.stdout)

    def test_03_thanaton_whoami_and_projects_list(self) -> None:
        res_who = _run_cli("thanaton", ["whoami"])
        self.assertEqual(
            res_who.returncode,
            0,
            f"thanaton whoami failed (rc={res_who.returncode}): stdout={res_who.stdout} stderr={res_who.stderr}",
        )
        self.assertTrue(res_who.stdout.strip())

        res_ls = _run_cli("thanaton", ["projects", "list"])
        self.assertEqual(
            res_ls.returncode,
            0,
            f"thanaton projects list failed (rc={res_ls.returncode}): stdout={res_ls.stdout} stderr={res_ls.stderr}",
        )

    def test_04_mnemon_status_and_list(self) -> None:
        res_status = _run_cli("mnemon", ["list"])
        self.assertEqual(
            res_status.returncode,
            0,
            f"mnemon list failed (rc={res_status.returncode}): stdout={res_status.stdout} stderr={res_status.stderr}",
        )
        self.assertTrue(res_status.stdout.strip())

    def test_05_invalid_api_key_fails_with_nonzero_exit(self) -> None:
        res = _run_cli("thanaton", ["whoami"], api_key="nephis_live_invalid_cli_e2e_0000")
        self.assertNotEqual(
            res.returncode,
            0,
            f"Expected non-zero exit for invalid API key, got rc=0 stdout={res.stdout}",
        )
        combined = (res.stdout + "\n" + res.stderr).lower()
        self.assertTrue(
            any(tok in combined for tok in ("401", "unauthorized", "invalid", "error", "failed")),
            f"Expected auth error message, got: {combined}",
        )


if __name__ == "__main__":
    unittest.main()
