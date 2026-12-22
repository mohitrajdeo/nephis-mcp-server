/**
 * Domain manager classes attached to ThanatonClient / NephisClient.
 */

import type { ThanatonClient } from "../client.js";
import { Sandbox } from "../sandbox.js";
import { verifyWebhookSignature, signWebhookPayload } from "../webhooks.js";
import type { VerifyWebhookSignatureOptions, SignWebhookPayloadOptions } from "../webhooks.js";
import type {
  CreateSandboxOptions,
  SandboxMetadata,
  WebhookDispatchOptions,
  FinOpsScanOptions,
  StoragePipeBenchOptions,
} from "../types.js";
import {
  assertExecutionMode,
  assertIsolationMode,
  assertDatabases,
} from "./validation.js";

export class SandboxManager {
  private client: ThanatonClient;

  constructor(client: ThanatonClient) {
    this.client = client;
  }

  async create(options: CreateSandboxOptions = {}): Promise<Sandbox> {
    const execMode = options.executionMode ?? (options as any).execution_mode;
    const isoMode = options.isolationMode ?? (options as any).isolation_mode;
    assertExecutionMode(execMode);
    assertIsolationMode(isoMode);
    assertDatabases(options.databases);
    const payload: Record<string, any> = {
      runtime: options.runtime ?? "silicon",
      execution_mode: execMode ?? "sandbox",
      with_db: options.withDb ?? false,
      memory_mb: options.memoryMb ?? 256,
      cpu_quota_pct: options.cpuQuotaPct ?? 100,
      tenant_id: options.tenantId ?? this.client.getTenantContext() ?? "default",
    };
    if (isoMode) {
      payload.isolation_mode = isoMode;
    }
    if (options.databases) {
      payload.databases = options.databases;
    }

    const data = await this.client.request<SandboxMetadata>("POST", "/v1/sandboxes", payload);
    return new Sandbox(this.client, data);
  }

  async get(id: string): Promise<Sandbox> {
    const data = await this.client.request<SandboxMetadata>("GET", `/v1/sandboxes/${encodeURIComponent(id)}`);
    return new Sandbox(this.client, data);
  }

  async list(): Promise<Sandbox[]> {
    const res = await this.client.request<
      SandboxMetadata[] | { sandboxes?: SandboxMetadata[]; projects?: SandboxMetadata[]; items?: SandboxMetadata[] }
    >("GET", "/v1/sandboxes");
    const list = Array.isArray(res) ? res : (res?.sandboxes ?? res?.projects ?? res?.items ?? []);
    return list.map((meta) => new Sandbox(this.client, meta));
  }

  async destroy(id: string): Promise<void> {
    await this.client.request("DELETE", `/v1/sandboxes/${encodeURIComponent(id)}`);
  }
}

/** #1: Debezium Without Kafka (walquet) */
export class CDCManager {
  constructor(private client: ThanatonClient) {}

  async bench(_options: { events?: number; batchSize?: number } = {}) {
    throw new Error("Capability 'cdc.bench' is not enabled on the current deployment; no benchmark was run and no result was measured.");
  }
}

/** #3: Outgoing Webhook Infra (hookq) */
export class WebhookManager {
  constructor(private client: ThanatonClient) {}

