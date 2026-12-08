# Nephis CLI scripts

This directory contains Python launcher scripts for the `thanaton`, `mnemon`, `eschatonctl`, and `nephisctl` commands. The repository does not currently provide the shell installer URLs used by older guides. Run these scripts from a checkout with Python and the relevant SDK dependencies installed.

## Inspect actual commands

Start with top-level help and command-specific help. The installed script's output is authoritative for its command set:

```bash
python sdk/cli/thanaton --help
python sdk/cli/mnemon --help
python sdk/cli/eschatonctl --help
python sdk/cli/nephisctl --help

python sdk/cli/thanaton up --help
python sdk/cli/mnemon branch --help
python sdk/cli/eschatonctl run --help
```

The first three scripts expose argparse command trees. `nephisctl` currently prints a static summary; some commands named in that summary are not wired as dispatchable subcommands. Do not treat its summary as a complete executable command reference.

## Authentication and endpoints

The scripts read product-specific or unified keys from environment variables, including `NEPHIS_API_KEY`, `THANATON_API_KEY`, and `MNEMON_API_KEY`. Product base URLs are configurable through their respective environment variables; see each script's `--help` and source for the variable names supported by that version.

Do not put real keys in command history, screenshots, or committed config. Read the current balance and rate card before running execution, project creation, branch, or other potentially billed operations.

## Safe usage

- Run `--help` before using commands copied from older manuals.
- Treat `up`, `create`, `deploy`, `branch`, `reset`, `promote`, `rm`, and `time-travel` as potentially mutating operations. Check the current endpoint support and account charges first.
- The current local Mnemon control plane returns HTTP 501 for branch time-travel creation and branch schema diff.
- No CLI command guarantees a free credit grant. Check `/v1/auth/me` and `/v1/billing/rate-card` through the Nephis gateway.

For the API contracts, see [the API reference](../../docs/API_REFERENCE.md). For MCP configuration, see [the MCP guide](../../docs/MCP_AND_AGENT_INTEGRATION_GUIDE.md).
