import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const openapiPath = path.join(repoRoot, "nephis-gateway/static/openapi.json");
const courseLabsSrcPath = path.join(repoRoot, "mcp-server/src/course-labs.ts");

const spec = JSON.parse(fs.readFileSync(openapiPath, "utf8"));
const courseLabsSrc = fs.readFileSync(courseLabsSrcPath, "utf8");

test("MCP server course-labs enums match OpenAPI 3.1.0 contract without drift", () => {
  assert.equal(spec.openapi, "3.1.0");

  for (const p of spec.components.schemas.LabProfile.enum) {
    assert.ok(courseLabsSrc.includes(`"${p}"`), `mcp-server course-labs.ts missing lab_profile "${p}"`);
  }
  const fmMatch = courseLabsSrc.match(/ALLOWED_FRONTEND_MODES\s*=\s*\[([\s\S]*?)\]\s*as const/);
  assert.ok(fmMatch, "mcp-server course-labs.ts missing ALLOWED_FRONTEND_MODES declaration");
  const mcpFrontendModes = Array.from(fmMatch[1].matchAll(/"([^"]+)"/g), (m) => m[1]);
  assert.deepEqual(
    mcpFrontendModes,
    spec.components.schemas.FrontendMode.enum,
    "mcp-server ALLOWED_FRONTEND_MODES must match OpenAPI FrontendMode.enum exactly without drifted values"
  );
  for (const gm of spec.components.schemas.GraderMode.enum) {
    assert.ok(courseLabsSrc.includes(`"${gm}"`), `mcp-server course-labs.ts missing grader_mode "${gm}"`);
  }
});

test("Every MCP course-labs endpoint and HTTP verb exists in OpenAPI 3.1.0 contract", () => {
  const mcpEndpoints = [
    { method: "post", specPath: "/api/v1/labs/{id}/branches", snippet: "/branches`" },
    { method: "post", specPath: "/api/v1/labs/{id}/branches/{branch}/reset", snippet: "/reset`" },
    { method: "post", specPath: "/api/v1/labs/{id}/branches/{branch}/grade", snippet: "/grade`" },
    { method: "post", specPath: "/api/v1/labs/{id}/branches/{branch}/freeze", snippet: "/freeze`" },
    { method: "post", specPath: "/api/v1/labs/{id}/branches/{branch}/autofreeze", snippet: "/autofreeze`" },
    { method: "post", specPath: "/api/v1/sandboxes/{id}/autofreeze", snippet: "/api/v1/sandboxes/${encodeURIComponent(sbCheck.value)}/autofreeze`" },
    { method: "post", specPath: "/v1/autofreeze", snippet: 'endpoint: "/v1/autofreeze"' },
    { method: "post", specPath: "/v1/projects/{id}/schema-pool/warm", snippet: "/schema-pool/warm`" },
    { method: "get", specPath: "/v1/projects/{id}/schema-pool", snippet: "/schema-pool`" },
  ];

  for (const ep of mcpEndpoints) {
    assert.ok(courseLabsSrc.includes(ep.snippet), `mcp-server course-labs.ts missing snippet ${ep.snippet}`);
    const pathObj = spec.paths[ep.specPath];
    assert.ok(pathObj, `OpenAPI spec missing MCP path ${ep.specPath}`);
    assert.ok(pathObj[ep.method], `OpenAPI spec path ${ep.specPath} missing HTTP verb ${ep.method.toUpperCase()}`);
  }
});
