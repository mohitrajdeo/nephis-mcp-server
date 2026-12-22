import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from nephis.client import Client as NephisClient
from thanaton.client import Client as ThanatonClient


class _AsyncGradeHandler(BaseHTTPRequestHandler):
    jobs = {}
    calls = []

    def log_message(self, format, *args):
        pass

    def _send_json(self, status, data, headers=None):
        raw = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
        self.__class__.calls.append(("POST", self.path, body))
        if self.path.endswith("/grade?mode=async") or body.get("async") is True:
            job_id = "grade-job-9001"
            self.__class__.jobs[job_id] = {"polls": 0}
            self._send_json(
                202,
                {
                    "job_id": job_id,
                    "lab_id": "lab-exam-1",
                    "branch": "student-7",
                    "status": "queued",
                    "poll_url": "/api/v1/labs/lab-exam-1/branches/student-7/grade/grade-job-9001",
                    "stream_url": "/api/v1/labs/lab-exam-1/branches/student-7/grade/grade-job-9001/stream",
                },
                headers={"Location": "/api/v1/labs/lab-exam-1/branches/student-7/grade/grade-job-9001"},
            )
            return
        self._send_json(200, {"lab_id": "lab-exam-1", "branch": "student-7", "passed": True, "score": 100})

    def do_GET(self):
        self.__class__.calls.append(("GET", self.path, None))
        if self.path.endswith("/grade/grade-job-9001"):
            st = self.__class__.jobs.setdefault("grade-job-9001", {"polls": 0})
            st["polls"] += 1
            if st["polls"] == 1:
                self._send_json(200, {"job_id": "grade-job-9001", "status": "running"})
            else:
                self._send_json(
                    200,
                    {
                        "job_id": "grade-job-9001",
                        "lab_id": "lab-exam-1",
                        "branch": "student-7",
                        "status": "completed",
                        "result": {"passed": True, "score": 100, "passed_checks": 4, "total_checks": 4},
                    },
                )
            return
        self._send_json(404, {"error": "not_found"})


class TestAsyncGradeSDK(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _AsyncGradeHandler.jobs = {}
        _AsyncGradeHandler.calls = []
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _AsyncGradeHandler)
        cls.base_url = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def test_nephis_client_async_grade_and_wait(self):
        client = NephisClient(api_key="nephis_live_test", base_url=self.base_url)
        enq = client.grade_lab_branch("lab-exam-1", "student-7", command="pytest -q", async_mode=True)
        self.assertEqual(enq["job_id"], "grade-job-9001")
        self.assertEqual(enq["status"], "queued")

        job = client.wait_for_grade_job("lab-exam-1", "student-7", enq["job_id"], poll_interval=0.05, timeout=5.0)
        self.assertEqual(job["status"], "completed")
        self.assertTrue(job["result"]["passed"])

    def test_thanaton_client_async_grade_and_poll(self):
        client = ThanatonClient(api_key="thn_live_test", base_url=self.base_url)
        enq = client.grade_lab_branch("lab-exam-1", "student-7", command="pytest -q", mode="async")
        self.assertEqual(enq["job_id"], "grade-job-9001")

        first = client.get_grade_job("lab-exam-1", "student-7", enq["job_id"])
        self.assertEqual(first["status"], "running")
        second = client.get_grade_job("lab-exam-1", "student-7", enq["job_id"])
        self.assertEqual(second["status"], "completed")

        with self.assertRaises(ValueError):
            client.get_grade_job("lab-exam-1", "student-7", "")


if __name__ == "__main__":
    unittest.main()
