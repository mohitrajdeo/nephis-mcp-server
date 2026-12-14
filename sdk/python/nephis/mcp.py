#!/usr/bin/env python3
"""
NEPHIS MODEL CONTEXT PROTOCOL (MCP) SERVER
Standard JSON-RPC 2.0 stdio MCP Server for AI Coding Agents.
Provides isolated sandboxing, execution, and deterministic infrastructure tools.
"""

import sys
import os
import json
import shlex
import time
import urllib.parse
import urllib.request
import urllib.error
import ssl
import uuid
from pathlib import Path


def _build_ssl_context() -> ssl.SSLContext:
    """Verified TLS by default. Private-CA nodes are trusted via NEPHIS_CA_BUNDLE."""
    ca_bundle = os.environ.get("NEPHIS_CA_BUNDLE")
    if ca_bundle:
        return ssl.create_default_context(cafile=ca_bundle)
    if os.environ.get("NEPHIS_TLS_INSECURE", "").lower() in ("1", "true", "yes"):
        return ssl._create_unverified_context()
    return ssl.create_default_context()


_DEFAULT_SSL_CTX = _build_ssl_context()


def _not_implemented(req_id, tool_name):
    """Honest MCP error: no call was made, so no result can be reported."""
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "result": {
            "content": [{
                "type": "text",
                "text": f"{tool_name} is not implemented; no operation was performed and no result was measured.",
            }],
            "isError": True,
        },
    }


def _api_error(req_id, tool_name, exc):
    """Honest MCP error for a failed provider call - never a fake success."""
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "result": {
            "content": [{
                "type": "text",
                "text": f"{tool_name} failed: {exc}. No operation is confirmed and no result was measured.",
            }],
            "isError": True,
        },
    }


# Ensure UTF-8 stdout/stdin
if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stdin.reconfigure(encoding='utf-8')
    except Exception:
        pass

# Ensure local ananke package can be imported directly
current_dir = Path(__file__).resolve().parent
sdk_python_dir = current_dir.parent
if str(sdk_python_dir) not in sys.path:
    sys.path.insert(0, str(sdk_python_dir))

try:
    from nephis.client import Client as NephisCoreClient
    from nephis.license import LicenseAuthority, LicenseToken
except ImportError:
    NephisCoreClient = None

from nephis.auth import resolve_base_url, resolve_api_key

NEPHIS_URL = resolve_base_url()
CIEL_URL = NEPHIS_URL
ANANKE_URL = NEPHIS_URL


def get_current_api_key():
    return resolve_api_key(base_url=NEPHIS_URL)


API_KEY = get_current_api_key()


def get_client():
    lic = os.environ.get("NEPHIS_LICENSE_KEY", os.environ.get("CIEL_LICENSE_KEY", os.environ.get("ANANKE_LICENSE_KEY")))
    return NephisCoreClient(base_url=NEPHIS_URL, api_key=get_current_api_key(), license_key=lic)


