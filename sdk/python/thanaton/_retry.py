"""
Shared HTTP retry policy with exponential backoff, jitter, Retry-After honoring,
and idempotency-safe POST/PATCH gating for Nephis/Thanaton/Mnemon/Eschaton Python SDKs.
"""

from __future__ import annotations

import email.utils
import random
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Callable, Mapping, Optional

RETRYABLE_STATUS_CODES = frozenset({429, 502, 503, 504})
SAFE_RETRY_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "PUT", "DELETE"})
IDEMPOTENT_IF_KEYED_METHODS = frozenset({"POST", "PATCH"})


@dataclass
class RetryConfig:
    """Configuration for SDK HTTP retries."""

    max_retries: int = 2
    base_delay: float = 0.25
    max_delay: float = 5.0
    max_retry_after: float = 5.0
    jitter: float = 0.2
    honor_retry_after: bool = True
    sleep_fn: Callable[[float], None] = time.sleep


def has_idempotency_key(headers: Optional[Mapping[str, str]]) -> bool:
    """Return True if headers contain a non-empty Idempotency-Key (case-insensitive)."""
    if not headers:
        return False
    for key, value in headers.items():
        if key.lower() in ("idempotency-key", "x-idempotency-key"):
            return bool(str(value).strip())
    return False


def is_method_retryable(method: str, headers: Optional[Mapping[str, str]] = None) -> bool:
    """
    Safe/idempotent methods (GET, HEAD, OPTIONS, PUT, DELETE) are always retryable.
    POST and PATCH are only retryable when a non-empty Idempotency-Key header is present.
    """
    m = (method or "").upper()
    if m in SAFE_RETRY_METHODS:
        return True
    if m in IDEMPOTENT_IF_KEYED_METHODS:
        return has_idempotency_key(headers)
    return False


def parse_retry_after(header_value: Optional[object]) -> Optional[float]:
    """
    Parse an HTTP Retry-After header value (delta-seconds or HTTP-date) into seconds >= 0.
    Returns None if absent or unparseable.
    """
    if header_value is None:
        return None
    if isinstance(header_value, (int, float)):
        return max(0.0, float(header_value))
    text = str(header_value).strip()
    if not text:
        return None
    try:
        return max(0.0, float(text))
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        delta = (dt - datetime.now(timezone.utc)).total_seconds()
        return max(0.0, delta)
    except Exception:
        return None


def compute_retry_delay(
    attempt: int,
    retry_after: Optional[object] = None,
    config: Optional[RetryConfig] = None,
) -> Optional[float]:
    """
    Compute sleep duration in seconds for a retry attempt (0-indexed).
    Returns None when Retry-After exceeds config.max_retry_after so callers fail fast
    instead of blocking indefinitely.
    """
    cfg = config or RetryConfig()
    parsed_ra = parse_retry_after(retry_after)
    if parsed_ra is not None and cfg.honor_retry_after:
        if parsed_ra > cfg.max_retry_after:
            return None
        return parsed_ra
    base = min(cfg.base_delay * (2 ** max(0, attempt)), cfg.max_delay)
    if cfg.jitter > 0 and base > 0:
        jitter_offset = random.uniform(0.0, base * cfg.jitter)
        return min(base + jitter_offset, cfg.max_delay)
    return base


def should_retry_http_status(
    status_code: int,
    method: str,
    headers: Optional[Mapping[str, str]],
    attempt: int,
    config: Optional[RetryConfig] = None,
    retry_after: Optional[object] = None,
) -> Optional[float]:
    """
    Decide whether an HTTP status code should be retried.
    Returns the delay in seconds to sleep before retrying, or None if no retry should occur.
    """
    cfg = config or RetryConfig()
    if attempt >= cfg.max_retries:
        return None
    if status_code not in RETRYABLE_STATUS_CODES:
        return None
    if not is_method_retryable(method, headers):
        return None
    return compute_retry_delay(attempt, retry_after=retry_after, config=cfg)
