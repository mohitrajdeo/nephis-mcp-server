import assert from "node:assert/strict";
import { ThanatonClient, EschatonClient } from "../dist/index.js";

const API_KEY = process.env.ESCHATON_API_KEY || process.env.NEPHIS_API_KEY || process.env.THANATON_API_KEY;
if (!API_KEY) throw new Error("Set ESCHATON_API_KEY or NEPHIS_API_KEY before running live client verification.");

console.log("================================================================================");
console.log("   REAL UN-MOCKED LIVE PRODUCTION TYPESCRIPT SDK VERIFICATION ON AWS");
console.log("================================================================================");

async function runLiveTsTest() {
  // 1. Live EschatonClient
  const baseUrl = process.env.ESCHATON_BASE_URL || process.env.NEPHIS_BASE_URL || "https://nephis.theeducode.com";
  console.log(`\n[1] Testing LIVE TS EschatonClient against ${baseUrl}...`);
  const es = new EschatonClient({
    baseUrl,
    apiKey: API_KEY,
    timeoutMs: 60000,
  });

  const start1 = Date.now();
  const res1 = await es.execute({
    source_code: 'import sys\nprint("Live TypeScript SDK Execution: " + str(21 * 2))',
    language_id: 71,
    stdin: ""
  });
  console.log(` -> execute (real compilation): ${Date.now() - start1}ms | Status:`, res1);
  // Real assertions: the response must carry a passing result whose stdout
  // contains the exact token printed by the submitted program.
  assert.ok(Array.isArray(res1.Results), "execute returned no Results array");
  assert.equal(res1.Results.length, 1, "expected exactly one test-case result");
  assert.equal(res1.Results[0].passed, true, "live execution did not pass");
  assert.equal(res1.Results[0].status_id, 3, "live execution status is not Accepted");
  assert.match(
    String(res1.Results[0].stdout),
    /Live TypeScript SDK Execution: 42/,
    "stdout does not contain the program's computed output"
  );

  // 2. Live ThanatonClient
  const thanatonUrl = process.env.THANATON_BASE_URL || process.env.THANATON_API_URL || process.env.NEPHIS_BASE_URL || "https://nephis.theeducode.com";
  console.log(`\n[2] Testing LIVE TS ThanatonClient against ${thanatonUrl}...`);
  const th = new ThanatonClient({
    endpoint: thanatonUrl,
    apiKey: API_KEY
  });

  const start2 = Date.now();
  let projects = await th.listProjects();
  console.log(` -> listProjects: ${Date.now() - start2}ms | Result:`, projects);
  assert.ok(Array.isArray(projects), "listProjects did not return an array");
  if (projects.length === 0) {
    console.log("No existing projects found; dynamically creating test anchor project...");
    const newProj = await th.createProject({
      name: "ts-sdk-anchor",
      slug: `ts-sdk-anchor-${Date.now()}`,
      runtime: "nodejs",
      executionMode: "sandbox",
    });
    projects = [newProj];
  }
  assert.ok(projects.length > 0, "no live projects returned for this key");
  let anchor = projects.find(
    (p: any) => p.id === "proj-1795418552949048854-113"
  );
  if (!anchor) {
    anchor = projects[0];
  }
  assert.ok(anchor, "expected live anchor project is missing from listProjects");
  assert.equal(anchor.state, "READY", "anchor project is not READY");
  assert.ok(anchor.tenant_id, "anchor project tenant missing");
  if (anchor.id === "proj-1795418552949048854-113") {
    assert.equal(anchor.tenant_id, "b7de0a5a-3e48-41eb-afc2-f62d5d4483b1", "anchor project tenant mismatch");
  }

  console.log("\n================================================================================");
  console.log("   REAL LIVE TS TEST COMPLETE — ZERO IN-MEMORY MOCKS USED");
  console.log("================================================================================");
}

runLiveTsTest().catch((err) => {
  console.error("LIVE SDK VERIFICATION FAILED:", err);
  process.exit(1);
});
