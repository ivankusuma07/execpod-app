# execpod-mcp

Website: [execpod.run](https://www.execpod.run) · Docs: [execpod.run/docs](https://www.execpod.run/docs) · X: [@execpod_run](https://x.com/execpod_run)

MCP server (stdio) that lets an agent quote, run and verify ExecPod GPU jobs: three locked templates, paid per GPU-second
in USDG on Robinhood Chain via x402 `upto`. The agent signs a Permit2 authorization for a **ceiling**; only the metered cost
(GPU seconds plus a flat fee per job) is settled, and infrastructure failures cost $0.

> The receipt registry holds zero funds. A receipt records what ExecPod's relayer attested and links
> the USDG payment. It does not prove the computation was correct.

## Tools

| Tool | Wallet | What it does |
|---|---|---|
| `list_templates` | no | Templates, per-second prices, flat job fee, caps, allowed models, parameter schemas, and this server's mode and caps |
| `quote_job` | no | Estimated and worst-case cost and effective timeout (`input` or `input_path`) |
| `run_job` | **yes** | Pays and runs. Returns `job_id`, cost and the output when `wait` (default) |
| `get_job_result` | no (yes for private output) | Status, cost, hashes, payment and receipt tx. Output inline or written to `save_to` |
| `verify_receipt` | no | API vs. on-chain registry vs. USDG transfer. Returns `verified: true/false` |

## Setup

Claude Code:

```bash
# Read-only (quotes, results, receipt verification)
claude mcp add execpod -e EXECPOD_API_BASE_URL=https://testnet-api.execpod.run -- npx -y execpod-mcp

# Paid (testnet). Use a dedicated low-balance wallet.
claude mcp add execpod \
  -e EXECPOD_API_BASE_URL=https://testnet-api.execpod.run -e EXECPOD_CHAIN_ID=46630 \
  -e EXECPOD_PRIVATE_KEY=0x... -e MAX_JOB_USDG=0.50 -e DAILY_CAP_USDG=5.00 \
  -- npx -y execpod-mcp
```

Cursor (`.cursor/mcp.json` or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "execpod": {
      "command": "npx",
      "args": ["-y", "execpod-mcp"],
      "env": {
        "EXECPOD_API_BASE_URL": "https://testnet-api.execpod.run",
        "EXECPOD_CHAIN_ID": "46630",
        "EXECPOD_PRIVATE_KEY": "0x...",
        "MAX_JOB_USDG": "0.50",
        "DAILY_CAP_USDG": "5.00"
      }
    }
  }
}
```

| Variable | Default | |
|---|---|---|
| `EXECPOD_API_BASE_URL` | required | ExecPod API |
| `EXECPOD_CHAIN_ID` | `46630` | `4663` for mainnet |
| `EXECPOD_RPC_URL` | public RPC | For receipt verification and approvals |
| `EXECPOD_PRIVATE_KEY` | empty | Empty means read-only: `run_job` is not registered at all |
| `MAX_JOB_USDG` | `0.50` | `run_job` refuses a larger `max_usdg` |
| `DAILY_CAP_USDG` | `5.00` | Rolling 24h cap |
| `EXECPOD_HOME` | `~/.execpod` | Holds `spend.json` |

## One-time wallet setup

```bash
EXECPOD_API_BASE_URL=... EXECPOD_PRIVATE_KEY=0x... npx -y execpod-mcp approve   # USDG approve(Permit2, max); costs ETH gas
EXECPOD_API_BASE_URL=... EXECPOD_PRIVATE_KEY=0x... npx -y execpod-mcp faucet    # testnet only: 100 test USDG (no value)
```

Test ETH for gas: https://faucet.testnet.chain.robinhood.com. If you skip `approve`, `run_job` returns
`PERMIT2_ALLOWANCE_REQUIRED` with this one-line fix.

## Guardrails

- **Per-job cap.** `run_job` refuses `max_usdg > MAX_JOB_USDG` before contacting the API.
- **Daily cap.** Before anything is signed, the full ceiling is reserved in `~/.execpod/spend.json`. The reservation is
  corrected down to the actual cost after settlement, released if the API rejects the payment, and kept at the ceiling
  while a job is pending. A lock file keeps concurrent servers from overshooting the cap. If the ledger is corrupt, paid
  runs stop rather than resetting.
- **Client-side 402 checks.** The client refuses to sign more than `max_usdg`, on another network, or for a non-USDG asset.
- **Files.** `input_path` and `save_to` must resolve inside the working directory; symlinks cannot escape it.
- **Logs.** Logs go to stderr only, and never contain the private key, signatures or inputs. The access token is not
  returned to the agent.
- **Long jobs.** For long jobs, use `wait: false` and poll `get_job_result`; some MCP clients time out long tool calls.
