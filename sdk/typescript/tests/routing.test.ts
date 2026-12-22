import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EschatonClient } from "../dist/index.js";

function clientWithVerdict(verdict: any): EschatonClient {
  const client = new EschatonClient({ baseUrl: "http://localhost", apiKey: "esk_test" });
  (client as any).preflightCheck = async () => verdict;
  return client;
}

describe("Eschaton SDK routing", () => {
  it("routes blocked OS source to a Thanaton microVM", async () => {
    const calls: any[] = [];
    const client = clientWithVerdict({
      allowed: false,
      verdict: "blocked",
      blocked_reason: "os module is not supported in-process",
      recommended_backend: "thanaton_microvm",
    });

    const result = await client.executeRouted({
      sourceCode: "import os\nprint(os.getcwd())",
      languageId: 204,
      thanatonClient: {
        runCode: async (opts: any) => {
          calls.push(opts);
          return { stdout: "vm-ok", exitCode: 0 };
        },
      },
    });

    assert.equal(result.routedTo, "thanaton_sandbox");
    assert.equal(result.result.stdout, "vm-ok");
    assert.equal(calls[0].language, "python");
  });

  it("routes DBMS with mnemon backend to a real Mnemon query", async () => {
    const calls: any[] = [];
    const client = clientWithVerdict({ allowed: true, verdict: "allowed", recommended_backend: "eschaton" });

    const result = await client.executeRouted({
      sourceCode: "SELECT 1",
      suite: "DBMS",
      dbBackend: "mnemon",
      tenantId: "tenant-1",
      mnemonClient: {
        query: async (tenantId: string, sql: string) => {
          calls.push([tenantId, sql]);
          return { rows: [{ ok: true }] };
        },
      },
    });

    assert.equal(result.routedTo, "mnemon");
    assert.deepEqual(calls, [["tenant-1", "SELECT 1"]]);
  });

  it("keeps allowed source in Eschaton", async () => {
    const calls: any[] = [];
    const client = clientWithVerdict({ allowed: true, verdict: "allowed", recommended_backend: "eschaton" });
    (client as any).executeSuite = async (opts: any) => {
      calls.push(opts);
      return { Results: [{ passed: true }] };
    };

    const result = await client.executeRouted({ sourceCode: "print(42)", languageId: 204, suite: "Void" });

    assert.equal(result.routedTo, "eschaton");
    assert.equal(calls[0].suite, "Void");
  });
});
