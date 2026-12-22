import type { FrontendMode, FrontendProfile, LabGradeOptions, LabGradeResult } from "./types.js";

export interface BrowserReactCompiler {
  transform(code: string, loader?: "jsx" | "tsx" | "js" | "ts"): Promise<{ code: string }>;
}

export interface BrowserReactEsmConfig {
  /** Self-hosted or pinned HTTPS URL for React ESM (e.g. "/vendor/react-18/react.esm.js" or "https://..."). */
  reactEsmUrl?: string;
  /** Self-hosted or pinned HTTPS URL for ReactDOM client ESM. */
  reactDomClientEsmUrl?: string;
  /** Optional Subresource Integrity hash (e.g. "sha384-...") for reactEsmUrl. */
  reactEsmIntegrity?: string;
  /** Optional Subresource Integrity hash (e.g. "sha384-...") for reactDomClientEsmUrl. */
  reactDomClientEsmIntegrity?: string;
}

export interface BrowserReactRunnerOptions extends BrowserReactEsmConfig {
  starterFiles: Record<string, string>;
  entryFile?: string;
  apiBaseUrl?: string;
  frontendMode?: FrontendMode;
  profile?: FrontendProfile;
  compiler?: BrowserReactCompiler;
}

export interface BrowserReactPreviewSuccess {
  ok: true;
  frontend_mode: "browser_react";
  profile: FrontendProfile;
  entryFile: string;
  apiBaseUrl: string;
  compiledCode: string;
  compiledBytes: number;
  compileMs: number;
  previewHtml: string;
  filesDiff: Record<string, string>;
}

export interface BrowserReactPreviewFailure {
  ok: false;
  frontend_mode: "browser_react";
  profile: FrontendProfile;
  entryFile: string;
  error: string;
  compileMs: number;
}

export type BrowserReactPreviewResult = BrowserReactPreviewSuccess | BrowserReactPreviewFailure;

const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const PROTECTED_TOP_DIRS = new Set([".git", "node_modules", ".grader", "grader", "grade"]);
const FORBIDDEN_ENCODED_PATH_RE = /%(?:2e|2f|5c|00|0a|0d)/i;
export const MAX_FILES_DIFF_ENTRIES = 500;
export const MAX_FILES_DIFF_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MiB

export const DEFAULT_REACT_ESM_URL = "https://esm.sh/react@18.3.1?dev";
export const DEFAULT_REACT_DOM_CLIENT_ESM_URL = "https://esm.sh/react-dom@18.3.1/client?dev";

