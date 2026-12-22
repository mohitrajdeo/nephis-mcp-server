import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SDK_ROOT = path.resolve(__dirname, "..");

/**
 * Strips TypeScript-only syntax from pure zero-dep SDK modules so offline
 * Node 18 `node --test` can execute the real `src/` modules without tsc/npm.
 */
function stripTsToJs(raw) {
  let out = raw;
  // Remove import type blocks and inline `type Foo` specifiers
  out = out.replace(/import\s+type\s+\{[\s\S]*?\}\s+from\s+["'][^"']+["'];?/g, "");
  out = out.replace(/export\s+type\s+\{[\s\S]*?\}\s+from\s+["'][^"']+["'];?/g, "");
  out = out.replace(/,\s*type\s+\w+/g, "");
  out = out.replace(/\{\s*type\s+\w+\s*,/g, "{");
  // Remove declare const/var/let statements
  out = out.replace(/^\s*declare\s+(?:const|let|var)\s+[^;\n]+;?/gm, "");
  // Remove export interface / interface blocks (handles nested braces up to 2 levels)
  out = out.replace(/^(?:export\s+)?interface\s+\w+(?:\s+extends\s+[^{]+)?\s*\{[\s\S]*?^\}/gm, "");
  // Remove export type / type alias lines
  out = out.replace(/^(?:export\s+)?type\s+\w+(?:<[^>]+>)?\s*=[\s\S]*?;\s*$/gm, "");
  // Remove constructor parameter properties (public/private/readonly) -> assign in body
  out = out.replace(
    /constructor\s*\(([\s\S]*?)\)\s*\{/g,
    (match, params) => {
      const assigns = [];
      const cleanedParams = [];
      // Split top-level comma-separated params
      let depth = 0;
      let cur = "";
      const parts = [];
      for (let i = 0; i < params.length; i++) {
        const ch = params[i];
        if (ch === "(" || ch === "{" || ch === "[" || ch === "<") depth++;
        else if (ch === ")" || ch === "}" || ch === "]" || ch === ">") depth--;
        if (ch === "," && depth === 0) {
          parts.push(cur);
          cur = "";
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) parts.push(cur);
      for (const p of parts) {
        const trimmed = p.trim();
        if (!trimmed) continue;
        const propMatch = trimmed.match(/^(?:(?:public|private|protected|readonly)\s+)+(\w+)(\??)\s*(?::[^=]+)?(\s*=\s*[\s\S]+)?$/);
        if (propMatch) {
          const [, name, , defVal] = propMatch;
          cleanedParams.push(defVal ? `${name}${defVal}` : name);
          assigns.push(`this.${name} = ${name};`);
        } else {
          cleanedParams.push(stripParamType(trimmed));
        }
      }
      if (assigns.length === 0) return `constructor(${cleanedParams.join(", ")}) {`;
      return `constructor(${cleanedParams.join(", ")}) { /*__CTOR_ASSIGNS__:${assigns.join(" ")}*/`;
    }
  );
  // Place constructor parameter-property assignments after super(...) when present
  out = out.replace(/constructor\(([^)]*)\)\s*\{\s*\/\*__CTOR_ASSIGNS__:([^\*]*)\*\//g, (m, pList, assigns, offset, full) => {
    const rest = full.slice(offset + m.length, offset + m.length + 600);
    if (/^\s*(?:const\s+[\s\S]*?;\s*)?super\(/.test(rest)) {
      return `constructor(${pList}) { /*__DEFER_ASSIGNS__:${assigns}*/`;
    }
    return `constructor(${pList}) { ${assigns}`;
  });
  out = out.replace(/\/\*__DEFER_ASSIGNS__:([^\*]*)\*\/([\s\S]*?super\([\s\S]*?\);)/g, "$2 $1");
    // Remove class field declarations with type annotations (public/private/readonly foo?: Type;)
  out = out.replace(/^\s*(?:public|private|protected|readonly)\s+(?:readonly\s+)?\w+\??\s*:\s*[^=;\n]+;\s*$/gm, "");
  // Strip access modifiers on class fields with initializers or methods
  out = out.replace(/^(\s*)(?:public|private|protected)\s+(?:readonly\s+)?(?=(?:async\s+)?\w)/gm, "$1");
  out = out.replace(/^(\s*)readonly\s+(?=\w)/gm, "$1");
  // Remove typed class field with initializer: `foo: Type = val;` -> `foo = val;`
  out = out.replace(/^(\s{2}\w+)\s*:\s*(?:import\([^)]+\)\.[A-Za-z0-9_]+|[A-Za-z0-9_<>,\s|\[\]?.]+)(?=\s*=(?![=>]))/gm, "$1");
  // Remove `as ...` casts (handle `as unknown as T`, `as any`, `as Record<...>`, `as string`, etc.)
  out = out.replace(/\s+as\s+const\b/g, "");
  out = out.replace(/\s+as\s+unknown\s+as\s+[A-Za-z0-9_<>,\s|[\]().]+(?=[;,\)\]\}\n])/g, "");
  out = out.replace(/(?<!\*)\s+as\s+(?:Record<[^<>]+>|Promise<[^<>]+>|Array<[^<>]+>|import\([^)]+\)\.[A-Za-z0-9_]+|[A-Za-z0-9_]+(?:\[\])?)/g, "");
  // Remove generic type args on calls: `this.request<...>("POST"`, `new Set<string>(`
  out = stripGenericCalls(out);
  // Remove variable type annotations: `const x: Type =` or `let x: Type;`
  out = out.replace(/^(\s*(?:export\s+)?(?:const|let|var)\s+\w+)\s*:\s*[^=;\n]+(?=\s*[=;])/gm, "$1");
  // Remove catch (err: any)
  out = out.replace(/catch\s*\(\s*(\w+)\s*:\s*[^)]+\)/g, "catch ($1)");
  out = out.replace(/\(([^()\n]*?:[^()\n]*)\)\s*(?::\s*[A-Za-z0-9_<>,\s|\[\]]+)?\s*=>/g, (_, params) => {
    const parts = params.split(",").map((pt) => stripParamType(pt));
    return `(${parts.join(", ")}) =>`;
  });
  // Remove function / method signatures' parameter types and return types
  out = stripFunctionSignatures(out);
  // Remove non-null assertions like `x!.foo`
  out = out.replace(/(\w)!\./g, "$1.");
  return out;
}