  async dispatch(options: WebhookDispatchOptions) {
    const rawUrl = options.url || "https://httpbin.org/post";
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`Invalid webhook target URL: ${rawUrl}`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`SSRF Blocked: unsupported protocol ${parsed.protocol}`);
    }

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    
    // Strict anti-SSRF validation: block loopback, private ranges, link-local, AWS/cloud metadata
    const isForbidden = (h: string): boolean => {
      if (h === "localhost" || h === "metadata.google.internal") return true;
      if (h === "0.0.0.0" || h === "127.0.0.1" || h === "::1" || h === "::") return true;

      const parts = h.split(".").map(p => Number(p));
      if (parts.length === 4 && parts.every(p => !isNaN(p) && p >= 0 && p <= 255)) {
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
        if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a === 192 && b === 168) return true; // 192.168.0.0/16
        if (a === 169 && b === 254) return true; // 169.254.0.0/16 (AWS/cloud metadata)
        if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT
      }

      // Decimal representation of IPv4
      if (/^\d+$/.test(h)) {
        const num = Number(h);
        if (num >= 0 && num <= 4294967295) return true;
      }

      // IPv6 private/link-local/ULA
      if (h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;

      return false;
    };

    if (isForbidden(host)) {
      throw new Error(`SSRF Blocked: target ${rawUrl} points to a protected internal address.`);
    }

    throw new Error("Capability 'webhooks.dispatch' is not enabled on the current deployment; no webhook was dispatched.");
  }

  /** Verify an inbound HMAC-SHA256 webhook signature (legacy sha256= or timestamped v1= / t=...,v1=). */
  verify(
    rawBody: string | Buffer | Uint8Array,
    signatureHeader: string | null | undefined,
    secret?: string | null,
    options: VerifyWebhookSignatureOptions = {}
  ): boolean {
    const resolvedSecret = secret ?? (typeof process !== "undefined" ? process.env?.NEPHIS_WEBHOOK_SECRET : undefined);
    if (!resolvedSecret) {
      throw new Error("webhook secret is required (pass secret or set NEPHIS_WEBHOOK_SECRET)");
    }
    return verifyWebhookSignature(rawBody, signatureHeader, resolvedSecret, options);
  }

  /** Sign a webhook payload with HMAC-SHA256 (t=<ts>,v1=<hex> or sha256=<hex>). */
  sign(
    rawBody: string | Buffer | Uint8Array,
    secret?: string | null,
    options: SignWebhookPayloadOptions = {}
  ): string {
    const resolvedSecret = secret ?? (typeof process !== "undefined" ? process.env?.NEPHIS_WEBHOOK_SECRET : undefined);
    if (!resolvedSecret) {
      throw new Error("webhook secret is required (pass secret or set NEPHIS_WEBHOOK_SECRET)");
    }
    return signWebhookPayload(rawBody, resolvedSecret, options);
  }
}

/** #5: AWS Zombie Resource Pruner (zombieprune) */
export class FinOpsManager {
  constructor(private client: ThanatonClient) {}

  async scan(_options: FinOpsScanOptions = {}) {
    throw new Error("Capability 'finops.scan' is not enabled on the current deployment; no cloud scan was run.");
  }
}

/** #7: Pre-OOM Flight Recorder (tombstone) */
export class DiagnosticsManager {
  constructor(private client: ThanatonClient) {}

  async record(_options: { cgroup?: string; thresholdMb?: number } = {}) {
    throw new Error("Capability 'diagnostics.record' is not enabled on the current deployment; no flight recorder data was captured.");
  }

  async health() {
    return this.client.health();
  }

  async readyz(options?: { refresh?: boolean }) {
    return this.client.readyz(options);
  }

  async livez() {
    return this.client.livez();
  }

  async reliability(limit: number = 25) {
    return this.client.reliability(limit);
  }

  async reportClientLog(payload: import("../types.js").ClientLogPayload) {
    return this.client.reportClientLog(payload);
  }

  async doctor(options?: { refresh?: boolean; includeEndpoints?: boolean }) {
    return this.client.doctor(options);
  }
}

/** #9: Deterministic Chaos Hypervisor (chronofault) */
export class ChaosManager {
  constructor(private client: ThanatonClient) {}

  async inject(_options: { seed?: number; steps?: number; nodes?: number } = {}) {
    throw new Error("Capability 'chaos.inject' is not enabled on the current deployment; no chaos experiment was run.");
  }
}

/** #11: eBPF Client-Side Connection Pooler (sockpool) */
export class PoolManager {
  constructor(private client: ThanatonClient) {}

  async probe(_options: { backend?: string; clients?: number; durationSec?: number } = {}) {
    throw new Error("Capability 'pool.probe' is not enabled on the current deployment; no connection-pool probe was run.");
  }
}

/** #13: Zero-Copy S3 Streaming Pipe (s3pipe) */
export class StoragePipeManager {
  constructor(private client: ThanatonClient) {}

  async bench(_options: StoragePipeBenchOptions = {}) {
    throw new Error("Capability 'storagePipe.bench' is not enabled on the current deployment; no storage benchmark was run.");
  }
}

/** #15: Zero-Download Lazy RootFS Streamer (nbdstream) */
export class RootfsManager {
  constructor(private client: ThanatonClient) {}

  async mount(_options: { rootfsPath?: string; targetDir?: string } = {}) {
    throw new Error("Capability 'rootfs.mount' is not enabled on the current deployment; no rootFS device was mounted.");
  }
}

/** #17: Sub-Microsecond Wildcard DNS (xdpdns) */
export class DNSManager {
  constructor(private client: ThanatonClient) {}

  async probe(_options: { domain?: string; qps?: number; durationSec?: number } = {}) {
    throw new Error("Capability 'dns.probe' is not enabled on the current deployment; no DNS probe was run.");
  }
}

/**
 * Thanaton & Ananke Cloud and Control Plane Client.
 */
