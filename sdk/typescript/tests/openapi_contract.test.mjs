import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const openapiPath = path.join(repoRoot, "nephis-gateway/static/openapi.json");
const clientSrcPath = path.join(repoRoot, "sdk/typescript/src/client.ts");
const typesSrcPath = path.join(repoRoot, "sdk/typescript/src/types.ts");

const spec = JSON.parse(fs.readFileSync(openapiPath, "utf8"));
const clientDirPath = path.join(repoRoot, "sdk/typescript/src/client");
const clientSrc = [
  fs.readFileSync(clientSrcPath, "utf8"),
  ...(fs.existsSync(clientDirPath)
    ? fs.readdirSync(clientDirPath).filter((f) => f.endsWith(".ts")).map((f) => fs.readFileSync(path.join(clientDirPath, f), "utf8"))
    : []),
].join("\n");
const typesSrc = fs.readFileSync(typesSrcPath, "utf8");

test("OpenAPI 3.1.0 contract structure and core enums match TypeScript SDK", () => {
  assert.equal(spec.openapi, "3.1.0");

  const labProfiles = spec.components.schemas.LabProfile.enum;
  assert.deepEqual(labProfiles, ["browser_zero", "request_pooled", "checkpoint_lean", "dedicated"]);
  for (const p of labProfiles) {
    assert.ok(clientSrc.includes(`"${p}"`), `TypeScript client.ts missing lab_profile "${p}"`);
    assert.ok(typesSrc.includes(`"${p}"`), `TypeScript types.ts missing lab_profile "${p}"`);
  }

  const frontendModes = spec.components.schemas.FrontendMode.enum;
  assert.deepEqual(frontendModes, ["browser_react", "server"]);
  for (const fm of frontendModes) {
    assert.ok(clientSrc.includes(`"${fm}"`), `TypeScript client.ts missing frontend_mode "${fm}"`);
    assert.ok(typesSrc.includes(`"${fm}"`), `TypeScript types.ts missing frontend_mode "${fm}"`);
  }

  const graderModes = spec.components.schemas.GraderMode.enum;
  assert.deepEqual(graderModes, ["external_diff", "pytest", "playwright", "sql"]);
  for (const gm of graderModes) {
    assert.ok(clientSrc.includes(`"${gm}"`), `TypeScript client.ts missing grader_mode "${gm}"`);
    assert.ok(typesSrc.includes(`"${gm}"`), `TypeScript types.ts missing grader_mode "${gm}"`);
  }
});

test("Every TypeScript SDK course-lab & cohort route + HTTP verb exists in OpenAPI 3.1 contract", () => {
  const sdkRoutes = [
    { method: "post", specPath: "/api/v1/labs/{id}/branches", srcPattern: /"POST",\s*\n\s*`\/api\/v1\/labs\/\$\{encodeURIComponent\(labId\)\}\/branches`/ },
    { method: "post", specPath: "/api/v1/labs/{id}/branches/{branch}/reset", srcPattern: /"POST",\s*\n\s*`\/api\/v1\/labs\/\$\{encodeURIComponent\(labId\)\}\/branches\/\$\{encodeURIComponent\(branch\)\}\/reset`/ },
    { method: "put", specPath: "/api/v1/labs/{id}/branches/{branch}/files-diff", srcPattern: /"PUT",\s*\n\s*`\/api\/v1\/labs\/\$\{encodeURIComponent\(labId\)\}\/branches\/\$\{encodeURIComponent\(branch\)\}\/files-diff`/ },
    { method: "post", specPath: "/api/v1/labs/{id}/branches/{branch}/grade", srcPattern: /"POST",\s*\n\s*`\/api\/v1\/labs\/\$\{encodeURIComponent\(labId\)\}\/branches\/\$\{encodeURIComponent\(branch\)\}\/grade\$\{qs\}`/ },
    { method: "get", specPath: "/api/v1/labs/{id}/branches/{branch}/grade/{job_id}", srcPattern: /"GET",\s*\n\s*`\/api\/v1\/labs\/\$\{encodeURIComponent\(labId\)\}\/branches\/\$\{encodeURIComponent\(branch\)\}\/grade\/\$\{encodeURIComponent\(jobId\)\}`/ },
    { method: "get", specPath: "/api/v1/labs/{id}/webhooks/receipts", srcPattern: /"GET",\s*\n\s*`\/api\/v1\/labs\/\$\{encodeURIComponent\(labId\)\}\/webhooks\/receipts`/ },
    { method: "post", specPath: "/v1/cohorts/prewarm", srcPattern: /"POST",\s*\n\s*"\/v1\/cohorts\/prewarm"/ },
    { method: "post", specPath: "/v1/cohorts/reservations", srcPattern: /"POST",\s*"\/v1\/cohorts\/reservations"/ },
    { method: "get", specPath: "/v1/cohorts/{id}", srcPattern: /"GET",\s*`\/v1\/cohorts\/\$\{encodeURIComponent\(cohortId\)\}`/ },
    { method: "get", specPath: "/v1/cohorts/{id}/fleet", srcPattern: /"GET",\s*`\/v1\/cohorts\/\$\{encodeURIComponent\(cohortId\)\}\/fleet`/ },
    { method: "post", specPath: "/v1/cohorts/{id}/teardown", srcPattern: /"POST",\s*\n\s*`\/v1\/cohorts\/\$\{encodeURIComponent\(cohortId\)\}\/teardown`/ },
  ];

  for (const r of sdkRoutes) {
    assert.ok(r.srcPattern.test(clientSrc), `TypeScript SDK client.ts missing expected call for ${r.method.toUpperCase()} ${r.specPath}`);
    const pathObj = spec.paths[r.specPath];
    assert.ok(pathObj, `OpenAPI spec missing path ${r.specPath}`);
    assert.ok(pathObj[r.method], `OpenAPI spec path ${r.specPath} missing verb ${r.method.toUpperCase()}`);
  }
});
