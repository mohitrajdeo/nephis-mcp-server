"""Exhaustive Linux-style Manual (man) provider for Thanaton CLI.

Provides rich, copy-pasteable command examples, argument semantics,
default values, credit economics, and machine-readable JSON schemas
for autonomous AI coding agents (Claude, Cursor, Devin, Antigravity)
and human systems engineers.
"""

import sys

# ANSI Colors
BOLD = "\033[1m"
DIM = "\033[2m"
CYAN = "\033[36m"
GREEN = "\033[32m"
YELLOW = "\033[33m"
RESET = "\033[0m"


def colorize(text: str, code: str) -> str:
    if sys.stdout.isatty():
        return f"{code}{text}{RESET}"
    return text


GENERAL_MAN = f"""{colorize("THANATON(1)", BOLD)}                     {colorize("User Manual", DIM)}                     {colorize("THANATON(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton - Copy-deployment sandbox orchestration CLI (design-partner preview)

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton", GREEN)} [{colorize("OPTIONS", CYAN)}] {colorize("COMMAND", BOLD)} [{colorize("ARGS...", YELLOW)}]

{colorize("DESCRIPTION", BOLD)}
    {colorize("Thanaton", BOLD)} provides copy-deployment sandboxes for autonomous
    AI coding agents (design-partner preview), scale-to-zero stasis (0 CR per the live
    rate card), AST delta caching, and project rollouts. Boot/wake latency: Not measured.

{colorize("CORE WORKFLOW FOR AI AGENTS", BOLD)}
    1. Check Identity & Quotas:   {colorize("thanaton whoami", GREEN)}
    2. Provision Sandbox:          {colorize("thanaton up --runtime silicon --memory-mb 512", GREEN)}
    3. Run Command in Sandbox:     {colorize("thanaton exec <sandbox_id> -- npm test", GREEN)}
    4. Hibernate to Zero Cost:     {colorize("thanaton sleep <sandbox_id>", GREEN)}
    5. Wake from Stasis:    {colorize("thanaton wake <sandbox_id>", GREEN)}
    6. Deploy Full Web Project:    {colorize("thanaton deploy ./app --name my-api --port 3000", GREEN)}

{colorize("PRIMARY COMMANDS", BOLD)}
    {colorize("deploy", GREEN)} Deploy local project directory to Thanaton Fabric (Preview or Prod)
    {colorize("up", GREEN)} Provision and start a dedicated sandbox (copy deployment; design-partner preview)
    {colorize("agent-env", GREEN)} 1-call stateful app + 6-DB sandboxes (up, get, checkpoint, rollback, speculate)
    {colorize("exec", GREEN)} Execute bash command inside an active sandbox
    {colorize("ps", GREEN)} List all active, hibernated, and managed sandboxes
    {colorize("sleep", GREEN)} Scale a sandbox to zero (hibernate RAM to snapshot; stasis is 0 CR per the live rate card)
    {colorize("wake", GREEN)} Wake hibernated sandbox from snapshot (latency: Not measured)
    {colorize("rm", GREEN)} Destroy and reclaim sandbox hardware resources
    {colorize("goldenami", GREEN)} List pre-baked Golden AMI runtimes (node22, python312, golang122, nextjs)
    {colorize("ramsnap", GREEN)} Fast guest RAM snapshots directly to /dev/shm ( dump, restore)
    {colorize("shield", GREEN)} eBPF kernel TAP outbound secret exfiltration firewall
    {colorize("display", GREEN)} Headless browser canvas virtual framebuffer capture & CDP streaming
    {colorize("attach", GREEN)} Connect interactive PTY terminal stream to a sandbox
    {colorize("ports", GREEN)} Manage Layer 4 raw TCP port forwarding
    {colorize("race", GREEN)} Execute multi-candidate speculative racing across parallel VMs
    {colorize("snapshot", GREEN)} Capture or restore point-in-time memory/disk snapshots
    {colorize("volume", GREEN)} Manage persistent NVMe ext4 block storage volumes
    {colorize("secrets", GREEN)} Secret and env injection for a sandbox (timing reported only if measured)
    {colorize("domains", GREEN)} Manage custom domain names and automated TLS certificates
    {colorize("crons", GREEN)} Manage scheduled background serverless cron invocations
    {colorize("billing", GREEN)} Manage credits, quotas, and wallet balance
    {colorize("whoami", GREEN)} Display active authentication session and credit balance
    {colorize("man", GREEN)} Display Linux-style manual pages for any command
    {colorize("metrics", GREEN)} Provider fleet metrics with value, unit, timestamp and source

{colorize("GLOBAL OPTIONS", BOLD)}
    {colorize("-h, --help", CYAN)} Show summary CLI help and options
    {colorize("--json", CYAN)} Output deterministic machine-readable JSON for AI parsers

{colorize("CREDIT ECONOMICS RATE CARD", BOLD)}
    - 1 Credit = $0.00020 USD ($1.00 USD = 5,000 Credits)
    - Full project deploy: 25 Credits (per the live rate card)
    - Active vCPU Minute:     1.0 Credit / min ($0.00020)
    - Scale-to-Zero Stasis:   0.0 Credits ($0.0000 - Idle)
    - Golden AMI Registry:    0.0 Credits to inspect (Free)
    - RAM Snapshot Capture:   2.0 Credits ($0.00040)
    - RAM Snapshot Restore:   1.0 Credit ($0.00020)
    - eBPF Secret Shield:     1.0 Credit activation / 0 Credits monitoring
    - Headless Display Frame: 1.0 Credit / frame / 5 Credits/hr CDP stream
    - AST Cache Hit:          0.2 Credits ($0.00004)
    - Snapshot Capture/Rest:  2.0 Credits ($0.00040)

{colorize("ENVIRONMENT VARIABLES", BOLD)}
    {colorize("NEPHIS_API_KEY", YELLOW)} Primary API authentication key
    {colorize("THANATON_API_KEY", YELLOW)} Thanaton-scoped fallback API key
    {colorize("THANATON_URL", YELLOW)} Custom control-plane gateway URL

{colorize("MORE INFORMATION", BOLD)}
    Run {colorize("thanaton man <command>", GREEN)} for detailed argument documentation,
    schemas, and real copy-pasteable examples for any subcommand.
"""

