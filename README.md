# ExecPod

**Pay-per-job GPU compute for AI agents, settled in USDG on Robinhood Chain.**

An agent picks a template, signs a spending cap, and gets a finished result. It pays for the GPU seconds the job used plus a small flat fee, never more than the cap. Every charged job leaves a write-once receipt on-chain that anyone can check.

No accounts, API keys, prepaid balance or servers to manage. The wallet is the login and the payment method.

| | |
|---|---|
| **App** | [www.execpod.run](https://www.execpod.run) ([playground](https://www.execpod.run/playground), [explorer](https://www.execpod.run/explorer), [docs](https://www.execpod.run/docs), [terms](https://www.execpod.run/terms)) |
| **X** | [@execpod_run](https://x.com/execpod_run) |
| **API** | Mainnet: `https://api.execpod.run` ([OpenAPI schema](https://api.execpod.run/v1/openapi.json)). Testnet: `https://testnet-api.execpod.run` |
| **Packages** | [`@execpod/sdk`](https://www.npmjs.com/package/@execpod/sdk) and [`execpod-mcp`](https://www.npmjs.com/package/execpod-mcp) on npm |
| **Network** | The website runs on Robinhood Chain mainnet (chain ID `4663`) and charges **real USDG**. The testnet API (`46630`) stays up for development. All three templates passed a real paid job on mainnet on 2026-12-28. |
| **Payment** | USDG through [x402](https://www.x402.org) `upto` and Permit2 |
| **Compute** | Runpod Serverless, 24 GB GPUs (L4, RTX A5000, RTX 3090 or a 24 GB slice of an RTX PRO 6000) |

> **ExecPod is not trustless compute.** A receipt proves what ExecPod reported and links it to the USDG payment. It does not prove that the computation was correct.

## Contents

- [How it works](#how-it-works)
- [Pricing](#pricing)
- [Templates](#templates)
- [Web3 design](#web3-design)
- [Contracts and addresses](#contracts-and-addresses)
- [Trust and security](#trust-and-security)
- [Use it](#use-it)
- [Architecture](#architecture)
- [Development](#development)
- [Deployment](#deployment)
- [Status](#status)

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent wallet
    participant API as ExecPod API
    participant F as x402 facilitator
    participant G as Runpod GPU
    participant C as Robinhood Chain

    A->>API: POST /v1/quote (free)
    API-->>A: estimate, worst case, job fee
    A->>API: POST /v1/jobs with max_usdg
    API-->>A: 402 Payment Required
    A->>A: sign a Permit2 authorization up to max_usdg
    A->>API: same request + PAYMENT-SIGNATURE
    API->>F: verify signature, balance and allowance
    API-->>A: 202 job_id + access token
    API->>G: run the locked template
    G-->>API: output, hashes, metered time
    API->>F: settle the actual cost
    F->>C: USDG moves from agent to revenue wallet
    API->>C: record the receipt (relayer)
    A->>API: GET /v1/jobs/:id
    API-->>A: result, cost, payment and receipt transactions
```

1. **Quote.** Free, and needs no wallet.
2. **Authorize.** The wallet signs a cap off-chain. Nothing moves yet, and the signature costs no gas.
3. **Run.** A versioned container runs one fixed template and measures its own time. Waiting for a GPU is free.
4. **Settle.** Only the actual cost is transferred. The rest of the cap is never charged.
5. **Record.** A relayer writes the hashes, duration, cost and payment transaction to `ExecPodReceiptRegistry`.

If no GPU picks the job up before the payment deadline gets close, the job is cancelled and costs nothing. The API returns that time as `cancels_at`.

## Pricing

```text
cost = GPU seconds × price per second + flat job fee     (never above max_usdg)
```

| Part | Amount |
|---|---|
| GPU time | `0.00023` USDG per second: Runpod's rate for the pool plus 10% |
| Flat job fee | `0.015` USDG, for the two transactions ExecPod sends per job |
| Failed jobs | `0`: no GPU charge and no fee |

Model load time is billed and shown separately in the quote. The minimum billable time is 1 second.

**Example:** a finetune that uses the GPU for 20.447 s costs `0.004703 + 0.015 = 0.019703` USDG.

| Outcome | Charged | On-chain receipt |
|---|---|---|
| `completed` | metered cost + fee | yes |
| `timeout` (the job reached your time or spending limit) | metered cost + fee, up to the cap | yes |
| `failed_infra` (worker error, no GPU in time, our bug) | 0 | no |
| `failed_user` (input problem the checks could not catch) | 0 | no |
| Rejected before payment | 0 | no |

The fee is `MIN_JOB_FEE_USDG` in the API settings. The live values are in `GET /v1/templates` and in every quote.

## Templates

ExecPod runs only these fixed templates, not arbitrary code. That keeps out crypto-mining and sandbox abuse.

| Template | Model | Input | Limits | Output |
|---|---|---|---|---|
| `batch-inference` | Qwen2.5-7B-Instruct | JSONL of `id`, `prompt` | 1,000 items, 2 MiB, 600 s | JSONL |
| `embedding` | bge-large-en-v1.5 | JSON list of texts | 10,000 items, 8 MiB, 300 s | JSON or NumPy |
| `light-finetune` | Qwen2.5-1.5B-Instruct | JSONL of `prompt`, `completion` | 2,000 rows, 5 MiB, 1,800 s | LoRA adapter (zip) |

Model weights are pinned to exact revisions. [`templates.json`](packages/shared/src/templates.json) is the single source for limits, parameters and prices; the API, the workers and the website all read it.

## Web3 design

### Payment: x402 `upto` with Permit2

A GPU job's cost is only known after it runs, so a fixed-price payment does not fit. x402's `upto` scheme lets the payer sign a **maximum** and the server settle the **actual** amount.

- **Signature:** an EIP-712 Permit2 authorization naming the token, the maximum, the payee, a nonce and a deadline. Signing is free.
- **One-time setup:** the wallet approves USDG for Permit2 once. This is the only transaction the payer sends, and the only time it needs ETH.
- **Settlement:** the facilitator calls the canonical `x402UptoPermit2Proxy`, which moves USDG directly from the payer to the revenue wallet. ExecPod's own contract never touches the funds.
- **Replay protection:** each Permit2 nonce works once. An idempotency key also stops a retried request from creating a second job.
- **Client checks:** the SDK refuses to sign for another network, another token, or more than the caller's `maxUsdg`. USDG and registry addresses are pinned in the SDK, so a bad API cannot swap them.

### Receipts

`ExecPodReceiptRegistry` stores one receipt per job, and a receipt can never be changed:

| Field | Meaning |
|---|---|
| `requester` | wallet that paid |
| `status` | `Completed` or `Timeout` |
| `templateId` | `keccak256("batch-inference@1.0.0")` |
| `inputHash`, `outputHash` | `keccak256` of the exact input and output bytes |
| `paymentTx` | the USDG settlement transaction |
| `durationMs`, `costUsdg` | billed time and amount charged, with the fee included |
| `gpuType` | Runpod GPU pool, for example `AMPERE_24` |
| `recordedAt` | block time, set by the contract |

Anyone can verify a job from public data:

1. The API's job matches the receipt read directly from the chain.
2. `paymentTx` succeeded and moved exactly `costUsdg` from the requester.
3. The output file hashes to `outputHash`, for whoever can read the output.

The [explorer](https://www.execpod.run/explorer), `ep.verifyReceipt()` in the SDK and the `verify_receipt` MCP tool all do this.

### Wallet roles

| Wallet | Does | Holds |
|---|---|---|
| Payer (agent or user) | signs the cap | its own USDG |
| Facilitator | sends the settlement transaction | ETH for gas only |
| Relayer | writes receipts | ETH for gas only |
| Revenue | receives payments | USDG; its key is not needed on the server |
| Registry owner | adds or removes relayers, pauses recording | multisig recommended |

The facilitator and the relayer use separate keys, so a leak of one does not expose the other. The facilitator only accepts USDG payments to the configured revenue wallet.

### Job states

```mermaid
stateDiagram-v2
    [*] --> payment_verified
    payment_verified --> queued
    payment_verified --> failed
    queued --> running
    queued --> failed
    running --> completed
    running --> timeout
    running --> failed
    completed --> settling
    timeout --> settling
    failed --> settling
    settling --> settled
    settling --> settle_failed
    settling --> not_charged : cost is 0
    settle_failed --> settling : retry
    settled --> receipt_recorded
    settled --> receipt_failed
    receipt_failed --> receipt_recorded : retry
    receipt_recorded --> [*]
    not_charged --> [*]
```

`failed` stands for the two internal states `failed_infra` and `failed_user`. Every step is stored in Postgres and safe to repeat, so a restart resumes jobs where they stopped.

## Contracts and addresses

| Contract | Testnet `46630` | Mainnet `4663` |
|---|---|---|
| `ExecPodReceiptRegistry` | [`0xc76f3Ad90627035caAE826E4B961e1843CE1f1A7`](https://explorer.testnet.chain.robinhood.com/address/0xc76f3Ad90627035caAE826E4B961e1843CE1f1A7) | [`0x050d2A7956186bA2A4f3171304F7c9DE9F26acc8`](https://robinhoodchain.blockscout.com/address/0x050d2A7956186bA2A4f3171304F7c9DE9F26acc8) |
| USDG | [`0xec42B212c0A11e67374238Fd2733A4E29104b1d1`](https://explorer.testnet.chain.robinhood.com/address/0xec42B212c0A11e67374238Fd2733A4E29104b1d1) (`MockUSDG`, **no value**) | [`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`](https://robinhoodchain.blockscout.com/address/0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168) |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | same |
| `x402UptoPermit2Proxy` | `0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002` | same |

Both registries and the testnet `MockUSDG` are source-verified on Blockscout.

**`ExecPodReceiptRegistry`** holds no funds: it has no payable functions and no token logic. Only approved relayers can write. A second receipt for the same job reverts. The owner uses OpenZeppelin `Ownable2Step`, can pause recording, and cannot renounce ownership.

**`MockUSDG`** exists because testnet has no official USDG. It copies the real token's 6 decimals and signing domain, and its faucet gives 100 test USDG every 24 hours. The deploy script refuses to deploy it on mainnet.

More in [`contracts/README.md`](contracts/README.md).

## Trust and security

**You can check yourself:** how much you paid, that it was within your cap, which input and output hashes were recorded, and that the receipt has not changed.

**You trust ExecPod for:** running the stated template and model, measuring time honestly, and keeping inputs and outputs private on managed servers (Runpod and Cloudflare R2).

Main protections:

- **Private outputs:** reading an output needs the job's access token or a signature from the paying wallet. Download links expire.
- **Paid before released:** an output becomes available only after its payment settles.
- **Input checks before payment:** size, format, item count and parameters are validated before a wallet is asked to sign.
- **Secrets:** private keys exist only in server environment files. CI scans every change for leaked secrets.
- **Web:** a strict Content-Security-Policy, and outputs are shown only as text.

Please report security problems privately to the maintainer, not in a public issue.

## Use it

### Website

Open the [playground](https://www.execpod.run/playground), connect a wallet on Robinhood Chain and hold some USDG, plus a little ETH for the one-time Permit2 approval. Paid jobs there cost real USDG. To try it for free, use the testnet API below with [test ETH](https://faucet.testnet.chain.robinhood.com) and the SDK's `claimTestUsdg()`. Quotes and receipts work without a wallet.

### MCP server, for agents

`execpod-mcp` gives Claude, Cursor and other MCP clients five tools: `list_templates`, `quote_job`, `run_job`, `get_job_result` and `verify_receipt`. It is on npm as [`execpod-mcp`](https://www.npmjs.com/package/execpod-mcp):

```bash
claude mcp add execpod \
  -e EXECPOD_API_BASE_URL=https://testnet-api.execpod.run -e EXECPOD_CHAIN_ID=46630 \
  -- npx -y execpod-mcp
```

The MCP tab in the [playground](https://www.execpod.run/playground) shows the same command. This setup is read-only. To allow paid jobs, add `EXECPOD_PRIVATE_KEY` for a **dedicated wallet with a small balance**. `MAX_JOB_USDG` (default 0.50) limits each job and `DAILY_CAP_USDG` (default 5.00) limits any 24 hours. See [`packages/mcp`](packages/mcp/README.md).

### TypeScript SDK

```bash
npm install @execpod/sdk viem
```

```ts
import { ExecPodClient } from "@execpod/sdk";
import { privateKeyToAccount } from "viem/accounts";

const ep = new ExecPodClient({
  apiBaseUrl: "https://testnet-api.execpod.run",
  chainId: 46630,
  account: privateKeyToAccount(process.env.EXECPOD_PRIVATE_KEY as `0x${string}`),
});
await ep.ensurePermit2Allowance(); // one-time approval, costs a little ETH

const job = await ep.run({
  templateId: "batch-inference",
  model: "Qwen/Qwen2.5-7B-Instruct",
  input: '{"id":"q1","prompt":"Explain Permit2 in one sentence."}\n',
  maxUsdg: "0.50", // the most this job can cost
  maxSeconds: 300,
});
const done = await ep.waitForJob(job.job_id, { accessToken: job.access_token });
const proof = await ep.verifyReceipt(job.job_id, { accessToken: job.access_token });
console.log(done.cost_usdg, proof.verified);
```

### REST API

The testnet base URL is `https://testnet-api.execpod.run`. Full reference: [REST docs](https://www.execpod.run/docs/rest).

| Endpoint | Purpose |
|---|---|
| `GET /v1/templates` | templates, prices, job fee, limits |
| `POST /v1/quote` | free estimate and worst case |
| `POST /v1/uploads` | upload link for inputs over 256 KB |
| `POST /v1/jobs` | create a job; answers `402`, then `202` once paid |
| `GET /v1/jobs/:id` | status, cost and output link |
| `GET /v1/receipts`, `GET /v1/receipts/:id` | public receipts |
| `GET /v1/stats`, `GET /v1/health` | totals and health |
| `GET /v1/openapi.json` | OpenAPI 3.1 schema |

## Architecture

```mermaid
flowchart LR
    subgraph Clients
        W[Web app]
        S[SDK]
        M[MCP server]
    end
    subgraph Server
        API[API + orchestrator]
        F[x402 facilitator]
        DB[(Postgres)]
        R[(Redis)]
    end
    W & S & M --> API
    API --> F
    API --> DB
    API --> R
    API --> R2[(Cloudflare R2<br/>inputs and outputs)]
    API --> RP[Runpod Serverless GPUs]
    RP --> R2
    F -- settles USDG --> CH{{Robinhood Chain}}
    API -- records receipts --> CH
    CH -- receipt events --> API
```

| Path | What it is | Built with |
|---|---|---|
| [`apps/web`](apps/web) | landing page, playground, explorer, docs | Next.js, wagmi, RainbowKit |
| [`apps/api`](apps/api) | REST API, job orchestrator, receipt indexer | Hono, Drizzle, Postgres, Redis |
| [`apps/facilitator`](apps/facilitator) | verifies and settles x402 payments | Hono, x402, viem |
| [`contracts`](contracts/README.md) | `ExecPodReceiptRegistry`, `MockUSDG` | Solidity, Foundry, OpenZeppelin |
| [`workers`](workers/README.md) | one GPU container per template | Python, Runpod |
| [`packages/shared`](packages/shared) | schemas, prices, templates, ABI, chain config | TypeScript, Zod |
| [`packages/sdk`](packages/sdk/README.md) | TypeScript client | viem, x402 |
| [`packages/mcp`](packages/mcp/README.md) | MCP server | MCP SDK |
| [`deploy`](deploy/README.md) | Docker Compose, backups, health checks | Docker, Caddy |

## Development

You need Node 22+, pnpm 11, [uv](https://docs.astral.sh/uv/) (Python 3.12), [Foundry](https://getfoundry.sh) and Docker. The API tests start their own Postgres in Docker.

```bash
git clone --recurse-submodules <this repository>
pnpm install
pnpm build
```

| Check | Command |
|---|---|
| Types, lint and tests | `pnpm typecheck && pnpm lint && pnpm test` |
| Contracts | `cd contracts && forge test` |
| Workers | `cd workers && uv sync && uv run pytest` |
| Website in a browser | `pnpm --filter @execpod/web build && pnpm --filter @execpod/web e2e` |
| Full paid job on a testnet fork | `cd apps/api && RUN_FORK_TESTS=1 pnpm vitest run test/fork.e2e.test.ts` |
| Full paid job on a mainnet fork | `cd apps/api && RUN_FORK_TESTS=1 pnpm vitest run test/fork.mainnet.e2e.test.ts` |

The fork tests run a job through the real Permit2, `upto` proxy, facilitator, relayer and indexer on a local Anvil copy of the chain, with a simulated GPU worker. The mainnet one pays in real USDG on the copy; nothing is sent to the real chain. Run `forge build` in `contracts` first.

Copy [`.env.example`](.env.example) to `.env` and fill in the placeholders. Never commit a `.env` file or a private key.

## Deployment

The web app runs on Vercel at `www.execpod.run`. The API, facilitator, Postgres and Redis run with Docker Compose on one server, and GPU workers run on Runpod. Backups are copied to a separate R2 bucket every night. See [`deploy/README.md`](deploy/README.md) and [`workers/README.md`](workers/README.md).

Mainnet uses its own database, wallets and server secrets, separate from testnet. For now both share one Runpod key and the same R2 buckets; see [`deploy/README.md`](deploy/README.md#mainnet-stack).

## Status

- [x] Registry and `MockUSDG` deployed and verified on testnet
- [x] Paid testnet jobs completed for all three templates, with on-chain receipts
- [x] Web app, REST API, SDK and MCP server
- [x] Off-server backups with a tested restore
- [x] [`@execpod/sdk`](https://www.npmjs.com/package/@execpod/sdk) and [`execpod-mcp`](https://www.npmjs.com/package/execpod-mcp) published on npm
- [x] Own domain: `www.execpod.run`
- [x] Receipt registry deployed and verified on mainnet
- [x] SDK and MCP server 0.1.1 on npm, with the mainnet registry address
- [x] Mainnet API live at `https://api.execpod.run`
- [x] One paid mainnet job per template, each receipt verified
- [x] Website switched to mainnet
- [ ] Contract audit

The original specification is in [`execpod-dev-brief-v2.md`](execpod-dev-brief-v2.md). Where it differs from the code, the code is right.
