"""
Offline starter-pack scaffolding for `nephisctl init --pack <stack>`.

Zero network required. Generates `nephis.toml`, `lab.yaml` grader spec,
starter checkpoint files, grader harness, and a `README.md` with exact next commands
for all 7 official Nephis/Thanaton lab packs.
"""

from __future__ import annotations

import os
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional

PACK_SPECS: Dict[str, Dict[str, Any]] = {
    "express-postgres-crud": {
        "name": "Express + PostgreSQL Inventory & Orders CRUD Lab",
        "lab_profile": "checkpoint_lean",
        "runtime": "node18",
        "engines": ["postgres"],
        "entry_command": "node server.js",
        "port": 3000,
        "health_path": "/health",
        "grade_command": "node --test grade/grade.test.mjs",
        "student_writable_paths": ["server.js"],
        "hidden_grade_paths": ["grade/grade.test.mjs"],
        "starter_files": {
            "package.json": '{\n  "name": "express-postgres-crud",\n  "version": "1.0.0",\n  "private": true,\n  "dependencies": {"express": "^4.19.2", "pg": "^8.12.0"}\n}\n',
            "seed.sql": "CREATE TABLE IF NOT EXISTS products (\n  id SERIAL PRIMARY KEY,\n  sku TEXT UNIQUE NOT NULL,\n  name TEXT NOT NULL,\n  category TEXT NOT NULL,\n  price_paise INTEGER NOT NULL,\n  stock_qty INTEGER NOT NULL DEFAULT 0\n);\nCREATE TABLE IF NOT EXISTS orders (\n  id SERIAL PRIMARY KEY,\n  product_id INTEGER NOT NULL REFERENCES products(id),\n  customer_email TEXT NOT NULL,\n  quantity INTEGER NOT NULL,\n  status TEXT NOT NULL DEFAULT 'confirmed'\n);\n",
            "server.js": 'const express = require("express");\nconst app = express();\napp.use(express.json());\napp.get("/health", (_req, res) => res.json({ status: "ok", db: "connected" }));\n// TODO: implement GET/POST /api/products and POST /api/orders\nconst port = Number(process.env.PORT || 3000);\napp.listen(port, "0.0.0.0", () => console.log(`listening on ${port}`));\n',
            "grade/grade.test.mjs": 'import test from "node:test";\nimport assert from "node:assert/strict";\nconst BASE = process.env.LAB_BASE_URL || "http://127.0.0.1:3000";\ntest("health endpoint responds 200", async () => {\n  const res = await fetch(`${BASE}/health`);\n  assert.equal(res.status, 200);\n});\n',
        },
    },
    "fastapi-postgres-redis": {
        "name": "FastAPI + PostgreSQL + Redis Rate-Limited URL Shortener Lab",
        "lab_profile": "checkpoint_lean",
        "runtime": "python311",
        "engines": ["postgres", "redis"],
        "entry_command": "uvicorn app:app --host 0.0.0.0 --port ${PORT:-8000}",
        "port": 8000,
        "health_path": "/health",
        "grade_command": "pytest -q grade/test_grade.py",
        "student_writable_paths": ["app.py"],
        "hidden_grade_paths": ["grade/test_grade.py"],
        "starter_files": {
            "requirements.txt": "fastapi>=0.111.0\nuvicorn>=0.30.0\npsycopg[binary]>=3.1.0\nredis>=5.0.0\npytest>=8.0.0\n",
            "seed.sql": "CREATE TABLE IF NOT EXISTS short_links (\n  id SERIAL PRIMARY KEY,\n  code TEXT UNIQUE NOT NULL,\n  target_url TEXT NOT NULL,\n  click_count INTEGER NOT NULL DEFAULT 0\n);\n",
            "app.py": 'from fastapi import FastAPI\n\napp = FastAPI(title="URL Shortener Lab")\n\n@app.get("/health")\ndef health():\n    return {"status": "ok", "postgres": "ok", "redis": "ok"}\n# TODO: implement /api/links and Redis rate limiting\n',
            "grade/test_grade.py": 'import os\nimport urllib.request\n\nBASE = os.environ.get("LAB_BASE_URL", "http://127.0.0.1:8000")\n\ndef test_health():\n    with urllib.request.urlopen(f"{BASE}/health", timeout=5) as resp:\n        assert resp.status == 200\n',
        },
    },
    "react-browser-node-postgres": {
        "name": "Browser React + Express + PostgreSQL Support Ticket Triage Lab",
        "lab_profile": "browser_zero",
        "runtime": "node18",
        "engines": ["postgres"],
        "entry_command": "node server.js",
        "port": 3000,
        "health_path": "/health",
        "grade_command": "npx playwright test grade/tickets.spec.mjs --reporter=json",
        "student_writable_paths": ["server.js", "frontend/App.jsx"],
        "hidden_grade_paths": ["grade/tickets.spec.mjs"],
        "starter_files": {
            "package.json": '{\n  "name": "react-browser-node-postgres",\n  "version": "1.0.0",\n  "private": true,\n  "dependencies": {"express": "^4.19.2", "pg": "^8.12.0"}\n}\n',
            "seed.sql": "CREATE TABLE IF NOT EXISTS tickets (\n  id SERIAL PRIMARY KEY,\n  title TEXT NOT NULL,\n  status TEXT NOT NULL DEFAULT 'open'\n);\n",
            "server.js": 'const express = require("express");\nconst app = express();\napp.use(express.json());\napp.get("/health", (_req, res) => res.json({ status: "ok", db: "connected" }));\n// TODO: implement GET /api/tickets and PATCH /api/tickets/:id/status\napp.listen(Number(process.env.PORT || 3000), "0.0.0.0");\n',
            "frontend/App.jsx": 'export default function App() {\n  return <main><h1>Support Ticket Triage</h1></main>;\n}\n',
            "grade/tickets.spec.mjs": 'import { test, expect } from "@playwright/test";\ntest("health check", async ({ request }) => {\n  const res = await request.get("/health");\n  expect(res.ok()).toBeTruthy();\n});\n',
        },
    },
    "sql-logical-practical": {
        "name": "SQL Placement Analytics Practical (Postgres & MySQL Logical Schema)",
        "lab_profile": "request_pooled",
        "runtime": "python311",
        "engines": ["postgres", "mysql"],
        "entry_command": "",
        "port": None,
        "health_path": "",
        "grade_command": "python3 -m unittest grade.run_sql_grader",
        "student_writable_paths": ["student_queries.sql"],
        "hidden_grade_paths": ["grade/run_sql_grader.py"],
        "starter_files": {
            "seed.sql": "CREATE TABLE IF NOT EXISTS departments (id SERIAL PRIMARY KEY, name TEXT NOT NULL);\nCREATE TABLE IF NOT EXISTS students (id SERIAL PRIMARY KEY, name TEXT NOT NULL, department_id INTEGER REFERENCES departments(id));\n",
            "seed_mysql.sql": "CREATE TABLE IF NOT EXISTS departments (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255) NOT NULL);\nCREATE TABLE IF NOT EXISTS students (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255) NOT NULL, department_id INT);\n",
            "student_queries.sql": "-- TODO: write placement analytics queries Q1..Q4\nSELECT COUNT(*) AS student_count FROM students;\n",
            "grade/run_sql_grader.py": 'import pathlib\n\ndef main():\n    sql = pathlib.Path("student_queries.sql").read_text(encoding="utf-8")\n    assert "SELECT" in sql.upper()\n\nif __name__ == "__main__":\n    main()\n',
        },
    },
    "nextjs-fullstack-prisma": {
        "name": "Next.js App Router + Prisma + PostgreSQL Cohort Assignments Lab",
        "lab_profile": "dedicated",
        "runtime": "node20",
        "engines": ["postgres"],
        "entry_command": "npx next start -H 0.0.0.0 -p ${PORT:-3000}",
        "port": 3000,
        "health_path": "/api/health",
        "grade_command": "node --test grade/grade.test.mjs",
        "student_writable_paths": ["app/api/assignments/route.js", "app/api/submissions/route.js"],
        "hidden_grade_paths": ["grade/grade.test.mjs"],
        "starter_files": {
            "package.json": '{\n  "name": "nextjs-fullstack-prisma",\n  "version": "1.0.0",\n  "private": true,\n  "dependencies": {"next": "^14.2.0", "react": "^18.3.0", "react-dom": "^18.3.0", "@prisma/client": "^5.15.0"}\n}\n',
            "next.config.mjs": "export default { reactStrictMode: true };\n",
            "prisma/schema.prisma": 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\ngenerator client {\n  provider = "prisma-client-js"\n}\nmodel Assignment {\n  id Int @id @default(autoincrement())\n  slug String @unique\n  title String\n  courseCode String\n  maxScore Int\n}\n',
            "seed.sql": "CREATE TABLE IF NOT EXISTS assignments (id SERIAL PRIMARY KEY, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, course_code TEXT NOT NULL, max_score INTEGER NOT NULL);\n",
            "app/api/assignments/route.js": 'export async function GET() {\n  return Response.json({ assignments: [] });\n}\n',
            "app/api/submissions/route.js": 'export async function POST() {\n  return Response.json({ status: "todo" }, { status: 501 });\n}\n',
            "grade/grade.test.mjs": 'import test from "node:test";\nimport assert from "node:assert/strict";\nconst BASE = process.env.LAB_BASE_URL || "http://127.0.0.1:3000";\ntest("health endpoint", async () => {\n  const res = await fetch(`${BASE}/api/health`);\n  assert.equal(res.status, 200);\n});\n',
        },
    },
    "python-dsa-sqlite-eval": {
        "name": "Python DSA Task Dependency Scheduler & SQLite Persistence Eval",
        "lab_profile": "checkpoint_lean",
        "runtime": "python311",
        "engines": ["sqlite"],
        "entry_command": "",
        "port": None,
        "health_path": "",
        "grade_command": "pytest -q grade/test_grade.py",
        "student_writable_paths": ["scheduler.py"],
        "hidden_grade_paths": ["grade/test_grade.py"],
        "starter_files": {
            "requirements.txt": "pytest>=8.0.0\n",
            "seed.sql": "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, duration_ms INTEGER NOT NULL);\nCREATE TABLE IF NOT EXISTS task_dependencies (task_id TEXT NOT NULL, depends_on TEXT NOT NULL);\n",
            "scheduler.py": '"""Task dependency scheduler starter checkpoint."""\n\ndef topological_schedule(tasks, dependencies):\n    raise NotImplementedError("TODO: implement topological_schedule")\n',
            "grade/test_grade.py": 'import scheduler\n\ndef test_module_exports():\n    assert callable(scheduler.topological_schedule)\n',
        },
    },
    "node-redis-rate-limiter": {
        "name": "Node.js Express + Redis Sliding-Window Rate Limiter Lab",
        "lab_profile": "request_pooled",
        "runtime": "node20",
        "engines": ["redis"],
        "entry_command": "node server.js",
        "port": 3000,
        "health_path": "/health",
        "grade_command": "node --test grade/grade.test.mjs",
        "student_writable_paths": ["limiter.js", "server.js"],
        "hidden_grade_paths": ["grade/grade.test.mjs"],
        "starter_files": {
            "package.json": '{\n  "name": "node-redis-rate-limiter",\n  "version": "1.0.0",\n  "private": true,\n  "dependencies": {"express": "^4.19.2", "redis": "^4.6.13"}\n}\n',
            "limiter.js": 'async function checkLimit(_redis, _key, _limit, _windowSec) {\n  throw new Error("TODO: implement sliding-window rate limiter");\n}\nmodule.exports = { checkLimit };\n',
            "seed_redis.js": 'console.log("Seed rl:tier:free and rl:tier:pro into REDIS_URL");\n',
            "server.js": 'const express = require("express");\nconst app = express();\napp.get("/health", (_req, res) => res.json({ status: "ok", redis: "connected" }));\napp.listen(Number(process.env.PORT || 3000), "0.0.0.0");\n',
            "grade/grade.test.mjs": 'import test from "node:test";\nimport assert from "node:assert/strict";\nconst BASE = process.env.LAB_BASE_URL || "http://127.0.0.1:3000";\ntest("health endpoint", async () => {\n  const res = await fetch(`${BASE}/health`);\n  assert.equal(res.status, 200);\n});\n',
        },
    },
}

