/**
 * Wave 2 (W2-B) offline unit tests for TypeScript SDK & GitHub Action contract sync:
 * 1. Eschaton: EschatonValidationError(code, message, hint), 10+ TestCaseResult fields
 *    with exit_code: null, FastBatch / Void / SpecialJudge, zero-retry on 400.
 * 2. Mnemon: unified /v1/db/v1/projects/{id}/sql, wire-engine branch routes
 *    (/v1/db/v1/{mongodb,qdrant,redis,sqlite}/tenants/branch), branch/branch_id alias,
 *    256 MB default + metadata.expires_at / ttl_seconds, 501 FEATURE_DISABLED (0 retry),
 *    507 INSUFFICIENT_STORAGE, 504 GATEWAY_TIMEOUT, 503 Retry-After (1-2 jittered retries).
 * 3. Thanaton: createLab (seed_mysql_sql, starter_archive_storage_key, http_path,
 *    http_assertions, sql_assertions, student_writable_paths, grade_command,
 *    init_command vs start_command), branch_name alias, SSE logs (?stream=1),
 *    SQL_LOGICAL_PRACTICAL_GRADE_COMMAND.
 * 4. Gateway Hygiene: Idempotency-Key on mutating requests, HPP dedup on tenant_id /
 *    project_id, execution_mode="sandbox" client enforcement, delta == 0 on 4xx/5xx.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const SRC_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../src");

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


const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nephis-w2b-ts-"));
for (const file of ["obs.ts", "retry.ts", "errors.ts", "types.ts", "webhooks.ts", "sandbox.ts", "eschaton.ts", "mnemon.ts", "client.ts"]) {
  const raw = fs.readFileSync(path.join(SRC_DIR, file), "utf8");
  fs.writeFileSync(path.join(tmpDir, file.replace(/\.ts$/, ".mjs")), stripTsToJs(raw).replace(/\.js(["'])/g, ".mjs$1"));
}
const clientSubDir = path.join(SRC_DIR, "client");
if (fs.existsSync(clientSubDir)) {
  fs.mkdirSync(path.join(tmpDir, "client"), { recursive: true });
  for (const file of fs.readdirSync(clientSubDir).filter((f) => f.endsWith(".ts"))) {
    const raw = fs.readFileSync(path.join(clientSubDir, file), "utf8");
    fs.writeFileSync(path.join(tmpDir, "client", file.replace(/\.ts$/, ".mjs")), stripTsToJs(raw).replace(/\.js(["'])/g, ".mjs$1"));
  }
}

const obsMod = await import(pathToFileURL(path.join(tmpDir, "obs.mjs")).href);
const errorsMod = await import(pathToFileURL(path.join(tmpDir, "errors.mjs")).href);
const typesMod = await import(pathToFileURL(path.join(tmpDir, "types.mjs")).href);
const eschatonMod = await import(pathToFileURL(path.join(tmpDir, "eschaton.mjs")).href);
const mnemonMod = await import(pathToFileURL(path.join(tmpDir, "mnemon.mjs")).href);
const clientMod = await import(pathToFileURL(path.join(tmpDir, "client.mjs")).href);

function mockFetchSequence(handlers) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let idx = 0;
  globalThis.fetch = async (url, init = {}) => {
    const h = handlers[Math.min(idx++, handlers.length - 1)];
    const parsedBody = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {}, body: parsedBody });
    const res = typeof h === "function" ? h({ url: String(url), init, body: parsedBody, attempt: idx }) : h;
    const bodyText = typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? {});
    return new Response(bodyText, {
      status: res.status ?? 200,
      headers: { "content-type": "application/json", ...(res.headers || {}) },
    });
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Eschaton Wave 1/2 Contracts
// ---------------------------------------------------------------------------

test("Eschaton: raises typed EschatonValidationError with code+hint verbatim and 0 retries", async () => {
  const mock = mockFetchSequence([
    {
      status: 400,
      body: {
        error: "Void suite requires a solve/main/Solution entrypoint",
        error_code: "VOID_ENTRYPOINT_REQUIRED",
        hint: "Define `def solve(...)`, `def main()`, or `class Solution`.",
      },
    },
  ]);
  try {
    const client = new eschatonMod.EschatonClient({
      baseUrl: "https://api.nephis.theeducode.com",
      apiKey: "nephis_live_test",
      retry: { maxRetries: 2, sleepFn: async () => {} },
    });
    await assert.rejects(
      () => client.executeSuite({ sourceCode: "x = 1", languageId: 204, suite: "Void" }),
      (err) => {
        assert.ok(err instanceof eschatonMod.EschatonValidationError);
        assert.equal(err.code, "VOID_ENTRYPOINT_REQUIRED");
        assert.equal(err.errorCode, "VOID_ENTRYPOINT_REQUIRED");
        assert.equal(err.hint, "Define `def solve(...)`, `def main()`, or `class Solution`.");
        assert.equal(err.statusCode, 400);
        return true;
      }
    );
    assert.equal(mock.calls.length, 1, "400 validation error must NOT be retried");
  } finally {
    mock.restore();
  }
});

test("Eschaton: preserves all 10+ canonical TestCaseResult fields including exit_code: null & FastBatch route", async () => {
  const mock = mockFetchSequence([
    {
      status: 200,
      body: {
        suite: "Apex",
        results: [
          {
            id: 1,
            test_case_id: "tc-1",
            stdin: "2 3\n",
            expected_output: "5\n",
            actual_output: "5\n",
            stdout: "5\n",
            stderr: "",
            compile_output: "",
            status: "Accepted",
            status_id: 3,
            exit_code: 0,
            execution_time_ms: 4.2,
            memory_kb: 1024,
            passed: true,
          },
          {
            id: 2,
            test_case_id: "tc-2",
            stdin: "bad",
            expected_output: "0\n",
            actual_output: "",
            stdout: "",
            stderr: "syntax error",
            compile_output: "error: expected ';'",
            status: "Compilation Error",
            status_id: 6,
            exit_code: null,
            execution_time_ms: 0,
            memory_kb: 0,
            passed: false,
          },
        ],
      },
    },
  ]);
  try {
    const client = new eschatonMod.EschatonClient({
      baseUrl: "https://api.nephis.theeducode.com",
      apiKey: "nephis_live_test",
    });
    const res = await client.fastBatchExecute({
      sourceCode: "print(5)",
      languageId: 204,
      testCases: [{ id: 1, stdin: "2 3\n", expected_output: "5\n" }],
    });
    assert.equal(mock.calls[0].url, "https://api.nephis.theeducode.com/v1/execute/fast-batch");
    assert.equal(mock.calls[0].body.suite, "FastBatch");
    assert.ok(mock.calls[0].headers["Idempotency-Key"]);
    assert.equal(res.results.length, 2);
    assert.equal(res.results[0].exit_code, 0);
    assert.equal(res.results[1].exit_code, null);
    assert.equal(res.results[1].compile_output, "error: expected ';'");
    assert.equal(res.results[0].execution_time_ms, 4.2);
    assert.equal(res.results[0].memory_kb, 1024);
  } finally {
    mock.restore();
  }
});

test("Eschaton: rejects legacy executionMode 'vm' or 'microvm' client-side", async () => {
  const client = new eschatonMod.EschatonClient({ apiKey: "nephis_live_test" });
  await assert.rejects(
    () => client.executeSuite({ sourceCode: "print(1)", languageId: 204, executionMode: "vm" }),
    /execution_mode must be "sandbox"/
  );
  await assert.rejects(
    () => client.executeSuite({ sourceCode: "print(1)", languageId: 204, executionMode: "microvm" }),
    /execution_mode must be "sandbox"/
  );
});

// ---------------------------------------------------------------------------
// 2. Mnemon Wave 1/2 Contracts
// ---------------------------------------------------------------------------

test("Mnemon: unified /v1/db/v1/projects/{id}/sql, wire-engine branch routes, and 256 MB + expires_at", async () => {
  const mock = mockFetchSequence([
    { status: 200, body: { rows: [{ ok: 1 }] } },
    { status: 200, body: { branch_id: "br_mongo_1" } },
    { status: 200, body: { branch_id: "br_qdrant_1" } },
    { status: 200, body: { branch_id: "br_redis_1" } },
    { status: 200, body: { branch_id: "br_sqlite_1" } },
    { status: 200, body: { id: "proj_ephem_1", memory_mb: 256 } },
  ]);
  try {
    const mnemon = new mnemonMod.MnemonClient({
      apiUrl: "https://api.nephis.theeducode.com/v1/db",
      apiKey: "nephis_live_test",
    });

    await mnemon.projectSql("proj_42", "SELECT 1", { branchId: "br_dev" });
    assert.equal(mock.calls[0].url, "https://api.nephis.theeducode.com/v1/db/v1/projects/proj_42/sql");
    assert.equal(mock.calls[0].body.branch, "br_dev");
    assert.equal(mock.calls[0].body.branch_id, "br_dev");
    assert.ok(mock.calls[0].headers["Idempotency-Key"]);

    await mnemon.branchDatabase("tn1", "feat-m", { engine: "mongodb" });
    await mnemon.branchDatabase("tn1", "feat-q", { engine: "qdrant" });
    await mnemon.branchDatabase("tn1", "feat-r", { engine: "redis" });
    await mnemon.branchDatabase("tn1", "feat-s", { engine: "sqlite" });
    assert.equal(mock.calls[1].url, "https://api.nephis.theeducode.com/v1/db/v1/mongodb/tenants/branch");
    assert.equal(mock.calls[2].url, "https://api.nephis.theeducode.com/v1/db/v1/qdrant/tenants/branch");
    assert.equal(mock.calls[3].url, "https://api.nephis.theeducode.com/v1/db/v1/redis/tenants/branch");
    assert.equal(mock.calls[4].url, "https://api.nephis.theeducode.com/v1/db/v1/sqlite/tenants/branch");

    await mnemon.createProject({
      name: "ephemeral-lab",
      engine: "postgres",
      ttlSeconds: 1800,
      expiresAt: "2026-12-22T00:00:00Z",
    });
    assert.equal(mock.calls[5].url, "https://api.nephis.theeducode.com/v1/db/v1/projects");
    assert.equal(mock.calls[5].body.memory_mb, 256);
    assert.equal(mock.calls[5].body.ttl_seconds, 1800);
    assert.equal(mock.calls[5].body.expires_at, "2026-12-22T00:00:00Z");
    assert.equal(mock.calls[5].body.metadata.expires_at, "2026-12-22T00:00:00Z");
  } finally {
    mock.restore();
  }
});

test("Mnemon: exact status handling for 501 FEATURE_DISABLED (0 retry), 507, 504, and 503 Retry-After (1-2 retries)", async () => {
  // 501 FEATURE_DISABLED -> no retry
  {
    const mock = mockFetchSequence([
      { status: 501, body: { error: "non-postgres disabled", error_code: "FEATURE_DISABLED" } },
    ]);
    try {
      const mnemon = new mnemonMod.MnemonClient({
        apiUrl: "https://api.nephis.theeducode.com/v1/db",
        apiKey: "nephis_live_test",
        retry: { maxRetries: 2, sleepFn: async () => {} },
      });
      await assert.rejects(() => mnemon.branchDatabase("tn1", "b1", { engine: "redis" }), (err) => {
        assert.equal(err.statusCode, 501);
        assert.equal(err.errorCode, "FEATURE_DISABLED");
        return true;
      });
      assert.equal(mock.calls.length, 1);
    } finally {
      mock.restore();
    }
  }

  // 507 INSUFFICIENT_STORAGE & 504 GATEWAY_TIMEOUT -> exact status, 0 retry
  {
    const mock = mockFetchSequence([
      { status: 507, body: { error: "disk full", error_code: "INSUFFICIENT_STORAGE" } },
      { status: 504, body: { error: "query timed out", error_code: "GATEWAY_TIMEOUT" } },
    ]);
    try {
      const mnemon = new mnemonMod.MnemonClient({
        apiUrl: "https://api.nephis.theeducode.com/v1/db",
        apiKey: "nephis_live_test",
        retry: { maxRetries: 2, sleepFn: async () => {} },
      });
      await assert.rejects(() => mnemon.createProject({ name: "p1" }), (err) => err.statusCode === 507 && err.errorCode === "INSUFFICIENT_STORAGE");
      await assert.rejects(() => mnemon.projectSql("p1", "SELECT pg_sleep(60)"), (err) => err.statusCode === 504 && err.errorCode === "GATEWAY_TIMEOUT");
      assert.equal(mock.calls.length, 2);
    } finally {
      mock.restore();
    }
  }

  // 503 Retry-After -> retries with jitter and succeeds on attempt 2
  {
    const sleeps = [];
    const mock = mockFetchSequence([
      { status: 503, headers: { "Retry-After": "1" }, body: { error: "pg recovering" } },
      { status: 200, body: { rows: [{ alive: true }] } },
    ]);
    try {
      const mnemon = new mnemonMod.MnemonClient({
        apiUrl: "https://api.nephis.theeducode.com/v1/db",
        apiKey: "nephis_live_test",
        retry: { maxRetries: 2, sleepFn: async (ms) => { sleeps.push(ms); } },
      });
      const res = await mnemon.projectSql("p1", "SELECT 1");
      assert.equal(res.rows[0].alive, true);
      assert.equal(mock.calls.length, 2);
      assert.equal(sleeps.length, 1);
      assert.ok(sleeps[0] >= 1000);
    } finally {
      mock.restore();
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Thanaton Wave 1/2 Contracts & Gateway Hygiene
// ---------------------------------------------------------------------------

test("Thanaton: createLab, branch_name alias, SSE logs (?stream=1), SQL_LOGICAL_PRACTICAL_GRADE_COMMAND, and HPP dedup", async () => {
  assert.equal(typesMod.SQL_LOGICAL_PRACTICAL_GRADE_COMMAND, "python3 -m unittest grade.run_sql_grader");
  assert.equal(
    obsMod.buildSafeUrl("https://api.nephis.theeducode.com", "/v1/tenants/branch?tenant_id=a&tenant_id=b&project_id=p1&project_id=p2"),
    "https://api.nephis.theeducode.com/v1/tenants/branch?tenant_id=b&project_id=p2"
  );

  const mock = mockFetchSequence([
    { status: 201, body: { id: "lab_1", slug: "sql-lab-1" } },
    { status: 201, body: { name: "student-1", branch: "student-1", branch_name: "student-1" } },
    {
      status: 200,
      headers: { "content-type": "text/event-stream", "x-accel-buffering": "no" },
      body: 'event: log\ndata: {"line":"booted"}\n\nevent: log\ndata: {"line":"ready"}\n\n',
    },
  ]);
  try {
    const client = new clientMod.ThanatonClient({
      baseUrl: "https://api.nephis.theeducode.com",
      apiKey: "nephis_live_test",
    });

    await client.labs.create({
      name: "SQL Practical",
      branchName: "main",
      executionMode: "sandbox",
      seedSql: "CREATE TABLE t(id INT);",
      seedSqlMysql: "CREATE TABLE m(id INT);",
      starterArchiveStorageKey: "labs/sql-practical-v1.tar.gz",
      httpPath: "/healthz",
      httpAssertions: [{ path: "/healthz", expected_status: 200 }],
      sqlAssertions: [{ query: "SELECT COUNT(*) FROM t", expected_equals: "1" }],
      studentWritablePaths: ["src/", "queries.sql"],
      gradeCommand: typesMod.SQL_LOGICAL_PRACTICAL_GRADE_COMMAND,
      services: [{ role: "api", runtime: "python", port: 8000, init_command: "pip install -r req.txt", start_command: "uvicorn app:app" }],
    });
    assert.equal(mock.calls[0].url, "https://api.nephis.theeducode.com/api/v1/labs");
    assert.equal(mock.calls[0].body.seed_mysql_sql, "CREATE TABLE m(id INT);");
    assert.equal(mock.calls[0].body.starter_archive_storage_key, "labs/sql-practical-v1.tar.gz");
    assert.equal(mock.calls[0].body.http_path, "/healthz");
    assert.equal(mock.calls[0].body.grade_command, "python3 -m unittest grade.run_sql_grader");
    assert.deepEqual(mock.calls[0].body.student_writable_paths, ["src/", "queries.sql"]);
    assert.equal(mock.calls[0].body.services[0].init_command, "pip install -r req.txt");
    assert.equal(mock.calls[0].body.services[0].start_command, "uvicorn app:app");

    await client.createLabBranch("lab_1", { branchName: "student-1" });
    assert.equal(mock.calls[1].body.name, "student-1");
    assert.equal(mock.calls[1].body.branch_name, "student-1");

    const events = await client.streamProjectLogs("sql-lab-1");
    assert.equal(mock.calls[2].url, "https://api.nephis.theeducode.com/api/v1/projects/sql-lab-1/logs?stream=1");
    assert.equal(mock.calls[2].headers["Accept"], "text/event-stream");
    assert.equal(events.length, 2);
    const ev0 = typeof events[0].data === "string" ? JSON.parse(events[0].data) : events[0].data;
    const ev1 = typeof events[1].data === "string" ? JSON.parse(events[1].data) : events[1].data;
    assert.equal(ev0.line, "booted");
    assert.equal(ev1.line, "ready");
  } finally {
    mock.restore();
  }
});

test("Gateway Hygiene: synchronous refund delta == 0 on 4xx/5xx verified immediately via /v1/auth/me", async () => {
  const mock = mockFetchSequence([
    { status: 200, body: { credits_remaining: 200 } },
    { status: 400, body: { error: "missing test cases", error_code: "TEST_CASES_REQUIRED", hint: "Provide non-empty test_cases." } },
    { status: 200, body: { credits_remaining: 200 } },
  ]);
  try {
    const nephis = new clientMod.ThanatonClient({
      baseUrl: "https://api.nephis.theeducode.com",
      apiKey: "nephis_live_test",
      retry: { maxRetries: 0 },
    });
    const before = await nephis.request("GET", "/v1/auth/me");
    await assert.rejects(
      () => nephis.eschaton.executeSuite({ sourceCode: "print(1)", languageId: 204, suite: "Apex", testCases: [] }),
      (err) => err instanceof eschatonMod.EschatonValidationError && err.code === "TEST_CASES_REQUIRED"
    );
    const after = await nephis.request("GET", "/v1/auth/me");
    assert.equal(after.credits_remaining - before.credits_remaining, 0, "delta must be 0 immediately on 4xx");
  } finally {
    mock.restore();
  }
});