def api_call(method, path, body=None, timeout=120, extra_headers=None):
    global API_KEY
    if not API_KEY:
        API_KEY = get_current_api_key()
    url = f"{NEPHIS_URL}{path}"
    headers = {
        "User-Agent": "nephis-sdk/1.0.0",
        "Accept": "application/json",
    }
    if API_KEY:
        headers["Authorization"] = f"Bearer {API_KEY}"
        headers["X-API-Key"] = API_KEY
    if extra_headers:
        headers.update(extra_headers)
    if method.upper() == "POST":
        headers["Idempotency-Key"] = str(uuid.uuid4())
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
        
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_DEFAULT_SSL_CTX) as resp:
            resp_bytes = resp.read()
            if not resp_bytes:
                return {}
            return json.loads(resp_bytes.decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        err_msg = err_body
        try:
            parsed = json.loads(err_body)
            if isinstance(parsed, dict):
                if isinstance(parsed.get("message"), str) and parsed["message"]:
                    err_msg = parsed["message"]
                elif isinstance(parsed.get("error"), str) and parsed["error"]:
                    err_msg = parsed["error"]
        except Exception:
            pass
        req_id = e.headers.get("X-Request-ID") if e.headers else None
        suffix = f" [request_id={req_id}]" if req_id else ""
        raise RuntimeError(f"HTTP {e.code} {method} {path}: {err_msg}{suffix}")


# Ported launch allowlist for this legacy server. The TypeScript MCP gates
# 53 of 136 tools; this server's 49 ananke_* tools share no names with that
# set, so equivalence is by handler endpoint, not by name. Only tools whose
# handlers call routes enabled on the TS launch surface are advertised and
# dispatchable; everything else (frontier/avenue fiction, license, webhooks,
# race/speculate, admin killswitch, preview/ephemeral flows) fails closed
# with the honest not-enabled error and makes no call. The five
# always-not-implemented research tools are a subset of this gate.
_PY_MCP_ENABLED_TOOL_NAMES = {
    "ananke_create_sandbox",    # POST /v1/sandboxes (thanaton_spawn_sandbox)
    "ananke_create_lab_branch", # POST /api/v1/labs/{id}/branches
    "ananke_grade_lab_branch",  # POST /api/v1/labs/{id}/branches/{branch}/grade
    "ananke_destroy_sandbox",   # DELETE /v1/sandboxes/{id} (thanaton_destroy_sandbox)
    "ananke_exec_command",      # POST /v1/sandboxes/{id}/exec (thanaton_exec_command)
    "ananke_run_code",          # /v1/execute + /v1/sandboxes/run (eschaton_execute_suite)
    "ananke_read_file",         # exec-based read (thanaton_exec_command route)
    "ananke_submit_judge0",     # POST /submissions?wait=true (eschaton execute)
    "ananke_analyze_migration", # /v1/tenants/branch/analyze-migration (mnemon_reconcile_schema)
    "ananke_health",            # GET /healthz
    "ananke_readyz",            # GET /readyz
    "ananke_reliability",       # GET /v1/user/reliability
    "ananke_account",           # GET /v1/account
    "ananke_account_usage",     # GET /v1/account/usage
    "ananke_user_metrics",      # GET /v1/user/metrics
    "ananke_command_events",    # GET /v1/events
    "ananke_eschaton_preflight_check", # POST /v1/execute/preflight
    "ananke_doctor",            # 7-step non-admin diagnostics
}


def _py_mcp_tool_enabled(listed_name):
    normalized = listed_name
    for prefix in ("nephis_", "ciel_", "ananke_"):
        if normalized.startswith(prefix):
            normalized = "ananke_" + normalized[len(prefix):]
            break
    else:
        normalized = "ananke_" + normalized
    return normalized in _PY_MCP_ENABLED_TOOL_NAMES

TOOLS = [
    # Observability & Diagnostics
    {
        "name": "nephis_health",
        "description": "Probe public Nephis gateway health (/healthz) and optionally readiness (/readyz).",
        "inputSchema": {"type": "object", "properties": {"include_readyz": {"type": "boolean", "default": True}}},
    },
    {
        "name": "nephis_readyz",
        "description": "Probe Nephis gateway readiness (/readyz), preserving 503 JSON payloads.",
        "inputSchema": {"type": "object", "properties": {"refresh": {"type": "boolean", "default": False}}},
    },
    {
        "name": "nephis_reliability",
        "description": "Inspect real-time tenant reliability and upstream Tier 1/2 readiness (/v1/user/reliability).",
        "inputSchema": {"type": "object", "properties": {"limit": {"type": "integer", "default": 25}}},
    },
    {
        "name": "nephis_account",
        "description": "Fetch authenticated tenant account status (/v1/account).",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "nephis_account_usage",
        "description": "Fetch authenticated tenant credit balance and daily quota usage (/v1/account/usage).",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "nephis_user_metrics",
        "description": "Fetch tenant-scoped usage metrics (/v1/user/metrics).",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "command_events",
        "description": "Read server-measured command provenance (/v1/events).",
        "inputSchema": {"type": "object", "properties": {"target": {"type": "string"}, "limit": {"type": "integer", "default": 50}}},
    },
    {
        "name": "eschaton_preflight_check",
        "description": "Run AST safety preflight check (/v1/execute/preflight).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "source_code": {"type": "string"},
                "language_id": {"type": "integer", "default": 204},
                "suite": {"type": "string"},
            },
            "required": ["source_code"],
        },
    },
    {
        "name": "nephis_doctor",
        "description": "Run the 7-step non-admin, zero-credit diagnostic matrix.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "refresh": {"type": "boolean", "default": False},
                "include_endpoints": {"type": "boolean", "default": False},
            },
        },
    },
    # Core Sandboxes & Universal Compute Dock
    {
        "name": "nephis_create_sandbox",
        "description": "Create an isolated execution sandbox (execution_mode='sandbox' only; legacy MicroVM dropped). Optional isolation_mode ('logical' all tiers, 'process' paid tiers only — free tier returns 402/403).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "runtime": {"type": "string", "enum": ["silicon", "python", "node"], "default": "silicon"},
                "execution_mode": {"type": "string", "enum": ["sandbox"], "default": "sandbox", "description": "Execution mode (must be 'sandbox')"},
                "isolation_mode": {"type": "string", "enum": ["logical", "process"], "description": "Optional DB isolation mode ('logical' for all tiers; 'process' for paid tiers only)"},
                "databases": {"type": "array", "items": {"type": "string", "enum": ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]}, "description": "Selective database engines to bind"},
                "memory_mb": {"type": "integer", "default": 256},
                "vcpus": {"type": "integer", "default": 1}
            }
        }
    },
    {
        "name": "nephis_create_lab_branch",
        "description": "Create an isolated lab branch via POST /api/v1/labs/{lab_id}/branches with execution_mode='sandbox', isolation_mode ('logical' or 'process'; free tier restricted to 'logical', 402/403 on 'process'), selective databases, and lab grants ('fork_read' or 'fork_grade').",
        "inputSchema": {
            "type": "object",
            "properties": {
                "lab_id": {"type": "string", "description": "Target lab ID"},
                "name": {"type": "string", "description": "New branch name"},
                "parent_branch": {"type": "string", "default": "main", "description": "Parent branch name"},
                "isolation_mode": {"type": "string", "enum": ["logical", "process"], "default": "logical", "description": "Branch DB isolation mode ('logical' on all tiers; 'process' on paid tiers only)"},
                "execution_mode": {"type": "string", "enum": ["sandbox"], "default": "sandbox", "description": "Execution mode (must be 'sandbox')"},
                "grants": {"type": "array", "items": {"type": "string", "enum": ["fork_read", "fork_grade"]}, "description": "Lab grant scopes ('fork_read' allows clone/run; 'fork_grade' also allows grading)"},
                "databases": {"type": "array", "items": {"type": "string", "enum": ["postgres", "mysql", "mongodb", "redis", "sqlite", "qdrant"]}, "description": "Selective database engines to branch"}
            },
            "required": ["lab_id", "name"]
        }
    },
    {
        "name": "nephis_grade_lab_branch",
        "description": "Grade a lab branch via POST /api/v1/labs/{lab_id}/branches/{branch}/grade. Requires 'fork_grade' grant ('fork_read' returns 403 Forbidden).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "lab_id": {"type": "string", "description": "Target lab ID"},
                "branch": {"type": "string", "description": "Branch name to grade (non-owners cannot grade 'main')"},
                "command": {"type": "string", "description": "Sandboxed test runner command (e.g. 'pytest -q')"},
                "http_path": {"type": "string", "description": "Optional HTTP path check against the running branch"},
                "http_assertions": {"type": "array", "items": {"type": "object"}, "description": "HTTP assertion specs"},
                "sql_assertions": {"type": "array", "items": {"type": "object"}, "description": "Mnemon SQL assertion specs"}
            },
            "required": ["lab_id", "branch"]
        }
    },
    {
        "name": "nephis_run_code",
        "description": "Directly run a standalone code snippet in an ephemeral isolated sandbox or language runtime.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "code": {"type": "string", "description": "The complete source code snippet to compile and execute"},
                "language": {"type": "string", "enum": ["python", "javascript", "typescript", "go", "rust", "c", "cpp", "bash"], "default": "python"},
                "stdin": {"type": "string", "description": "Standard input to deliver to the program", "default": ""},
                "timeout_ms": {"type": "integer", "description": "Timeout in milliseconds", "default": 10000}
            },
            "required": ["code", "language"]
        }
    },
    {
        "name": "nephis_fast_batch",
        "description": "50-Testcase Parallel Fast-Batch: Dispatches up to 50 testcases in a single HTTP request to evaluate concurrently in parallel memory.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "language_id": {"type": "integer", "description": "Language ID (e.g. 54 for Python, 63 for JavaScript, 71 for Python 3)", "default": 54},
                "source_code": {"type": "string", "description": "Source code to execute against all test cases"},
                "tests": {
                    "type": "array",
                    "description": "Array of test cases with stdin and expected_output (up to 50)",
                    "items": {
                        "type": "object",
                        "properties": {
                            "stdin": {"type": "string"},
                            "expected_output": {"type": "string"}
                        },
                        "required": ["stdin"]
                    }
                },
                "submissions": {
                    "type": "array",
                    "description": "Alternative batch submissions format for backward compatibility",
                    "items": {
                        "type": "object",
                        "properties": {
                            "source_code": {"type": "string"},
                            "language_id": {"type": "integer"},
                            "stdin": {"type": "string"},
                            "expected_output": {"type": "string"}
                        }
                    }
                }
            },
            "required": ["source_code"]
        }
    },
    {
        "name": "nephis_submit_judge0",
        "description": "Drop-in Judge0 compatibility execution endpoint for automated grading, competitive programming, and test evaluation.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "source_code": {"type": "string", "description": "Source code to execute"},
                "language_id": {"type": "integer", "description": "Judge0 standard language ID (e.g. 71=Python 3, 54=C++, 60=Go, 73=Rust, 63=Node.js)"},
                "stdin": {"type": "string", "description": "Standard input", "default": ""},
                "expected_output": {"type": "string", "description": "Expected output for test assertion"},
                "cpu_time_limit": {"type": "number", "description": "CPU time limit in seconds", "default": 2.0}
            },
            "required": ["source_code", "language_id"]
        }
    },
    {
        "name": "nephis_exec_command",
        "description": "Execute a shell command inside an isolated sandbox.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "description": "Sandbox identifier"},
                "command": {"type": "string", "description": "Shell command to run"},
                "timeout_ms": {"type": "integer", "default": 5000}
            },
            "required": ["sandbox_id", "command"]
        }
    },
    {
        "name": "nephis_speculate",
        "description": "Physical-State MCTS: Evaluates candidate code patches in parallel across sandboxes and copy-on-branch databases. Timing is reported per run; no fixed latency is published. Returns winning candidate, test duration, and pruned branches.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "candidates": {
                    "type": "array",
                    "description": "List of candidate code patches or objects with {id, patch, strategy}",
                    "items": {"type": "object"}
                },
                "test_command": {
                    "type": "string",
                    "description": "Test command to execute inside each sandbox (e.g. pytest tests/test_async.py)",
                    "default": "pytest"
                },
                "repo": {"type": "string", "description": "Target repository identifier"},
                "base_commit": {"type": "string", "description": "Base Git commit"},
                "timeout_ms": {"type": "integer", "default": 10000},
                "strategy": {"type": "string", "enum": ["FASTEST_PASSING", "ALL_PASSING", "MIN_FUEL"], "default": "FASTEST_PASSING"},
                "auto_hot_swap": {"type": "boolean", "default": False}
            },
            "required": ["candidates"]
        }
    },
    {
        "name": "nephis_read_file",
        "description": "Read file contents from inside a sandbox.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "description": "Sandbox identifier"},
                "path": {"type": "string", "description": "File path inside sandbox"}
            },
            "required": ["sandbox_id", "path"]
        }
    },
    {
        "name": "nephis_write_file",
        "description": "Write file contents inside a sandbox.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "description": "Sandbox identifier"},
                "path": {"type": "string", "description": "File path inside sandbox"},
                "content": {"type": "string", "description": "Content to write"}
            },
            "required": ["sandbox_id", "path", "content"]
        }
    },
    {
        "name": "nephis_destroy_sandbox",
        "description": "Destroy an isolated sandbox and reclaim resources.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "description": "Sandbox identifier"}
            },
            "required": ["sandbox_id"]
        }
    },

    # Ananke License Authority & Monetization
    {
        "name": "nephis_license_check",
        "description": "Check active tenant license tier, entitlements, and quota limits.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "token": {"type": "string", "description": "Optional license token to inspect"}
            }
        }
    },
    {
        "name": "nephis_license_generate",
        "description": "Generate a cryptographically signed Ananke commercial license token.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Target tenant identifier"},
                "tier": {"type": "string", "enum": ["community", "pro", "enterprise"], "default": "pro"},
                "days": {"type": "integer", "default": 365}
            },
            "required": ["tenant_id"]
        }
    },

    # Ananke Series Deterministic Infrastructure Tools
    {
        "name": "nephis_webhook_dispatch",
        "description": "Dispatch an outbound webhook with anti-SSRF firewall validation and HMAC-SHA256 signature.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "url": {"type": "string", "description": "Destination webhook URL"},
                "payload": {"type": "string", "description": "JSON payload string"},
                "secret": {"type": "string", "default": "webhook_secret"}
            },
            "required": ["url", "payload"]
        }
    },
    {
        "name": "nephis_finops_scan",
        "description": "Scan AWS cloud infrastructure for orphaned EBS volumes, idle NATs, and unattached EIPs.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "regions": {"type": "string", "default": "us-east-1"}
            }
        }
    },
    {
        "name": "nephis_flight_record_inspect",
        "description": "Inspect a Tombstone pre-OOM crash autopsy file.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {"type": "string", "description": "Path to tombstone autopsy JSON"}
            },
            "required": ["file_path"]
        }
    },
    {
        "name": "nephis_socket_migrate_demo",
        "description": "Execute active live TCP socket migration demonstration preserving sequence state.",
        "inputSchema": {
            "type": "object",
            "properties": {}
        }
    },

    # -------------------------------------------------------------
    # 5 Commercial Production Avenues (v2.0 Full Suite)
    # -------------------------------------------------------------
    {
        "name": "nephis_ci_accelerator",
        "description": "Avenue 1 (v2.0): AST delta test slicing, Kronos flaky race quarantine, and copy-on-branch testbed restore.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "changed_symbols": {"type": "array", "items": {"type": "string"}, "default": ["service.DBConnect"]},
                "test_suite_size": {"type": "integer", "default": 500},
                "vm_snapshot_key": {"type": "string", "default": "snap-ci-default"}
            }
        }
    },
    {
        "name": "nephis_db_branch_wal",
        "description": "Avenue 2 (v2.0): Zero-copy database branching from PostgreSQL WAL LSN in with in-kernel dynamic PII masking and auto-reap.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "default": "tenant-enterprise-prod"},
                "target_lsn": {"type": "string", "default": "16/B374D848"},
                "mask_pii": {"type": "boolean", "default": True}
            }
        }
    },
    {
        "name": "nephis_socket_handover",
        "description": "Avenue 3 (v2.0): WebSocket session rehydration, dual-generation listener handover via SCM_RIGHTS, and eBPF canary shifter with rollback. Timing reported per run; no fixed latency published.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "canary_weight_pct": {"type": "integer", "default": 15},
                "in_flight_requests": {"type": "integer", "default": 25}
            }
        }
    },
    {
        "name": "nephis_microvm_runner",
        "description": "Avenue 4 (v2.0): Serverless sandbox runner with warm-pool restore and NVMe direct-I/O. Timing is reported per run; no fixed latency is published.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "guest_ram_mb": {"type": "integer", "default": 64},
                "sandboxes_count": {"type": "integer", "default": 120}
            }
        }
    },
    {
        "name": "nephis_finops_audit",
        "description": "Avenue 5 (v2.0): Cloud Platform FinOps with AntiNAT in-kernel routing, AZAffinity locality mesh, and EBS gp2->gp3 active volume optimization. Savings are measured per workload; no fixed saving is published.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "traffic_tb": {"type": "number", "default": 10.0},
                "volumes_count": {"type": "integer", "default": 2}
            }
        }
    },
    {
        "name": "nephis_frontier_catalyzer_fork",
        "description": "Frontier P0 (SOSP '24): Thanaton Catalyzer Physical Frame Sharing across sandboxes. Memory benefit: Not measured.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "template_id": {"type": "string", "default": "tpl-python-3.12"},
                "sandbox_count": {"type": "integer", "default": 120}
            }
        }
    },
    {
        "name": "nephis_frontier_ktls_sockmap",
        "description": "Frontier P0 (NSDI '25): Acheron In-Kernel kTLS + eBPF SockMap Splicing. Live TLS connection handover; timing and dropped packets are reported by the provider if measured; no fixed figure is published.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "conn_id": {"type": "string", "default": "sockmap-live-tls-01"},
                "target_gen": {"type": "string", "default": "gen-v2"}
            }
        }
    },
    {
        "name": "nephis_frontier_deltabranch_fork",
        "description": "Frontier P1 (VLDB '25 / SIGMOD '24 Neon): Mnemon-DB B-Tree Delta Trails & Warm Buffer Pool Grafting for zero-disk-read forks.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "default": "tenant-core-prod"},
                "branch_count": {"type": "integer", "default": 20},
                "lsn": {"type": "integer", "default": 5000}
            }
        }
    },
    {
        "name": "nephis_frontier_rdt_cache",
        "description": "Frontier P1 (EuroSys '25 Cachier): Hyperion NUMA-Aware Intel RDT / ARM MPAM L3 Cache Way Partitioning ( max stall).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_count": {"type": "integer", "default": 120},
                "arch": {"type": "string", "default": "auto"}
            }
        }
    },
    {
        "name": "nephis_frontier_nvme_pushdown",
        "description": "Frontier P2 (SIGMOD '25 PushdownStorage): Lethe In-Storage eBPF Predicate Pushdown via io_uring_cmd (> throughput).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "default": "tenant-analytics"},
                "rows": {"type": "integer", "default": 500000},
                "value": {"type": "integer", "default": 42}
            }
        }
    },
    {
        "name": "nephis_frontier_specfuzz_synthesize",
        "description": "Frontier P2 (OSDI '24 SpecFuzz): Evolutionary Micro-Fuzzer with 64KB AFL Bitmap ( in ).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "vector_count": {"type": "integer", "default": 100000}
            }
        }
    },
    {
        "name": "nephis_frontier_vdso_schedule",
        "description": "Frontier P3 (OSDI '24 Hermit): Kronos VDSO Unmapping & Concurrency Thread Permuter ( race reproduction).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "default": "sbx-kronos-01"},
                "seed": {"type": "integer", "default": 9876543210},
                "thread_count": {"type": "integer", "default": 8}
            }
        }
    },
    {
        "name": "nephis_frontier_rdma_commit",
        "description": "Frontier P3 (OSDI '24 FaRM v3 / FastCommit): atomic RDMA One-Sided Cluster Coordination ( commit across 100 nodes).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "node_count": {"type": "integer", "default": 100},
                "tx_count": {"type": "integer", "default": 10}
            }
        }
    },
    {
        "name": "nephis_specbox_warm",
        "description": "Green Paper 10 (ATC '25 SpecBox): Token-Stream Interception Sandbox Pre-warming ( perceived handover, zero-cost CoW abort).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "language": {"type": "string", "default": "python"},
                "memory_mb": {"type": "integer", "default": 128},
                "tenant_id": {"type": "string", "default": "tenant-default"}
            }
        }
    },
    {
        "name": "nephis_ozz_concurrency_fuzz",
        "description": "Green Paper 11 (SOSP '24 OZZ Best Paper): In-Vivo PMU Permutation Fuzzing for thread data races (overhead measured per run; no fixed figure published).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target_command": {"type": "string", "default": "go test -race ./..."},
                "iterations": {"type": "integer", "default": 50},
                "thread_count": {"type": "integer", "default": 4}
            }
        }
    },
    {
        "name": "nephis_lazylog_append",
        "description": "Green Paper 12 (SOSP '24 LazyLog Best Paper): Decoupled WAL Ingest Ring with background lazy sequencing (mean append; throughput reported per run if measured).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "default": "tenant-default"},
                "record_type": {"type": "string", "default": "WAL_RECORD_TX_COMMIT"},
                "payload": {"type": "string", "default": "LSN=16/B374D848;STATUS=COMMITTED"}
            }
        }
    },
    {
        "name": "nephis_anvil_verify_liveness",
        "description": "Green Paper 13 (OSDI '24 Anvil Best Paper): Formally Bounded Ranked Controller Liveness Verification (Strict rank decay R(S)->0, zero hangs).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "controller_name": {"type": "string", "default": "ciel-sandbox-reconciler"},
                "initial_rank": {"type": "integer", "default": 8}
            }
        }
    },
    {
        "name": "nephis_admin_quarantine_tenant",
        "description": "Emergency Security Killswitch: Immediately revoke all API keys and freeze all active sandboxes for a compromised tenant.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Tenant to quarantine"},
                "reason": {"type": "string", "default": "Emergency security quarantine triggered"},
                "freeze_sandboxes": {"type": "boolean", "default": True}
            },
            "required": ["tenant_id"]
        }
    },
    {
        "name": "nephis_admin_unquarantine_tenant",
        "description": "Emergency Security Killswitch: Lift quarantine from a tenant and restore platform access.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Tenant to unquarantine"}
            },
            "required": ["tenant_id"]
        }
    },
    {
        "name": "nephis_admin_list_quarantined",
        "description": "List all tenants currently under emergency security quarantine.",
        "inputSchema": {
            "type": "object",
            "properties": {}
        }
    },
    {
        "name": "nephis_verify_research_papers",
        "description": "Execute physical verification across all 13 Green breakthrough systems research papers on commodity hardware.",
        "inputSchema": {
            "type": "object",
            "properties": {}
        }
    },
    # 2026 Sovereign & Kronos Multiverse Fabric
    {
        "name": "nephis_multiverse_fork",
        "description": "Kronos Titan 7: Spawns parallel multiverse timelines under deterministic PRNG seeds and graynet network fault perturbations (asymmetric drop, ack stall, half-duplex, sliding latency). Evaluates consensus split-brain risks.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "timeline_count": {"type": "integer", "default": 50, "description": "Number of parallel timelines to explore"},
                "packet_count": {"type": "integer", "default": 300, "description": "Virtual packet sequence length per timeline"},
                "seed": {"type": "integer", "default": 1337, "description": "Master PRNG integer seed for bit-exact replay"}
            }
        }
    },
    {
        "name": "nephis_clock_virtualize",
        "description": "Hermit ASPLOS '23 Clock Virtualization: Traps RDTSC/clock_gettime and advances virtual pseudo-time monotonically by discrete ticks (guarantees across runs).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "ticks": {"type": "integer", "default": 1000, "description": "Discrete virtual ticks to step"},
                "action": {"type": "string", "enum": ["step", "status", "reset"], "default": "step"}
            }
        }
    },
    {
        "name": "nephis_ldfi_solve",
        "description": "Lineage-Driven Fault Injection (SIGMOD '15): Translates execution provenance DAG into Boolean CNF and queries SAT solver for minimal fault cuts.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "fault_budget": {"type": "integer", "default": 2, "description": "Maximum number of simultaneous faults to allow"}
            }
        }
    },
    {
        "name": "nephis_speculative_race",
        "description": "Multi-Candidate Speculative Branch Racing: Races multiple code patches in parallel ephemeral sandbox branches; commits fastest passing candidate.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "candidates": {
                    "type": "array",
                    "description": "List of candidate objects with {id, command, code, language}",
                    "items": {"type": "object"}
                },
                "problem_id": {"type": "string", "default": "race_task_01"},
                "timeout_ms": {"type": "integer", "default": 30000}
            },
            "required": ["candidates"]
        }
    },
    {
        "name": "nephis_db_pitr_rewind",
        "description": "Point-in-Time Recovery & WAL Rewind: Forks an isolated CoW PostgreSQL 16 database branch from an arbitrary historical timestamp or LSN.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "description": "Target sandbox id"},
                "project_id": {"type": "string", "description": "Target project id"},
                "target_time": {"type": "string", "description": "Target ISO 8601 timestamp for rewind"},
                "target_lsn": {"type": "string", "description": "Target PostgreSQL Log Sequence Number (LSN)"}
            }
        }
    },
    {
        "name": "nephis_db_reflink_snapshot",
        "description": "Mnemon FAST '24 Reflink Snapshot: block-level copy-on-write database branch via XFS ioctl(FICLONE).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string", "default": "default"},
                "branch_name": {"type": "string", "default": "branch-preview-01"},
                "isolation_mode": {"type": "string", "enum": ["logical", "process"], "description": "Branch isolation mode (free tier restricted to logical)"}
            }
        }
    },
    {
        "name": "nephis_pty_connect",
        "description": "Interactive PTY Session: Allocates a pseudo-terminal WebSocket connection inside a running sandbox for interactive debugging.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "description": "Target sandbox id"},
                "cols": {"type": "integer", "default": 80},
                "rows": {"type": "integer", "default": 24}
            },
            "required": ["sandbox_id"]
        }
    },
    {
        "name": "nephis_port_forward",
        "description": "Layer 4 TCP Port Forwarding: Dynamically routes host traffic into a sandbox guest port (e.g. exposing web server on port 3000 or 8080).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "description": "Target sandbox id"},
                "container_port": {"type": "integer", "description": "Guest port to expose"},
                "host_port": {"type": "integer", "description": "Host port (0 for ephemeral)"},
                "action": {"type": "string", "enum": ["expose", "list", "close"], "default": "expose"}
            },
            "required": ["sandbox_id"]
        }
    },
    {
        "name": "nephis_2pc_promote",
        "description": "Atomic Two-Phase Physical Commit (2PC): Atomically promotes the winning speculative branch's memory overlay and storage ref-links to production.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "branch_id": {"type": "string", "description": "Winning branch ID to promote"},
                "project_id": {"type": "string", "default": "default"}
            },
            "required": ["branch_id"]
        }
    },
    {
        "name": "nephis_reap_prefetch",
        "description": "ASPLOS '21 REAP Prefetch: Proactively pre-populates hot working-set memory pages into sandbox page tables via io_uring, suppressing page fault storms.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sandbox_id": {"type": "string", "default": "sbx-reap-01"},
                "batch_size": {"type": "integer", "default": 64}
            }
        }
    }
]