export function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function validateEsmModuleUrl(rawUrl: string | undefined, fallback: string, fieldName: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    if (/[\x00-\x1f\x7f"'<>\\]/.test(trimmed)) {
      throw new Error(`Invalid ${fieldName} "${trimmed}": contains forbidden characters`);
    }
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${fieldName} "${trimmed}": must be an https: URL or root-relative path`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Invalid ${fieldName} "${trimmed}": protocol must be https:`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid ${fieldName} "${trimmed}": credentials in URL are not allowed`);
  }
  return parsed.toString();
}

function validateSriHash(rawIntegrity: string | undefined, fieldName: string): string {
  const trimmed = (rawIntegrity || "").trim();
  if (!trimmed) return "";
  if (!/^(?:sha256|sha384|sha512)-[A-Za-z0-9+/=]+(?:\s+(?:sha256|sha384|sha512)-[A-Za-z0-9+/=]+)*$/.test(trimmed)) {
    throw new Error(`Invalid ${fieldName} "${trimmed}": expected valid SRI hash (sha256-/sha384-/sha512-...)`);
  }
  return trimmed;
}

export function validateDiffFilePath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.length > 256 || rawPath !== rawPath.trim()) {
    throw new Error(`Invalid files_diff path: must be 1..256 trimmed characters`);
  }
  if (/[\x00-\x1f\x7f\\:]/.test(rawPath)) {
    throw new Error(`Invalid files_diff path "${rawPath}": contains forbidden characters`);
  }
  if (FORBIDDEN_ENCODED_PATH_RE.test(rawPath)) {
    throw new Error(`Invalid files_diff path "${rawPath}": contains forbidden URL-encoded characters`);
  }
  if (rawPath.startsWith("/") || rawPath.startsWith("~") || rawPath.includes("//")) {
    throw new Error(`Invalid files_diff path "${rawPath}": absolute or non-canonical paths are not allowed`);
  }
  const segments = rawPath.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error(`Invalid files_diff path "${rawPath}": path traversal or empty segment is not allowed`);
    }
    if (FORBIDDEN_PATH_SEGMENTS.has(seg.toLowerCase())) {
      throw new Error(`Invalid files_diff path "${rawPath}": reserved segment "${seg}" is not allowed`);
    }
  }
  if (PROTECTED_TOP_DIRS.has(segments[0].toLowerCase())) {
    throw new Error(`Invalid files_diff path "${rawPath}": protected directory "${segments[0]}" is not allowed`);
  }
  return segments.join("/");
}

export function validateFilesDiff(filesDiff: unknown): Record<string, string | null> {
  if (!filesDiff || typeof filesDiff !== "object" || Array.isArray(filesDiff)) {
    throw new Error("Invalid files_diff: must be an object mapping relative file paths to string contents (or null).");
  }
  const keys = Object.keys(filesDiff as Record<string, unknown>);
  if (keys.length > MAX_FILES_DIFF_ENTRIES) {
    throw new Error(`Invalid files_diff: exceeds maximum of ${MAX_FILES_DIFF_ENTRIES} entries.`);
  }
  const validated: Record<string, string | null> = Object.create(null);
  const encoder = new TextEncoder();
  let totalBytes = 0;
  for (const key of keys) {
    const clean = validateDiffFilePath(key);
    const val = (filesDiff as Record<string, unknown>)[key];
    if (val !== null && typeof val !== "string") {
      throw new Error(`Invalid files_diff content for "${clean}": expected string or null.`);
    }
    if (typeof val === "string") {
      totalBytes += encoder.encode(val).length;
      if (totalBytes > MAX_FILES_DIFF_TOTAL_BYTES) {
        throw new Error(`Invalid files_diff: total payload exceeds ${MAX_FILES_DIFF_TOTAL_BYTES} bytes.`);
      }
    }
    validated[clean] = val;
  }
  return Object.assign({}, validated);
}

export function validateApiBaseUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid apiBaseUrl "${trimmed}": must be a valid http(s) URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid apiBaseUrl "${trimmed}": protocol must be http: or https:`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid apiBaseUrl "${trimmed}": credentials in URL are not allowed`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function computeFilesDiff(
  starterFiles: Record<string, string>,
  currentFiles: Record<string, string>
): Record<string, string> {
  const diff: Record<string, string> = {};
  for (const [rawPath, content] of Object.entries(currentFiles)) {
    const cleanPath = validateDiffFilePath(rawPath);
    if (typeof content !== "string") {
      throw new Error(`Invalid files_diff content for "${cleanPath}": expected string`);
    }
    if (starterFiles[cleanPath] !== content && starterFiles[rawPath] !== content) {
      diff[cleanPath] = content;
    }
  }
  return diff;
}

export function buildBrowserReactIframeHtml(
  compiledEsmCode: string,
  options: BrowserReactEsmConfig & { apiBaseUrl?: string; profile?: FrontendProfile; css?: string } = {}
): string {
  const safeBaseUrl = validateApiBaseUrl(options.apiBaseUrl);
  const encodedCode = safeInlineJson(compiledEsmCode);
  const encodedBaseUrl = safeInlineJson(safeBaseUrl);
  const safeCss = (options.css || "").replace(/<\/style/gi, "<\\/style");

  const reactUrl = validateEsmModuleUrl(options.reactEsmUrl, DEFAULT_REACT_ESM_URL, "reactEsmUrl");
  const reactDomClientUrl = validateEsmModuleUrl(
    options.reactDomClientEsmUrl,
    DEFAULT_REACT_DOM_CLIENT_ESM_URL,
    "reactDomClientEsmUrl"
  );
  const reactIntegrity = validateSriHash(options.reactEsmIntegrity, "reactEsmIntegrity");
  const reactDomClientIntegrity = validateSriHash(
    options.reactDomClientEsmIntegrity,
    "reactDomClientEsmIntegrity"
  );

  const preloadLinks: string[] = [];
  if (reactIntegrity) {
    preloadLinks.push(
      `    <link rel="modulepreload" href="${escapeHtmlAttr(reactUrl)}" integrity="${escapeHtmlAttr(reactIntegrity)}" crossorigin="anonymous" />`
    );
  }
  if (reactDomClientIntegrity) {
    preloadLinks.push(
      `    <link rel="modulepreload" href="${escapeHtmlAttr(reactDomClientUrl)}" integrity="${escapeHtmlAttr(reactDomClientIntegrity)}" crossorigin="anonymous" />`
    );
  }
  const importMapJson = safeInlineJson({
    imports: {
      react: reactUrl,
      "react-dom/client": reactDomClientUrl,
    },
  });

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="referrer" content="no-referrer" />
    <style>
      body{margin:0;background:#fff;color:#0f172a;font-family:system-ui,-apple-system,sans-serif;}
      ${safeCss}
    </style>
${preloadLinks.length > 0 ? preloadLinks.join("\n") + "\n" : ""}    <script type="importmap">
      ${importMapJson}
    </script>
  </head>
  <body>
    <div id="root"></div>
    <script type="module">
      import React from 'react';
      import { createRoot } from 'react-dom/client';

      const API_BASE_URL = ${encodedBaseUrl};
      window.__NEPHIS_API_BASE_URL__ = API_BASE_URL;
      if (API_BASE_URL) {
        const nativeFetch = window.fetch.bind(window);
        window.fetch = function(input, init) {
          if (typeof input === 'string' && input.startsWith('/') && !input.startsWith('//')) {
            return nativeFetch(API_BASE_URL + input, init);
          }
          return nativeFetch(input, init);
        };
      }

      const rootEl = document.getElementById('root');
      const showErr = (msg) => {
        const pre = document.createElement('pre');
        pre.style.cssText = 'margin:12px;padding:10px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;border-radius:6px;font-size:12px;white-space:pre-wrap;';
        pre.textContent = String(msg);
        rootEl.replaceChildren(pre);
      };
      window.addEventListener('error', (e) => showErr((e.error && e.error.stack) || e.message));
      window.addEventListener('unhandledrejection', (e) => showErr((e.reason && e.reason.stack) || e.reason));

      (async () => {
        const blobUrl = URL.createObjectURL(new Blob([${encodedCode}], { type: 'application/javascript' }));
        try {
          const mod = await import(blobUrl);
          const Comp = mod.default || Object.values(mod).find((v) => typeof v === 'function');
          if (typeof Comp !== 'function') {
            showErr('No React component exported from entry file.');
            return;
          }
          createRoot(rootEl).render(React.createElement(Comp, { apiBaseUrl: API_BASE_URL }));
        } catch (err) {
          showErr(err && (err.stack || err.message) ? (err.stack || err.message) : err);
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      })();
    <\/script>
  </body>
</html>`;
}

export class BrowserReactRunner {
  public readonly frontendMode: FrontendMode;
  public readonly profile: FrontendProfile;
  public readonly entryFile: string;
  public apiBaseUrl: string;

  private readonly starterFiles: Record<string, string>;
  private readonly currentFiles: Record<string, string>;
  private readonly compiler?: BrowserReactCompiler;
  private readonly esmConfig: BrowserReactEsmConfig;

  constructor(options: BrowserReactRunnerOptions) {
    this.frontendMode = options.frontendMode ?? "browser_react";
    this.profile = options.profile ?? "browser_zero";
    this.apiBaseUrl = validateApiBaseUrl(options.apiBaseUrl);
    this.compiler = options.compiler;
    this.esmConfig = {
      reactEsmUrl: options.reactEsmUrl,
      reactDomClientEsmUrl: options.reactDomClientEsmUrl,
      reactEsmIntegrity: options.reactEsmIntegrity,
      reactDomClientEsmIntegrity: options.reactDomClientEsmIntegrity,
    };

    this.starterFiles = {};
    this.currentFiles = {};
    for (const [k, v] of Object.entries(options.starterFiles || {})) {
      const clean = validateDiffFilePath(k);
      this.starterFiles[clean] = v;
      this.currentFiles[clean] = v;
    }

    const keys = Object.keys(this.starterFiles);
    this.entryFile = options.entryFile
      ? validateDiffFilePath(options.entryFile)
      : keys.find((k) => /\.(jsx|tsx)$/i.test(k)) || keys[0] || "src/App.jsx";
  }

  updateFile(filePath: string, content: string): void {
    const clean = validateDiffFilePath(filePath);
    if (typeof content !== "string") {
      throw new Error(`Content for "${clean}" must be a string`);
    }
    this.currentFiles[clean] = content;
  }

  setApiBaseUrl(apiBaseUrl: string): void {
    this.apiBaseUrl = validateApiBaseUrl(apiBaseUrl);
  }

  getFilesDiff(): Record<string, string> {
    return computeFilesDiff(this.starterFiles, this.currentFiles);
  }

  getChangedFileCount(): number {
    return Object.keys(this.getFilesDiff()).length;
  }

  async compilePreview(compilerOverride?: BrowserReactCompiler): Promise<BrowserReactPreviewResult> {
    const start = typeof performance !== "undefined" ? performance.now() : Date.now();
    const compiler = compilerOverride ?? this.compiler;
    if (!compiler) {
      return {
        ok: false,
        frontend_mode: "browser_react",
        profile: this.profile,
        entryFile: this.entryFile,
        error: "No client-side React compiler (esbuild-wasm) configured.",
        compileMs: 0,
      };
    }
    const source = this.currentFiles[this.entryFile];
    if (typeof source !== "string") {
      return {
        ok: false,
        frontend_mode: "browser_react",
        profile: this.profile,
        entryFile: this.entryFile,
        error: `Entry file "${this.entryFile}" not found in workspace.`,
        compileMs: 0,
      };
    }
    const loader = this.entryFile.endsWith(".tsx")
      ? "tsx"
      : this.entryFile.endsWith(".ts")
        ? "ts"
        : this.entryFile.endsWith(".js")
          ? "js"
          : "jsx";
    try {
      const transformed = await compiler.transform(source, loader);
      const cssFile = Object.keys(this.currentFiles).find((k) => k.endsWith(".css"));
      const previewHtml = buildBrowserReactIframeHtml(transformed.code, {
        apiBaseUrl: this.apiBaseUrl,
        profile: this.profile,
        css: cssFile ? this.currentFiles[cssFile] : undefined,
        ...this.esmConfig,
      });
      const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - start;
      return {
        ok: true,
        frontend_mode: "browser_react",
        profile: this.profile,
        entryFile: this.entryFile,
        apiBaseUrl: this.apiBaseUrl,
        compiledCode: transformed.code,
        compiledBytes: transformed.code.length,
        compileMs: Number(elapsed.toFixed(2)),
        previewHtml,
        filesDiff: this.getFilesDiff(),
      };
    } catch (err) {
      const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - start;
      return {
        ok: false,
        frontend_mode: "browser_react",
        profile: this.profile,
        entryFile: this.entryFile,
        error: err instanceof Error ? err.message : String(err),
        compileMs: Number(elapsed.toFixed(2)),
      };
    }
  }

  buildGradePayload(options: LabGradeOptions = {}): LabGradeOptions {
    return {
      ...options,
      frontend_mode: this.frontendMode,
      profile: this.profile,
      files_diff: this.getFilesDiff(),
    };
  }

  async submitGrade(
    client: { gradeLabBranch(labId: string, branch: string, options?: LabGradeOptions): Promise<LabGradeResult> },
    labId: string,
    branch: string,
    options: LabGradeOptions = {}
  ): Promise<LabGradeResult> {
    return client.gradeLabBranch(labId, branch, this.buildGradePayload(options));
  }
}
