# Nephis TypeScript SDK

Package: `nephis`. This package exports product-specific clients. Use `EschatonClient` for code execution, `ThanatonClient` for Thanaton APIs, and `MnemonClient` for Mnemon APIs. Examples here avoid claiming that every server-side operation is enabled. Execution is ephemeral — code in, execute, done — with copies/branches created on demand from a base/parent and released after use (Nephis Execute for ephemeral runs; Nephis Preview for hosted copies); trial and paid keys have the same features, only credit balance and limits differ.

## Install

```bash
npm install nephis
```

Set a provider-issued key as `NEPHIS_API_KEY` (or use a product-specific key variable) and keep it out of client-side bundles and source control.

## Eschaton execution

```typescript
import { EschatonClient } from "nephis";

const client = new EschatonClient({
  baseUrl: "https://nephis.theeducode.com",
  apiKey: process.env.NEPHIS_API_KEY,
});

const result = await client.execute({
  sourceCode: "print(1 + 1)",
  languageId: 71, // Confirm the current ID with GET /v1/languages.
  suite: "Apex",
  stdin: "",
  expectedOutput: "2",
});
console.log(result);
```

Execution is metered. Check `/v1/auth/me` and `/v1/billing/rate-card` before submitting work. Use an idempotency key for safe retries where supported.

## Thanaton and Mnemon clients

The main entry point exports `ThanatonClient` (also aliased as `NephisClient` and `Nephis`), `MnemonClient`, and `EschatonClient`. Inspect the TypeScript types and product route references before invoking methods that create, delete, or mutate resources.

Mnemon methods route through `/v1/db/v1/projects/{id}/...` on the unified Nephis Gateway (PostgreSQL is primary live; non-Postgres engines are feature-flagged). PITR / time-travel is dropped (`HTTP 410 Gone`, `PITR_DROPPED`), `isolation_mode: "process"` on free tier returns `HTTP 403` (`ISOLATION_MODE_FORBIDDEN`), and `execution_mode` is strictly `"sandbox"`.

## Launch capability list

The release surface is an allowlist, not a catalogue of every method in the code.
The MCP tool allowlist (95 enabled tools; unverified capabilities are gated
fail-closed) is the canonical boundary; see
`docs/platform/LAUNCH_TOOL_LIST.md`. This SDK exposes the same capabilities through its
clients, for example:

- `EschatonClient`: `execute`, `executeSuite`, `preflightCheck`,
  `complexityProfile`, `sanitizeCheck`, `dbmsEval`, `fileioEval`, `specialJudge`,
  `listLanguages`, `getQuota`.
- `ThanatonClient`: `listProjects`, `listDeployments`, `getDeploymentStatus`,
  `inspectEnvironments`, `getProjectMetrics`, `getSandboxTelemetry`,
  `getThanatonFleetMetrics`, `getThanatonFleetProjects`,
  `getThanatonFleetDeployments`, `getThanatonFleetSnapshots`, `getWallet`,
  `listInvoices`; sandbox `create` and `exec`.
- `MnemonClient`: `createDatabase`, `query`, `executeSql`, `mongoQuery`,
  `redisCommand`, `sqliteQuery`, `vectorSearch`/`vectorUpsert`, `listExtensions`,
  `reconcileSchema`, `createSnapshot`, `listSnapshots`. It defaults to the live
  database host `https://db.theeducode.com`. Copy/paste examples for both SDKs
  and MCP are in `docs/database/CUSTOMER_6DB_QUICKSTART.md`; evidence in
  `docs/database/MNEMON_6DB_LIVE_2026-11-29.md`.

Disabled methods throw an explicit "not enabled on the current deployment" error:
fast batch, speculate/race, deploy/rollback/promote/preview, sandbox
wake/sleep/destroy/list, attach volume, reap extents, cluster live metrics,
checkpoints, and the Mnemon 501/echo surfaces (time travel, diff, pooler, PITR,
import, vector clone/autofreeze/stats, WAL rewind, RLS, schema, CDC stats).
Full evidence and the re-enable checklist are in `docs/platform/LAUNCH_TOOL_LIST.md`.

## Current evidence and contracts

- [Frozen 10-question proof](https://eschaton.theeducode.com/proof)
- [Release gating and benchmark](../../docs/platform/RELEASE_GATING_2026-11-29.md)
- [Feature honesty ledger](../../docs/product/ESCHATON_FEATURES.md)

Performance figures, pricing, supported language IDs, and tool catalogs can
change. Use the live language endpoint and rate card rather than stale values.
`spawnSandbox` proves a project/sandbox record, not by itself a production sandbox. Thanaton is a single-process copy-deployment design-partner preview, not a purchasable microVM plan.
