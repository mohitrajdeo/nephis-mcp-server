"""Shared TLS, validation, and payload helpers for Thanaton / Nephis Python SDKs."""

import os
import ssl
from typing import Any, Dict, List, Optional

def _build_ssl_context() -> ssl.SSLContext:
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context()


_DEFAULT_SSL_CTX = _build_ssl_context()

ISOLATION_MODES = ("logical", "process")
LAB_PROFILES = ("browser_zero", "request_pooled", "checkpoint_lean", "dedicated")
LAB_GRANTS = ("fork_read", "fork_grade")
FRONTEND_MODES = ("browser_react", "server")
GRADER_MODES = ("external_diff", "pytest", "playwright", "sql")
DATABASE_ENGINES = ("postgres", "mysql", "mariadb", "mongodb", "redis", "sqlite", "qdrant")
MAX_FILES_DIFF_ENTRIES = 500
MAX_FILES_DIFF_PATH_LEN = 512
MAX_FILES_DIFF_TOTAL_BYTES = 10 * 1024 * 1024
_FORBIDDEN_DIFF_SEGMENTS = frozenset({"__proto__", "constructor", "prototype"})
_PROTECTED_DIFF_TOP_DIRS = frozenset({".git", "node_modules", ".grader", "grader"})


def _assert_isolation_mode(value: Optional[str]) -> None:
    if value is not None and value not in ISOLATION_MODES:
        raise ValueError('invalid isolation_mode; must be "logical" or "process"')


def _assert_execution_mode(value: Optional[str]) -> None:
    if value is not None and value != "sandbox":
        raise ValueError(f'execution_mode must be "sandbox"; got {value!r}.')


def _assert_lab_grants(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(g not in LAB_GRANTS for g in value)):
        raise ValueError(f'grants must be a subset of ["fork_read", "fork_grade"]; got {value!r}.')


def _assert_databases(value: Optional[List[str]]) -> None:
    if value is not None and (not isinstance(value, (list, tuple)) or any(str(d).lower() not in DATABASE_ENGINES for d in value)):
        raise ValueError(f'databases must be a subset of ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]; got {value!r}.')


def _assert_lab_profile(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f'invalid lab_profile; must be one of {list(LAB_PROFILES)}, got {value!r}.')
    norm = value.strip().lower()
    if norm not in LAB_PROFILES:
        raise ValueError(f'invalid lab_profile; must be one of {list(LAB_PROFILES)}, got {value!r}.')
    return norm


def _assert_frontend_mode(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f'invalid frontend_mode; must be one of {list(FRONTEND_MODES)}, got {value!r}.')
    norm = value.strip().lower()
    if norm not in FRONTEND_MODES:
        raise ValueError(f'invalid frontend_mode; must be one of {list(FRONTEND_MODES)}, got {value!r}.')
    return norm


def _assert_grader_mode(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f'invalid grader_mode; must be one of {list(GRADER_MODES)}, got {value!r}.')
    norm = value.strip().lower()
    if norm not in GRADER_MODES:
        raise ValueError(f'invalid grader_mode; must be one of {list(GRADER_MODES)}, got {value!r}.')
    return norm


