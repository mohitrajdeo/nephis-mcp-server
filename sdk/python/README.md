# Nephis Python SDKs

This directory contains separate Python clients for Eschaton execution, Thanaton project/sandbox APIs, Mnemon database projects, and the unified Nephis package. The APIs are not interchangeable; use the product-specific client and constructor shown below. Execution is ephemeral — code in, execute, done — with copies/branches created on demand from a base/parent and released after use (Nephis Execute for ephemeral runs; Nephis Preview for hosted copies); trial and paid keys have the same features, only credit balance and limits differ.

## Install and configure

```bash
pip install nephis
```

Set a provider-issued key in `NEPHIS_API_KEY`, or pass it explicitly. Do not embed production keys in source code. Check the provider rate card before making metered requests.

## Eschaton code execution

```python
import os
from eschaton import EschatonClient

client = EschatonClient(
    base_url="https://nephis.theeducode.com",
    api_key=os.environ["NEPHIS_API_KEY"],
)

# Confirm language IDs with GET /v1/languages before use.
result = client.execute(
    source_code="print(1 + 1)",
    language_id=71,
    suite="Apex",
    expected_output="2",
)
print(result)
```

`execute` sends a metered request to `/v1/execute`. Use an idempotency key when retrying an accepted request may cause duplicate work.

## Thanaton

The module is `thanaton`; its client is `thanaton.Client(base_url=..., api_key=...)`. The default URL in the source is the Thanaton service host; the Nephis gateway host can be passed explicitly when using unified gateway routing. The CLI and SDK methods can create or release resources and may be billable. Review command/API behavior and the rate card before invoking mutations.

## Mnemon

The module is `mnemon`; its client is `MnemonClient(api_url=..., api_key=...)`. It defaults to the live database host `https://db.theeducode.com` and uses the deployed `/v1/tenants/*` and `/v1/{engine}/tenants/*` routes. Branch time-travel creation and branch schema diff are not implemented by the current control plane and return HTTP 501.

## Unified Nephis client

The exported class is `NephisClient` (also exported as `Client`). Its constructor accepts `base_url`, `api_key`, and `timeout`. The Python package does not export a `Nephis` class. Use `EschatonClient` directly for the explicit execution example above.

## Launch capability list

The release surface is an allowlist, not every method in the source. The
canonical boundary is the 95-tool MCP allowlist (enabled tools; unverified
capabilities are gated fail-closed) in `docs/platform/LAUNCH_TOOL_LIST.md`.
Representative verified methods:

- `eschaton.EschatonClient`: `execute`, `execute_suite`, `preflight_check`,
  `complexity_profile`, `sanitize_check`, `dbms_eval`, `fileio_eval`,
  `special_judge`.
- `thanaton.Client`: `whoami`, `get_wallet`, `list_invoices`, `list_projects`,
  `list_deployments`, `get_logs`, `deployment_status`, `inspect_environments`,
  and the verified fleet/project telemetry methods. Sandbox `create`/`exec`
  proves a project/sandbox record and a real command; by itself it does not
  prove a production sandbox — Thanaton is a single-process copy-deployment
  design-partner preview, not a purchasable microVM plan.
- `mnemon.MnemonClient`: `create_database`, `query`, `mongo_query`,
  `redis_command`, `sqlite_query`, `vector_search`, `vector_upsert`,
  `list_extensions`, `reconcile_schema`, `create_snapshot`, `list_snapshots`.
  All six engines are reachable: PostgreSQL/MySQL via `query`, MongoDB via
  `mongo_query`, Redis via `redis_command`, SQLite via `sqlite_query`, Qdrant
  via `vector_*`. Copy/paste examples are in `docs/database/CUSTOMER_6DB_QUICKSTART.md`;
  evidence in `docs/database/MNEMON_6DB_LIVE_2026-11-29.md`.

Disabled methods raise an explicit "not enabled on the current deployment" error:
fast batch, speculate/race, deploy/rollback/promote/preview, sandbox
wake/sleep/destroy/list, attach volume, reap extents, cluster live metrics,
checkpoints, and the Mnemon 501/echo surfaces.

No fixed latency, RPS, cost-saving, residency or unlimited-free claim is made by
these packages. Check the [frozen proof](https://eschaton.theeducode.com/proof)
and [release gating evidence](../../docs/platform/RELEASE_GATING_2026-11-29.md).

## Source installation

```bash
git clone https://github.com/mohitrajdeo/nephis-mcp-server.git
cd nephis-mcp-server/sdk/python
pip install -e .
```

The live API may differ by deployment. Use the live language endpoint and rate
card rather than figures copied into old examples.
