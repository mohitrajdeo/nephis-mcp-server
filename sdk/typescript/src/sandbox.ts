/**
 * Thanaton TypeScript SDK - Sandbox Representation
 *
 * Provides lifecycle management, secure command execution, code execution,
 * and embedded PostgreSQL querying for isolated sandboxes (copy deployment; design-partner preview).
 */

import type { ThanatonClient } from "./client.js";
import { ThanatonError } from "./errors.js";

declare const Buffer: any;
import type {
  ExecOptions,
  ExecResult,
  RunCodeOptions,
  SandboxMetadata,
  SandboxState,
  PTYInfo,
  PortForwarding,
  VolumeAttachment,
  DualProbeResult,
} from "./types.js";

/**
 * Represents a dedicated execution sandbox (copy deployment; design-partner preview).
 *
 * @example
 * ```typescript
 * const sbx = await client.sandboxes.create({ runtime: "silicon", memoryMb: 512 });
 * const res = await sbx.exec("echo 'hello world'");
 * console.log(res.stdout);
 * await sbx.destroy();
 * ```
 */
export class Sandbox {
  /** Unique sandbox identifier (e.g., 'sbx_a1b2c3d4') */
  public id: string;
  /** Organization or tenant ID associated with this sandbox */
  public tenantId: string;
  /** Underlying execution runtime ('sandbox', 'silicon', 'node', 'python') */
  public runtime: string;
  /** Current lifecycle state of the sandbox ('running', 'sleeping', 'frozen', 'stopped') */
  public state: SandboxState;
  /** Indicates whether an embedded PostgreSQL database is running in this sandbox */
  public hasDb: boolean;
  /** Host-mapped TCP port for connecting to PostgreSQL (if hasDb is true) */
  public dbPort?: number;
  /** Fully qualified PostgreSQL connection URL (e.g. postgresql://postgres:thanaton@...) */
  public dbUrl?: string;
  /** Provider-reported time to start/hydrate the sandbox from snapshot, in milliseconds (whatever the provider returns, if anything) */
  public bootDurationMs: number;
  /** ISO timestamp when the sandbox was provisioned */
  public createdAt: string;
  /** ISO timestamp of last recorded activity */
  public lastActiveAt: string;

  private client: ThanatonClient;

  constructor(client: ThanatonClient, meta: SandboxMetadata) {
    this.client = client;
    this.id = meta.id;
    this.tenantId = meta.tenant_id || (meta as any).tenant || "";
    this.runtime = meta.runtime;
    this.state = meta.state || (meta as any).status || "unknown";
    this.hasDb = meta.has_db;
    this.dbPort = meta.db_port;
    this.dbUrl = meta.db_url;
    this.bootDurationMs = Number(meta.boot_duration_ms ?? (meta as any).boot_time_ms ?? 0);
    this.createdAt = meta.created_at;
    this.lastActiveAt = meta.last_active_at;
  }

  /**
   * Execute an arbitrary shell command inside this sandbox. Returns stdout, stderr, exit code, and provider-reported duration.
   *
   * @param command - Shell command string (e.g., 'npm test', 'ls -la', 'python3 train.py')
   * @param options - Optional timeout, environment variables, and working directory
   * @returns Promise resolving to stdout, stderr, exit code, and execution duration
   *
   * @example
   * ```typescript
   * const res = await sandbox.exec("git status", { timeoutMs: 10000 });
   * if (res.ok) {
   * console.log(res.stdout);
   * }
   * ```
   */
  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const payload = {
      command,
      timeout_ms: options.timeoutMs ?? 15000,
      env: options.env,
      cwd: options.cwd,
    };

    const res = await this.client.request<any>("POST", `/v1/sandboxes/${encodeURIComponent(this.id)}/exec`, payload);
    if (typeof res?.exit_code !== "number") {
      throw new Error(`Sandbox exec response missing exit_code: ${JSON.stringify(res)}`);
    }
    const exitCode = res.exit_code;