TOOLS.extend([
    {
        "name": "nephis_ephemeral_branch",
        "description": "Provision an isolated zero-copy PostgreSQL 16 database branch for CI/CD, testing, or PR preview with automated PII masking and auto-reap TTL in .",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": { "type": "string", "description": "Database project or tenant identifier" },
                "branch_id": { "type": "string", "description": "Unique ephemeral branch identifier (e.g. pr-42)" },
                "parent_branch": { "type": "string", "default": "main", "description": "Parent branch to clone from" },
                "ttl_minutes": { "type": "integer", "default": 15, "description": "Minutes before automated zero-cost reap" },
                "mask_pii": { "type": "boolean", "default": True, "description": "Sanitize customer emails, phone numbers, and credentials" }
            },
            "required": ["tenant_id", "branch_id"]
        }
    },
    {
        "name": "nephis_analyze_migration",
        "description": "Perform static AST lock safety analysis on SQL migrations before merging into production, detecting AccessExclusiveLock and unindexed CREATE INDEX operations.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": { "type": "string", "description": "Target project or tenant identifier" },
                "migration_sql": { "type": "string", "description": "Raw DDL / SQL migration script to analyze" }
            },
            "required": ["tenant_id", "migration_sql"]
        }
    },
    {
        "name": "nephis_fullstack_preview",
        "description": "Spin up a synchronized full-stack PR preview environment: provisions an isolated Mnemon DB branch and a dedicated Thanaton staging slot in parallel.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": { "type": "string", "description": "Target Thanaton project ID" },
                "branch_id": { "type": "string", "description": "Preview branch identifier" },
                "ttl_minutes": { "type": "integer", "default": 30, "description": "Lifetime in minutes before auto-teardown" }
            },
            "required": ["project_id"]
        }
    }
])

