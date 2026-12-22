/**
 * Zero-dependency inbound HMAC-SHA256 webhook signature verification helpers.
 *
 * Supports:
 * - Legacy format: `sha256=<hex>` (HMAC-SHA256 over raw body)
 * - Timestamped v1 format: `v1=<hex>` with `timestampHeader` or combined
 *   `t=<unix_ts>,v1=<hex>` (HMAC-SHA256 over `${ts}.${rawBody}`) with replay protection.
 */

import { createHmac, timingSafeEqual } from "crypto";

export interface VerifyWebhookSignatureOptions {
  /** Separate timestamp header value (e.g. X-Nephis-Timestamp) when signatureHeader is `v1=<hex>` or `sha256=<hex>`. */
  timestampHeader?: string | number | null;
  /** Maximum allowed clock skew / replay window in seconds (default: 300). Negative disables replay check. */
  toleranceSeconds?: number;
  /** Optional override for current Unix epoch seconds (for deterministic testing). */
  now?: number;
}

export interface SignWebhookPayloadOptions {
  /** Unix epoch timestamp in seconds (defaults to current time for v1). */
  timestamp?: string | number;
  /** Signature format: "v1" (default) or "sha256". */
  version?: "v1" | "sha256";
}

function toBuffer(raw: string | Buffer | Uint8Array): Buffer {
  if (Buffer.isBuffer(raw)) {
    return raw;
  }
  if (raw instanceof Uint8Array) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return Buffer.from(String(raw), "utf8");
}

function safeHexEqual(expectedHex: string, candidateHex: string): boolean {
  const a = Buffer.from(expectedHex.toLowerCase(), "utf8");
  const b = Buffer.from(candidateHex.toLowerCase(), "utf8");
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function parseTimestamp(value: string | number | null | undefined): { raw: string; num: number } | null {
  if (value === null || value === undefined) {
    return null;
  }
  const raw = String(value).trim();
  if (!raw) {
    return null;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return { raw, num };
}

function parseV1Header(signatureHeader: string): { embeddedTs: string | null; v1Sigs: string[] } {
  let embeddedTs: string | null = null;
  const v1Sigs: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const token = part.trim();
    const eqIdx = token.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = token.slice(0, eqIdx).trim().toLowerCase();
    const val = token.slice(eqIdx + 1).trim();
    if (key === "t" && val) {
      embeddedTs = val;
    } else if (key === "v1" && val) {
      v1Sigs.push(val.toLowerCase());
    }
  }
  return { embeddedTs, v1Sigs };
}

/**
 * Compute an HMAC-SHA256 webhook signature header (`t=<ts>,v1=<hex>` or `sha256=<hex>`).
 */
export function signWebhookPayload(
  rawBody: string | Buffer | Uint8Array,
  secret: string,
  options: SignWebhookPayloadOptions = {}
): string {
  if (!secret) {
    throw new Error("webhook secret is required");
  }
  const bodyBuf = toBuffer(rawBody);
  const version = (options.version || "v1").toLowerCase();
  if (version === "sha256") {
    const digest = createHmac("sha256", secret).update(bodyBuf).digest("hex");
    return `sha256=${digest}`;
  }
  if (version === "v1") {
    const tsStr =
      options.timestamp !== undefined
        ? String(options.timestamp).trim()
        : String(Math.floor(Date.now() / 1000));
    const prefix = Buffer.from(`${tsStr}.`, "utf8");
    const digest = createHmac("sha256", secret).update(prefix).update(bodyBuf).digest("hex");
    return `t=${tsStr},v1=${digest}`;
  }
  throw new Error(`Unsupported webhook signature version: ${version}`);
}

/**
 * Verify an inbound Nephis webhook HMAC-SHA256 signature using `crypto.timingSafeEqual`.
 *
 * Supports both legacy `sha256=<hex>` and timestamped `v1=<hmac(ts+"."+body)>` / `t=<ts>,v1=<hex>` formats.
 */
export function verifyWebhookSignature(
  rawBody: string | Buffer | Uint8Array,
  signatureHeader: string | null | undefined,
  secret: string | null | undefined,
  options: VerifyWebhookSignatureOptions = {}
): boolean {
  if (!secret || !signatureHeader) {
    return false;
  }
  const header = String(signatureHeader).trim();
  if (!header) {
    return false;
  }

  const bodyBuf = toBuffer(rawBody);
  const toleranceSeconds = options.toleranceSeconds !== undefined ? options.toleranceSeconds : 300;
  const nowSec = options.now !== undefined ? options.now : Date.now() / 1000;

  // 1. Legacy sha256=<hex> format
  if (header.toLowerCase().startsWith("sha256=")) {
    const provided = header.slice(7).trim();
    if (!provided) {
      return false;
    }
    if (options.timestampHeader !== undefined && options.timestampHeader !== null) {
      const parsedTs = parseTimestamp(options.timestampHeader);
      if (!parsedTs) {
        return false;
      }
      if (toleranceSeconds >= 0 && Math.abs(nowSec - parsedTs.num) > toleranceSeconds) {
        return false;
      }
    }
    const expected = createHmac("sha256", secret).update(bodyBuf).digest("hex");
    return safeHexEqual(expected, provided);
  }

  // 2. Timestamped v1=<hex> or t=<ts>,v1=<hex> format
  const { embeddedTs, v1Sigs } = parseV1Header(header);
  if (v1Sigs.length > 0) {
    const tsSource = embeddedTs !== null ? embeddedTs : options.timestampHeader;
    const parsedTs = parseTimestamp(tsSource);
    if (!parsedTs) {
      return false;
    }
    if (toleranceSeconds >= 0 && Math.abs(nowSec - parsedTs.num) > toleranceSeconds) {
      return false;
    }
    const prefix = Buffer.from(`${parsedTs.raw}.`, "utf8");
    const expected = createHmac("sha256", secret).update(prefix).update(bodyBuf).digest("hex");
    return v1Sigs.some((candidate) => safeHexEqual(expected, candidate));
  }

  return false;
}
