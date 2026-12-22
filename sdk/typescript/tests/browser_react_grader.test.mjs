import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SDK_SRC = path.resolve(__dirname, "../src");

test("SDK browserReact.ts exports BrowserReactRunner, diff helpers, and XSS-safe iframe builder", () => {
  const src = fs.readFileSync(path.join(SDK_SRC, "browserReact.ts"), "utf8");
  assert.ok(src.includes("export class BrowserReactRunner"));
  assert.ok(src.includes("export function computeFilesDiff("));
  assert.ok(src.includes("export function validateDiffFilePath("));
  assert.ok(src.includes("export function validateApiBaseUrl("));
  assert.ok(src.includes("export function buildBrowserReactIframeHtml("));
  assert.ok(src.includes("window.__NEPHIS_API_BASE_URL__"));
  assert.ok(src.includes("<\\/script>"), "iframe template must emit valid closing script tag");
  assert.ok(!src.includes("Math.random("), "must not use Math.random");
});

test("SDK client.ts gradeLabBranch normalizes filesDiff, clientBundleRef, frontendMode, webhookUrl and validates paths", () => {
  const clientDir = path.join(SDK_SRC, "client");
  const clientParts = [fs.readFileSync(path.join(SDK_SRC, "client.ts"), "utf8")];
  if (fs.existsSync(clientDir)) {
    for (const f of fs.readdirSync(clientDir).filter((x) => x.endsWith(".ts"))) {
      clientParts.push(fs.readFileSync(path.join(clientDir, f), "utf8"));
    }
  }
  const clientSrc = clientParts.join("\n");
  assert.ok(clientSrc.includes("const filesDiff = options.filesDiff ?? options.files_diff;"));
  assert.ok(clientSrc.includes("validateFilesDiff(filesDiff)") || clientSrc.includes("validateDiffFilePath(k)"));
  assert.ok(clientSrc.includes("payload.files_diff = validated;"));
  assert.ok(clientSrc.includes("payload.client_bundle_ref = clientBundleRef;"));
  assert.ok(clientSrc.includes("payload.frontend_mode = frontendMode;"));
  assert.ok(clientSrc.includes("payload.webhook_url = webhookUrl;"));
});

test("SDK types.ts and index.ts expose FrontendMode, FrontendProfile, LabGradeReceipt, and deterministic verdict fields", () => {
  const typesSrc = fs.readFileSync(path.join(SDK_SRC, "types.ts"), "utf8");
  assert.ok(typesSrc.includes('export type FrontendMode = "browser_react" | "server";'));
  assert.ok(typesSrc.includes('export type FrontendProfile = "browser_zero" | "checkpoint_lean";'));
  assert.ok(typesSrc.includes("export interface LabGradeReceipt"));
  assert.ok(typesSrc.includes("wall_ms?: number;"));
  assert.ok(typesSrc.includes("tests_passed?: number;"));
  assert.ok(typesSrc.includes("tests_total?: number;"));

  const idxSrc = fs.readFileSync(path.join(SDK_SRC, "index.ts"), "utf8");
  assert.ok(idxSrc.includes("BrowserReactRunner"));
  assert.ok(idxSrc.includes("computeFilesDiff"));
  assert.ok(idxSrc.includes("FrontendMode"));
  assert.ok(idxSrc.includes("LabGradeReceipt"));
});