ALL_TOOLS = []
_seen_names = set()
for _tool in TOOLS:
    _name = _tool["name"]
    if _name not in _seen_names:
        _seen_names.add(_name)
        ALL_TOOLS.append(_tool)


def handle_request(req):
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params", {})
    
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "nephis-mcp-server",
                    "version": "1.1.1"
                }
            }
        }
        
    elif method == "tools/list":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "tools": [tool for tool in ALL_TOOLS if _py_mcp_tool_enabled(tool.get("name", ""))]
            }
        }
        
    elif method == "tools/call":
        raw_tool_name = params.get("name", "")
        # Normalize tool name so nephis_*, ciel_*, and ananke_* prefixes work seamlessly
        tool_name = raw_tool_name
        for prefix in ("nephis_", "ciel_", "ananke_"):
            if tool_name.startswith(prefix):
                tool_name = "ananke_" + tool_name[len(prefix):]
                break
        else:
            if not tool_name.startswith("ananke_"):
                tool_name = "ananke_" + tool_name

        # Launch gate (ported): gated tools are neither advertised nor
        # dispatchable; calling one returns the honest not-enabled error.
        if tool_name not in _PY_MCP_ENABLED_TOOL_NAMES:
            return _not_implemented(req_id, raw_tool_name)

        args = params.get("arguments", {})
        client = get_client()
        
        try:
            # 1. Sandboxes & Lab Branching
            if tool_name == "ananke_create_sandbox":
                exec_mode = args.get("execution_mode", "sandbox")
                if exec_mode != "sandbox":
                    raise ValueError(f'execution_mode must be "sandbox"; got {exec_mode!r}.')
                iso_mode = args.get("isolation_mode")
                if iso_mode is not None and iso_mode not in ("logical", "process"):
                    raise ValueError('invalid isolation_mode; must be "logical" or "process"')
                sbx_payload = {
                    "runtime": args.get("runtime", "silicon"),
                    "execution_mode": exec_mode,
                    "memory_mb": args.get("memory_mb", 256),
                    "vcpus": args.get("vcpus", 1),
                }
                if iso_mode is not None:
                    sbx_payload["isolation_mode"] = iso_mode
                if args.get("databases") is not None:
                    sbx_payload["databases"] = args["databases"]
                res = api_call("POST", "/v1/sandboxes", sbx_payload)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res)}],
                        "sandbox_id": res.get("id"),
                        "isError": False
                    }
                }

            elif tool_name == "ananke_create_lab_branch":
                res = client.create_lab_branch(
                    args["lab_id"],
                    name=args.get("name"),
                    parent_branch=args.get("parent_branch"),
                    isolation_mode=args.get("isolation_mode"),
                    execution_mode=args.get("execution_mode", "sandbox"),
                    databases=args.get("databases"),
                    grants=args.get("grants"),
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_grade_lab_branch":
                res = client.grade_lab_branch(
                    args["lab_id"],
                    args["branch"],
                    command=args.get("command"),
                    http_path=args.get("http_path"),
                    http_assertions=args.get("http_assertions"),
                    sql_assertions=args.get("sql_assertions"),
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_ephemeral_branch":
                res = api_call("POST", "/v1/tenants/branch/ephemeral", {
                    "tenant_id": args.get("tenant_id"),
                    "branch_id": args.get("branch_id"),
                    "parent_branch": args.get("parent_branch", "main"),
                    "ttl_minutes": args.get("ttl_minutes", 15),
                    "mask_pii": args.get("mask_pii", True)
                })
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res)}],
                        "connection_string": res.get("connection_string"),
                        "expires_at": res.get("expires_at"),
                        "isError": False
                    }
                }

            elif tool_name == "ananke_analyze_migration":
                res = api_call("POST", "/v1/tenants/branch/analyze-migration", {
                    "tenant_id": args.get("tenant_id"),
                    "migration_sql": args.get("migration_sql", "")
                })
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res)}],
                        "is_safe": res.get("is_safe"),
                        "issues_count": res.get("issues_count", 0),
                        "isError": False
                    }
                }

            elif tool_name == "ananke_fullstack_preview":
                project_id = args.get("project_id")
                branch_id = args.get("branch_id") or f"mcp_pr_{int(time.time())}"
                ttl = args.get("ttl_minutes", 30)
                
                # 1. Ephemeral DB
                db_res = api_call("POST", "/v1/tenants/branch/ephemeral", {
                    "tenant_id": project_id,
                    "branch_id": branch_id,
                    "parent_branch": "main",
                    "ttl_minutes": ttl,
                    "mask_pii": True
                })
                conn_str = db_res.get("connection_string", "")
                
                # 2. Staging MicroVM
                deploy_res = api_call("POST", "/api/v1/projects/deploy", {
                    "project_id": project_id,
                    "branch": branch_id,
                    "env_vars": { "DATABASE_URL": conn_str }
                })
                
                combined = {
                    "branch_id": branch_id,
                    "preview_url": deploy_res.get("preview_url", f"https://{project_id}-staging-thanaton.theeducode.com"),
                    "database_url": conn_str,
                    "expires_at": db_res.get("expires_at")
                }
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(combined)}],
                        "preview_url": combined["preview_url"],
                        "database_url": combined["database_url"],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_run_code":
                code = args.get("code", "")
                lang = args.get("language", "python")
                stdin = args.get("stdin", "")
                timeout_ms = args.get("timeout_ms", 10000)
                lang_map = {
                    "c": 50, "cpp": 54, "go": 60, "python": 71,
                    "rust": 73, "javascript": 63, "typescript": 74, "bash": 46
                }
                lid = lang_map.get(lang.lower(), 71)
                try:
                    res = api_call("POST", "/submissions?wait=true", {
                        "source_code": code,
                        "language_id": lid,
                        "stdin": stdin,
                        "cpu_time_limit": timeout_ms / 1000.0
                    })
                    stdout_str = res.get("stdout", "") or res.get("compile_output", "") or res.get("stderr", "")
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": stdout_str}],
                            "stdout": res.get("stdout", ""),
                            "stderr": res.get("stderr", ""),
                            "compile_output": res.get("compile_output", ""),
                            "status": res.get("status", {}).get("description", "Unknown"),
                            "isError": res.get("status", {}).get("id") not in (3, None)
                        }
                    }
                except Exception:
                    run_res = api_call("POST", "/v1/sandboxes/run", {
                        "language": lang,
                        "source_code": code,
                        "stdin": stdin,
                        "timeout_ms": timeout_ms,
                    }, timeout=max(30, int(timeout_ms / 1000) + 15))
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": run_res.get("stdout", "") or run_res.get("stderr", "")}],
                            "stdout": run_res.get("stdout", ""),
                            "stderr": run_res.get("stderr", ""),
                            "exit_code": run_res.get("exit_code", 0),
                            "isError": run_res.get("exit_code", 0) != 0,
                        },
                    }

            elif tool_name in ("ananke_fast_batch", "ananke_submissions_fast_batch", "ananke_eschaton_fast_batch"):
                lang_id = args.get("language_id", 54)
                code = args.get("source_code", "")
                tests = args.get("tests", [])
                if not tests and "submissions" in args:
                    submissions = args.get("submissions", [])
                    tests = [{"stdin": s.get("stdin", ""), "expected_output": s.get("expected_output", "")} for s in submissions]
                    if submissions and not code:
                        code = submissions[0].get("source_code", "")
                        lang_id = submissions[0].get("language_id", lang_id)

                tests_slice = tests[:50]
                if not 1 <= len(tests_slice) <= 50:
                    result_data = {"error": "tests must contain between 1 and 50 test cases"}
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": json.dumps(result_data)}],
                            "isError": True
                        }
                    }

                payload = {
                    "language_id": lang_id,
                    "source_code": code,
                    "suite": "Apex",
                    "test_cases": tests_slice
                }

                try:
                    result_data = api_call("POST", "/v1/execute", payload)
                except Exception as ex:
                    result_data = {"error": str(ex)}

                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(result_data, indent=2)}],
                        "isError": bool(result_data.get("error"))
                    }
                }

            elif tool_name == "ananke_submit_judge0":
                sub_res = api_call("POST", "/submissions?wait=true", {
                    "source_code": args.get("source_code", ""),
                    "language_id": args.get("language_id", 71),
                    "stdin": args.get("stdin", ""),
                    "expected_output": args.get("expected_output"),
                    "cpu_time_limit": args.get("cpu_time_limit", 2.0)
                })
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(sub_res, indent=2)}],
                        "token": sub_res.get("token"),
                        "status": sub_res.get("status", {}).get("description"),
                        "stdout": sub_res.get("stdout"),
                        "isError": sub_res.get("status", {}).get("id") not in (3, None)
                    }
                }
                
            elif tool_name == "ananke_exec_command":
                sbx_id = args.get("sandbox_id")
                cmd = args.get("command")
                res = api_call("POST", f"/v1/sandboxes/{sbx_id}/exec", {
                    "command": cmd,
                    "timeout_ms": args.get("timeout_ms", 5000)
                })
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": res.get("stdout", "")}],
                        "exit_code": res.get("exit_code", 0),
                        "isError": False
                    }
                }

            elif tool_name == "ananke_speculate":
                candidates = args.get("candidates", [])
                test_cmd = args.get("test_command", "pytest")
                repo = args.get("repo")
                base_commit = args.get("base_commit")
                timeout_ms = args.get("timeout_ms", 10000)
                strategy = args.get("strategy", "FASTEST_PASSING")
                auto_hot_swap = args.get("auto_hot_swap", False)
                res = client.speculate(
                    candidates=candidates,
                    test_command=test_cmd,
                    repo=repo,
                    base_commit=base_commit,
                    timeout_ms=timeout_ms,
                    strategy=strategy,
                    auto_hot_swap=auto_hot_swap,
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "winner_id": res.get("winner_id"),
                        "isError": not res.get("success", False)
                    }
                }
                
            elif tool_name == "ananke_read_file":
                sbx_id = urllib.parse.quote(str(args.get("sandbox_id", "")), safe="")
                path = str(args.get("path", ""))
                try:
                    res = api_call("POST", f"/v1/sandboxes/{sbx_id}/exec", {
                        "command": f"cat -- {shlex.quote(path)}"
                    })
                    if res.get("exit_code", 0) != 0:
                        return {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "content": [{"type": "text", "text": res.get("stderr") or f"failed to read {path}"}],
                                "isError": True,
                            },
                        }
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": res.get("stdout", "")}],
                            "isError": False,
                        },
                    }
                except Exception as exc:
                    return _api_error(req_id, "ananke_read_file", exc)

            elif tool_name == "ananke_write_file":
                sbx_id = urllib.parse.quote(str(args.get("sandbox_id", "")), safe="")
                path = str(args.get("path", ""))
                content = str(args.get("content", ""))
                try:
                    api_call("PUT", f"/v1/sandboxes/{sbx_id}/files", {
                        "files": [{"path": path, "content": content}]
                    })
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": "File written successfully"}],
                            "isError": False,
                        },
                    }
                except Exception as exc:
                    return _api_error(req_id, "ananke_write_file", exc)
                
            elif tool_name == "ananke_destroy_sandbox":
                sbx_id = args.get("sandbox_id")
                res = api_call("DELETE", f"/v1/sandboxes/{sbx_id}")
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": "Sandbox destroyed successfully"}],
                        "isError": False
                    }
                }

            # 2. License Authority
            elif tool_name == "ananke_license_check":
                token = args.get("token") or os.environ.get("ANANKE_LICENSE_KEY")
                auth = LicenseAuthority(token)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(auth.status(), indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_license_generate":
                lic = LicenseToken(tenant_id=args.get("tenant_id"), tier=args.get("tier", "pro"), expires_in_days=args.get("days", 365))
                token_str = lic.generate()
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": token_str}],
                        "token": token_str,
                        "isError": False
                    }
                }

            # 3. Ananke Series Engines
            elif tool_name == "ananke_webhook_dispatch":
                res = client.webhooks.send(
                    url=args.get("url"),
                    payload=args.get("payload"),
                    secret=args.get("secret", "webhook_secret")
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": res.get("stdout") or res.get("stderr")}],
                        "isError": not res.get("success", False)
                    }
                }

            elif tool_name == "ananke_finops_scan":
                res = client.finops.scan(regions=args.get("regions", "us-east-1"), dry_run=True)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": res.get("report", "")}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_flight_record_inspect":
                res = client.diagnostics.inspect(args.get("file_path"))
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": res.get("autopsy", "")}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_socket_migrate_demo":
                res = client.migration.run_demo()
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": res.get("stdout", "")}],
                        "isError": False
                    }
                }

            # 5 Commercial Production Avenues (v2.0 Full Suite)
            elif tool_name == "ananke_ci_accelerator":
                res = client.ci_accelerate(
                    changed_symbols=args.get("changed_symbols"),
                    test_suite_size=args.get("test_suite_size", 500),
                    vm_snapshot_key=args.get("vm_snapshot_key", "snap-ci-default")
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_db_branch_wal":
                res = client.db_branch(
                    tenant_id=args.get("tenant_id", "tenant-enterprise-prod"),
                    target_lsn=args.get("target_lsn", "16/B374D848"),
                    mask_pii=args.get("mask_pii", True)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_socket_handover":
                res = client.socket_handover(
                    canary_weight_pct=args.get("canary_weight_pct", 15),
                    in_flight_requests=args.get("in_flight_requests", 25)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_microvm_runner":
                res = client.microvm_runner(
                    guest_ram_mb=args.get("guest_ram_mb", 64),
                    sandboxes_count=args.get("sandboxes_count", 120)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_finops_audit":
                res = client.finops_optimize(
                    traffic_tb=args.get("traffic_tb", 10.0),
                    volumes_count=args.get("volumes_count", 2)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_catalyzer_fork":
                res = client.catalyzer_fork(
                    template_id=args.get("template_id", "tpl-python-3.12"),
                    sandbox_count=args.get("sandbox_count", 120)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_ktls_sockmap":
                res = client.ktls_sockmap_handover(
                    conn_id=args.get("conn_id", "sockmap-live-tls-01"),
                    target_gen=args.get("target_gen", "gen-v2")
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_deltabranch_fork":
                res = client.deltabranch_fork(
                    tenant_id=args.get("tenant_id", "tenant-core-prod"),
                    branch_count=args.get("branch_count", 20),
                    lsn=args.get("lsn", 5000)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_rdt_cache":
                res = client.rdt_partition_cache(
                    sandbox_count=args.get("sandbox_count", 120),
                    arch=args.get("arch", "auto")
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_nvme_pushdown":
                res = client.nvme_predicate_pushdown(
                    tenant_id=args.get("tenant_id", "tenant-analytics"),
                    rows=args.get("rows", 500000),
                    value=args.get("value", 42)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_specfuzz_synthesize":
                res = client.specfuzz_synthesize(
                    vector_count=args.get("vector_count", 100000)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_vdso_schedule":
                res = client.vdso_deterministic_schedule(
                    sandbox_id=args.get("sandbox_id", "sbx-kronos-01"),
                    seed=args.get("seed", 9876543210),
                    thread_count=args.get("thread_count", 8)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_frontier_rdma_commit":
                res = client.rdma_cluster_commit(
                    node_count=args.get("node_count", 100),
                    tx_count=args.get("tx_count", 10)
                )
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            # 4 Green Research Breakthrough Tools
            elif tool_name == "ananke_specbox_warm":
                return _not_implemented(req_id, "ananke_specbox_warm")

            elif tool_name == "ananke_ozz_concurrency_fuzz":
                return _not_implemented(req_id, "ananke_ozz_concurrency_fuzz")

            elif tool_name == "ananke_lazylog_append":
                return _not_implemented(req_id, "ananke_lazylog_append")

            elif tool_name == "ananke_anvil_verify_liveness":
                return _not_implemented(req_id, "ananke_anvil_verify_liveness")

            # Admin & Security Killswitch Handlers
            elif tool_name in ("ananke_admin_quarantine_tenant", "ananke_quarantine_tenant"):
                tid = args.get("tenant_id")
                if not tid:
                    return _api_error(req_id, tool_name, ValueError("tenant_id is required"))
                admin_secret = os.environ.get("THANATON_ADMIN_SECRET") or os.environ.get("ADMIN_API_KEY") or ""
                if not admin_secret:
                    return _api_error(req_id, tool_name, RuntimeError("THANATON_ADMIN_SECRET or ADMIN_API_KEY is required"))
                reason = args.get("reason", "Security isolation trigger")
                try:
                    res = api_call("POST", "/api/v1/admin/tenants/quarantine", {
                        "tenant_id": tid,
                        "reason": reason,
                    }, extra_headers={"X-Admin-Secret": admin_secret})
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                            "isError": False,
                        },
                    }
                except Exception as exc:
                    return _api_error(req_id, tool_name, exc)

            elif tool_name in ("ananke_admin_unquarantine_tenant", "ananke_unquarantine_tenant"):
                tid = args.get("tenant_id")
                if not tid:
                    return _api_error(req_id, tool_name, ValueError("tenant_id is required"))
                admin_secret = os.environ.get("THANATON_ADMIN_SECRET") or os.environ.get("ADMIN_API_KEY") or ""
                if not admin_secret:
                    return _api_error(req_id, tool_name, RuntimeError("THANATON_ADMIN_SECRET or ADMIN_API_KEY is required"))
                try:
                    res = api_call("POST", "/api/v1/admin/tenants/unquarantine", {
                        "tenant_id": tid,
                    }, extra_headers={"X-Admin-Secret": admin_secret})
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                            "isError": False,
                        },
                    }
                except Exception as exc:
                    return _api_error(req_id, tool_name, exc)

            elif tool_name in ("ananke_admin_list_quarantined", "ananke_list_quarantined"):
                admin_secret = os.environ.get("THANATON_ADMIN_SECRET") or os.environ.get("ADMIN_API_KEY") or ""
                if not admin_secret:
                    return _api_error(req_id, tool_name, RuntimeError("THANATON_ADMIN_SECRET or ADMIN_API_KEY is required"))
                try:
                    res = api_call("GET", "/api/v1/admin/tenants/quarantined", extra_headers={"X-Admin-Secret": admin_secret})
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                            "isError": False,
                        },
                    }
                except Exception as exc:
                    return _api_error(req_id, tool_name, exc)

            elif tool_name in ("ananke_verify_research_papers", "ananke_research_verify"):
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": "Research-paper verification is not implemented; no papers were verified."}],
                        "isError": True,
                    },
                }

            elif tool_name in ("ananke_multiverse_fork", "ananke_fork_multiverse"):
                timeline_count = args.get("timeline_count", 50)
                seed = args.get("seed", 1337)
                try:
                    res = api_call("POST", "/api/v1/speculate", {
                        "speculation_depth": 3,
                        "mcts_rollouts": timeline_count,
                        "seed": seed
                    })
                except Exception as exc:
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": f"Multiverse fork is not available: {exc}. No timelines were evaluated."}],
                            "isError": True,
                        },
                    }
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name in ("ananke_clock_virtualize", "ananke_virtual_clock"):
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": "Virtual-clock control is not implemented; no clock was virtualized."}],
                        "isError": True,
                    },
                }

            elif tool_name in ("ananke_ldfi_solve", "ananke_ldfi"):
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": "Lineage-DAG fault solving is not implemented; no analysis was performed."}],
                        "isError": True,
                    },
                }

            elif tool_name in ("ananke_speculative_race", "ananke_race"):
                candidates = args.get("candidates", [])
                problem_id = args.get("problem_id", "race_01")
                timeout_ms = args.get("timeout_ms", 30000)
                try:
                    res = api_call("POST", "/v1/speculate/race", {
                        "candidates": candidates,
                        "problem_id": problem_id,
                        "timeout_ms": timeout_ms
                    })
                except Exception as exc:
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": f"Speculative race is not available: {exc}. No candidates were run."}],
                            "isError": True,
                        },
                    }
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name in ("ananke_db_pitr_rewind", "ananke_pitr_rewind"):
                try:
                    res = api_call("POST", "/v1/sandboxes/wal/rewind", {
                        "sandbox_id": args.get("sandbox_id"),
                        "project_id": args.get("project_id"),
                        "target_time": args.get("target_time"),
                        "target_lsn": args.get("target_lsn")
                    })
                except Exception as exc:
                    return {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": f"PITR rewind is not available: {exc}. No database was rewound."}],
                            "isError": True,
                        },
                    }
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name in ("ananke_db_reflink_snapshot", "ananke_reflink_snapshot"):
                project_id = args.get("project_id", "default")
                branch_name = args.get("branch_name", "branch-preview-01")
                try:
                    if args.get("isolation_mode") and args.get("isolation_mode") not in ("logical", "process"):
                        raise ValueError('invalid isolation_mode; must be "logical" or "process"')
                    br_payload = {"name": branch_name, "branch_name": branch_name}
                    if args.get("isolation_mode"):
                        br_payload["isolation_mode"] = args.get("isolation_mode")
                    res = api_call("POST", f"/v1/projects/{project_id}/branches", br_payload)
                except Exception as exc:
                    return _api_error(req_id, "ananke_db_reflink_snapshot", exc)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name in ("ananke_pty_connect", "ananke_pty"):
                sandbox_id = urllib.parse.quote(str(args.get("sandbox_id", "sbx-01")), safe="")
                try:
                    res = api_call("POST", f"/v1/sandboxes/{sandbox_id}/pty", {
                        "type": "resize",
                        "cols": args.get("cols", 80),
                        "rows": args.get("rows", 24),
                    })
                except Exception as exc:
                    return _api_error(req_id, "ananke_pty_connect", exc)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name in ("ananke_port_forward", "ananke_ports"):
                sandbox_id = urllib.parse.quote(str(args.get("sandbox_id", "sbx-01")), safe="")
                g_port = args.get("guest_port") or args.get("container_port") or 8080
                try:
                    res = api_call("POST", f"/v1/sandboxes/{sandbox_id}/ports", {
                        "guest_port": int(g_port),
                        "host_port": args.get("host_port", 0),
                    })
                except Exception as exc:
                    return _api_error(req_id, "ananke_port_forward", exc)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name in ("ananke_2pc_promote", "ananke_promote"):
                branch_id = args.get("branch_id", "branch-01")
                project_id = args.get("project_id", "default")
                try:
                    res = api_call("POST", "/api/v1/projects/promote", {
                        "branch_id": branch_id,
                        "project_id": project_id
                    })
                except Exception as exc:
                    return _api_error(req_id, "ananke_2pc_promote", exc)
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, indent=2)}],
                        "isError": False
                    }
                }

            elif tool_name == "ananke_health":
                include_readyz = args.get("include_readyz", True)
                from .diagnostics import _probe_gateway_raw
                base = resolve_base_url()
                h = _probe_gateway_raw(base, "/healthz")
                payload = {"healthz": h["data"] or {"raw_body": h["raw_body"], "network_error": h["network_error"]}, "http_status": h["http_status"]}
                if include_readyz:
                    r = _probe_gateway_raw(base, "/readyz")
                    payload["readyz"] = {**(r["data"] or {"raw_body": r["raw_body"]}), "http_status": r["http_status"]}
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(payload, indent=2)}], "isError": False}}

            elif tool_name == "ananke_readyz":
                from .diagnostics import _probe_gateway_raw
                path = "/readyz?refresh=1" if args.get("refresh") else "/readyz"
                r = _probe_gateway_raw(resolve_base_url(), path)
                payload = {**(r["data"] or {"raw_body": r["raw_body"]}), "http_status": r["http_status"], "request_id": r["request_id"] or None}
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(payload, indent=2)}], "isError": False}}

            elif tool_name == "ananke_reliability":
                limit = max(1, min(100, int(args.get("limit", 25))))
                res = _api_request("GET", f"/v1/user/reliability?limit={limit}")
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(res, indent=2)}], "isError": False}}

            elif tool_name == "ananke_account":
                res = _api_request("GET", "/v1/account")
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(res, indent=2)}], "isError": False}}

            elif tool_name == "ananke_account_usage":
                res = _api_request("GET", "/v1/account/usage")
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(res, indent=2)}], "isError": False}}

            elif tool_name == "ananke_user_metrics":
                res = _api_request("GET", "/v1/user/metrics")
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(res, indent=2)}], "isError": False}}

            elif tool_name == "ananke_command_events":
                import urllib.parse as _up
                qp = {}
                if args.get("target"):
                    qp["target"] = str(args["target"])
                if args.get("limit") is not None:
                    qp["limit"] = str(args["limit"])
                qs = ("?" + _up.urlencode(qp)) if qp else ""
                res = _api_request("GET", f"/v1/events{qs}")
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(res, indent=2)}], "isError": False}}

            elif tool_name == "ananke_eschaton_preflight_check":
                body = {"source_code": str(args.get("source_code", "")), "language_id": int(args.get("language_id", 204))}
                if args.get("suite"):
                    body["suite"] = str(args["suite"])
                res = _api_request("POST", "/v1/execute/preflight", body=body)
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(res, indent=2)}], "isError": False}}

            elif tool_name == "ananke_doctor":
                from .diagnostics import run_doctor
                report = run_doctor(resolve_base_url(), resolve_api_key() or "", refresh=bool(args.get("refresh")), include_endpoints=bool(args.get("include_endpoints")))
                return {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(report, indent=2)}], "isError": False}}

            elif tool_name in ("ananke_reap_prefetch", "ananke_prefetch"):
                return _not_implemented(req_id, "ananke_reap_prefetch")

            else:
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32601,
                        "message": f"Method or tool not found: {tool_name}"
                    }
                }
                
        except Exception as e:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": str(e)}],
                    "isError": True
                }
            }
            
    else:
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": -32601,
                "message": f"Method not found: {method}"
            }
        }


def main():
    if "--version" in sys.argv or "-v" in sys.argv:
        print("nephis-mcp-server 1.1.1")
        return
    if "--help" in sys.argv or "-h" in sys.argv:
        print("nephis-mcp-server 1.1.1 (stdio MCP server)\nUsage: nephis-mcp [options]\n  -v, --version   Print version and exit\n  -h, --help      Print this help and exit\nRun without flags to serve MCP over stdio. Configure NEPHIS_API_KEY.\n")
        return
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            resp = handle_request(req)
            sys.stdout.write(json.dumps(resp) + "\n")
            sys.stdout.flush()
        except Exception as e:
            err_resp = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {
                    "code": -32700,
                    "message": f"Parse error: {str(e)}"
                }
            }
            sys.stdout.write(json.dumps(err_resp) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()