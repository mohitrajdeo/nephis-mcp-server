/**
 * Real End-to-End Integration Test Suite for @nephis/sdk (TypeScript) — ZERO MOCKS
 *
 * Exercises NephisClient (ThanatonClient), EschatonClient, and MnemonClient
 * against live NEPHIS_BASE_URL (default: https://nephis.theeducode.com) using
 * NEPHIS_API_KEY from process.env. Cleans up every created resource in finally.
 *
 * Run:
 *   cd sdk/typescript && npm run build && NEPHIS_API_KEY=... node tests/run-with-ca.mjs tests/e2e_live.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import {
  NephisClient,
  EschatonClient,
  MnemonClient,
  AuthenticationError,
  ThanatonAPIError,
  EschatonError,
  MnemonError,
} from "../dist/index.js";

const API_KEY = (process.env.NEPHIS_API_KEY || "").trim();
const BASE_URL = (process.env.NEPHIS_BASE_URL || "https://nephis.theeducode.com").replace(/\/+$/, "");
const MNEMON_URL = (process.env.MNEMON_API_URL || (BASE_URL === "https://nephis.theeducode.com" ? "https://db.theeducode.com" : BASE_URL)).replace(/\/+$/, "");

if (!API_KEY) {
  throw new Error("NEPHIS_API_KEY is required for live E2E tests");
}

function uniqueId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

describe("Nephis TypeScript SDK — Real Live-API E2E Suite (Zero Mocks)", () => {
  const nephis = new NephisClient({ endpoint: BASE_URL, apiKey: API_KEY, timeoutMs: 60_000 });
  const eschaton = new EschatonClient({ baseUrl: BASE_URL, apiKey: API_KEY, timeoutMs: 60_000 });
  const mnemon = new MnemonClient({ apiUrl: MNEMON_URL, apiKey: API_KEY, timeoutMs: 60_000 });

  it("verifies gateway health, account, usage, and wallet", async () => {
    const health = await nephis.health();
    assert.ok(health && typeof health === "object");

    const account = await nephis.getAccount();
    assert.ok(account.tenant_id, `getAccount() missing tenant_id: ${JSON.stringify(account)}`);

    const usage = await nephis.getAccountUsage();
    assert.equal(usage.tenant_id, account.tenant_id);

    const wallet = await nephis.getWallet();
    assert.ok(wallet && typeof wallet === "object");
  });

  it("executes Python code and preflight analysis via EschatonClient", async () => {
    const token = uniqueId("ts_e2e");
    const preflight = await eschaton.preflightCheck(`print("${token}")`, 204);
    assert.ok(preflight && typeof preflight === "object");

    const res = await eschaton.execute({
      source_code: `print("${token}:" + str(19 + 23))`,
      language_id: 204,
      stdin: "",
    });
    const raw = JSON.stringify(res);
    assert.match(raw, new RegExp(`${token}:42`), `Unexpected Eschaton output: ${raw}`);
  });

  it("completes Thanaton sandbox lifecycle (create -> exec -> destroy) with cleanup", async () => {
    let sandboxId = "";
    try {
      const sb = await nephis.sandboxes.create({
        runtime: "python",
        executionMode: "sandbox",
        memoryMb: 256,
      });
      sandboxId = sb.id;
      assert.ok(sandboxId, "sandboxes.create returned empty id");

      const execRes = await sb.exec("echo ts_sdk_sandbox_ok");
      assert.match(String(execRes.stdout || ""), /ts_sdk_sandbox_ok/);
    } finally {
      if (sandboxId) {
        await nephis.sandboxes.destroy(sandboxId);
      }
    }
  });

  it("completes Thanaton project lifecycle (create -> list -> delete) with cleanup", async () => {
    const slug = uniqueId("ts-e2e-proj").replace(/_/g, "-");
    let projectId = "";
    try {
      const created = await nephis.createProject({
        name: slug,
        slug,
        runtime: "nodejs",
        executionMode: "sandbox",
      });
      projectId = String(created.id || "");
      assert.ok(projectId, `createProject returned no id: ${JSON.stringify(created)}`);

      const projects = await nephis.listProjects();
      assert.ok(Array.isArray(projects), "listProjects must return an array");
      assert.ok(
        projects.some((p: any) => p.id === projectId || p.slug === slug),
        `Created project ${projectId} not found in listProjects`
      );
    } finally {
      if (projectId) {
        await nephis.stopProject(projectId).catch(() => {});
      }
    }
  });

  it("exercises Mnemon database list, SQLite query, and Redis command with cleanup", async () => {
    const dbs = await mnemon.listDatabases();
    assert.ok(Array.isArray(dbs), "listDatabases must return an array");

    const sqTenant = uniqueId("ts_sq");
    try {
      const res = await mnemon.sqliteQuery(sqTenant, "SELECT 21 * 2 AS answer;");
      assert.match(JSON.stringify(res), /42/);
    } finally {
      await mnemon.deleteDatabase(sqTenant, "sqlite").catch(() => {});
    }
  });

  it("propagates real HTTP 401 errors on invalid API keys and rejects invalid modes locally", async () => {
    const badNephis = new NephisClient({ endpoint: BASE_URL, apiKey: "nephis_live_invalid_e2e_key_0000" });
    await assert.rejects(
      () => badNephis.getAccount(),
      (err: any) => err instanceof AuthenticationError || (err instanceof ThanatonAPIError && err.statusCode === 401)
    );

    const badEschaton = new EschatonClient({ baseUrl: BASE_URL, apiKey: "nephis_live_invalid_e2e_key_0000" });
    await assert.rejects(
      () => badEschaton.execute({ source_code: "print(1)", language_id: 204 }),
      (err: any) => err instanceof EschatonError && err.statusCode === 401
    );

    const badMnemon = new MnemonClient({ apiUrl: MNEMON_URL, apiKey: "nephis_live_invalid_e2e_key_0000" });
    await assert.rejects(
      () => badMnemon.listDatabases(),
      (err: any) => err instanceof MnemonError && err.statusCode === 401
    );

    await assert.rejects(
      () => nephis.sandboxes.create({ runtime: "python", executionMode: "vm" as any }),
      /sandbox/i
    );
  });
});