function stripGenericCalls(code) {
  const re = /\b(this\.request|this\.client\.request|request|new\s+Set|new\s+Map|Promise\.resolve)</g;
  let result = "";
  let lastIdx = 0;
  let m;
  while ((m = re.exec(code)) !== null) {
    const ltIdx = m.index + m[0].length - 1;
    let depth = 0;
    let i = ltIdx;
    for (; i < code.length; i++) {
      if (code[i] === "<") depth++;
      else if (code[i] === ">") {
        if (code[i - 1] === "=") continue; // skip =>
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth === 0 && code[i + 1] === "(") {
      result += code.slice(lastIdx, ltIdx);
      lastIdx = i + 1;
      re.lastIndex = i + 1;
    }
  }
  return result + code.slice(lastIdx);
}

function stripParamType(param) {
  let trimmed = param.trim();
  if (!trimmed) return "";
  // Handle destructured params or simple params with optional default value
  // Find top-level `=` first
  let depth = 0;
  let eqIdx = -1;
  let colonIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(" || ch === "{" || ch === "[" || ch === "<") depth++;
    else if (ch === ")" || ch === "}" || ch === "]" || ch === ">") depth--;
    else if (ch === ":" && depth === 0 && colonIdx === -1) colonIdx = i;
    else if (ch === "=" && depth === 0 && trimmed[i + 1] !== ">") {
      eqIdx = i;
      break;
    }
  }
  if (colonIdx !== -1) {
    const lhs = trimmed.slice(0, colonIdx).replace(/\?\s*$/, "").trim();
    const rhs = eqIdx !== -1 ? " " + trimmed.slice(eqIdx).trim() : "";
    return lhs + rhs;
  }
  return trimmed.replace(/\?\s*$/, "");
}

function stripFunctionSignatures(code) {
  // Match function declarations and class methods: `(params): ReturnType {`
  const lines = code.split("\n");
  const result = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Detect start of a function or method signature
    const sigMatch = line.match(/^(\s*(?:export\s+)?(?:async\s+)?(?:function\s+\w+|(?:get|set)\s+\w+|\w+)(?:<[^>()]+>)?\s*)\(/);
    if (
      sigMatch &&
      !/^\s*(?:if|for|while|switch|catch|return|throw|else|new|await|typeof|delete)\b/.test(line)
    ) {
      // Collect until matching `)`
      let block = line;
      let startIdx = line.indexOf("(");
      let depth = 0;
      let closePos = -1;
      let j = i;
      outer: while (j < lines.length) {
        const s = j === i ? startIdx : 0;
        const cur = lines[j];
        for (let k = s; k < cur.length; k++) {
          if (cur[k] === "(") depth++;
          else if (cur[k] === ")") {
            depth--;
            if (depth === 0) {
              closePos = block.length - (cur.length - k);
              break outer;
            }
          }
        }
        j++;
        if (j < lines.length) block += "\n" + lines[j];
      }
      if (closePos !== -1) {
        let afterClose = block.slice(closePos + 1);
        // If return type spans multiple lines, collect until method body opening brace
        if (/^\s*:/.test(afterClose) && (!/\{\s*$/.test(afterClose) || /<\s*\{\s*$/.test(afterClose))) {
          let kLine = j + 1;
          while (kLine < lines.length && kLine < j + 30) {
            block += "\n" + lines[kLine];
            afterClose = block.slice(closePos + 1);
            j = kLine;
            if (/\{\s*$/.test(lines[kLine]) && !/[:,;]\s*\{\s*$/.test(lines[kLine]) && !/<\s*\{\s*$/.test(lines[kLine])) {
              break;
            }
            kLine++;
          }
        }
        // Only treat as method/function definition if followed by optional `: ReturnType` and `{`
        const retMatch = afterClose.match(/^(?:\s*:[\s\S]*)?(\s*\{\s*)$/);
        if (retMatch && !afterClose.trimStart().startsWith("=>") && !afterClose.trimStart().startsWith(";")) {
          const prefix = block.slice(0, startIdx).replace(/<[^>()]+>\s*$/, "");
          const innerParams = block.slice(startIdx + 1, closePos);
          // Split top-level params
          let pDepth = 0;
          let curP = "";
          const params = [];
          for (let k = 0; k < innerParams.length; k++) {
            const ch = innerParams[k];
            if (ch === "(" || ch === "{" || ch === "[" || ch === "<") pDepth++;
            else if (ch === ")" || ch === "}" || ch === "]" || ch === ">") pDepth--;
            if (ch === "," && pDepth === 0) {
              params.push(stripParamType(curP));
              curP = "";
            } else {
              curP += ch;
            }
          }
          if (curP.trim()) params.push(stripParamType(curP));
          result.push(`${prefix}(${params.join(", ")})${retMatch[1]}`);
          i = j + 1;
          continue;
        }
      }
    }
    result.push(line);
    i++;
  }
  return result.join("\n");
}

async function loadTypeScriptSdk() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-ts-sdk-redteam-"));
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

  // Transpile the core SDK modules we test directly (including split src/client/*.ts helpers)
  for (const name of ["errors", "obs", "browserReact", "webhooks", "retry", "client"]) {
    const raw = fs.readFileSync(path.join(SDK_ROOT, "src", `${name}.ts`), "utf8");
    fs.writeFileSync(path.join(tmpDir, `${name}.js`), stripTsToJs(raw), "utf8");
  }
  const clientSubDir = path.join(SDK_ROOT, "src", "client");
  if (fs.existsSync(clientSubDir)) {
    fs.mkdirSync(path.join(tmpDir, "client"), { recursive: true });
    for (const file of fs.readdirSync(clientSubDir).filter((f) => f.endsWith(".ts"))) {
      const raw = fs.readFileSync(path.join(clientSubDir, file), "utf8");
      fs.writeFileSync(path.join(tmpDir, "client", file.replace(/\.ts$/, ".js")), stripTsToJs(raw), "utf8");
    }
  }
  // Minimal no-op class stubs only for sibling sub-clients imported by client.ts constructor
  // (never exercised by lab/redteam HTTP paths; all tested HTTP calls hit real client.ts + loopback server)
  fs.writeFileSync(path.join(tmpDir, "sandbox.js"), "export class Sandbox {}\n", "utf8");
  fs.writeFileSync(path.join(tmpDir, "mnemon.js"), "export class MnemonClient { constructor() {} }\n", "utf8");
  fs.writeFileSync(path.join(tmpDir, "eschaton.js"), "export class EschatonClient { constructor() {} }\n", "utf8");

  const errors = await import(pathToFileURL(path.join(tmpDir, "errors.js")).href);
  const browserReact = await import(pathToFileURL(path.join(tmpDir, "browserReact.js")).href);
  const clientMod = await import(pathToFileURL(path.join(tmpDir, "client.js")).href);
  return { tmpDir, errors, browserReact, clientMod };
}

function getUnusedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

const BAD_TRAVERSAL_PATHS = [
  "../secret.py",
  "src/../../etc/passwd",
  "/etc/passwd",
  "app.py\x00.txt",
  "src\r\n/evil.py",
  "..\\windows\\win.ini",
  "%2e%2e/secret.py",
  "~/ssh/id_rsa",
  "C:\\Windows\\System32\\cmd.exe",
  "__proto__/pollute.js",
  "src/__proto__/x.js",
  "constructor/payload.js",
  "a/prototype/b.js",
  ".git/config",
  "node_modules/evil/index.js",
  ".grader/rubric.py",
  "grader/solution.py",
  " leading-space.py",
  "",
];

describe("TypeScript SDK Red-Team, Idempotency & Loopback Error Propagation", () => {
  let sdk;
  let server;
  let baseUrl;
  let recordedRequests = [];
  let nextResponse = {
    status: 200,
    headers: { "Content-Type": "application/json", "X-Request-ID": "req-ts-ok" },
    body: JSON.stringify({ ok: true }),
  };

  before(async () => {
    sdk = await loadTypeScriptSdk();
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let parsedBody = null;
        try {
          parsedBody = rawBody ? JSON.parse(rawBody) : null;
        } catch {
          parsedBody = rawBody;
        }
        recordedRequests.push({
          method: req.method,
          path: req.url,
          headers: req.headers,
          body: parsedBody,
        });
        res.writeHead(nextResponse.status, nextResponse.headers);
        res.end(nextResponse.body);
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (sdk?.tmpDir) {
      fs.rmSync(sdk.tmpDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    recordedRequests = [];
    nextResponse = {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Request-ID": "req-ts-ok" },
      body: JSON.stringify({ ok: true }),
    };
  });

  function makeClient(url = baseUrl) {
    return new sdk.clientMod.ThanatonClient({
      baseUrl: url,
      apiKey: "tk_ts_redteam",
      timeoutMs: 3000,
    });
  }

  it("rejects invalid lab_profile, grader_mode, frontend_mode, isolation_mode, and execution_mode BEFORE network calls", async () => {
    const client = makeClient();

    for (const bad of ["microvm", "firecracker", "shared", "../dedicated", "", 42]) {
      await assert.rejects(
        () => client.createLabBranch("lab-1", { name: "b1", labProfile: bad }),
        sdk.errors.ThanatonError
      );
    }
    for (const bad of ["shell", "eval", "docker", "", 123]) {
      await assert.rejects(
        () => client.gradeLabBranch("lab-1", "b1", { graderMode: bad }),
        sdk.errors.ThanatonError
      );
    }
    for (const bad of ["iframe", "nextjs", "vm", "", 99]) {
      await assert.rejects(
        () => client.gradeLabBranch("lab-1", "b1", { frontendMode: bad }),
        sdk.errors.ThanatonError
      );
    }
    for (const bad of ["vm", "microvm", "container", ""]) {
      await assert.rejects(
        () => client.createLabBranch("lab-1", { name: "b1", isolationMode: bad }),
        sdk.errors.ThanatonError
      );
    }
    for (const bad of ["vm", "microvm", "firecracker", "host", ""]) {
      await assert.rejects(
        () => client.createLabBranch("lab-1", { name: "b1", executionMode: bad }),
        sdk.errors.ThanatonError
      );
    }

    assert.equal(recordedRequests.length, 0, "Invalid mode parameters must fail before any HTTP request");
  });

  it("propagates explicit and auto-generated Idempotency-Key headers on createLabBranch, resetLabBranch, and gradeLabBranch", async () => {
    const client = makeClient();

    await client.createLabBranch("lab-1", { name: "stu-1", idempotencyKey: "ts-idem-create-1" });
    await client.resetLabBranch("lab-1", "stu-1", { hard: true, idempotencyKey: "ts-idem-reset-1" });
    await client.gradeLabBranch("lab-1", "stu-1", {
      graderMode: "external_diff",
      frontendMode: "browser_react",
      filesDiff: { "src/App.tsx": "export default () => <div/>;" },
      idempotencyKey: "ts-idem-grade-1",
    });
    await client.createLabBranch("lab-1", { name: "stu-auto" });

    assert.equal(recordedRequests.length, 4);
    assert.equal(recordedRequests[0].headers["idempotency-key"], "ts-idem-create-1");
    assert.equal(recordedRequests[1].headers["idempotency-key"], "ts-idem-reset-1");
    assert.equal(recordedRequests[2].headers["idempotency-key"], "ts-idem-grade-1");
    assert.ok(
      typeof recordedRequests[3].headers["idempotency-key"] === "string" &&
        recordedRequests[3].headers["idempotency-key"].length >= 16,
      "Auto-generated Idempotency-Key must be sent on POST"
    );

    // Ensure idempotencyKey is NOT leaked into JSON body
    for (const req of recordedRequests) {
      if (req.body && typeof req.body === "object") {
        assert.equal("idempotencyKey" in req.body, false);
        assert.equal("idempotency_key" in req.body, false);
      }
    }
  });

  it("rejects files_diff path traversal, prototype pollution, NUL bytes, and oversized payloads BEFORE network calls", async () => {
    const client = makeClient();

    for (const badPath of BAD_TRAVERSAL_PATHS) {
      const diffObj = Object.create(null);
      diffObj[badPath] = "evil";
      await assert.rejects(
        () => client.gradeLabBranch("lab-1", "b1", { filesDiff: diffObj }),
        sdk.errors.ThanatonError,
        `gradeLabBranch must reject ${JSON.stringify(badPath)}`
      );
      await assert.rejects(
        () => client.createLabBranch("lab-1", { name: "b1", filesDiff: diffObj }),
        sdk.errors.ThanatonError,
        `createLabBranch must reject ${JSON.stringify(badPath)}`
      );
      await assert.rejects(
        () => client.resetLabBranch("lab-1", "b1", { filesDiff: diffObj }),
        sdk.errors.ThanatonError,
        `resetLabBranch must reject ${JSON.stringify(badPath)}`
      );
    }

    // Explicit JSON-parsed __proto__ own property test (prototype pollution guard)
    const protoPayload = JSON.parse('{"__proto__": "polluted"}');
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { filesDiff: protoPayload }),
      sdk.errors.ThanatonError
    );

    // Oversized > 10 MiB payload
    const oversized = { "src/huge.txt": "A".repeat(10 * 1024 * 1024 + 1) };
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { filesDiff: oversized }),
      sdk.errors.ThanatonError
    );

    // > 500 entries
    const tooMany = {};
    for (let i = 0; i < 501; i++) tooMany[`src/f_${i}.ts`] = "export {};";
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { filesDiff: tooMany }),
      sdk.errors.ThanatonError
    );

    assert.equal(recordedRequests.length, 0, "Malicious files_diff must fail before any HTTP request");
  });

  it("propagates real loopback HTTP 401, 403, 429 Retry-After, 500, 501 FEATURE_DISABLED, malformed JSON, and connection refused", async () => {
    const client = makeClient();

    // 401
    nextResponse = {
      status: 401,
      headers: { "Content-Type": "application/json", "X-Request-ID": "req-ts-401" },
      body: JSON.stringify({ error_code: "UNAUTHORIZED", error: "Invalid API key" }),
    };
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { command: "pytest" }),
      (err) => err instanceof sdk.errors.AuthenticationError && err.statusCode === 401 && err.requestId === "req-ts-401"
    );

    // 403
    nextResponse = {
      status: 403,
      headers: { "Content-Type": "application/json", "X-Request-ID": "req-ts-403" },
      body: JSON.stringify({ error_code: "FORBIDDEN", error: "fork_grade required" }),
    };
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { command: "pytest" }),
      (err) => err instanceof sdk.errors.AuthenticationError && err.statusCode === 403
    );

    // 429 with Retry-After
    nextResponse = {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "17", "X-Request-ID": "req-ts-429" },
      body: JSON.stringify({ error_code: "RATE_LIMITED", error: "Rate limited" }),
    };
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { command: "pytest" }),
      (err) => err instanceof sdk.errors.ThanatonRateLimitError && err.retryAfter === 17
    );

    // 500
    nextResponse = {
      status: 500,
      headers: { "Content-Type": "application/json", "X-Request-ID": "req-ts-500" },
      body: JSON.stringify({ error_code: "INTERNAL_ERROR", error: "Worker crashed" }),
    };
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { command: "pytest" }),
      (err) => err instanceof sdk.errors.ThanatonAPIError && err.statusCode === 500
    );

    // 501 FEATURE_DISABLED
    nextResponse = {
      status: 501,
      headers: { "Content-Type": "application/json", "X-Request-ID": "req-ts-501" },
      body: JSON.stringify({ error_code: "FEATURE_DISABLED", error: "Feature disabled" }),
    };
    await assert.rejects(
      () => client.createLabBranch("lab-1", { name: "b1" }),
      (err) => err instanceof sdk.errors.NotImplementedError && err.statusCode === 501 && err.errorCode === "FEATURE_DISABLED"
    );

    // 200 OK with malformed JSON -> must throw typed ThanatonAPIError (NEVER synthetic success)
    nextResponse = {
      status: 200,
      headers: { "Content-Type": "application/json", "X-Request-ID": "req-ts-badjson" },
      body: "{broken-json-payload",
    };
    await assert.rejects(
      () => client.gradeLabBranch("lab-1", "b1", { command: "pytest" }),
      (err) => err instanceof sdk.errors.ThanatonAPIError && err.errorCode === "INVALID_JSON"
    );

    // Connection refused on unbound loopback port
    const deadPort = await getUnusedPort();
    const deadClient = makeClient(`http://127.0.0.1:${deadPort}`);
    await assert.rejects(
      () => deadClient.createLabBranch("lab-1", { name: "b1" }),
      (err) => err instanceof sdk.errors.ThanatonConnectionError
    );
  });
});