    return {
      stdout: res.stdout || "",
      stderr: res.stderr || "",
      exitCode,
      ok: exitCode === 0,
      durationMs: Number(res.duration_ms || 0),
    };
  }

  /**
   * Directly run a standalone source code snippet inside the sandbox.
   * Encodes the script in Base64 to prevent shell quoting bugs or parameter injection.
   *
   * @param options - Source code string, language runtime, and execution timeout
   * @returns Promise resolving to execution results
   *
   * @example
   * ```typescript
   * const res = await sandbox.runCode({
   * language: "python",
   * code: "import math; print(math.sqrt(144))",
   * });
   * console.log(res.stdout); // 12.0
   * ```
   */
  async runCode(options: RunCodeOptions): Promise<ExecResult> {
    const code = (options as any)?.code;
    if (typeof code !== "string" || !code) {
      throw new ThanatonError("runCode requires a non-empty 'code' field (options.code).");
    }
    const language: string = typeof options?.language === "string" && options.language ? options.language : "python";
    const timeoutMs = options?.timeoutMs ?? 15000;
    const b64 = Buffer.from(code, "utf-8").toString("base64");

    let cmd: string;
    switch (language.toLowerCase()) {
      case "python":
        cmd = `python3 -c "import base64; exec(base64.b64decode('${b64}').decode('utf-8'))"`;
        break;
      case "javascript":
      case "node":
        cmd = `node -e "eval(Buffer.from('${b64}', 'base64').toString('utf-8'))"`;
        break;
      case "typescript":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/main.ts && npx -y tsx /tmp/main.ts`;
        break;
      case "bash":
      case "sh":
        cmd = `printf '%s' '${b64}' | base64 -d | bash`;
        break;
      case "c":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/main.c && gcc -O2 /tmp/main.c -o /tmp/a.out && /tmp/a.out`;
        break;
      case "cpp":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/main.cpp && g++ -O2 -std=c++20 /tmp/main.cpp -o /tmp/a.out && /tmp/a.out`;
        break;
      case "go":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/main.go && go run /tmp/main.go`;
        break;
      case "rust":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/main.rs && rustc -O /tmp/main.rs -o /tmp/a.out && /tmp/a.out`;
        break;
      case "java":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/Main.java && javac /tmp/Main.java && java -cp /tmp Main`;
        break;
      case "kotlin":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/Main.kt && kotlinc /tmp/Main.kt -include-runtime -d /tmp/Main.jar && java -jar /tmp/Main.jar`;
        break;
      case "scala":
        cmd = `printf '%s' '${b64}' | base64 -d > /tmp/Main.scala && scalac -d /tmp /tmp/Main.scala && scala -cp /tmp Main`;
        break;
      case "php":
        cmd = `printf '%s' '${b64}' | base64 -d | php`;
        break;
      case "ruby":
        cmd = `printf '%s' '${b64}' | base64 -d | ruby`;
        break;
      default:
        throw new ThanatonError(`Unsupported language "${language}". Supported: python, javascript, node, typescript, bash, sh, c, cpp, go, rust, java, kotlin, scala, php, ruby.`);
    }

    return this.exec(cmd, { timeoutMs });
  }

  /**
   * Execute a raw SQL query against the sandbox's embedded PostgreSQL instance.
   *
   * @param query - Raw SQL query to execute (DDL, DML, or SELECT)
   * @returns Array of resulting database rows represented as JavaScript objects
   * @throws Error if the sandbox was created without withDb: true
   *
   * @example
   * ```typescript
   * const rows = await sandbox.sql("SELECT tablename FROM pg_tables WHERE schemaname = 'public';");
   * console.log(rows);
   * ```
   */
  async sql(_query: string): Promise<Record<string, any>[]> {
    throw new Error("sandbox-scoped /v1/sandboxes/:id/sql endpoint is not implemented by the control plane; use MnemonClient SQL endpoints instead");
  }

  /**
   * Freeze the sandbox via Linux cgroups v2 (`cgroup.freeze = 1`).
   * Pauses all guest threads, reducing host CPU consumption.
   */
  async freeze(): Promise<void> {
    await this.client.request("POST", `/v1/sandboxes/${encodeURIComponent(this.id)}/freeze`);
    this.state = "frozen";
  }

  /**
   * Resume/unfreeze the sandbox via cgroups v2 (`cgroup.freeze = 0`). Latency: Not measured / not published.
   */
  async unfreeze(): Promise<void> {
    await this.client.request("POST", `/v1/sandboxes/${encodeURIComponent(this.id)}/wake`);
    this.state = "running";
  }

  /**
   * Scale the sandbox to zero (stasis is 0 CR per the live rate card). Hibernates guest RAM into an NVMe snapshot.
   */
  async sleep(): Promise<void> {
    await this.client.request("POST", `/v1/sandboxes/${encodeURIComponent(this.id)}/sleep`);
    this.state = "sleeping";
  }

  /**
   * Request wake of the sandbox from its snapshot. Latency, if any, is reported by the provider; no fixed wake time is published.
   * Restores exact register and RAM state prior to hibernation.
   */
  async wake(): Promise<void> {
    await this.client.request("POST", `/v1/sandboxes/${encodeURIComponent(this.id)}/wake`);
    this.state = "running";
  }

  /**
   * Fetch and synchronize the latest state, IP, and timestamps from the Thanaton daemon.
   */
  async refresh(): Promise<Sandbox> {
    const meta = await this.client.request<SandboxMetadata>("GET", `/v1/sandboxes/${encodeURIComponent(this.id)}`);
    this.tenantId = meta.tenant_id || (meta as any).tenant || this.tenantId;
    this.runtime = meta.runtime || this.runtime;
    this.state = meta.state || (meta as any).status || this.state || "unknown";
    this.hasDb = meta.has_db ?? this.hasDb;
    this.dbPort = meta.db_port;
    this.dbUrl = meta.db_url;
    this.bootDurationMs = Number(meta.boot_duration_ms ?? (meta as any).boot_time_ms ?? this.bootDurationMs ?? 0);
    this.createdAt = meta.created_at || this.createdAt;
    this.lastActiveAt = meta.last_active_at || this.lastActiveAt;
    return this;
  }

  /**
   * Retrieve WebSocket PTY gateway connection details for real-time interactive terminal access.
   */
  async ptyInfo(): Promise<PTYInfo> {
    return this.client.request<PTYInfo>("GET", `/v1/sandboxes/${encodeURIComponent(this.id)}/pty`);
  }

  /**
   * Expose a guest TCP port via Layer 4 TCP port forwarding.
   *
   * @param guestPort - Guest port inside the sandbox (e.g. 5432, 8080, 50051)
   * @param protocol - Transport protocol (default: 'tcp')
   * @param serviceName - Optional descriptive service name (e.g. 'postgres', 'grpc')
   */
  async exposePort(
    guestPort: number,
    protocol: string = "tcp",
    serviceName: string = "custom"
  ): Promise<PortForwarding> {
    const payload = {
      guest_port: guestPort,
      protocol,
      service_name: serviceName,
    };
    return this.client.request<PortForwarding>("POST", `/v1/sandboxes/${encodeURIComponent(this.id)}/ports`, payload);
  }

  /**
   * List all currently active Layer 4 TCP port forwardings for this sandbox.
   */
  async listPorts(): Promise<PortForwarding[]> {
    const res = await this.client.request<{ ports: PortForwarding[] }>(
      "GET",
      `/v1/sandboxes/${encodeURIComponent(this.id)}/ports`
    );
    return res.ports || [];
  }

  /**
   * Close and release an allocated Layer 4 TCP port forwarding.
   *
   * @param hostPort - Host port number to release
   */
  async closePort(hostPort: number): Promise<void> {
    await this.client.request("DELETE", `/v1/sandboxes/${encodeURIComponent(this.id)}/ports/${encodeURIComponent(String(hostPort))}`);
  }

  /**
   * List persistent ext4 volumes attached to this sandbox (/data).
   */
  async getVolumes(): Promise<VolumeAttachment[]> {
    const res = await this.client.request<{ volumes: VolumeAttachment[] }>(
      "GET",
      `/api/v1/sandboxes/volumes?sandbox_id=${encodeURIComponent(this.id)}`
    );
    return res.volumes || [];
  }

  /**
   * Attach a persistent sparse ext4 volume mounted at /data for SQLite/PocketBase scale-to-zero.
   */
  async attachVolume(options: { mountPath?: string; sizeGb?: number } = {}): Promise<VolumeAttachment> {
    const res = await this.client.request<{ volume: VolumeAttachment }>(
      "POST",
      "/api/v1/sandboxes/volumes",
      {
        sandbox_id: this.id,
        mount_path: options.mountPath || "/data",
        size_gb: options.sizeGb || 10,
      }
    );
    return res.volume;
  }

  /**
   * Inject environment secrets into the sandbox without rebuilding the rootfs. Timing is reported by the provider only if measured.
   */
  async injectSecrets(secrets: Record<string, string>): Promise<{ status: string; injection_time_us: number }> {
    return this.client.request<{ status: string; injection_time_us: number }>(
      "POST",
      "/api/v1/sandboxes/secrets/inject",
      {
        sandbox_id: this.id,
        secrets,
      }
    );
  }

  /**
   * Run adaptive dual-liveness probe (HTTP with raw TCP 3-way handshake fallback).
   */
  async probe(_port: number = 3000, _healthPath: string = "/health"): Promise<never> {
    throw new Error(
      "Sandbox.probe() (/api/v1/health/dual-probe) is retired and not enabled on the current deployment. Use client.health() or client.readyz() instead."
    );
  }

  /**
   * Capture running guest RAM state directly to /dev/shm. Latency: Not published.
   */
  async createRAMSnapshot(warmPackages: string[] = []): Promise<any> {
    return this.client.createRAMSnapshot(this.id, warmPackages);
  }

  /**
   * Restore this sandbox from a pre-warmed RAM snapshot.
   */
  async restoreRAMSnapshot(snapshotId: string): Promise<any> {
    return this.client.restoreRAMSnapshot(snapshotId, this.id);
  }

  /**
   * Inspect or configure eBPF kernel TAP outbound secret exfiltration firewall.
   */
  async configureSecretShield(action: "get" | "enable" | "disable" = "get"): Promise<any> {
    return this.client.configureSecretShield(this.id, { action });
  }

  /**
   * Capture real-time screenshot or CDP stream frame from headless browser canvas.
   */
  async captureBrowserDisplay(options: { format?: "jpeg" | "png" | "webp"; quality?: number } = {}): Promise<any> {
    return this.client.captureBrowserDisplay(this.id, options);
  }

  /**
   * Gracefully terminate guest processes, clean up database tables, delete TAP network interfaces,
   * unmount cgroups, and permanently reclaim sandbox resources. Destructive: the sandbox is removed.
   */
  async destroy(): Promise<void> {
    await this.client.request("DELETE", `/v1/sandboxes/${encodeURIComponent(this.id)}`);
    this.state = "stopped";
  }
}
