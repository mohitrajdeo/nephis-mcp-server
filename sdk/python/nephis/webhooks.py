"""
Nephis Inbound Webhook Verification Helpers (Pure Python, Zero Dependencies).

Supports both:
- Legacy HMAC-SHA256 format: ``sha256=<hex>`` (computed over raw request body)
- Timestamped v1 format: ``v1=<hex>`` with separate ``timestamp_header`` OR combined
  ``t=<unix_ts>,v1=<hex>`` (computed over ``"{ts}." + raw_body``) with replay-window enforcement.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import time
from typing import Any, List, Optional, Tuple, Union


def _to_bytes(value: Union[str, bytes, bytearray]) -> bytes:
    if isinstance(value, bytes):
        return value
    if isinstance(value, bytearray):
        return bytes(value)
    return str(value).encode("utf-8")


def _parse_timestamp(value: Optional[Union[str, int, float]]) -> Optional[Tuple[str, float]]:
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        ts_float = float(raw)
    except ValueError:
        return None
    if ts_float < 0:
        return None
    return raw, ts_float


def _parse_v1_header(signature_header: str) -> Tuple[Optional[str], List[str]]:
    """
    Parse ``v1=<hex>`` or ``t=<ts>,v1=<hex>[,v1=<hex2>]`` headers.
    Returns ``(embedded_ts_str, [v1_hex_signatures])``.
    """
    embedded_ts: Optional[str] = None
    v1_sigs: List[str] = []
    for part in signature_header.split(","):
        token = part.strip()
        if not token or "=" not in token:
            continue
        k, v = token.split("=", 1)
        key = k.strip().lower()
        val = v.strip()
        if key == "t" and val:
            embedded_ts = val
        elif key == "v1" and val:
            v1_sigs.append(val.lower())
    return embedded_ts, v1_sigs


def sign_webhook_payload(
    raw_body: Union[str, bytes, bytearray],
    secret: str,
    *,
    timestamp: Optional[Union[str, int, float]] = None,
    version: str = "v1",
) -> str:
    """
    Compute an HMAC-SHA256 signature header for a webhook payload.
    - ``version="v1"`` (default): returns ``t=<ts>,v1=<hex>`` where digest is HMAC(secret, f"{ts}.".encode() + body).
    - ``version="sha256"``: returns ``sha256=<hex>`` where digest is HMAC(secret, body).
    """
    if not secret:
        raise ValueError("webhook secret is required")
    body_bytes = _to_bytes(raw_body)
    secret_bytes = _to_bytes(secret)
    fmt = version.strip().lower()
    if fmt in ("sha256", "legacy"):
        digest = hmac.new(secret_bytes, body_bytes, hashlib.sha256).hexdigest()
        return f"sha256={digest}"
    if fmt == "v1":
        ts_str = str(int(time.time())) if timestamp is None else str(timestamp).strip()
        signed_payload = f"{ts_str}.".encode("utf-8") + body_bytes
        digest = hmac.new(secret_bytes, signed_payload, hashlib.sha256).hexdigest()
        return f"t={ts_str},v1={digest}"
    raise ValueError(f"Unsupported webhook signature version: {version!r}")


def verify_webhook_signature(
    raw_body: Union[str, bytes, bytearray],
    signature_header: Optional[str],
    secret: Optional[str],
    *,
    timestamp_header: Optional[Union[str, int, float]] = None,
    tolerance_seconds: int = 300,
    now: Optional[float] = None,
) -> bool:
    """
    Verify an inbound Nephis webhook HMAC-SHA256 signature using constant-time comparison
    (``hmac.compare_digest``).

    Supports:
    - Legacy format: ``sha256=<hex>`` (with optional replay check if ``timestamp_header`` is given)
    - Timestamped format: ``v1=<hex>`` (using ``timestamp_header``) or ``t=<ts>,v1=<hex>``

    Returns ``True`` if valid and within ``tolerance_seconds``, otherwise ``False``.
    """
    if not secret or not signature_header:
        return False

    header = str(signature_header).strip()
    if not header:
        return False

    body_bytes = _to_bytes(raw_body)
    secret_bytes = _to_bytes(secret)
    current_time = time.time() if now is None else float(now)

    # 1. Legacy sha256=<hex> format
    if header.lower().startswith("sha256="):
        provided = header.split("=", 1)[1].strip().lower()
        if not provided:
            return False
        if timestamp_header is not None:
            parsed_ts = _parse_timestamp(timestamp_header)
            if parsed_ts is None:
                return False
            if tolerance_seconds is not None and tolerance_seconds >= 0:
                if abs(current_time - parsed_ts[1]) > tolerance_seconds:
                    return False
        expected = hmac.new(secret_bytes, body_bytes, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, provided)

    # 2. Timestamped v1=<hex> or t=<ts>,v1=<hex> format
    embedded_ts, v1_sigs = _parse_v1_header(header)
    if v1_sigs:
        ts_source = embedded_ts if embedded_ts is not None else timestamp_header
        parsed_ts = _parse_timestamp(ts_source)
        if parsed_ts is None:
            return False
        ts_str, ts_float = parsed_ts
        if tolerance_seconds is not None and tolerance_seconds >= 0:
            if abs(current_time - ts_float) > tolerance_seconds:
                return False
        signed_payload = f"{ts_str}.".encode("utf-8") + body_bytes
        expected = hmac.new(secret_bytes, signed_payload, hashlib.sha256).hexdigest()
        return any(hmac.compare_digest(expected, candidate) for candidate in v1_sigs)

    return False


# CamelCase alias for cross-SDK parity with TypeScript
verifyWebhookSignature = verify_webhook_signature


class WebhookManager:
    """Inbound webhook verification and receipt lookup helper attached to NephisClient."""

    def __init__(self, client: Any = None, authority: Any = None):
        self._client = client
        self._authority = authority or getattr(client, "authority", None)

    def _resolve_secret(self, secret: Optional[str]) -> str:
        resolved = secret if secret is not None else os.environ.get("NEPHIS_WEBHOOK_SECRET", "")
        if not resolved:
            raise ValueError("webhook secret is required (pass secret= or set NEPHIS_WEBHOOK_SECRET)")
        return resolved

    def verify(
        self,
        raw_body: Union[str, bytes, bytearray],
        signature_header: Optional[str],
        secret: Optional[str] = None,
        *,
        timestamp_header: Optional[Union[str, int, float]] = None,
        tolerance_seconds: int = 300,
        now: Optional[float] = None,
    ) -> bool:
        """Verify an inbound webhook signature using HMAC-SHA256 and constant-time comparison."""
        resolved_secret = self._resolve_secret(secret)
        return verify_webhook_signature(
            raw_body,
            signature_header,
            resolved_secret,
            timestamp_header=timestamp_header,
            tolerance_seconds=tolerance_seconds,
            now=now,
        )

    def sign(
        self,
        raw_body: Union[str, bytes, bytearray],
        secret: Optional[str] = None,
        *,
        timestamp: Optional[Union[str, int, float]] = None,
        version: str = "v1",
    ) -> str:
        """Generate an HMAC-SHA256 signature header for testing or local webhook emitters."""
        resolved_secret = self._resolve_secret(secret)
        return sign_webhook_payload(raw_body, resolved_secret, timestamp=timestamp, version=version)

    def list_receipts(self, lab_id: str) -> Any:
        """List signed webhook delivery receipts for a lab via the attached NephisClient."""
        if self._client is None or not hasattr(self._client, "list_lab_webhook_receipts"):
            raise RuntimeError("WebhookManager requires an attached NephisClient to list receipts")
        return self._client.list_lab_webhook_receipts(lab_id)
