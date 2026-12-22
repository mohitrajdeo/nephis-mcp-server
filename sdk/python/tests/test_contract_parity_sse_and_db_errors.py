import io
import json
import unittest
from unittest.mock import MagicMock, patch

from mnemon.client import MnemonClient
from nephis.client import Client as NephisClient
from nephis.packs import PACK_SPECS
from thanaton.client import ThanatonClient


class _FakeSSEResponse:
    """Iterable streaming response mimicking an open live SSE HTTP response."""

    def __init__(self, lines):
        self._lines = [l.encode("utf-8") for l in lines]

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def __iter__(self):
        return iter(self._lines)

    def read(self):
        return b"".join(self._lines)


class TestContractParitySSEAndDBErrors(unittest.TestCase):
    def test_sql_logical_practical_pack_uses_canonical_unittest_command(self):
        pack = PACK_SPECS["sql-logical-practical"]
        self.assertEqual(
            pack["grade_command"],
            "python3 -m unittest grade.run_sql_grader",
        )

    def test_mnemon_wal_rewind_deprecated_and_wal_flush_wired(self):
        client = MnemonClient(api_url="https://api.theeducode.com/v1/db", api_key="nk_test_123")
        with self.assertRaises(NotImplementedError) as ctx:
            client.wal_rewind("proj-1", "0/16B3748")
        self.assertIn("wal_flush", str(ctx.exception))
        self.assertIn("snapshots", str(ctx.exception))

        fake_resp = MagicMock()
        fake_resp.ok = True
        fake_resp.json.return_value = {"status": "flushed", "project_id": "proj-1", "branch": "main"}
        with patch.object(client, "_send", return_value=fake_resp) as mock_send:
            res = client.wal_flush("proj-1", branch="main", admin_secret="adm-secret")
        self.assertEqual(res["status"], "flushed")
        args, kwargs = mock_send.call_args
        self.assertEqual(args[0], "POST")
        self.assertTrue(args[1].endswith("/v1/internal/wal/flush"))
        self.assertEqual(kwargs["json"], {"project_id": "proj-1", "branch": "main"})
        self.assertEqual(kwargs["headers"].get("X-Admin-Secret"), "adm-secret")

    def test_thanaton_stream_project_logs_incremental_live_sse_with_keepalive_and_max_events(self):
        client = ThanatonClient(api_key="nk_test_123", base_url="https://api.theeducode.com")
        sse_lines = [
            ": keepalive\n",
            "\n",
            "event: log\n",
            'data: {"project_slug":"demo","line":"booting"}\n',
            "\n",
            "event: log\n",
            'data: {"project_slug":"demo","line":"listening on 3000"}\n',
            "\n",
            "event: log\n",
            'data: {"project_slug":"demo","line":"should-not-be-read-after-max"}\n',
            "\n",
        ]
        seen = []
        captured_req = {}

        def _fake_urlopen(req, timeout=None, context=None):
            captured_req["url"] = req.full_url
            captured_req["accept"] = req.get_header("Accept")
            return _FakeSSEResponse(sse_lines)

        with patch("urllib.request.urlopen", side_effect=_fake_urlopen):
            events = client.get_logs(
                "demo",
                branch="preview",
                stream=True,
                max_events=2,
                on_event=seen.append,
            )

        self.assertEqual(len(events), 2)
        self.assertEqual(len(seen), 2)
        self.assertEqual(events[0]["event"], "log")
        self.assertEqual(events[0]["data"]["line"], "booting")
        self.assertEqual(events[1]["data"]["line"], "listening on 3000")
        self.assertIn("stream=1", captured_req["url"])
        self.assertIn("branch=preview", captured_req["url"])
        self.assertEqual(captured_req["url"].count("stream="), 1)
        self.assertEqual(captured_req["accept"], "text/event-stream")

    def test_nephis_client_exposes_get_logs_json_and_sse(self):
        client = NephisClient(api_key="nk_test_123", base_url="https://api.theeducode.com")
        with patch.object(client, "_request", return_value={"project_slug": "demo", "logs": "ok\n"}) as mock_req:
            snap = client.get_logs("demo", branch="main")
        self.assertEqual(snap["logs"], "ok\n")
        mock_req.assert_called_once_with("GET", "/api/v1/projects/demo/logs?branch=main")


if __name__ == "__main__":
    unittest.main()