SUPPORTED_PACKS: List[str] = list(PACK_SPECS.keys())


def _find_repo_starter_dir(pack_id: str) -> Optional[Path]:
    """Locate thanaton-control-plane/starters/labs/<pack_id> when running inside a repo checkout."""
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "thanaton-control-plane" / "starters" / "labs" / pack_id
        if candidate.is_dir() and (candidate / "lab.yaml").is_file():
            return candidate
    return None


def _render_nephis_toml(pack_id: str, spec: Dict[str, Any], project_name: str) -> str:
    engines_toml = ", ".join(f'"{e}"' for e in spec["engines"])
    writable_toml = ", ".join(f'"{p}"' for p in spec["student_writable_paths"])
    lines = [
        "[project]",
        f'name = "{project_name}"',
        f'pack = "{pack_id}"',
        f'lab_profile = "{spec["lab_profile"]}"',
        'execution_mode = "sandbox"',
        'isolation_mode = "logical"',
        f'runtime = "{spec["runtime"]}"',
        f"engines = [{engines_toml}]",
        'egress_policy = "internal_only"',
        "",
        "[lab]",
        'spec = "lab.yaml"',
        f'grade_command = "{spec["grade_command"]}"',
        f"student_writable_paths = [{writable_toml}]",
    ]
    if spec.get("entry_command"):
        lines.append(f'entry_command = "{spec["entry_command"]}"')
    if spec.get("port"):
        lines.append(f'port = {int(spec["port"])}')
    if spec.get("health_path"):
        lines.append(f'health_path = "{spec["health_path"]}"')
    lines.append("")
    return "\n".join(lines)


