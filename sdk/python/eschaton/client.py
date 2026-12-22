"""
Eschaton Python SDK: Untrusted Code Execution, In-Memory AST Safety, and
Evaluation Suites for Competitive Programming, AI Agents, and Educational Platforms.
"""

import json
import os
import ssl
import time
import urllib.error
import urllib.request
import uuid
from typing import Any, Callable, Dict, List, Optional, Union
from nephis.retry import RetryConfig, should_retry_http_status, is_method_retryable, compute_retry_delay
from dataclasses import dataclass
from nephis._obs import (
    attach_warnings,
    build_safe_url,
    emit_debug_event,
    extract_error_fields,
    extract_warnings,
    generate_request_id,
    get_header_ci,
    remediation_for_status,
)

def _build_ssl_context() -> ssl.SSLContext:
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context()


_DEFAULT_SSL_CTX = _build_ssl_context()


class EschatonError(Exception):
    """Base exception for all Eschaton API errors."""
    def __init__(
        self,
        message: str,
        status_code: Optional[int] = None,
        response_body: Optional[str] = None,
        request_id: str = "",
        error_code: str = "",
        retry_after: Optional[int] = None,
        remediation: str = "",
        service: str = "eschaton",
        warnings: Optional[List[str]] = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.response_body = response_body
        self.request_id = request_id or ""
        self.error_code = error_code or ""
        self.retry_after = retry_after
        self.service = service or "eschaton"
        self.remediation = remediation or remediation_for_status(status_code, response_body or "", service="eschaton")
        self.warnings = list(warnings) if warnings else []


ESCHATON_VALIDATION_ERROR_CODES = frozenset({
    "VOID_ENTRYPOINT_REQUIRED",
    "VOID_UNSUPPORTED_LANGUAGE",
    "TEST_CASES_REQUIRED",
    "CHECKER_CODE_REQUIRED",
    "UNSUPPORTED_CHECKER_LANGUAGE",
    "INVALID_DBMS_BACKEND",
    "INVALID_SUITE",
    "SUITE_UNSUPPORTED_LANGUAGE",
    "LIMIT_EXCEEDED",
    "INVALID_JSON",
    "MISSING_SOURCE_CODE",
    "PAYLOAD_TOO_LARGE",
    "EXAM_SNAPSHOT_CONFLICT",
    "EXAM_SNAPSHOT_UNAVAILABLE",
})


class EschatonValidationError(EschatonError):
    """Structured 4xx/validation error returned by Eschaton (0 CR charged)."""

    def __init__(
        self,
        code: str,
        message: str,
        hint: str = "",
        status_code: int = 400,
        response_body: Optional[str] = None,
        request_id: str = "",
        retry_after: Optional[int] = None,
        remediation: str = "",
        service: str = "eschaton",
        warnings: Optional[List[str]] = None,
    ):
        super().__init__(
            message=message,
            status_code=status_code,
            response_body=response_body,
            request_id=request_id,
            error_code=code,
            retry_after=retry_after,
            remediation=remediation or hint,
            service=service,
            warnings=warnings,
        )
        self.code = code
        self.hint = hint


@dataclass
class TestCaseResult:
    """Canonical 10+ field per-testcase result returned by Eschaton."""

    id: Union[int, str]
    test_case_id: int
    stdin: str = ""
    expected_output: Optional[str] = None
    actual_output: str = ""
    stdout: str = ""
    stderr: str = ""
    compile_output: str = ""
    status: str = ""
    status_id: int = 0
    exit_code: Optional[int] = None
    execution_time_ms: Optional[float] = None
    memory_kb: Optional[int] = None
    time: Optional[float] = None
    memory: Optional[int] = None
    passed: bool = False

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "TestCaseResult":
        raw_tc_id = data.get("test_case_id", data.get("id", 0))
        try:
            tc_id_int = int(raw_tc_id)
        except (TypeError, ValueError):
            tc_id_int = 0
        raw_status = data.get("status", "")
        if isinstance(raw_status, dict):
            status_str = str(raw_status.get("description") or raw_status.get("name") or "")
            status_id = int(data.get("status_id") or raw_status.get("id") or 0)
        else:
            status_str = str(raw_status or "")
            status_id = int(data.get("status_id") or 0)
        raw_exit = data.get("exit_code")
        exit_code = None if raw_exit is None else int(raw_exit)
        return cls(
            id=data.get("id", tc_id_int),
            test_case_id=tc_id_int,
            stdin=str(data.get("stdin") or ""),
            expected_output=data.get("expected_output"),
            actual_output=str(data.get("actual_output") if data.get("actual_output") is not None else (data.get("stdout") or "")),
            stdout=str(data.get("stdout") or ""),
            stderr=str(data.get("stderr") or ""),
            compile_output=str(data.get("compile_output") or ""),
            status=status_str,
            status_id=status_id,
            exit_code=exit_code,
            execution_time_ms=data.get("execution_time_ms"),
            memory_kb=data.get("memory_kb"),
            time=data.get("time"),
            memory=data.get("memory"),
            passed=bool(data.get("passed", False)),
        )


_LANGUAGE_ALIASES: Dict[str, int] = {
    "c": 201,
    "cpp": 202,
    "c++": 202,
    "python": 204,
    "python3": 204,
    "py": 204,
    "java": 205,
    "javascript": 63,
    "js": 63,
    "node": 63,
    "nodejs": 63,
    "typescript": 74,
    "ts": 74,
    "go": 209,
    "golang": 209,
    "rust": 210,
    "rs": 210,
    "csharp": 208,
    "cs": 208,
    "c#": 208,
    "php": 211,
    "ruby": 216,
    "rb": 216,
    "bash": 212,
    "sh": 212,
    "shell": 212,
    "kotlin": 214,
    "kt": 214,
    "swift": 223,
    "dart": 217,
    "scala": 218,
    "elixir": 219,
    "ex": 219,
    "r": 220,
    "sql": 213,
    "sql_direct": 250,
    "java_oracle": 215,
}


def _resolve_language_id(language_id: Union[int, str]) -> int:
    if isinstance(language_id, bool):
        raise ValueError("language_id must be a positive integer or known language name, not bool")
    if isinstance(language_id, int):
        if language_id <= 0:
            raise ValueError(f"language_id must be a positive integer, got {language_id}")
        return language_id
    if isinstance(language_id, str):
        cleaned = language_id.strip().lower()
        if cleaned.isdigit():
            val = int(cleaned)
            if val <= 0:
                raise ValueError(f"language_id must be a positive integer, got {language_id}")
            return val
        if cleaned in _LANGUAGE_ALIASES:
            return _LANGUAGE_ALIASES[cleaned]
        raise ValueError(
            f"Unsupported language_id {language_id!r}. Pass an integer ID (e.g. 204 for Python) "
            f"or one of: {', '.join(sorted(_LANGUAGE_ALIASES))}"
        )
    raise ValueError(f"language_id must be int or str, got {type(language_id).__name__}")


class EschatonClient:
    """Dedicated code execution and assessment client.
    
    Provides direct access to:
      - synchronous code execution through the provider's available compilers
      - evaluation suites (Apex, Void, Complexity, Sanitizer, etc.)
      - AST preflight safety analysis through the provider API
      - ephemeral DBMS schema injection and custom competitive programming checkers
    """

    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout: float = 120.0,
        request_id: Optional[str] = None,
        debug_hook: Optional[Callable[[Dict[str, Any]], None]] = None,
        retry_config: Optional[RetryConfig] = None,
    ):
        env_url = os.environ.get("ESCHATON_GATEWAY_URL") or os.environ.get("NEPHIS_BASE_URL") or "https://nephis.theeducode.com"
        self.base_url = (base_url or env_url).rstrip("/")
        self.api_key = (
            api_key
            or os.environ.get("ESCHATON_API_KEY")
            or os.environ.get("NEPHIS_API_KEY")
        )
        self.timeout = timeout
        self.default_request_id = request_id
        self.debug_hook = debug_hook
        self.last_request_id: str = ""
        self.last_warnings: List[str] = []
        self.retry_config: RetryConfig = retry_config or RetryConfig()

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
        request_id: Optional[str] = None,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> Any:
        if not self.api_key:
            raise EschatonError(
                "Set ESCHATON_API_KEY or pass api_key when creating EschatonClient.",
                status_code=401,
                error_code="MISSING_API_KEY",
                service="eschaton",
            )
        url = build_safe_url(self.base_url, path)
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (compatible; Eschaton-Python-SDK/1.0)",
            "Authorization": f"Bearer {self.api_key}",
            "X-API-Key": self.api_key,
        }
        if extra_headers:
            headers.update(extra_headers)
        sent_req_id = (
            request_id
            or get_header_ci(headers, "X-Request-ID")
            or getattr(self, "default_request_id", None)
            or generate_request_id("eschaton")
        )
        headers["X-Request-ID"] = sent_req_id
        self.last_request_id = sent_req_id
        self.last_warnings = []
        _explicit_empty_idem = any(
            k.lower() == "idempotency-key" and not str(v).strip()
            for k, v in (extra_headers or {}).items()
        )
        if _explicit_empty_idem:
            for k in list(headers.keys()):
                if k.lower() == "idempotency-key":
                    del headers[k]
        elif method.upper() == "POST" and not get_header_ci(headers, "Idempotency-Key"):
            headers["Idempotency-Key"] = idempotency_key or str(uuid.uuid4())

        retry_cfg = getattr(self, "retry_config", None) or RetryConfig()
        max_attempts = max(1, int(retry_cfg.max_retries) + 1)
        last_error = None
        for attempt in range(max_attempts):
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            started = time.monotonic()
            emit_debug_event(
                getattr(self, "debug_hook", None),
                {"phase": "request", "service": "eschaton", "method": method.upper(), "url": url, "request_id": sent_req_id, "attempt": attempt + 1},
            )
            try:
                with urllib.request.urlopen(req, timeout=self.timeout, context=_DEFAULT_SSL_CTX) as resp:
                    duration_ms = int((time.monotonic() - started) * 1000)
                    resp_req_id = get_header_ci(resp.headers, "X-Request-ID") or sent_req_id
                    self.last_request_id = resp_req_id
                    resp_bytes = resp.read()
                    parsed = json.loads(resp_bytes.decode("utf-8")) if resp_bytes else {}
                    warnings = extract_warnings(headers=resp.headers, body=parsed)
                    self.last_warnings = warnings
                    attach_warnings(parsed, warnings)
                    emit_debug_event(
                        getattr(self, "debug_hook", None),
                        {"phase": "response", "service": "eschaton", "method": method.upper(), "url": url, "status_code": resp.status, "duration_ms": duration_ms, "request_id": resp_req_id, "warnings": warnings},
                    )
                    return parsed
            except urllib.error.HTTPError as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                err_body = e.read().decode("utf-8", errors="replace")
                info = extract_error_fields(e.code, err_body, headers=e.headers, sent_request_id=sent_req_id, service="eschaton")
                req_id = info["request_id"]
                self.last_request_id = req_id
                self.last_warnings = info["warnings"]
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {"phase": "error", "service": "eschaton", "method": method.upper(), "url": url, "status_code": e.code, "duration_ms": duration_ms, "request_id": req_id, "error_code": info["error_code"], "warnings": info["warnings"]},
                )
                trace_part = f" [request_id={req_id}]" if req_id else ""
                err_code_str = str(info.get("error_code") or "")
                err_hint = str(info.get("hint") or "")
                err_msg = str(info.get("message") or err_body)
                if e.code == 400 or err_code_str in ESCHATON_VALIDATION_ERROR_CODES:
                    raise EschatonValidationError(
                        code=err_code_str or f"HTTP_{e.code}",
                        message=err_msg,
                        hint=err_hint,
                        status_code=e.code,
                        response_body=err_body,
                        request_id=req_id,
                        retry_after=info["retry_after"],
                        remediation=info["remediation"],
                        service="eschaton",
                        warnings=info["warnings"],
                    ) from e
                last_error = EschatonError(
                    f"Eschaton API error [{e.code}]{trace_part}: {err_body}",
                    status_code=e.code,
                    response_body=err_body,
                    request_id=req_id,
                    error_code=err_code_str,
                    retry_after=info["retry_after"],
                    remediation=info["remediation"],
                    service="eschaton",
                    warnings=info["warnings"],
                )
                delay = (
                    None
                    if e.code in (501, 507)
                    else should_retry_http_status(
                        e.code,
                        method,
                        headers,
                        attempt,
                        config=retry_cfg,
                        retry_after=(get_header_ci(e.headers, "Retry-After") if e.headers else None) or info["retry_after"],
                    )
                )
                if delay is not None:
                    retry_cfg.sleep_fn(delay)
                    continue
                raise last_error from e
            except (urllib.error.URLError, TimeoutError) as e:
                duration_ms = int((time.monotonic() - started) * 1000)
                reason = getattr(e, "reason", str(e))
                is_to = isinstance(e, TimeoutError) or "timed out" in str(reason).lower()
                err_code = "REQUEST_TIMEOUT" if is_to else "CONNECTION_ERROR"
                emit_debug_event(
                    getattr(self, "debug_hook", None),
                    {"phase": "error", "service": "eschaton", "method": method.upper(), "url": url, "status_code": 0, "duration_ms": duration_ms, "request_id": sent_req_id, "error_code": err_code},
                )
                last_error = EschatonError(
                    f"Failed to connect to Eschaton engine at {url}: {reason}",
                    status_code=0,
                    request_id=sent_req_id,
                    error_code=err_code,
                    service="eschaton",
                )
                if not is_to and attempt < retry_cfg.max_retries and is_method_retryable(method, headers):
                    delay = compute_retry_delay(attempt, config=retry_cfg)
                    if delay is not None:
                        retry_cfg.sleep_fn(delay)
                        continue
                raise last_error from e

    def execute(
        self,
        source_code: str,
        language_id: Union[int, str] = 71,
        stdin: str = "",
        expected_output: Optional[str] = None,
        suite: Optional[str] = "Apex",
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Execute a single code submission synchronously via the specified suite."""
        resolved_lang_id = _resolve_language_id(language_id)
        resolved_suite = (suite or "").strip() or "Apex"
        tc = {"id": 1, "stdin": stdin}
        if expected_output is not None:
            tc["expected_output"] = expected_output
        return self.execute_suite(
            source_code=source_code,
            language_id=resolved_lang_id,
            suite=resolved_suite,
            test_cases=[tc],
            idempotency_key=idempotency_key,
        )

    def execute_suite(
        self,
        source_code: str = "",
        language_id: Union[int, str] = 71,
        suite: str = "Apex",
        test_cases: Optional[List[Dict[str, Any]]] = None,
        database: Optional[str] = None,
        checker_code: Optional[str] = None,
        checker_language_id: Optional[Union[int, str]] = None,
        verbose: Optional[Union[bool, int]] = None,
        idempotency_key: Optional[str] = None,
        source_files: Optional[Dict[str, str]] = None,
        execution_mode: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Dispatch submission against any of the Eschaton assessment suites:
        Apex (default), Void, FastBatch (canonicalized to Apex), Complexity,
        Sanitizer, MemoryProfile, FileIO, DBMS, SpecialJudge.
        """
        if execution_mode is not None and execution_mode != "sandbox":
            raise ValueError(f'execution_mode must be "sandbox"; got {execution_mode!r}.')
        resolved_lang_id = _resolve_language_id(language_id)
        resolved_suite = (suite or "").strip() or "Apex"
        payload: Dict[str, Any] = {
            "language_id": resolved_lang_id,
            "source_code": source_code,
            "suite": resolved_suite,
            "test_cases": [{"id": 1, "stdin": ""}] if test_cases is None else test_cases,
        }
        if source_files is not None:
            payload["source_files"] = source_files
        if database:
            payload["database"] = database
        if checker_code:
            payload["checker_code"] = checker_code
            payload["checker_language_id"] = (
                _resolve_language_id(checker_language_id)
                if checker_language_id is not None
                else resolved_lang_id
            )
        if verbose is not None:
            payload["verbose"] = int(verbose) if isinstance(verbose, bool) else verbose
        return self._request("POST", "/v1/execute", body=payload, idempotency_key=idempotency_key)

    def fast_batch_execute(
        self,
        source_code: str = "",
        tests: Optional[List[Any]] = None,
        language_id: Union[int, str] = 71,
        suite: str = "FastBatch",
        source_files: Optional[Dict[str, str]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Execute a batch workload via POST /v1/execute/fast-batch.
        Supports FastBatch (canonicalized to Apex), Apex, Void (>50 test cases),
        and source_files-only payloads.
        """
        resolved_lang_id = _resolve_language_id(language_id)
        payload: Dict[str, Any] = {
            "language_id": resolved_lang_id,
            "suite": (suite or "").strip() or "FastBatch",
            "test_cases": [] if tests is None else tests,
        }
        if source_code:
            payload["source_code"] = source_code
        if source_files is not None:
            payload["source_files"] = source_files
        return self._request("POST", "/v1/execute/fast-batch", body=payload, idempotency_key=idempotency_key)

    def batch_execute(
        self,
        source_code: str,
        tests: List[Dict[str, Any]],
        language_id: int = 54,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Parallel testcase matrix execution."""
        return self.execute_suite(
            source_code=source_code,
            language_id=language_id,
            test_cases=tests,
            idempotency_key=idempotency_key,
        )

    def complexity_profile(
        self,
        source_code: str,
        language_id: int = 202,
        stdin: str = "100",
    ) -> Dict[str, Any]:
        """Algorithmic instruction count & Big-O verification via Valgrind lackey."""
        return self.execute_suite(
            source_code=source_code,
            language_id=language_id,
            suite="Complexity",
            test_cases=[{"id": 1, "stdin": stdin}],
        )

    def sanitize_check(
        self,
        source_code: str,
        language_id: Union[int, str] = 202,
        stdin: str = "",
    ) -> Dict[str, Any]:
        """AddressSanitizer (ASan) + UBSan memory safety and leak audit."""
        return self.execute_suite(
            source_code=source_code,
            language_id=language_id,
            suite="Sanitizer",
            test_cases=[{"id": 1, "stdin": stdin}],
        )

    def memory_profile(
        self,
        source_code: str,
        language_id: Union[int, str] = 202,
        stdin: str = "",
    ) -> Dict[str, Any]:
        """AddressSanitizer memory-leak and safety profile (MemoryProfile suite)."""
        return self.execute_suite(
            source_code=source_code,
            language_id=language_id,
            suite="MemoryProfile",
            test_cases=[{"id": 1, "stdin": stdin}],
        )

    def dbms_eval(
        self,
        source_code: str,
        schema_sql: str = "",
        database: str = "sqlite",
        expected_output: Optional[str] = None,
        stdin: str = "",
    ) -> Dict[str, Any]:
        """Automated SQL query assessment across SQLite, PostgreSQL, MySQL, and Oracle."""
        # If pure SQL is passed for SQLite, wrap it in a lightweight runner
        if database == "sqlite" and not ("import sqlite3" in source_code or "def " in source_code):
            actual_source = (
                "import sqlite3\n"
                "conn = sqlite3.connect('app.db')\n"
                f"query = {source_code!r}\n"
                "for row in conn.execute(query):\n"
                " print('|'.join(str(c) for c in row))\n"
            )
        else:
            actual_source = source_code

        tc: Dict[str, Any] = {"id": 1, "schema_sql": schema_sql, "stdin": stdin}
        if expected_output is not None:
            tc["expected_output"] = expected_output
        payload = {
            "language_id": 204,
            "source_code": actual_source,
            "suite": "DBMS",
            "database": database,
            "test_cases": [tc],
        }
        res = self._request("POST", "/v1/execute", body=payload, idempotency_key=None)
        # Normalize only the envelope shape. Never derive a pass verdict from
        # exit_code alone, and never claim the schema was applied unless the
        # engine actually reported it.
        if "Results" not in res and "stdout" in res:
            status = res.get("status")
            authoritative_pass = res.get("passed")
            if authoritative_pass is None and isinstance(status, dict):
                authoritative_pass = status.get("id") == 3
            res["Results"] = [{
                "test_case_id": 1,
                "passed": authoritative_pass,
                "stdout": res.get("stdout", ""),
                "stderr": res.get("stderr", ""),
                "time": res.get("time", 0),
                "schema_applied": res.get("schema_applied"),
            }]
        return res

    def fileio_eval(
        self,
        source_code: str,
        input_filename: str = "input.txt",
        input_content: str = "DATA",
        output_filename: str = "output.txt",
        expected_output: Optional[str] = None,
        language_id: Union[int, str] = 204,
    ) -> Dict[str, Any]:
        """Isolated filesystem sandbox grading with custom input and output files."""
        resolved_lang_id = _resolve_language_id(language_id)
        tc: Dict[str, Any] = {
            "id": 1,
            "files": {input_filename: input_content},
            "output_file": output_filename,
        }
        if expected_output is not None:
            tc["expected_output"] = expected_output
        payload = {
            "language_id": resolved_lang_id,
            "source_code": source_code,
            "suite": "FileIO",
            "test_cases": [tc],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def special_judge(
        self,
        source_code: str,
        checker_code: str,
        language_id: Union[int, str] = 202,
        checker_language_id: Union[int, str] = 202,
        stdin: str = "5.0",
        expected_output: str = "2.5",
    ) -> Dict[str, Any]:
        """Custom competitive programming checker binary validator."""
        payload = {
            "language_id": _resolve_language_id(language_id),
            "source_code": source_code,
            "suite": "SpecialJudge",
            "checker_code": checker_code,
            "checker_language_id": _resolve_language_id(checker_language_id),
            "test_cases": [{"id": 1, "stdin": stdin, "expected_output": expected_output}],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def submit_submission(
        self,
        source_code: str,
        language_id: Union[int, str] = 71,
        stdin: Optional[str] = None,
        expected_output: Optional[str] = None,
        base64_encoded: bool = False,
        wait: bool = True,
        callback_url: Optional[str] = None,
        cpu_time_limit: Optional[float] = None,
        wall_time_limit: Optional[float] = None,
        memory_limit: Optional[int] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Judge0 drop-in single submission (POST /v1/submissions)."""
        payload: Dict[str, Any] = {
            "source_code": source_code,
            "language_id": _resolve_language_id(language_id),
        }
        if stdin is not None:
            payload["stdin"] = stdin
        if expected_output is not None:
            payload["expected_output"] = expected_output
        if callback_url:
            payload["callback_url"] = callback_url
        if cpu_time_limit is not None:
            payload["cpu_time_limit"] = cpu_time_limit
        if wall_time_limit is not None:
            payload["wall_time_limit"] = wall_time_limit
        if memory_limit is not None:
            payload["memory_limit"] = memory_limit
        b64_val = "true" if base64_encoded else "false"
        wait_val = "true" if wait else "false"
        qs = f"?base64_encoded={b64_val}&wait={wait_val}"
        return self._request("POST", f"/v1/submissions{qs}", body=payload, idempotency_key=idempotency_key)

    def get_submission(
        self,
        token: str,
        base64_encoded: bool = False,
        fields: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Judge0 drop-in submission status lookup (GET /v1/submissions/{token})."""
        b64_val = "true" if base64_encoded else "false"
        qs = f"?base64_encoded={b64_val}"
        if fields:
            qs += f"&fields={fields}"
        return self._request("GET", f"/v1/submissions/{token}{qs}")

    def submit_batch(
        self,
        submissions: List[Dict[str, Any]],
        base64_encoded: bool = False,
        wait: bool = True,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """Judge0 drop-in batch submission (POST /v1/submissions/batch)."""
        normalized: List[Dict[str, Any]] = []
        for item in submissions:
            entry = dict(item)
            if "language_id" in entry:
                entry["language_id"] = _resolve_language_id(entry["language_id"])
            normalized.append(entry)
        b64_val = "true" if base64_encoded else "false"
        wait_val = "true" if wait else "false"
        qs = f"?base64_encoded={b64_val}&wait={wait_val}"
        return self._request("POST", f"/v1/submissions/batch{qs}", body={"submissions": normalized}, idempotency_key=idempotency_key)

    def get_batch_submissions(
        self,
        tokens: List[str],
        base64_encoded: bool = False,
        fields: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Judge0 drop-in batch status lookup (GET /v1/submissions/batch?tokens=...)."""
        token_str = ",".join(t.strip() for t in tokens if t and t.strip())
        b64_val = "true" if base64_encoded else "false"
        qs = f"?tokens={token_str}&base64_encoded={b64_val}"
        if fields:
            qs += f"&fields={fields}"
        return self._request("GET", f"/v1/submissions/batch{qs}")

    def list_statuses(self) -> List[Dict[str, Any]]:
        """Judge0 drop-in status code catalog (GET /v1/statuses)."""
        return self._request("GET", "/v1/statuses")

    def about(self) -> Dict[str, Any]:
        """Judge0 drop-in engine metadata (GET /v1/about)."""
        return self._request("GET", "/v1/about")

    def list_languages(self) -> List[Dict[str, Any]]:
        """Retrieve supported compiler runtimes and version manifests."""
        try:
            return self._request("GET", "/v1/languages")
        except EschatonError as exc:
            if exc.status_code == 404:
                return self._request("GET", "/languages")
            raise

    def preflight_check(
        self,
        source_code: str,
        language_id: Union[int, str] = 71,
        suite: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Ask the gateway whether source can run in an Eschaton in-process suite."""
        payload: Dict[str, Any] = {
            "source_code": source_code,
            "language_id": _resolve_language_id(language_id),
        }
        if suite:
            payload["suite"] = suite
        return self._request("POST", "/v1/execute/preflight", body=payload)

    def reliability(self, limit: int = 25) -> Dict[str, Any]:
        """Fetch tenant-scoped platform reliability (GET /v1/user/reliability)."""
        clamped = max(1, min(100, int(limit)))
        return self._request("GET", f"/v1/user/reliability?limit={clamped}")

    def doctor(self, *, refresh: bool = False, include_endpoints: bool = False) -> Dict[str, Any]:
        """Run the 7-step non-admin, zero-credit diagnostic matrix."""
        from nephis.diagnostics import run_doctor
        return run_doctor(self.base_url, self.api_key, refresh=refresh, include_endpoints=include_endpoints)

    def execute_routed(
        self,
        source_code: str,
        language_id: Union[int, str] = 71,
        suite: str = "Apex",
        test_cases: Optional[List[Dict[str, Any]]] = None,
        db_backend: Optional[str] = None,
        tenant_id: Optional[str] = None,
        sql: Optional[str] = None,
        thanaton_client: Any = None,
        mnemon_client: Any = None,
    ) -> Dict[str, Any]:
        """Execute with the Eschaton/Thanaton/Mnemon routing contract.

        Safe source stays in Eschaton. OS-level source rejected by preflight is
        sent to an ephemeral Thanaton sandbox. DBMS work with db_backend="mnemon"
        is sent to a real Mnemon tenant database.
        """
        resolved_lang_id = _resolve_language_id(language_id)
        verdict = self.preflight_check(source_code, language_id=resolved_lang_id)
        if not isinstance(verdict, dict):
            raise EschatonError("preflight returned a non-object verdict")

        if not verdict.get("allowed", False):
            backend = verdict.get("recommended_backend", "thanaton_sandbox")
            if backend not in ("thanaton_sandbox", "thanaton_microvm"):
                raise EschatonError(f"unsupported routing backend {backend!r}")
            if thanaton_client is None:
                from thanaton.client import Client as ThanatonClient

                thanaton_client = ThanatonClient(base_url=self.base_url, api_key=self.api_key)
            result = thanaton_client.run_code(source_code, language=self._thanaton_language(resolved_lang_id))
            return {
                "routed_to": "thanaton_sandbox",
                "preflight": verdict,
                "result": self._route_result(result),
            }

        if suite.lower() == "dbms" and (db_backend or "").lower() == "mnemon":
            if not tenant_id:
                raise EschatonError("tenant_id is required when db_backend='mnemon'")
            if mnemon_client is None:
                from mnemon.client import MnemonClient

                mnemon_client = MnemonClient(api_key=self.api_key)
            result = mnemon_client.query(tenant_id, sql or source_code)
            return {
                "routed_to": "mnemon",
                "preflight": verdict,
                "result": self._route_result(result),
            }

        result = self.execute_suite(
            source_code=source_code,
            language_id=resolved_lang_id,
            suite=suite,
            test_cases=test_cases,
        )
        return {"routed_to": "eschaton", "preflight": verdict, "result": result}

    @staticmethod
    def _thanaton_language(language_id: int) -> str:
        lang = {
            50: "c", 201: "c", 221: "c",
            54: "cpp", 202: "cpp", 222: "cpp",
            71: "python", 204: "python",
            62: "java", 205: "java", 215: "java",
            214: "kotlin", 218: "scala",
            63: "javascript", 206: "javascript", 207: "javascript",
            74: "typescript",
            60: "go", 209: "go", 73: "rust", 210: "rust",
            51: "csharp", 208: "csharp",
            211: "php", 216: "ruby", 212: "bash",
        }.get(language_id)
        if lang is None:
            raise EschatonError(f"unsupported language_id {language_id} for thanaton_sandbox routing")
        return lang

    @staticmethod
    def _route_result(result: Any) -> Any:
        if hasattr(result, "__dict__"):
            return vars(result)
        return result

    def get_quota(self) -> Dict[str, Any]:
        """Inspect active key quota, rate limits, and remaining balance."""
        return self._request("GET", "/v1/account")

    def get_pacing_metrics(self) -> Dict[str, Any]:
        """Fetch live Eschaton pacing telemetry (GET /v1/metrics/pacing).

        Propagates HTTP 503 telemetry_unavailable honestly without fabricating numbers.
        """
        return self._request("GET", "/v1/metrics/pacing")
