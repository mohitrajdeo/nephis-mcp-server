"""Sandbox, volume, secrets, agent-env managers and execution/compute client mixin."""

import json
import urllib.parse
from typing import Any, Dict, List, Optional

from thanaton._validation import (
    AGENT_ENV_DB_ENGINES,
    _assert_agent_env_databases,
    _assert_databases,
    _assert_execution_mode,
    _assert_isolation_mode,
    _assert_lab_grants,
)
from thanaton.sandbox import ExecResult, Sandbox


class SandboxManager:
    """Manages creation, retrieval, and listing of Thanaton sandboxes."""

    def __init__(self, client: "Client"):
        self._client = client

    def create(
        self,
        runtime: str = "silicon",
        with_db: bool = False,
        memory_mb: int = 256,
        cpu_quota_pct: int = 100,
        tenant_id: Optional[str] = None,
        env: Optional[Dict[str, str]] = None,
        execution_mode: str = "sandbox",
        isolation_mode: Optional[str] = None,
        databases: Optional[List[str]] = None,
    ) -> Sandbox:
        """Provision a new isolated sandbox instance. execution_mode is "sandbox" only."""
        _assert_execution_mode(execution_mode)
        _assert_isolation_mode(isolation_mode)
        _assert_databases(databases)
        payload: Dict[str, Any] = {
            "runtime": runtime,
            "execution_mode": execution_mode,
            "with_db": with_db,
            "memory_mb": memory_mb,
            "cpu_quota_pct": cpu_quota_pct,
            "tenant_id": tenant_id or "default"
        }
        if isolation_mode is not None:
            payload["isolation_mode"] = isolation_mode
        if databases is not None:
            payload["databases"] = databases
        if env:
            payload["env"] = env
        data = self._client._request("POST", "/v1/sandboxes", body=payload)
        return Sandbox(self._client, data)

    def get(self, sandbox_id: str) -> Sandbox:
        """Retrieve an existing sandbox by ID."""
        data = self._client._request("GET", f"/v1/sandboxes/{urllib.parse.quote(str(sandbox_id), safe='')}")
        return Sandbox(self._client, data)

    def list(self) -> List[Sandbox]:
        """List all active, frozen, or managed sandboxes."""
        data = self._client._request("GET", "/v1/sandboxes")
        if isinstance(data, dict):
            raw_items = data.get("sandboxes") or data.get("projects") or data.get("items") or []
            items = raw_items if isinstance(raw_items, list) else []
        elif isinstance(data, list):
            items = data
        else:
            items = []
        return [Sandbox(self._client, item) for item in items if isinstance(item, dict)]

    def destroy(self, sandbox_id: str) -> Dict[str, Any]:
        """Destroy a sandbox by ID."""
        return self._client._request("DELETE", f"/v1/sandboxes/{urllib.parse.quote(str(sandbox_id), safe='')}")

    def wake_coalesced(self, tenant_id: str, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        """Trigger or coalesce a wake request with 2-phase admission to prevent thundering herds."""
        payload = {"tenant_id": tenant_id, "sandbox_id": sandbox_id or ""}
        return self._client._request("POST", "/api/v1/sandboxes/wake-coalesce", body=payload)

    def get_coalesce_stats(self) -> Dict[str, Any]:
        """Retrieve host metrics on coalesced wake bursts and prevented thundering herds."""
        return self._client._request("GET", "/api/v1/sandboxes/wake-coalesce/stats")


class VolumeManager:
    """Manages persistent ext4 NVMe block volumes for sandboxes (SQLite & PocketBase)."""

    def __init__(self, client: "Client"):
        self._client = client

    def list(self, sandbox_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """List active and attached persistent volumes."""
        path = "/api/v1/sandboxes/volumes"
        if sandbox_id:
            path += f"?sandbox_id={sandbox_id}"
        res = self._client._request("GET", path)
        return res.get("volumes", []) if isinstance(res, dict) else (res if isinstance(res, list) else [])

    def attach(self, sandbox_id: str, mount_path: str = "/data", size_gb: int = 10) -> Dict[str, Any]:
        """Attach a persistent sparse ext4 volume mounted at /data."""
        payload = {"sandbox_id": sandbox_id, "mount_path": mount_path, "size_gb": size_gb}
        return self._client._request("POST", "/api/v1/sandboxes/volumes", body=payload)

    def freeze(self, sandbox_id: str, volume_id: str) -> Dict[str, Any]:
        """Safely freeze the filesystem (fsfreeze -f) before scale-to-zero stasis."""
        payload = {"sandbox_id": sandbox_id, "volume_id": volume_id}
        return self._client._request("POST", "/api/v1/sandboxes/volumes/freeze", body=payload)

    def thaw(self, sandbox_id: str, volume_id: str) -> Dict[str, Any]:
        """Thaw the filesystem (fsfreeze -u) upon cold wake."""
        payload = {"sandbox_id": sandbox_id, "volume_id": volume_id}
        return self._client._request("POST", "/api/v1/sandboxes/volumes/thaw", body=payload)


class SecretsManager:
    """Manages environment variable injection for a sandbox."""

    def __init__(self, client: "Client"):
        self._client = client

    def inject(self, sandbox_id: str, secrets: Dict[str, str]) -> Dict[str, Any]:
        """Stream secrets to the sandbox; injection timing is reported by the provider if measured."""
        payload = {"sandbox_id": sandbox_id, "secrets": secrets}
        return self._client._request("POST", "/api/v1/sandboxes/secrets/inject", body=payload)

    def get(self, sandbox_id: str) -> Dict[str, Any]:
        """MMDS readback is not exposed: the control plane only offers inject."""
        raise NotImplementedError("sandboxes/secrets readback is not implemented by the control plane (inject-only); sandboxes/secrets/inject is available")


class AgentEnvManager:
    """Manages 1-call stateful AI agent sandboxes (/v1/agent-env/*)."""

    def __init__(self, client: "Client"):
        self._client = client

    def up(
        self,
        name: Optional[str] = None,
        base_env_id: Optional[str] = None,
        project_id: Optional[str] = None,
        parent_branch: Optional[str] = None,
        branch_name: Optional[str] = None,
        runtime: Optional[str] = None,
        template: Optional[str] = None,
        databases: Optional[List[str]] = None,
        db_projects: Optional[Dict[str, str]] = None,
        isolation_mode: Optional[str] = None,
        execution_mode: Optional[str] = None,
        grants: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Provision or clone a paired app branch and selective Mnemon 6-DB branch(es)."""
        _assert_isolation_mode(isolation_mode)
        _assert_execution_mode(execution_mode)
        _assert_lab_grants(grants)
        _assert_agent_env_databases(databases)
        payload: Dict[str, Any] = {}
        if name is not None:
            payload["name"] = name
        if base_env_id is not None:
            payload["base_env_id"] = base_env_id
        if project_id is not None:
            payload["project_id"] = project_id
        if parent_branch is not None:
            payload["parent_branch"] = parent_branch
        if branch_name is not None:
            payload["branch_name"] = branch_name
        if runtime is not None:
            payload["runtime"] = runtime
        if template is not None:
            payload["template"] = template
        if databases is not None:
            payload["databases"] = [str(d).lower() for d in databases]
        if db_projects is not None:
            for eng in db_projects.keys():
                if str(eng).lower() not in AGENT_ENV_DB_ENGINES:
                    raise ValueError(f"unsupported database engine in db_projects: {eng!r}")
            payload["db_projects"] = db_projects
        if isolation_mode is not None:
            payload["isolation_mode"] = isolation_mode
        if execution_mode is not None:
            payload["execution_mode"] = execution_mode
        if grants is not None:
            payload["grants"] = grants
        return self._client._request("POST", "/v1/agent-env/up", body=payload)

    def get(self, env_id: str) -> Dict[str, Any]:
        """Retrieve an existing stateful agent environment by env_id."""
        eid = str(env_id or "").strip()
        if not eid:
            raise ValueError("env_id is required")
        return self._client._request("GET", f"/v1/agent-env/{urllib.parse.quote(eid, safe='')}")

    def checkpoint(self, env_id: str) -> Dict[str, Any]:
        """Snapshot paired app state and Mnemon DB branch(es) of an agent environment."""
        eid = str(env_id or "").strip()
        if not eid:
            raise ValueError("env_id is required")
        return self._client._request(
            "POST",
            f"/v1/agent-env/{urllib.parse.quote(eid, safe='')}/checkpoint",
            body={},
        )

    def rollback(self, env_id: str, checkpoint_id: str) -> Dict[str, Any]:
        """Restore paired app state and Mnemon DB branch(es) to a checkpoint_id in lockstep."""
        eid = str(env_id or "").strip()
        ckpt = str(checkpoint_id or "").strip()
        if not eid or not ckpt:
            raise ValueError("env_id and checkpoint_id are required")
        return self._client._request(
            "POST",
            f"/v1/agent-env/{urllib.parse.quote(eid, safe='')}/rollback",
            body={"checkpoint_id": ckpt},
        )

    def speculate(
        self,
        base_env_id: str,
        candidates: List[Dict[str, Any]],
        verify_command: Optional[str] = None,
        eschaton_suite: Optional[str] = None,
        test_cases: Optional[List[Any]] = None,
        keep_winner: bool = True,
        timeout_sec: int = 30,
    ) -> Dict[str, Any]:
        """Clone N isolated app+DB branches in parallel, verify/grade, and tear down losers."""
        beid = str(base_env_id or "").strip()
        if not beid:
            raise ValueError("base_env_id is required")
        if not isinstance(candidates, list) or len(candidates) == 0:
            raise ValueError("at least one candidate is required")
        if len(candidates) > 16:
            raise ValueError("maximum 16 candidates per speculation run")
        payload: Dict[str, Any] = {
            "base_env_id": beid,
            "candidates": candidates,
            "keep_winner": keep_winner,
            "timeout_sec": timeout_sec,
        }
        if verify_command is not None:
            payload["verify_command"] = verify_command
        if eschaton_suite is not None:
            payload["eschaton_suite"] = eschaton_suite
        if test_cases is not None:
            payload["test_cases"] = test_cases
        return self._client._request("POST", "/v1/agent-env/speculate", body=payload)

    def delete(self, env_id: str) -> Dict[str, Any]:
        if not env_id or not env_id.strip():
            raise ValueError("env_id is required")
        return self.client._request(
            "DELETE",
            f"/v1/agent-env/{urllib.parse.quote(env_id, safe='')}",
        )


class SandboxesMixin:
    """Sandbox, snapshot, speculation, and execution methods for Client."""

    def get_sandbox_telemetry(self, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        return self.projects.get_telemetry(sandbox_id)

    def get_sandbox_isolation(self, sandbox_id: str) -> Dict[str, Any]:
        """Fetch fail-closed kernel isolation telemetry (GET /api/v1/sandboxes/{id}/isolation)."""
        sid = str(sandbox_id or "").strip()
        if not sid:
            raise ValueError("sandbox_id must be a non-empty string")
        return self._request(
            "GET",
            f"/api/v1/sandboxes/{urllib.parse.quote(sid, safe='')}/isolation",
        )

    def create_ram_snapshot(self, sandbox_id: str, warm_packages: Optional[List[str]] = None) -> Dict[str, Any]:
        """Not implemented: control plane exposes /api/v1/snapshots instead of /ram-snapshot."""
        raise NotImplementedError("ram-snapshot endpoint is not implemented by the control plane")

    def restore_ram_snapshot(self, snapshot_id: str, sandbox_id: Optional[str] = None) -> Dict[str, Any]:
        """Not implemented: control plane exposes /api/v1/snapshots instead of /ram-snapshot/restore."""
        raise NotImplementedError("ram-snapshot/restore endpoint is not implemented by the control plane")

    def configure_secret_shield(self, sandbox_id: str, options: Dict[str, Any] = None, action: str = "get") -> Dict[str, Any]:
        """Not implemented: secret shield endpoint is not exposed by the control plane."""
        raise NotImplementedError("sandboxes/shield endpoint is not implemented by the control plane")

    def capture_browser_display(self, sandbox_id: str, format: str = "jpeg", quality: int = 80) -> Dict[str, Any]:
        """Not implemented: browser display endpoint is not exposed by the control plane."""
        raise NotImplementedError("sandboxes/display endpoint is not implemented by the control plane")

    def live_migrate(
        self,
        target_node: str,
        pid: int,
        source_node: str = "localhost",
        socket_fd: Optional[int] = None,
        dry_run: bool = False,
    ) -> Dict[str, Any]:
        """Not implemented: live migration endpoint is not exposed by the control plane."""
        raise NotImplementedError("sandboxes/migrate endpoint is not implemented by the control plane")

    def create_checkpoint(
        self,
        sandbox_id: str,
        name: Optional[str] = None,
        snapshot_type: str = "ram",
    ) -> Dict[str, Any]:
        """Not implemented: use /api/v1/snapshots instead of /checkpoint."""
        raise NotImplementedError("sandboxes/checkpoint endpoint is not implemented by the control plane")

    def run_code(self, code: str, language: str = "python") -> ExecResult:
        """Helper to run code in an ephemeral sandbox and destroy it immediately."""
        with self.sandboxes.create(runtime="silicon", memory_mb=256) as sbx:
            return sbx.run_code(code, language=language)

    def race(
        self,
        candidates: List[Dict[str, Any]],
        problem_id: str = "patch-race",
        strategy: str = "FASTEST_PASSING",
        timeout_ms: int = 15000,
    ) -> Dict[str, Any]:
        """Execute parallel multi-candidate speculative branch race across ephemeral sandboxes.
        The fastest passing candidate wins and commits; losing candidate branches are reaped."""
        payload = {
            "problem_id": problem_id,
            "strategy": strategy,
            "timeout_ms": timeout_ms,
            "candidates": candidates,
        }
        return self._request("POST", "/api/v1/speculate/race", body=payload)

    def rewind_database(
        self,
        target_lsn: str = "16/B374D848",
        tenant_id: Optional[str] = None,
        target_time: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Fork an isolated database branch from historical PostgreSQL WAL in (point-in-time recovery)."""
        payload: Dict[str, Any] = {"target_lsn": target_lsn}
        if tenant_id:
            payload["tenant_id"] = tenant_id
        if target_time:
            payload["target_time"] = target_time
        return self._request("POST", "/v1/sandboxes/wal/rewind", body=payload)

    def upgrade_to_thanaton(
        self,
        session_or_state: Optional[Any] = None,
        runtime: str = "silicon",
        memory_mb: int = 512,
        with_db: bool = False,
        **kwargs
    ) -> Sandbox:
        """Transitions execution from an in-memory Tier 0 session to an isolated Thanaton sandbox
        (copy deployment; design-partner preview), re-hydrating preserved session state
        (variables, memory) inside the new sandbox."""
        sbx = self.sandboxes.create(runtime=runtime, memory_mb=memory_mb, with_db=with_db, **kwargs)

        # Extract state from dict, EscalationRequiredException, or Session-like object
        state = {}
        if isinstance(session_or_state, dict):
            state = session_or_state
        elif hasattr(session_or_state, "serialized_state"):
            state = getattr(session_or_state, "serialized_state", {})
        elif hasattr(session_or_state, "env"):
            state = getattr(session_or_state, "env", {})

        if state:
            prelude_code = self._generate_state_hydration_code(state)
            sbx.run_code(prelude_code, language="python")

        return sbx

    @staticmethod
    def _generate_state_hydration_code(state: Dict[str, Any]) -> str:
        """Serializes session state dictionary into executable guest Python definitions."""
        lines = ["# Re-hydrated Tier 0 State from Eschaton Session"]
        for k, v in state.items():
            if not k.isidentifier():
                continue
            if isinstance(v, dict) and "type" in v and "value" in v:
                val = v["value"]
            else:
                val = v
            lines.append(f"{k} = {repr(val)}")
        return "\n".join(lines)

    def speculate(
        self,
        candidates: List[Any],
        test_command: str = "pytest",
        repo: Optional[str] = None,
        base_commit: Optional[str] = None,
        base_snapshot: Optional[str] = None,
        timeout_ms: int = 10000,
        strategy: str = "FASTEST_PASSING",
        auto_hot_swap: bool = False,
    ) -> Dict[str, Any]:
        """Physical-State MCTS: evaluates candidate code patches across parallel sandboxes
        and CoW database branches; any timing is reported by the provider if measured."""
        normalized_candidates = []
        for i, c in enumerate(candidates):
            if isinstance(c, str):
                normalized_candidates.append({"id": f"patch_{i+1}", "patch": c, "strategy": "default"})
            elif isinstance(c, dict):
                cand_id = c.get("id", f"patch_{i+1}")
                patch = c.get("patch", c.get("code", ""))
                strat = c.get("strategy", "default")
                normalized_candidates.append({"id": str(cand_id), "patch": patch, "strategy": strat})

        payload = {
            "repo": repo or "workspace",
            "base_commit": base_commit or "HEAD",
            "base_snapshot": base_snapshot or "db_base",
            "candidates": normalized_candidates,
            "test_command": test_command,
            "timeout_ms": timeout_ms,
            "strategy": strategy,
            "auto_hot_swap": auto_hot_swap,
        }

        return self._request("POST", "/api/v1/speculate", body=payload)

    def ci_accelerate(
        self,
        changed_symbols: Optional[List[str]] = None,
        test_suite_size: int = 500,
        enable_quarantine: bool = True,
        vm_snapshot_key: Optional[str] = None
    ) -> Dict[str, Any]:
        """Avenue 1: CI/CD Integration Test Accelerator v2.0
        Computes AST syntax delta impact slicing, quarantines flaky races under Kronos clock dilation,
        and restores pre-warmed COW sandbox database testbeds."""
        payload = {
            "changed_symbols": changed_symbols or ["service.DBConnect"],
            "test_suite_size": test_suite_size,
            "enable_quarantine": enable_quarantine,
            "vm_snapshot_key": vm_snapshot_key or "snap-ci-default"
        }
        raise NotImplementedError("ci/accelerate endpoint is not implemented by the control plane")

    def db_branch(
        self,
        tenant_id: str = "tenant-enterprise-prod",
        target_lsn: str = "16/B374D848",
        mask_pii: bool = True,
        reap_ttl_hours: int = 2
    ) -> Dict[str, Any]:
        """Avenue 2: Self-Hosted On-Prem Database Branching v2.0
        Forks isolated copy-on-write database branches directly from any PostgreSQL Log Sequence Number (LSN),
        enforces in-kernel dynamic PII masking, and runs ephemeral branch auto-reaping."""
        payload = {
            "tenant_id": tenant_id,
            "target_lsn": target_lsn,
            "mask_pii": mask_pii,
            "reap_ttl_hours": reap_ttl_hours
        }
        raise NotImplementedError("db/branch endpoint is not implemented by the control plane")

    def socket_handover(
        self,
        canary_weight_pct: int = 15,
        in_flight_requests: int = 25,
        listen_sockets: int = 8
    ) -> Dict[str, Any]:
        """Avenue 3: Socket Handover & Hot-Reload Fabric v2.0
        Coordinates stateful WebSocket session re-hydration, SCM_RIGHTS file descriptor passing,
        and eBPF SO_REUSEPORT adaptive canary shifting with rollback."""
        payload = {
            "canary_weight_pct": canary_weight_pct,
            "in_flight_requests": in_flight_requests,
            "listen_sockets": listen_sockets
        }
        raise NotImplementedError("socket/handover endpoint is not implemented by the control plane")

    def finops_optimize(
        self,
        traffic_tb: float = 10.0,
        volumes_count: int = 2
    ) -> Dict[str, Any]:
        """Avenue 5: Cloud Platform FinOps & Wire Matrix v2.0
        Bypasses AWS NAT Gateway fees via AntiNAT in-kernel masquerading, keeps traffic intra-AZ
        via AZAffinity locality routing, and active-prunes EBS gp2 storage to gp3."""
        payload = {
            "traffic_tb": traffic_tb,
            "volumes_count": volumes_count
        }
        raise NotImplementedError("finops/optimize endpoint is not implemented by the control plane")

    def catalyzer_fork(self, template_id: str = "tpl-python-3.12", sandbox_count: int = 120) -> Dict[str, Any]:
        """P0 Thanaton: Catalyzer Physical Frame Sharing (SOSP '24).
        Deduplicates immutable physical memory pages across sandboxes (memory-sharing benefit: Not measured / not published)."""
        payload = {"template_id": template_id, "sandbox_count": sandbox_count}
        raise NotImplementedError("frontier/catalyzer/fork endpoint is not implemented by the control plane")

    def ktls_sockmap_handover(self, conn_id: str = "sockmap-live-tls-01", target_gen: str = "gen-v2") -> Dict[str, Any]:
        """P0 Acheron: In-Kernel kTLS + eBPF SockMap Splicing (NSDI '25 / USENIX ATC '25).
        Migrates active TLS 1.3 TCP streams inside kernel; dropped packets / TLS renegotiation: Not measured (no fixed figure published)."""
        payload = {"conn_id": conn_id, "target_gen": target_gen}
        raise NotImplementedError("frontier/ktls/handover endpoint is not implemented by the control plane")

    def deltabranch_fork(self, tenant_id: str = "tenant-core-prod", branch_count: int = 20, lsn: int = 5000) -> Dict[str, Any]:
        """P1 Mnemon-DB: B-Tree Delta Trails & Warm Buffer Pool Grafting (VLDB '25 / SIGMOD '24 Neon).
        Zero-copy database branches graft parent shared buffer pools for forks; disk I/O: Not measured (no fixed figure published)."""
        payload = {"tenant_id": tenant_id, "branch_count": branch_count, "lsn": lsn}
        raise NotImplementedError("frontier/deltabranch/fork endpoint is not implemented by the control plane")

    def rdt_partition_cache(self, sandbox_count: int = 120, arch: str = "auto") -> Dict[str, Any]:
        """P1 Hyperion: NUMA-Aware Intel RDT / ARM MPAM L3 Cache Partitioning (EuroSys '25 Cachier).
        Aims to limit stall latency by carving dedicated L3 cache ways and memory bandwidth; stall latency: Not measured (no fixed figure published)."""
        payload = {"sandbox_count": sandbox_count, "arch": arch}
        raise NotImplementedError("frontier/rdt/partition endpoint is not implemented by the control plane")

    def nvme_predicate_pushdown(self, tenant_id: str = "tenant-analytics", rows: int = 500000, value: int = 42) -> Dict[str, Any]:
        """P2 Lethe: In-Storage eBPF Predicate Pushdown via io_uring_cmd (SIGMOD '25 PushdownStorage).
        Direct columnar block filtering pushes SQL WHERE evaluation into NVMe controllers (> throughput)."""
        payload = {"tenant_id": tenant_id, "rows": rows, "value": value}
        raise NotImplementedError("frontier/nvme/pushdown endpoint is not implemented by the control plane")

    def specfuzz_synthesize(self, vector_count: int = 100000) -> Dict[str, Any]:
        """P2: Coverage-Guided Evolutionary Micro-Fuzzing with 64KB AFL Bitmap (OSDI '24 SpecFuzz).
        Synthesizes evolutionary test vectors in < ."""
        payload = {"vector_count": vector_count}
        raise NotImplementedError("frontier/specfuzz/synthesize endpoint is not implemented by the control plane")

    def vdso_deterministic_schedule(self, sandbox_id: str = "sbx-kronos-01", seed: int = 9876543210, thread_count: int = 8) -> Dict[str, Any]:
        """P3 Kronos: VDSO Unmapping & Concurrency Thread Permuter (OSDI '24 Hermit).
        Forces all time reads through hypervisor trap table and permutes mutex sequences for race reproduction."""
        payload = {"sandbox_id": sandbox_id, "seed": seed, "thread_count": thread_count}
        raise NotImplementedError("frontier/vdso/schedule endpoint is not implemented by the control plane")

    def rdma_cluster_commit(self, node_count: int = 100, tx_count: int = 10) -> Dict[str, Any]:
        """P3 atomic Coordinator: RDMA One-Sided Cluster Coordination (OSDI '24 FaRM v3 / FastCommit).
        Executes distributed two-phase commits across cloud nodes; timing is reported only if measured by the provider."""
        payload = {"node_count": node_count, "tx_count": tx_count}
        raise NotImplementedError("frontier/rdma/commit endpoint is not implemented by the control plane")

    def create_snapshot(self, project_id: str, name: Optional[str] = None) -> Dict[str, Any]:
        """Create a zero-copy NVMe volume snapshot of a sandbox project."""
        payload = {"name": name} if name else {}
        return self._request("POST", f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/snapshots", body=payload)

    def list_snapshots(self, project_id: str) -> List[Dict[str, Any]]:
        """List all volume snapshots for a sandbox project."""
        resp = self._request("GET", f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/snapshots")
        return resp.get("snapshots", [])

    def restore_snapshot(self, project_id: str, snapshot_id: str) -> Dict[str, Any]:
        """Restore a sandbox project to a historical volume snapshot."""
        return self._request("POST", f"/api/v1/projects/{urllib.parse.quote(project_id, safe='')}/snapshots/{urllib.parse.quote(snapshot_id, safe='')}/restore")

    def execute_suite(self,
        source_code: str,
        language_id: int = 202,
        test_cases: Optional[List[Dict[str, Any]]] = None,
        database: Optional[str] = None,
        checker_code: Optional[str] = None,
        checker_language_id: Optional[int] = None,
        verbose: Optional[int] = None,
        suite: str = "Apex",
    ) -> Dict[str, Any]:
        """Execute code across an Eschaton evaluation suite, chosen by the caller.
        """
        payload: Dict[str, Any] = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": suite,
            "test_cases": test_cases or [{"id": 1, "stdin": "", "expected_output": ""}],
        }
        if database:
            payload["database"] = database
        if checker_code:
            payload["checker_code"] = checker_code
            payload["checker_language_id"] = checker_language_id or language_id
        if verbose is not None:
            payload["verbose"] = verbose
        return self._request("POST", "/v1/execute", body=payload)

    def complexity_profile(self,
        source_code: str,
        language_id: int = 202,
        stdin: str = "100",
    ) -> Dict[str, Any]:
        """Deterministic instruction counting & algorithmic complexity via Valgrind Lackey."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "Complexity",
            "test_cases": [{"id": 1, "stdin": stdin}],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def sanitize_check(self,
        source_code: str,
        language_id: int = 202,
        stdin: str = "",
    ) -> Dict[str, Any]:
        """ AddressSanitizer (ASan) + UBSan memory safety & leak profiling."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "Sanitizer",
            "test_cases": [{"id": 1, "stdin": stdin}],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def dbms_eval(self,
        source_code: str,
        schema_sql: str,
        database: str = "sqlite",
        expected_output: Optional[str] = None,
        stdin: str = "",
    ) -> Dict[str, Any]:
        """Automated SQL database grading with ephemeral schema injection across SQLite, Postgres, MySQL, Oracle."""
        actual_source = source_code
        if database == "sqlite" and not ("import sqlite3" in source_code or "def " in source_code):
            actual_source = (
                "import sqlite3\n"
                "conn = sqlite3.connect('app.db')\n"
                f"query = {source_code!r}\n"
                "for row in conn.execute(query):\n"
                "    print('|'.join(str(c) for c in row))\n"
            )
        tc: Dict[str, Any] = {"id": 1, "schema_sql": schema_sql, "stdin": stdin}
        if expected_output:
            tc["expected_output"] = expected_output
        payload = {
            "language_id": 204,
            "source_code": actual_source,
            "suite": "DBMS",
            "database": database,
            "test_cases": [tc],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def fileio_eval(self,
        source_code: str,
        input_filename: str = "input.txt",
        input_content: str = "DATA",
        output_filename: str = "output.txt",
        expected_output: Optional[str] = None,
        language_id: int = 204,
    ) -> Dict[str, Any]:
        """Isolated filesystem sandbox grading with custom input and output files."""
        tc: Dict[str, Any] = {
            "id": 1,
            "files": {input_filename: input_content},
            "output_file": output_filename,
        }
        if expected_output:
            tc["expected_output"] = expected_output
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "FileIO",
            "test_cases": [tc],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def special_judge(self,
        source_code: str,
        checker_code: str,
        language_id: int = 202,
        checker_language_id: int = 202,
        stdin: str = "5.0",
        expected_output: str = "2.5",
    ) -> Dict[str, Any]:
        """Custom competitive programming checker binary validator for floating point tolerances & permutations."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": "SpecialJudge",
            "checker_code": checker_code,
            "checker_language_id": checker_language_id,
            "test_cases": [{"id": 1, "stdin": stdin, "expected_output": expected_output}],
        }
        return self._request("POST", "/v1/execute", body=payload)

    def batch_execute(self,
        source_code: str,
        tests: List[Dict[str, Any]],
        language_id: int = 54,
        suite: str = "Apex",
    ) -> Dict[str, Any]:
        """Run a batch of test cases through a caller-selected evaluation suite."""
        payload = {
            "language_id": language_id,
            "source_code": source_code,
            "suite": suite,
            "test_cases": tests,
        }
        return self._request("POST", "/v1/execute", body=payload)

    def preflight_check(self, source_code: str, language_id: Any = 204, suite: str = "Apex") -> Dict[str, Any]:
        """Run AST preflight check via Eschaton."""
        if self.eschaton is None:
            raise RuntimeError("EschatonClient is unavailable")
        return self.eschaton.preflight_check(source_code=source_code, language_id=language_id, suite=suite)

    def execute_routed(
        self,
        source_code: str,
        language_id: Any = 204,
        suite: str = "Apex",
        test_cases: Optional[List[Dict[str, Any]]] = None,
        db_backend: Optional[str] = None,
        tenant_id: Optional[str] = None,
        sql: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Route execution across Eschaton, Thanaton sandbox, or Mnemon based on preflight verdict."""
        if self.eschaton is None:
            raise RuntimeError("EschatonClient is unavailable")
        return self.eschaton.execute_routed(
            source_code=source_code,
            language_id=language_id,
            suite=suite,
            test_cases=test_cases,
            db_backend=db_backend,
            tenant_id=tenant_id,
            sql=sql,
            thanaton_client=self,
            mnemon_client=self.mnemon,
        )