def _render_lab_yaml(pack_id: str, spec: Dict[str, Any]) -> str:
    lines = [
        f"pack_id: {pack_id}",
        f'name: {spec["name"]}',
        'version: "1.1.0"',
        f'lab_profile: "{spec["lab_profile"]}"',
        'execution_mode: "sandbox"',
        'isolation_mode: "logical"',
        f'runtime: "{spec["runtime"]}"',
    ]
    if spec.get("entry_command"):
        lines.append(f'entry_command: "{spec["entry_command"]}"')
    if spec.get("port"):
        lines.append(f'port: {int(spec["port"])}')
    if spec.get("health_path"):
        lines.append(f'health_path: "{spec["health_path"]}"')
    lines.append("engines:")
    for eng in spec["engines"]:
        lines.append(f"  - {eng}")
    lines.append('egress_policy: "internal_only"')
    lines.append("student_writable_paths:")
    for p in spec["student_writable_paths"]:
        lines.append(f'  - "{p}"')
    lines.append("hidden_grade_paths:")
    for p in spec["hidden_grade_paths"]:
        lines.append(f'  - "{p}"')
    lines.append('grade_workspace_isolation: "external"')
    lines.append(f'grade_command: "{spec["grade_command"]}"')
    lines.append("webhook_events:")
    lines.append('  - "lab.branch.ready"')
    lines.append('  - "lab.branch.graded"')
    lines.append('  - "lab.branch.reset"')
    lines.append("")
    return "\n".join(lines)