COMMAND_MANS = {
    "agent-env": f"""{colorize("THANATON-AGENT-ENV(1)", BOLD)}          {colorize("User Manual", DIM)}         {colorize("THANATON-AGENT-ENV(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-agent-env - 1-call stateful AI agent sandboxes with paired 6-DB branching

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton agent-env up", GREEN)} [{colorize("--databases", CYAN)} postgres,redis] [{colorize("--runtime", CYAN)} node]
    {colorize("thanaton agent-env get", GREEN)} {colorize("ENV_ID", YELLOW)}
    {colorize("thanaton agent-env checkpoint", GREEN)} {colorize("ENV_ID", YELLOW)}
    {colorize("thanaton agent-env rollback", GREEN)} {colorize("ENV_ID", YELLOW)} {colorize("CHECKPOINT_ID", YELLOW)}
    {colorize("thanaton agent-env speculate", GREEN)} {colorize("BASE_ENV_ID", YELLOW)} {colorize("--candidates-json", CYAN)} '[...]'
""",
    "deploy": f"""{colorize("THANATON-DEPLOY(1)", BOLD)}              {colorize("User Manual", DIM)}             {colorize("THANATON-DEPLOY(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-deploy - Deploy directory or project to Thanaton Fabric (Preview or Prod)

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton deploy", GREEN)} [{colorize("PATH", YELLOW)}] [{colorize("--name", CYAN)} {colorize("NAME", YELLOW)}]
                   [{colorize("--runtime", CYAN)} {colorize("{nodejs,python,go,rust,docker}", YELLOW)}]
                   [{colorize("--port", CYAN)} {colorize("PORT", YELLOW)}] [{colorize("--preview", CYAN)}] [{colorize("--prod", CYAN)}]
                   [{colorize("--blue-green", CYAN)}] [{colorize("--json", CYAN)}]

{colorize("DESCRIPTION", BOLD)}
    Packages the specified local project directory, uploads it over TLS,
    builds an AST-fingerprinted container layer, and starts a dedicated copy
    deployment with edge routing via the deployed provider and TLS certificates.

{colorize("ARGUMENTS & OPTIONS", BOLD)}
    {colorize("PATH", BOLD)}
        Path to local project directory. If omitted, defaults to current directory (.).
        Example: ./my-express-app

    {colorize("--name NAME", BOLD)}
        Unique project slug / identifier. If omitted, inferred from directory name or package.json.
        Example: --name customer-portal

    {colorize("--runtime {nodejs,python,go,rust,docker}", BOLD)}
        Language execution environment.
        Default: nodejs
        Choices: nodejs, python, go, rust, docker

    {colorize("--port PORT", BOLD)}
        Internal TCP port the service listens on inside the sandbox guest.
        Default: 3000
        Example: --port 8000 (for FastAPI or Django)

    {colorize("--preview", BOLD)}
        Deploys to an isolated staging / preview URL instead of mutating production.
        Example URL: https://customer-portal-pr-42.preview.thanaton.cloud

    {colorize("--prod", BOLD)}
        Deploys directly to the canonical production domain (default).

    {colorize("--blue-green", BOLD)}
        Executes an atomic blue/green rollout; HTTP 502 dropped requests: Not measured (no fixed figure published).
        Spawns a new sandbox, verifies health check passes, swaps edge routing,
        and leaves the previous sandbox in warm stasis; roll back on request.

    {colorize("--json", BOLD)}
        Outputs raw, machine-readable JSON for AI agent programmatic parsing.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    {colorize("# Example 1: Deploy a Node.js API to production on port 3000", DIM)}
    thanaton deploy ./api --name backend-api --runtime nodejs --port 3000

    {colorize("# Example 2: Deploy a FastAPI Python service to preview staging on port 8000", DIM)}
    thanaton deploy ./service --name analytics-svc --runtime python --port 8000 --preview

    {colorize("# Example 3: Deploy with blue-green routing and get JSON output", DIM)}
    thanaton deploy ./web --name frontend --runtime nodejs --blue-green --json

{colorize("CREDIT COST", BOLD)}
    25 Credits per full project deploy (per the live rate card).
    Scale-to-zero idle stasis: 0.0 Credits ($0.0000).

{colorize("EXIT STATUS", BOLD)}
    0 Deployment succeeded; service is healthy and receiving traffic.
    1 Build failure, validation error, or authentication failure.
""",

    "up": f"""{colorize("THANATON-UP(1)", BOLD)}                  {colorize("User Manual", DIM)}                 {colorize("THANATON-UP(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-up - Provision and start a dedicated sandbox (copy deployment; design-partner preview)

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton up", GREEN)} [{colorize("--runtime", CYAN)} {colorize("{silicon,node,python}", YELLOW)}]
                [{colorize("--memory-mb", CYAN)} {colorize("MB", YELLOW)}] [{colorize("--cpu-quota", CYAN)} {colorize("PERCENT", YELLOW)}]
                [{colorize("--db", CYAN)}] [{colorize("--config", CYAN)} {colorize("FILE", YELLOW)}] [{colorize("--json", CYAN)}]

{colorize("DESCRIPTION", BOLD)}
    Provisions an isolated sandbox (copy deployment; design-partner preview).
    Supports scale-to-zero stasis (0 CR per the live rate card), memory snapshots,
    and an optional embedded PostgreSQL 16 database. Boot latency: Not measured.

{colorize("ARGUMENTS & OPTIONS", BOLD)}
    {colorize("--runtime {silicon,node,python}", BOLD)}
        Virtualization substrate:
        - silicon: default isolated sandbox runtime (execution_mode='sandbox'; legacy microvm dropped)
        - silicon: Lightweight isolated process sandbox (default)
        - node: Pre-warmed Node.js runtime isolate
        - python: Pre-warmed Python 3.11 data science isolate

    {colorize("--memory-mb MB", BOLD)}
        Guest RAM allocation in MiB.
        Default: 256. Range: 128 to 4096.

    {colorize("--cpu-quota PERCENT", BOLD)}
        cgroup v2 vCPU quota percentage.
        Default: 100 (1 full vCPU core). Range: 25 to 800.

    {colorize("--db", BOLD)}
        Bundles a co-located, zero-copy PostgreSQL 16 database instance
        connected via UNIX domain socket for database tests.

    {colorize("--config FILE", BOLD)}
        Path to declarative nephis.toml or thanaton.toml specification file.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    {colorize("# Example 1: Provision a standard sandbox for code execution", DIM)}
    thanaton up --runtime silicon --memory-mb 512

    {colorize("# Example 2: Provision a heavy sandbox with embedded PostgreSQL", DIM)}
    thanaton up --runtime silicon --memory-mb 1024 --cpu-quota 200 --db

    {colorize("# Example 3: Provision a sandbox and capture ID via JSON output", DIM)}
    thanaton up --runtime silicon --json

{colorize("CREDIT COST", BOLD)}
    Sandbox provisioning is billed per the live rate card; no fixed boot fee or boot time is published.
""",

    "exec": f"""{colorize("THANATON-EXEC(1)", BOLD)}                {colorize("User Manual", DIM)}               {colorize("THANATON-EXEC(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-exec - Execute an arbitrary shell command inside an active sandbox

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton exec", GREEN)} {colorize("SANDBOX_ID", YELLOW)} [{colorize("--timeout", CYAN)} {colorize("MS", YELLOW)}] {colorize("--", BOLD)} {colorize("COMMAND...", YELLOW)}

{colorize("DESCRIPTION", BOLD)}
    Dispatches a command directly into the sandbox guest. Returns stdout,
    stderr, and exit status code; execution latency is reported by the
    provider only if measured.

{colorize("ARGUMENTS & OPTIONS", BOLD)}
    {colorize("SANDBOX_ID", BOLD)}
        Unique identifier of the target running or sleeping sandbox.
        If the sandbox is in stasis (sleeping), it is automatically thawed before executing the command (thaw latency: Not measured).

    {colorize("--timeout MS", BOLD)}
        Maximum execution wall-time in milliseconds before SIGKILL is dispatched.
        Default: 15000 (15 seconds).

    {colorize("-- COMMAND...", BOLD)}
        The shell command and all trailing flags/arguments. Always separate
        with double-dash (--) to prevent flag collision with the CLI.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    {colorize("# Example 1: Run unit tests inside the sandbox", DIM)}
    thanaton exec sbx-kvm-9f82d1 -- pytest tests/ -v

    {colorize("# Example 2: Inspect hardware kernel and memory in the guest", DIM)}
    thanaton exec sbx-kvm-9f82d1 -- uname -a && free -m

    {colorize("# Example 3: Build npm project and output machine-readable JSON", DIM)}
    thanaton exec sbx-kvm-9f82d1 --timeout 30000 --json -- npm run build

{colorize("CREDIT COST", BOLD)}
    Command execution is billed per the live rate card; see CREDIT ECONOMICS RATE CARD in the general manual.
""",

    "sleep": f"""{colorize("THANATON-SLEEP(1)", BOLD)}               {colorize("User Manual", DIM)}              {colorize("THANATON-SLEEP(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-sleep - Scale a sandbox to zero (hibernate RAM to snapshot; stasis is 0 CR per the live rate card)

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton sleep", GREEN)} {colorize("SANDBOX_ID", YELLOW)}

{colorize("DESCRIPTION", BOLD)}
    Freezes all guest vCPU threads and pauses instruction cycling. Memory
    is preserved intact in NVMe stasis storage. vCPU utilization drops to
    exactly 0.0%, and billing pauses (stasis is 0 CR per the live rate card).

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    thanaton sleep sbx-kvm-9f82d1
""",

    "wake": f"""{colorize("THANATON-WAKE(1)", BOLD)}                {colorize("User Manual", DIM)}               {colorize("THANATON-WAKE(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-wake - Wake a hibernated sandbox from snapshot (latency: Not measured)

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton wake", GREEN)} {colorize("SANDBOX_ID", YELLOW)}

{colorize("DESCRIPTION", BOLD)}
    Restores guest memory from snapshot storage and unfreezes scheduler
    threads. Wake latency: Not measured / not published.
    Network connections, loaded libraries, and process heaps remain exactly
    as they were prior to sleep.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    thanaton wake sbx-kvm-9f82d1
""",

    "ports": f"""{colorize("THANATON-PORTS(1)", BOLD)}               {colorize("User Manual", DIM)}              {colorize("THANATON-PORTS(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-ports - Manage Layer 4 raw TCP port forwarding for sandboxes

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton ports expose", GREEN)} {colorize("SANDBOX_ID", YELLOW)} {colorize("--port", CYAN)} {colorize("PORT", YELLOW)} [{colorize("--service", CYAN)} {colorize("NAME", YELLOW)}]
    {colorize("thanaton ports list", GREEN)} {colorize("SANDBOX_ID", YELLOW)}
    {colorize("thanaton ports close", GREEN)} {colorize("SANDBOX_ID", YELLOW)} {colorize("--port", CYAN)} {colorize("HOST_PORT", YELLOW)}

{colorize("DESCRIPTION", BOLD)}
    Configures low-latency iptables and eBPF socket forwarding rules
    to expose internal guest services (PostgreSQL 5432, Redis 6379, Next.js 3000)
    to external developer networks or live browser previews.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    {colorize("# Expose Next.js frontend on port 3000 for browser preview", DIM)}
    thanaton ports expose sbx-kvm-9f82d1 --port 3000 --service frontend

    {colorize("# Expose internal PostgreSQL database on port 5432", DIM)}
    thanaton ports expose sbx-kvm-9f82d1 --port 5432 --service postgres
""",

    "goldenami": f"""{colorize("THANATON-GOLDENAMI(1)", BOLD)}          {colorize("User Manual", DIM)}         {colorize("THANATON-GOLDENAMI(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-goldenami - Inspect pre-baked Golden AMI runtimes for sandbox start

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton goldenami", GREEN)} [{colorize("--json", CYAN)}]

{colorize("DESCRIPTION", BOLD)}
    Lists available immutable pre-baked root filesystem profiles (node22, python312,
    golang122, nextjs) with pre-installed language toolchains and common libraries.
    Pre-installed toolchains avoid package-install delay at start; no fixed cold-start time is published.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    thanaton goldenami
    thanaton goldenami --json

{colorize("CREDIT COST", BOLD)}
    Free (0.0 Credits) to inspect. Full project deploy: 25 Credits (per the live rate card).
""",

    "ramsnap": f"""{colorize("THANATON-RAMSNAP(1)", BOLD)}            {colorize("User Manual", DIM)}           {colorize("THANATON-RAMSNAP(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-ramsnap - Pre-warmed guest RAM memory snapshot to /dev/shm

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton ramsnap create", GREEN)} {colorize("SANDBOX_ID", YELLOW)} [{colorize("--warm-packages", CYAN)} {colorize("PKGS", YELLOW)}] [{colorize("--json", CYAN)}]
    {colorize("thanaton ramsnap restore", GREEN)} {colorize("SNAPSHOT_ID", YELLOW)} [{colorize("--sandbox-id", CYAN)} {colorize("ID", YELLOW)}] [{colorize("--json", CYAN)}]

{colorize("DESCRIPTION", BOLD)}
    Dumps guest physical memory pages directly into POSIX shared memory (/dev/shm).
    Capture/restore latency: Not measured / not published. Allows memory-state
    hydration for speculative branch spawning,
    replacing complex hypervisor time-travel determinism with practical RAM snapshots.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    thanaton ramsnap create sbx-kvm-9f82d1 --warm-packages next,react,prisma
    thanaton ramsnap restore ramsnap-1794886000018 --sandbox-id sbx-kvm-new

{colorize("CREDIT COST", BOLD)}
    - 2.0 Credits ($0.00040 USD) per snapshot capture.
    - 1.0 Credit ($0.00020 USD) per snapshot restore.
""",

    "shield": f"""{colorize("THANATON-SHIELD(1)", BOLD)}             {colorize("User Manual", DIM)}            {colorize("THANATON-SHIELD(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-shield - eBPF kernel TAP outbound secret exfiltration firewall

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton shield", GREEN)} {colorize("SANDBOX_ID", YELLOW)} [{colorize("{get,enable,disable}", CYAN)}] [{colorize("--json", CYAN)}]

{colorize("DESCRIPTION", BOLD)}
    Attaches a kernel-level eBPF filter on the sandbox's virtual TAP interface.
    Inspects all outbound network traffic for credential signatures (OpenAI keys,
    Anthropic keys, AWS credentials, JWT tokens) and instantly drops exfiltration packets.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    thanaton shield sbx-kvm-9f82d1
    thanaton shield sbx-kvm-9f82d1 enable
    thanaton shield sbx-kvm-9f82d1 disable

{colorize("CREDIT COST", BOLD)}
    1.0 Credit ($0.00020 USD) to enable; 0 Credits for continuous active filtering.
""",

    "display": f"""{colorize("THANATON-DISPLAY(1)", BOLD)}            {colorize("User Manual", DIM)}           {colorize("THANATON-DISPLAY(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton-display - Headless browser canvas virtual framebuffer capture & CDP stream

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton display", GREEN)} {colorize("SANDBOX_ID", YELLOW)} [{colorize("--format", CYAN)} {colorize("{jpeg,png,webp}", YELLOW)}] [{colorize("--quality", CYAN)} {colorize("Q", YELLOW)}] [{colorize("--out", CYAN)} {colorize("FILE", YELLOW)}] [{colorize("--json", CYAN)}]

{colorize("DESCRIPTION", BOLD)}
    Captures live screenshots or frame buffers from a headless Chromium/Firefox
    running inside the sandbox via Chrome DevTools Protocol (CDP) or /dev/fb0.
    Enables visual AI browser verification, layout testing, and UI debugging.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    thanaton display sbx-kvm-9f82d1 --format jpeg --quality 80
    thanaton display sbx-kvm-9f82d1 --out screenshot.jpg

{colorize("CREDIT COST", BOLD)}
    - 1.0 Credit ($0.00020 USD) per screenshot capture frame.
    - 5.0 Credits ($0.0010 USD) per hour of live CDP interactive session streaming.
""",

    "metrics": f"""

{colorize("THANATON-METRICS(1)", BOLD)}         {colorize("User Manual", DIM)}        {colorize("THANATON-METRICS(1)", BOLD)}



{colorize("NAME", BOLD)}
    thanaton-metrics - Query fleet metrics with value, unit, timestamp and source

{colorize("SYNOPSIS", BOLD)}
    {colorize("thanaton metrics", GREEN)} {colorize("SCOPE", YELLOW)}

{colorize("SCOPES", BOLD)}
    overview Organizations, projects, deployments; guest_vms and idle_cost
                   are null/stale when the provider does not return them
    projects Per-project state, runtime, resources and deployment counts
    deployments Build duration, snapshot size, status and node ID
    snapshots Volume snapshot size, state and rootfs hash

{colorize("OUTPUT CONTRACT", BOLD)}
    Every measured value carries value, unit, observed_at, source and stale.
    Missing values are null with stale=true, never generated measurements.

{colorize("AUTH", BOLD)}
    Reads ~/.thanaton/config.json or NEPHIS_API_KEY / THANATON_API_KEY.

{colorize("EXAMPLES FOR AI AGENTS", BOLD)}
    thanaton metrics overview
    thanaton metrics deployments
""",



    "branch": f"""{colorize("THANATON-BRANCH(1)", BOLD)}             {colorize("User Manual", DIM)}            {colorize("THANATON-BRANCH(1)", BOLD)}

{colorize("NAME", BOLD)}
    thanaton branch - Create, inspect, grade, and delete isolated project & lab branches

{colorize("PLATFORM CONTRACTS", BOLD)}
    execution_mode: "sandbox" ONLY (OverlayFS + chroot + setpriv; legacy "vm" is rejected with 400).
    isolation_mode:
      - "logical"  Shared parent cluster with per-branch ROLE + SCHEMA + search_path.
                   Available on ALL tiers (default for free tier & student copy-deployments).
      - "process"  Physical CoW PGDATA clone + dedicated DB process/port/cgroup.
                   PAID TIERS ONLY -- free tier requests return HTTP 402 UPGRADE_REQUIRED or 403 Forbidden.
    X-User-Tier:   Propagated automatically from nephis-gateway -> thanaton -> mnemon -> mnemon-daemon.
    grants:        "fork_read" (clone & run) | "fork_grade" (clone, run & grade).

{colorize("HTTP ENDPOINTS", BOLD)}
    POST /api/v1/projects/{{id}}/branches
      Body: {{ "name": "feat", "parent_branch": "main", "isolation_mode": "logical"|"process",
               "execution_mode": "sandbox", "databases": ["postgres","redis"] }}
    POST /api/v1/labs/{{id}}/branches
      Body: {{ "name": "student-1", "isolation_mode": "logical", "execution_mode": "sandbox",
               "grants": ["fork_read", "fork_grade"], "databases": ["postgres"] }}
    POST /api/v1/labs/{{id}}/branches/{{branch}}/grade
      Body: {{ "command": "pytest -q", "http_assertions": [...], "sql_assertions": [...] }}
      Note: Requires "fork_grade" grant; "fork_read" returns HTTP 403 Forbidden.

{colorize("SELECTIVE 6-DB ENV MAPPING", BOLD)}
    Only engines bound to the branch are injected into runtime env:
      postgres -> DATABASE_URL | mysql -> MYSQL_URL | mongodb -> MONGO_URL
      redis -> REDIS_URL       | sqlite -> SQLITE_PATH | qdrant -> QDRANT_URL
""",

    "errors": f"""{colorize("THANATON-ERRORS(1)", BOLD)}             {colorize("User Manual", DIM)}            {colorize("THANATON-ERRORS(1)", BOLD)}

{colorize("HTTP ERROR CONTRACT & REMEDIATION", BOLD)}
    400 Bad Request       Invalid execution_mode (must be "sandbox"), isolation_mode ("logical"|"process"),
                          grant scope, or malformed payload. Fix request parameters and retry.
    401 Unauthorized      Missing or invalid API key. Set NEPHIS_API_KEY / THANATON_API_KEY and verify
                          with `thanaton whoami`.
    402 Payment Required  Credits exhausted (payment_required).
  403 Forbidden         ISOLATION_MODE_FORBIDDEN (free tier requesting isolation_mode="process") or grant scope violation.
                          Use isolation_mode="logical" on free tier or upgrade plan / top up credits.
    403 Forbidden         Insufficient permissions, free-tier isolation_mode="process" blocked, or "fork_read"
                          grant attempted to grade (requires "fork_grade").
    404 Not Found         Project, lab, branch, or sandbox ID does not exist or belongs to another tenant.
    409 Conflict          Slug or branch name already exists. Choose a unique name or delete existing branch.
    429 Too Many Requests Rate limit exceeded. Respect Retry-After header before retrying.
    500/502/503           Control-plane or upstream error. Capture X-Request-Id and check `nephisctl reliability`.

{colorize("EXIT CODES", BOLD)}
    0  Success
    1  API, validation, or authentication error (raw backend error preserved on stderr)
    2  CLI argument parsing error
""",
}


def print_man_page(command: str = None) -> None:
    """Print the manual page for a command or general overview."""
    if not command:
        print(GENERAL_MAN)
        return

    cmd_key = command.strip().lower()
    if cmd_key in COMMAND_MANS:
        print(COMMAND_MANS[cmd_key])
    else:
        print(f"[!] No manual entry found for 'thanaton {command}'.", file=sys.stderr)
        print(f" Available manual entries: {', '.join(sorted(COMMAND_MANS.keys()))}", file=sys.stderr)
        print(f" Run 'thanaton man' for general overview.", file=sys.stderr)
        sys.exit(1)