def _validate_files_diff(files_diff: Optional[Dict[str, Any]]) -> Optional[Dict[str, Optional[str]]]:
    if files_diff is None:
        return None
    if not isinstance(files_diff, dict):
        raise ValueError("files_diff must be a dict mapping relative file paths to contents/patches.")
    if len(files_diff) > MAX_FILES_DIFF_ENTRIES:
        raise ValueError(f"files_diff exceeds maximum of {MAX_FILES_DIFF_ENTRIES} entries.")
    import re as _re
    clean: Dict[str, Optional[str]] = {}
    total_bytes = 0
    for raw_path, content in files_diff.items():
        if not isinstance(raw_path, str) or not raw_path or raw_path != raw_path.strip():
            raise ValueError("Invalid files_diff path: must be a non-empty trimmed string.")
        if len(raw_path) > MAX_FILES_DIFF_PATH_LEN:
            raise ValueError(f"Invalid files_diff path: exceeds {MAX_FILES_DIFF_PATH_LEN} characters.")
        if _re.search(r"[\x00-\x1f\x7f]", raw_path):
            raise ValueError(f"Invalid files_diff path {raw_path!r}: contains forbidden control characters.")
        if _re.search(r"%(?:2e|2f|5c|00|0a|0d)", raw_path, _re.IGNORECASE):
            raise ValueError(f"Invalid files_diff path {raw_path!r}: contains forbidden URL-encoded path characters.")
        if raw_path.startswith("/") or raw_path.startswith("~") or "\\" in raw_path or "//" in raw_path or _re.match(r"^[A-Za-z]:", raw_path):
            raise ValueError(f"Invalid files_diff path {raw_path!r}: must be a clean relative path.")
        segments = raw_path.split("/")
        for seg in segments:
            if not seg or seg in (".", ".."):
                raise ValueError(f"Invalid files_diff path {raw_path!r}: path traversal or empty segment is not allowed.")
            if seg.lower() in _FORBIDDEN_DIFF_SEGMENTS:
                raise ValueError(f"Invalid files_diff path {raw_path!r}: reserved segment {seg!r} is not allowed.")
        if segments[0].lower() in _PROTECTED_DIFF_TOP_DIRS:
            raise ValueError(f"Invalid files_diff path {raw_path!r}: protected directory {segments[0]!r} is not allowed.")
        if content is not None and not isinstance(content, str):
            raise ValueError(f"Invalid files_diff content for {raw_path!r}: expected str or None.")
        if isinstance(content, str):
            total_bytes += len(content.encode("utf-8"))
            if total_bytes > MAX_FILES_DIFF_TOTAL_BYTES:
                raise ValueError(f"files_diff total payload exceeds {MAX_FILES_DIFF_TOTAL_BYTES} bytes.")
        clean[raw_path] = content
    return clean


SQL_LOGICAL_PRACTICAL_GRADE_COMMAND = "python3 -m unittest grade.run_sql_grader"


def _branch_payload(
    name: Optional[str] = None,
    parent_branch: Optional[str] = None,
    isolation_mode: Optional[str] = None,
    execution_mode: Optional[str] = None,
    databases: Optional[List[str]] = None,
    grants: Optional[List[str]] = None,
    lab_profile: Optional[str] = None,
    branch_name: Optional[str] = None,
) -> Dict[str, Any]:
    _assert_isolation_mode(isolation_mode)
    _assert_execution_mode(execution_mode)
    _assert_lab_grants(grants)
    _assert_databases(databases)
    norm_profile = _assert_lab_profile(lab_profile)
    payload: Dict[str, Any] = {}
    effective_name = name if name is not None else branch_name
    if effective_name is not None:
        payload["name"] = effective_name
    if branch_name is not None:
        payload["branch_name"] = branch_name
    if parent_branch is not None:
        payload["parent_branch"] = parent_branch
    if isolation_mode is not None:
        payload["isolation_mode"] = isolation_mode
    if execution_mode is not None:
        payload["execution_mode"] = execution_mode
    if databases is not None:
        payload["databases"] = databases
    if grants is not None:
        payload["grants"] = grants
    if norm_profile is not None:
        payload["lab_profile"] = norm_profile
    return payload


SQL_LOGICAL_PRACTICAL_GRADE_COMMAND = "python3 -m unittest grade.run_sql_grader"


AGENT_ENV_DB_ENGINES = ("postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant")


def _assert_agent_env_databases(value: Optional[List[str]]) -> None:
    if value is not None and (
        not isinstance(value, (list, tuple))
        or any(str(d).lower() not in AGENT_ENV_DB_ENGINES for d in value)
    ):
        raise ValueError(
            'databases must be a subset of ["postgres", "mysql", "sqlite", "mongodb", "redis", "qdrant"]'
        )