def _render_readme(pack_id: str, spec: Dict[str, Any], project_name: str) -> str:
    engines_csv = ",".join(spec["engines"])
    return f"""# {spec['name']}

Scaffolded by `nephisctl init --pack {pack_id}` for `{project_name}` (profile: `{spec['lab_profile']}`, engines: `{engines_csv}`).

## Next Commands (< 5 min)

1. Export your API key:
   ```bash
   export NEPHIS_API_KEY="nep_live_..."
   ```
2. Verify connectivity & quota:
   ```bash
   nephisctl status
   ```
3. Create and grade a lab branch using the unified CLI:
   ```bash
   nephisctl lab branch create <lab_id> --student-id stu-001 --isolation-mode logical
   nephisctl lab branch grade <lab_id> <branch_id>
   ```
4. Validate a student roster CSV before prewarming a cohort:
   ```bash
   nephisctl cohort import-csv roster.csv --lab-id {project_name} --dry-run
   ```
"""


def scaffold_pack(
    pack_id: str,
    target_dir: str | os.PathLike[str] = ".",
    *,
    project_name: Optional[str] = None,
    force: bool = False,
) -> Dict[str, Any]:
    """
    Generate a complete local starter pack directory (`nephis.toml`, `lab.yaml`,
    starter checkpoint files, grader spec, and `README.md`) with zero network calls.
    """
    if pack_id not in PACK_SPECS:
        raise ValueError(
            f"Unsupported starter pack {pack_id!r}. Choose one of: {', '.join(SUPPORTED_PACKS)}"
        )

    spec = PACK_SPECS[pack_id]
    dest = Path(target_dir).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    resolved_name = project_name or (dest.name if dest.name else pack_id)

    files_to_write: Dict[str, str] = {}
    repo_pack_dir = _find_repo_starter_dir(pack_id)
    if repo_pack_dir is not None:
        for src_file in sorted(repo_pack_dir.rglob("*")):
            if src_file.is_file():
                rel = src_file.relative_to(repo_pack_dir).as_posix()
                if rel == "README.md" or "__pycache__" in rel.split("/") or src_file.suffix in {".pyc", ".pyo"}:
                    continue
                files_to_write[rel] = src_file.read_text(encoding="utf-8")
    else:
        files_to_write["lab.yaml"] = _render_lab_yaml(pack_id, spec)
        for rel, content in spec["starter_files"].items():
            files_to_write[rel] = content

    files_to_write["nephis.toml"] = _render_nephis_toml(pack_id, spec, resolved_name)
    files_to_write["README.md"] = _render_readme(pack_id, spec, resolved_name)

    if not force:
        collisions = [rel for rel in files_to_write if (dest / rel).exists()]
        if collisions:
            raise FileExistsError(
                f"Refusing to overwrite existing file(s) without --force: {', '.join(sorted(collisions))}"
            )

    created: List[str] = []
    for rel, content in sorted(files_to_write.items()):
        out_path = dest / rel
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(content, encoding="utf-8")
        created.append(rel)

    return {
        "pack": pack_id,
        "project_name": resolved_name,
        "target_dir": str(dest),
        "lab_profile": spec["lab_profile"],
        "runtime": spec["runtime"],
        "engines": list(spec["engines"]),
        "files_created": created,
        "next_commands": [
            "export NEPHIS_API_KEY='nep_live_...'",
            "nephisctl status",
            f"nephisctl cohort import-csv roster.csv --lab-id {resolved_name} --dry-run",
            "nephisctl lab branch create <lab_id> --student-id stu-001 --isolation-mode logical",
        ],
    }
