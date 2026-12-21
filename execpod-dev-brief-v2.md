# ExecPod ($EPOD) — Detailed Development Brief (v2)

> **Purpose:** Engineering-ready build brief for **ExecPod (`$EPOD`)**, a serverless pay-per-job GPU runner for AI agents on **Robinhood Chain**, powered by **Modal** serverless GPUs and **x402 USDG** usage-based billing.
>
> **What changed from v1:** adds system architecture, the exact x402 payment mechanism (`upto` scheme over Permit2), a billing formula and charge policy, a job state machine, full API request/response schemas, database schema, per-template worker specs and caps, a hardened contract spec, MCP/SDK tool schemas, security, testing, deployment and per-milestone definitions of done. Landing copy and design system are kept from v1 with small corrections. Section 20 records the founder's decisions; anything marked **[DEFAULT]** is still open and uses that default.

---

## 1. Project Overview

- **Project Name:** ExecPod
- **Token:** `$EPOD` is launched as a token when the project launches. In v1 the product does **not** use it: all job payments are USDG, and the token launch is a separate workstream from this build. Never mix token price or market data into the app's telemetry.
- **One-liner:** Serverless pay-per-job GPU execution for AI agents on Robinhood Chain — pay per GPU second in USDG via x402, verify every run on-chain.
- **Target Chain:**
  - Robinhood Chain Mainnet — `chainId: 4663`, gas token ETH, explorer `https://robinhoodchain.blockscout.com`, public RPC `https://rpc.mainnet.chain.robinhood.com` (rate-limited; use a provider RPC such as Alchemy in production).
  - Robinhood Chain Testnet — `chainId: 46630`, gas token ETH, explorer `https://explorer.testnet.chain.robinhood.com`, public RPC `https://rpc.testnet.chain.robinhood.com`.
- **Payment Asset:** USDG (Global Dollar) `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, **6 decimals**, EIP-712 domain name `"Global Dollar"`, version `"1"` (note: `version()` / `eip712Domain()` are reported to revert, so hard-code the domain). Supports EIP-3009 and EIP-2612.
- **GPU Execution Backend:** Modal (Python serverless GPU functions, per-second billing).
- **Target Users:**
  - AI agent builders and autonomous agents (Claude Code, Cursor, custom MCP agents) needing burst GPU compute without managing pods or SSH.
  - Web3 developers on Robinhood Chain running batch inference, embeddings, or lightweight LoRA fine-tuning on demand.
- **Problem:** Existing GPU marketplaces sell **GPU hours** (rent pods, manage lifecycle, pay for idle). Autonomous agents want completed job outputs with deterministic spending caps.
- **Solution:** `template + input + max_usdg` → Modal GPU function runs a locked, versioned template → exact runtime is metered in ms → only the metered cost is settled in USDG via x402 `upto` (infra failure = `$0`, no settlement tx) → a receipt (input/output hashes, duration, cost, payment tx) is recorded in `ExecPodReceiptRegistry` on Robinhood Chain.
- **Honest Positioning:** Contracts are **unaudited**. Never claim "trustless compute" — ExecPod provides **verifiable execution receipts over managed serverless GPUs (Modal)**. The receipt proves *what ExecPod reported*, not that the computation was correct.

---

## 2. Key Technical Decisions (read first)

These resolve gaps in v1 that would otherwise block implementation.

1. **x402 scheme = `upto` on EVM (Permit2), not `exact`.** `exact` (EIP-3009) signs a fixed amount, so it cannot "authorize a cap, settle actual". The x402 `upto` EVM scheme has the client sign a Permit2 `permitWitnessTransferFrom` for a **ceiling** (`max_usdg`); after the job, the server settles any amount `<= ceiling` through the `x402UptoPermit2Proxy` (`0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002` per spec). Settling `0` sends no transaction and the authorization simply expires.
   - **Verified 2026-12-21 (on-chain `eth_getCode` via the public RPCs):** both contracts already exist on **both** chains, so we deploy neither.
     - Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3`: deployed on 4663 and 46630 (9,152 bytes each, same size as canonical; code differs between chains only by the chain-specific domain separator Permit2 caches at construction). Verified as "Permit2" on the testnet Blockscout; created by the standard CREATE2 deployer `0x4e59…956C`.
     - `x402UptoPermit2Proxy` `0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002`: deployed on 4663 and 46630 with byte-identical code (3,142 bytes), created by the same CREATE2 deployer, and its bytecode points at the canonical Permit2 address. Not source-verified on Blockscout yet (cosmetic; we can verify it ourselves).
     - USDG `0x5fc5…d168` exists on mainnet only (no code on testnet), which matches Decision 10.1: testnet uses our own MockUSDG.
     - Decision 2b (prepaid credit fallback) is therefore not needed. Still to do on testnet: one end-to-end `upto` settlement through the proxy with MockUSDG before mainnet.
   - **Permit2 allowance:** each agent wallet needs a one-time USDG `approve(Permit2, max)`. That costs ETH gas. Because USDG supports EIP-2612, implement the x402 **EIP-2612 gas-sponsoring extension** in our facilitator so agents with zero ETH can still pay. Until that ships, the MCP/SDK must detect a missing allowance (`412 PERMIT2_ALLOWANCE_REQUIRED`) and print a clear one-line fix.
2. **Self-hosted facilitator.** The Coinbase CDP facilitator does not list Robinhood Chain. Ship our own facilitator service (`facilitator/`, or a module inside `api/`) implementing `/verify`, `/settle`, `/supported` per the x402 facilitator spec, with its own ETH-funded hot wallet.
   - **2b. Fallback if `upto` cannot be deployed in time:** prepaid credit model — agent pays a fixed `exact` x402 top-up (e.g. 1 / 5 / 20 USDG) into an off-chain balance, jobs debit per second, unused balance is withdrawable. Only use this if Decision 1 is blocked; it adds custody risk and must be disclosed.
3. **Workers run with no network at all.** Model weights are baked into Modal Volumes at deploy time, inputs are passed as function arguments, and outputs are written to a Modal Volume / returned as bytes. This makes `block_network=True` possible on every GPU function (verify the flag on GPU Functions with the current Modal SDK; Modal's newer Outbound Policies are documented for Sandboxes). The API — not the worker — handles all uploads/downloads.
4. **Billing window = worker handler start → handler end** (`started_at` / `finished_at` measured inside the container with `time.monotonic_ns()`), **including model load from the Volume, excluding Modal queueing and container boot.** Decided. Model load must be shown as its own line (`load_ms` vs `run_ms`) in the quote, the job result and the playground, so users see it before paying. Keep it small: weights on a Modal Volume, `enable_memory_snapshot=True` where supported, and a short `scaledown_window` so back-to-back jobs reuse a warm container and pay no load time.
5. **Hard spend ceiling is enforced by timeout, not by trust.** Effective timeout = `min(max_seconds, template_hard_cap_sec, floor(max_usdg / price_per_sec))`. A job can therefore never meter more than `max_usdg`.
6. **Receipts use milliseconds and carry the payment tx.** `durationMs` (uint32) instead of `durationSec`, plus `paymentTx` (bytes32) so anyone can link a receipt to the USDG transfer.
7. **Hashing = keccak256** over the exact canonical bytes (raw uploaded input bytes; output artifact bytes). Documented so third parties can recompute.
8. **`jobId` is deterministic:** `keccak256(abi.encode(chainId, requester, permit2Nonce))` — unique per payment authorization, prevents replays, and is computable by the client before submission.
9. **Monorepo:** pnpm workspaces + Turborepo, shared Zod schemas/ABI/template constants in `packages/shared`.

---

## 3. System Architecture

```
 Agent (MCP / SDK / Playground)
        │  1. POST /v1/jobs (no payment)  ──► 402 + PaymentRequirements (scheme=upto, amount=max)
        │  2. sign Permit2 ceiling, retry with payment header
        ▼
 ┌──────────────────────── api/ (Hono, Node 22) ────────────────────────┐
 │ validate → rate-limit → facilitator.verify → persist job → spawn     │
 │ poll Modal call → compute cost → facilitator.settle(actual) →        │
 │ upload output to object storage → relayer.recordReceipt              │
 └───────┬──────────────────┬────────────────────┬──────────────────────┘
         │                  │                    │
   Modal GPU functions   Postgres + Redis    facilitator/ (x402 verify/settle,
   (workers/, offline)   (jobs, rate limits)  ETH hot wallet) ──► USDG via Permit2 proxy
                                              relayer (gas-only wallet) ──► ExecPodReceiptRegistry
```

- **web/** Next.js app (landing, playground, explorer, receipt verifier, docs).
- **api/** public REST API; owns orchestration and the job state machine.
- **facilitator/** x402 facilitator (could live in `api/` as a module, but keep a separate signing key).
- **workers/** Modal Python apps, one per template.
- **contracts/** Foundry project.
- **mcp/**, **sdk/** agent distribution.
- **Storage:** S3-compatible object storage (MinIO on the VPS [DEFAULT]; code only uses the S3 API, so moving to Cloudflare R2 later is an env change) for inputs > inline limit and all outputs; pre-signed GET URLs valid 24h; objects retained 7 days [DEFAULT].
- **Database:** Postgres 16 on the VPS via Drizzle ORM. **Redis** 7 on the VPS for rate limits and idempotency locks.

---

## 4. Repository Layout

```
execpod/
├─ apps/
│  ├─ web/                 # Next.js App Router
│  ├─ api/                 # Hono REST API + orchestrator
│  └─ facilitator/         # x402 facilitator (verify/settle/supported)
├─ workers/                # Modal Python (uv / pyproject)
│  ├─ common/              # metering, hashing, result schema
│  ├─ batch_inference.py
│  ├─ embedding.py
│  ├─ light_finetune.py
│  └─ tests/fixtures/
├─ contracts/              # Foundry
│  ├─ src/ExecPodReceiptRegistry.sol
│  ├─ test/ExecPodReceiptRegistry.t.sol
│  └─ script/Deploy.s.sol
├─ packages/
│  ├─ shared/              # zod schemas, template constants, ABI, chain config
│  ├─ sdk/                 # @execpod/sdk  [PACKAGE NAME TBD]
│  └─ mcp/                 # execpod-mcp
├─ .github/workflows/      # lint, typecheck, test, forge test
├─ turbo.json  pnpm-workspace.yaml  .env.example
```

---

## 5. Environment & Configuration

Secrets never enter git (`.env*` in `.gitignore`, only `.env.example` committed). Never print env values in logs, screenshots or recordings.

```env
# ---- web (public) ----
NEXT_PUBLIC_CHAIN_ID=46630                         # 4663 mainnet
NEXT_PUBLIC_RPC_URL=[RPC_URL]
NEXT_PUBLIC_BLOCKSCOUT_URL=[BLOCKSCOUT_URL]
NEXT_PUBLIC_RECEIPT_REGISTRY_ADDRESS=[CONTRACT_ADDRESS]
NEXT_PUBLIC_USDG_ADDRESS=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168   # testnet: our own MockUSDG (Section 10.1)
NEXT_PUBLIC_API_BASE_URL=[API_BASE_URL]
NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=[WALLETCONNECT_PROJECT_ID]
NEXT_PUBLIC_X_URL=[X_URL]
NEXT_PUBLIC_DOCS_URL=[DOCS_URL]
NEXT_PUBLIC_TELEGRAM_URL=[TELEGRAM_URL]

# ---- api (server only) ----
DATABASE_URL=[POSTGRES_URL]
REDIS_URL=[REDIS_URL]
MODAL_TOKEN_ID=[MODAL_TOKEN_ID]
MODAL_TOKEN_SECRET=[MODAL_TOKEN_SECRET]
MODAL_ENVIRONMENT=main
S3_ENDPOINT=http://minio:9000                     # public downloads via https://files.<domain>
S3_BUCKET=execpod-artifacts
S3_ACCESS_KEY_ID=[S3_KEY]
S3_SECRET_ACCESS_KEY=[S3_SECRET]
X402_FACILITATOR_URL=[X402_FACILITATOR_URL]
REVENUE_WALLET_ADDRESS=[REVENUE_WALLET_ADDRESS]    # USDG payTo
RELAYER_PRIVATE_KEY=[RELAYER_PRIVATE_KEY]          # gas-only, calls recordReceipt
PRICE_MARKUP_BPS=1000                              # +10% over Modal list rate (decided)

# ---- facilitator (server only) ----
FACILITATOR_PRIVATE_KEY=[FACILITATOR_PRIVATE_KEY]  # pays settle gas, separate from relayer
UPTO_PERMIT2_PROXY_ADDRESS=0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002
PERMIT2_ADDRESS=0x000000000022D473030F116dDEE9F6B43aC78BA3

# ---- mcp / sdk (agent side) ----
EXECPOD_API_BASE_URL=[API_BASE_URL]
EXECPOD_PRIVATE_KEY=                               # empty = read-only mode
MAX_JOB_USDG=0.50
DAILY_CAP_USDG=5.00
```

---

## 6. Billing, Payment Flow & Charge Policy

### 6.1 Pricing
- Each template declares one GPU class. `price_per_sec_usdg = modal_gpu_rate_per_sec × (1 + PRICE_MARKUP_BPS/10000)`, stored as **integer micro-USDG per second** (6 decimals), published by `GET /v1/templates`. Prices are versioned; a job is billed at the price in effect when its quote/requirements were issued.
- `cost_base_units = ceil(duration_ms × price_per_sec_micro / 1000)`; minimum billable 1s. Capped at the signed ceiling.
- **Margin check at +10%:** the markup must also cover settle gas, receipt gas, storage and $0 infra-failure jobs. Robinhood Chain gas is cheap, but the daily unit-economics job (Section 17) must alert if net margin per job drops below 3%; if it does, add a flat per-job fee (`MIN_JOB_FEE_USDG`, default 0) rather than raising the rate.

### 6.2 x402 `upto` sequence (`POST /v1/jobs`)
1. Client sends job body **without** payment → API validates body and caps, computes `max_amount = max_usdg` in base units, returns **HTTP 402** with `PaymentRequirements`: `scheme: "upto"`, `network: "eip155:<chainId>"`, `asset: USDG`, `amount: max_amount`, `payTo: REVENUE_WALLET_ADDRESS`, `maxTimeoutSeconds: effective_timeout + 600`, `extra.facilitatorAddress`, and `extra.job_id` precomputed.
2. Client signs Permit2 witness authorization for the ceiling and retries with the x402 payment header (use the header names from the current x402 v2 spec/SDK; do not hand-roll).
3. API → `facilitator /verify` (signature, balance ≥ ceiling, Permit2 allowance, deadline, nonce unused). On success, persist job `payment_verified`, return **202** with `job_id` and poll URL.
4. Spawn Modal function with effective timeout (Decision 5).
5. On terminal worker state, compute `cost` per 6.3 → `facilitator /settle(actual)`. `actual = 0` → no tx.
6. If settled > 0 (or policy says record), relayer calls `recordReceipt(...)` with `paymentTx`.
7. Permit2 `deadline` must exceed queue + run + settle time; if settle would occur after the deadline, the job must not start (reject at step 3).

### 6.3 Charge policy

| Outcome | Example | Charged | Receipt on-chain |
|---|---|---|---|
| Rejected before payment | invalid JSON, over size cap, unknown model | $0 (no 402 issued) | No |
| `completed` | normal | metered cost | Yes |
| `timeout` — hit user `max_seconds` or spend ceiling | long prompts | metered cost (= cap) | Yes, `status = timeout` |
| `failed_infra` | Modal error, preemption, OOM within caps, our bug | **$0** | No (logged off-chain only) |
| `failed_user` — only errors that caps cannot pre-validate, e.g. dataset rows tokenizing to zero | rare | $0 [DEFAULT] | No |
| Settlement failure | facilitator tx reverts | job output still delivered; status `settle_failed`, alert ops; retry 3× | After successful retry |

Output for a `completed` job is only released after `settle` returns success or `settlement_pending` with a tx hash.

### 6.4 Job state machine
`awaiting_payment → payment_verified → queued → running → {completed | timeout | failed_infra | failed_user} → settling → {settled | settle_failed | not_charged} → {receipt_recorded | receipt_failed}`
Public `status` exposed by the API collapses this to `queued | running | completed | failed | timeout`, with `settlement_status` and `receipt_status` as separate fields.

---

## 7. Templates & Modal Workers (`workers/`)

### 7.1 Common contract for every worker
- One Modal App per template, deployed with `modal deploy`. Image defined in code (`modal.Image.debian_slim(python_version="3.11").uv_pip_install(...)`), **all package versions pinned**.
- Weights pre-downloaded into a `modal.Volume` by a separate `download_weights` function at deploy time (pinned Hugging Face revision hashes). GPU functions mount the volume read-only and run with `block_network=True`.
- Function signature: `run(job: dict) -> dict`, where `job = {job_id, template_version, params, input_bytes | input_volume_path, timeout_sec}`.
- Output: small outputs (< 4 MB) inline in the return value; larger outputs written to an outputs Volume at `/outputs/<job_id>/`, API copies them to object storage then deletes.
- Return schema (validated by API with Zod):
```json
{
  "job_id": "0x…",
  "template_version": "batch-inference@1.0.0",
  "exit_status": "completed | timeout | failed_infra | failed_user",
  "error_code": null,
  "gpu_type": "L4",
  "started_at": "2026-12-21T12:00:00.123Z",
  "finished_at": "2026-12-21T12:00:12.523Z",
  "duration_ms": 12400,
  "input_hash": "0x…",
  "output_hash": "0x…",
  "output_inline": "…" ,
  "output_volume_path": null,
  "metrics": { "items": 100, "input_tokens": 41230, "output_tokens": 18800 }
}
```
- Internal soft timeout = `timeout_sec - 5s` so the worker can return partial metrics and a clean `timeout` status before Modal's hard kill. Modal hard `timeout` set to the template hard cap; per-job timeouts enforced inside the handler.
- No shell, no `eval`, no user-supplied code, no user-supplied model IDs outside the allowlist, no `trust_remote_code=True`.

### 7.2 Template specs

**Models:** each job uses exactly one model, chosen by the `model` field. v1 ships **one model per template** (marked ★) to keep the 2-week build, image sizes and benchmarks small. The others are the planned v1.1 additions; the API and schemas take a model allowlist from day one so adding one is config + benchmark only.

| | `batch-inference` | `embedding` | `light-finetune` |
|---|---|---|---|
| Version | `1.0.0` | `1.0.0` | `1.0.0` |
| GPU | L4 (24 GB) | L4 | A10G or L40S |
| Engine | vLLM, pinned | sentence-transformers / vLLM embed | HF `transformers` + `peft` (LoRA) |
| Models | ★ Qwen2.5-7B-Instruct. v1.1: Llama-3.1-8B-Instruct (license notice needed), Qwen2-VL-2B-Instruct (vision) | ★ BAAI/bge-large-en-v1.5. v1.1: intfloat/e5-large-v2 | ★ Qwen2.5-1.5B-Instruct. v1.1: Qwen2.5-0.5B-Instruct |
| Input format | JSONL `{"id","prompt"}` (`image_b64` added with the v1.1 vision model) | JSON `{"texts": [...]}` | JSONL `{"prompt","completion"}` |
| Input caps | ≤ 1,000 items, ≤ 2 MB, prompt ≤ 4k tokens | ≤ 10,000 texts, ≤ 8 MB, ≤ 512 tokens each | ≤ 2,000 rows, ≤ 5 MB |
| Params | `max_tokens ≤ 1024`, `temperature 0–2`, `top_p` | `normalize: bool`, `output_format: json \| npy` | `epochs 1–3`, `rank 4–16`, `lr 1e-5–5e-4`, `max_seq_len ≤ 1024` |
| Hard time cap | 600 s | 300 s | 1,800 s |
| Output | JSONL `{"id","completion","finish_reason"}` | JSON vectors or `.npy`, + `dim` | `adapter_model.safetensors` + `adapter_config.json` (zip) + loss curve JSON |
| Determinism note | Use `seed` param; vLLM output is not guaranteed bit-identical across runs | Deterministic within same GPU/version | Seeded; not bit-reproducible |

### 7.3 Quote estimation
`POST /v1/quote` uses a per-template linear model `est_ms = load_ms + per_item_ms × items + per_token_ms × est_tokens` with coefficients measured from benchmark runs (Milestone 1 must produce a benchmark table). Return both `estimated_cost_usdg` and `worst_case_cost_usdg` (= effective timeout × price).

---

## 8. Job API Specification (`apps/api/`)

General rules: JSON, `snake_case`, EIP-55 addresses, amounts as **decimal strings in USDG** (e.g. `"0.0248"`) plus `_base_units` integer strings where precision matters, timestamps ISO-8601 UTC. Version prefix `/v1`. All errors use one shape:

```json
{ "error": { "code": "INPUT_TOO_LARGE", "message": "Input is 3.1 MB; batch-inference allows 2 MB.", "details": {} } }
```

Error codes: `INVALID_REQUEST`, `UNKNOWN_TEMPLATE`, `MODEL_NOT_ALLOWED`, `INPUT_TOO_LARGE`, `PARAM_OUT_OF_RANGE`, `MAX_USDG_TOO_LOW`, `PAYMENT_REQUIRED`, `PAYMENT_INVALID`, `INSUFFICIENT_USDG`, `PERMIT2_ALLOWANCE_REQUIRED`, `RATE_LIMITED`, `JOB_NOT_FOUND`, `CAPACITY_UNAVAILABLE`, `INTERNAL`.

### `GET /v1/templates` (free)
```json
{ "templates": [ {
  "template_id": "batch-inference", "version": "1.0.0", "gpu_type": "L4",
  "price_per_sec_usdg": "0.000300", "price_per_sec_base_units": "300",
  "hard_cap_sec": 600, "max_input_bytes": 2097152, "max_items": 1000,
  "models": ["Qwen/Qwen2.5-7B-Instruct", "..."], "params_schema": { "...JSON Schema..." }
} ], "chain_id": 4663, "usdg_address": "0x5fc5…d168", "registry_address": "0x…" }
```

### `POST /v1/quote` (free)
Request: `{ "template_id", "model", "params", "input" | "input_url" | "input_size_bytes"+"item_count", "max_seconds" }`
Response: `{ "valid": true, "estimated_duration_sec", "estimated_cost_usdg", "worst_case_cost_usdg", "effective_timeout_sec", "gpu_type", "price_per_sec_usdg", "quote_id", "expires_at" }`. Quotes are informational; the price is locked at 402 issuance.

### `POST /v1/uploads` (free, rate-limited)
For inputs larger than 256 KB: returns a pre-signed PUT URL and `input_ref`. Upload expires after 1h if unused.

### `POST /v1/jobs` (paid, x402 `upto`)
Request:
```json
{ "template_id": "batch-inference", "model": "Qwen/Qwen2.5-7B-Instruct",
  "params": { "max_tokens": 256, "temperature": 0.2 },
  "input": "<inline JSONL ≤256KB>" , "input_ref": null,
  "max_usdg": "0.50", "max_seconds": 120,
  "idempotency_key": "uuid-v4" }
```
- No payment header → `402` with requirements (Section 6.2).
- Valid payment → `202 { "job_id", "status": "queued", "poll_url": "/v1/jobs/<id>", "max_usdg", "effective_timeout_sec" }`.
- Same `idempotency_key` + same wallet within 24h returns the original job, never a second charge.

### `GET /v1/jobs/:job_id`
```json
{ "job_id", "template_id", "template_version", "requester", "status": "completed",
  "settlement_status": "settled", "receipt_status": "recorded",
  "gpu_type", "duration_sec": 12.4, "duration_ms": 12400,
  "cost_usdg": "0.0248", "max_usdg": "0.50",
  "output_inline": null, "output_url": "https://…(signed, 24h)",
  "input_hash", "output_hash", "payment_tx", "receipt_tx",
  "error": null, "created_at", "started_at", "finished_at" }
```
Output fields are only present to the requester (signed-message auth, see 8.1) or when `output_visibility = public` [DEFAULT: private]. Status/cost/hashes are public.

### `GET /v1/receipts` and `GET /v1/receipts/:job_id`
List: query `template_id`, `requester`, `cursor`, `limit ≤ 100`. Item: `job_id, template_id, template_version, requester, gpu_type, duration_ms, cost_usdg, input_hash, output_hash, payment_tx, receipt_tx, recorded_at, blockscout_url`.

### `GET /v1/stats`
`{ "completed_jobs", "total_gpu_seconds", "total_usdg_settled", "active_templates" }` computed from the indexed on-chain events (not the DB) so landing telemetry matches the chain.

### 8.1 Auth, limits, CORS
- No accounts. Requester identity = payer address from the verified payment. Fetching private outputs requires an EIP-191 signature `ExecPod output access <job_id> <timestamp>` (valid 5 min) or the short-lived `access_token` returned in the 202.
- Rate limits (Redis sliding window) [DEFAULT]: free endpoints 60 req/min/IP; `POST /v1/jobs` 10/min and 3 concurrent jobs per wallet, 30/min per IP; global concurrent-job ceiling per template (`MAX_CONCURRENCY`, default 10) → `CAPACITY_UNAVAILABLE` (503) before any payment is verified.
- CORS: allow the web origin and `*` for read-only GETs.

### 8.2 Indexer
A small loop (in `api/`) tails `JobReceiptRecorded` events via `viem` `watchContractEvent` with block-range backfill on start, writing to `receipts_index`. Explorer and `/v1/stats` read from this table.

---

## 9. Database Schema (Postgres, Drizzle)

```sql
jobs(
  job_id bytea primary key, template_id text, template_version text, model text,
  requester bytea, idempotency_key uuid, params jsonb,
  input_ref text, input_hash bytea, input_bytes int,
  max_usdg_base bigint, price_per_sec_base bigint, effective_timeout_sec int,
  permit2_nonce numeric, payment_payload jsonb,          -- signature kept for settle only
  state text, public_status text, error_code text,
  modal_call_id text, gpu_type text,
  started_at timestamptz, finished_at timestamptz, duration_ms int,
  cost_base bigint, output_ref text, output_hash bytea,
  payment_tx bytea, receipt_tx bytea,
  created_at timestamptz default now(), updated_at timestamptz,
  unique(requester, idempotency_key)
);
job_events(id bigserial, job_id bytea, from_state text, to_state text, at timestamptz, detail jsonb);
receipts_index(job_id bytea primary key, block_number bigint, log_index int, tx_hash bytea, ...event fields);
price_versions(template_id text, version int, price_per_sec_base bigint, valid_from timestamptz);
daily_spend(requester bytea, day date, spent_base bigint);   -- server-side mirror of agent caps
```
State transitions only via one function `transition(job_id, from, to)` with optimistic locking; every transition logs to `job_events`. A recovery worker on boot resumes jobs stuck in `running` / `settling` by checking the Modal call and facilitator.

---

## 10. Smart Contract (`contracts/src/ExecPodReceiptRegistry.sol`)

- **Zero custody:** no `payable`, no token transfers, no `receive`/`fallback`. Payments happen via Permit2 directly from payer to `REVENUE_WALLET_ADDRESS`.
- **Access control:** `Ownable2Step` owner (multisig recommended) can `setRelayer(address)` (supports a set of relayers for key rotation) and `pause()/unpause()` recording. Only relayers call `recordReceipt`.
- **Immutability:** receipts are write-once; no update or delete.

```solidity
// SPDX-License-Identifier: MIT
// NOTICE: Unaudited minimal receipt registry. Holds zero user funds.
pragma solidity ^0.8.24;

interface IExecPodReceiptRegistry {
    enum JobStatus { None, Completed, Timeout }

    struct Receipt {
        address requester;     // slot 1 (20) + status(1) + recordedAt(8)
        JobStatus status;
        uint64  recordedAt;
        bytes32 templateId;    // keccak256("batch-inference@1.0.0")
        bytes32 inputHash;     // keccak256(raw input bytes)
        bytes32 outputHash;    // keccak256(output artifact bytes)
        bytes32 paymentTx;     // USDG settlement tx hash
        uint32  durationMs;
        uint96  costUsdg;      // 6-decimal base units
        bytes32 gpuType;       // bytes32("L4")
    }

    event JobReceiptRecorded(
        bytes32 indexed jobId, address indexed requester, bytes32 indexed templateId,
        JobStatus status, bytes32 inputHash, bytes32 outputHash, bytes32 paymentTx,
        uint32 durationMs, uint96 costUsdg, bytes32 gpuType
    );
    event RelayerUpdated(address indexed relayer, bool allowed);

    error NotRelayer();
    error DuplicateJob(bytes32 jobId);
    error InvalidReceipt();

    function recordReceipt(bytes32 jobId, Receipt calldata r) external;
    function receipts(bytes32 jobId) external view returns (Receipt memory);
    function exists(bytes32 jobId) external view returns (bool);
    function setRelayer(address relayer, bool allowed) external;
}
```

Validation in `recordReceipt`: `requester != 0`, `templateId != 0`, `status != None`, `durationMs > 0`; `recordedAt` set by contract (`block.timestamp`), ignoring caller value.

**Foundry tests** (`contracts/test/ExecPodReceiptRegistry.t.sol`):
- records a valid receipt, emits event with exact args, getter returns identical struct
- reverts `DuplicateJob` on second write; `NotRelayer` for non-relayer; `InvalidReceipt` for zero fields
- relayer add/remove by owner only; two-step ownership transfer
- paused state blocks recording
- contract holds no ETH: sending ETH reverts
- fuzz: arbitrary receipts round-trip; invariant: count of receipts == count of events
- gas snapshot (`forge snapshot`) committed

**Deploy:** `script/Deploy.s.sol` (owner, initial relayer from env) → testnet, then mainnet; verify with `forge verify-contract --verifier blockscout --verifier-url <BLOCKSCOUT>/api`. Record addresses in `packages/shared/src/addresses.ts`.

### 10.1 Testnet token: `MockUSDG` (`contracts/src/MockUSDG.sol`, testnet only)

There is no official USDG on Robinhood Chain Testnet (46630): the official faucets give test ETH only, and Blockscout shows dozens of unofficial "USDG" mocks deployed by other teams. Do not depend on any of them. Deploy our own:
- OpenZeppelin `ERC20` + `ERC20Permit` (EIP-2612) + EIP-3009 `transferWithAuthorization`, **6 decimals**, name `"Global Dollar"`, symbol `"USDG"`, EIP-712 version `"1"` — same domain as mainnet so signing code is identical across networks.
- `faucet()` mints 100 USDG to the caller, once per 24h per address; owner `mint()` for tests.
- Label it `Test only, no value` in name/description of the Blockscout verification and in the UI network badge.
- Playground on testnet shows a `Get test USDG` button that calls `faucet()`. Test ETH comes from the official faucet (`https://faucet.testnet.chain.robinhood.com`) or Alchemy's Robinhood testnet faucet.

---

## 11. MCP Server & SDK

### 11.1 SDK (`packages/sdk`)
```ts
const ep = new ExecPodClient({ apiBaseUrl, account /* viem Account, optional */, chainId });
await ep.listTemplates();
await ep.quote({ templateId, model, params, input, maxSeconds });
const job = await ep.run({ templateId, model, params, input, maxUsdg, maxSeconds }); // handles 402 + Permit2 signing
await ep.waitForJob(job.jobId, { timeoutMs });
await ep.getJob(jobId);
await ep.verifyReceipt(jobId); // reads chain via viem, compares to API, recomputes output hash from downloaded artifact
await ep.ensurePermit2Allowance(); // one-time approve (or 2612 sponsored path)
```
Uses the official x402 client library for payment construction where it supports `upto`; otherwise implements the spec exactly and has a test against the facilitator.

### 11.2 MCP server (`packages/mcp`, `npx -y execpod-mcp`, stdio transport)

| Tool | Wallet | Input schema (summary) | Returns |
|---|---|---|---|
| `list_templates` | no | — | templates, prices, caps |
| `quote_job` | no | `template_id, model, params, input \| input_path, max_seconds` | estimate + worst case |
| `run_job` | yes | quote fields + `max_usdg`, `wait: bool` | `job_id`, status, and result if `wait` |
| `get_job_result` | no (yes for private output) | `job_id`, `save_to?` | status, cost, output (or path written) |
| `verify_receipt` | no | `job_id` | on-chain vs API comparison, `verified: bool` |

Guardrails:
- `run_job` refuses if `max_usdg > MAX_JOB_USDG` or `today_spent + max_usdg > DAILY_CAP_USDG` (rolling 24h, ledger at `~/.execpod/spend.json`, counts the **ceiling** at authorization time and is corrected down to actual after settlement).
- No `EXECPOD_PRIVATE_KEY` → `run_job` is not registered at all (read-only mode) and the server logs one line explaining how to enable.
- Never log the private key, signatures or full inputs. `input_path` reads are limited to files under the working directory.
- Example config snippets for Claude Code (`claude mcp add execpod -- npx -y execpod-mcp`) and Cursor (`mcp.json`) included in README and `/docs`.

---

## 12. Frontend App Routes (`apps/web/`)

Routes: `/` (landing), `/playground`, `/explorer`, `/receipts/[jobId]`, `/docs`. All read-only features work without a wallet.

- **Shared:** chain config for 4663/46630 via `defineChain` in `packages/shared`; RainbowKit [DEFAULT]; React Query for API; Zod-validated responses; all amounts formatted from base units with `formatUnits(x, 6)`.
- **`/playground`:** template selector → model selector (allowlist from API) → sample input / paste / file drop (client-side size + item count check) → `max_usdg`, `max_seconds` → live quote (debounced 400 ms) → tabs: cURL, SDK (TS), MCP tool call → **Run Paid Job**. Paid flow steps shown as a 4-step tracker: `Check allowance → Sign USDG cap → Running on Modal GPU → Settled + receipt`. Handles states `disconnected`, `wrong_network`, `needs_allowance`, `pending_signature`, `pending_tx`, `running`, `success`, `error`. Success panel shows `cost_usdg` vs `max_usdg` (unused amount "never charged"), output preview (first 20 lines / vector dims / loss chart) + download, receipt and payment tx links.
- **`/explorer`:** server-side paginated from `/v1/receipts`, 25 rows/page, filter + search, auto-refresh every 15s, copy buttons, status column (`completed` / `timeout`).
- **`/receipts/[jobId]`:** three checks with pass/fail rows: (1) API record matches on-chain struct field by field, (2) `paymentTx` exists on Blockscout and transfers `costUsdg` USDG from requester, (3) optional "Recompute output hash" button that downloads the artifact (if accessible) and hashes it client-side with keccak256.
- **`/docs`:** MDX pages: Quickstart (MCP), SDK, REST reference (generated from the Zod schemas → OpenAPI 3.1 via `zod-openapi`, also served at `/v1/openapi.json`), Billing & charge policy (Section 6.3 table verbatim), Receipts & verification, Contract (address, ABI, unaudited notice), Limits.
- **SEO/meta:** OG image (plain, typographic), `robots.txt`, sitemap. No analytics that fingerprint wallets [DEFAULT: privacy-friendly analytics only].

## 13. Landing Page Structure & Final Copy

> Copy is unchanged from v1 except where marked *(v2)*. Telemetry tiles bind to `GET /v1/stats`.

Build the landing page at `/` with the exact section sequence below. Keep copy short, direct, and technical. **One primary CTA** across the page: `Launch Playground` (plus `Connect Wallet` in the app header).

### Section 1: Header / Navigation
- **Left:** `ExecPod` wordmark (clean monospace or geometric sans, no stock 3D icon).
- **Center Links:** `Playground`, `Receipt Explorer`, `Templates`, `Docs`
- **Right:** Single primary button `Launch Playground` (routes to `/playground`) + subtle network badge (`Robinhood Chain`).

### Section 2: Hero
- **Eyebrow (mono, subtle):** `SERVERLESS GPU FOR AI AGENTS · ROBINHOOD CHAIN`
- **H1:** `Pay per GPU second. Never rent idle pods.`
- **Subheadline:** `ExecPod runs locked AI compute templates on Modal serverless GPUs. Agents authorize a USDG cap via x402, pay only for exact seconds used, and get an on-chain receipt hash.`
- **Primary CTA:** `Launch Playground` → `/playground`
- **Secondary link (text/outline, muted):** `View Receipt Explorer` → `/explorer`
- **Right/Below visual:** Clean, terminal-style code block showing the real one-line MCP install and a live-style `POST /v1/jobs` request/response preview (clearly labeled as example payload):
  ```bash
  npx -y execpod-mcp
  ```
  ```json
  {
    "template_id": "batch-inference",
    "max_usdg": "0.50",
    "status": "completed",
    "duration_sec": 12.4,
    "cost_usdg": "0.0248",
    "receipt_tx": "0x..."
  }
  ```

### Section 3: How It Works (4-Step Horizontal Grid)
- **Heading:** `How execution works`
- **Step 01 — Quote (Free):** `Call /v1/quote with a template and payload size to estimate runtime and worst-case USDG cost.`
- **Step 02 — Authorize Cap (x402):** `Submit /v1/jobs with max_usdg. Your agent wallet authorizes up to that cap in USDG via x402.`
- **Step 03 — Serverless Run (Modal):** `A locked Modal GPU container boots, runs the job with network egress blocked, meters exact duration, and terminates.`
- **Step 04 — Settle & Verify:** `Only actual GPU seconds are settled. Infra errors charge $0. Input/output hashes and cost are written to ExecPodReceiptRegistry.`

### Section 4: Built-in Templates (v1 Locked Scope)
- **Heading:** `Three locked templates. Zero arbitrary code risk.`
- **Subcopy:** `v1 restricts execution to audited, versioned Modal containers to prevent crypto-mining and sandbox abuse.`
- **Card 1 — `batch-inference`**
  - *Input:* `JSONL prompt array, model ID (Llama / Qwen / small vision), max_tokens, temperature.`
  - *Output:* `JSONL completions + token and item counts.`
- **Card 2 — `embedding`**
  - *Input:* `JSON array of texts + embedding model ID (BGE / E5).`
  - *Output:* `Vector array (JSON or compressed .npy URL) + vector dimensions.`
- **Card 3 — `light-finetune`**
  - *Input:* `Size-capped JSONL dataset, base model ID, LoRA config (epochs, rank, lr).`
  - *Output:* `LoRA adapter weights URL/CID + training loss metrics under strict VRAM and time caps.`

### Section 5: Billing & Receipt Mechanics
- **Heading:** `Exact per-second metering`
- **3-column technical breakdown:**
  - **No Idle Spend:** `Containers scale to zero between jobs. You pay only for started_at to finished_at GPU time.`
  - **Failed Infra = $0:** `If a Modal worker errors or times out due to infrastructure failure, settlement is skipped and $0 USDG is charged.`
  - **Zero Fund Custody:** `ExecPodReceiptRegistry stores only job hashes, duration, and settled cost. The contract never holds user deposits. (Unaudited)`

### Section 6: Live Protocol Stats (Strict Real-Data Placeholders)
- **Heading:** `Network telemetry`
- **4 metric tiles (bind to live API/contract; render `—` until connected, NEVER fake numbers):**
  - `Completed Jobs` → `[LIVE_COMPLETED_JOBS]` (fallback: `—`)
  - `Total GPU Seconds` → `[LIVE_GPU_SECONDS]` (fallback: `—`)
  - `Total USDG Settled` → `[LIVE_USDG_SETTLED]` (fallback: `—`)
  - `Active Templates` → `3` (`batch-inference`, `embedding`, `light-finetune`)

### Section 7: (removed)
- No public build roadmap on the landing page (founder decision). The internal plan stays in Section 18.

### Section 8: FAQ
- **Q: Do I need to manage GPU pods or SSH?**
  `No. You send a template ID, input payload, and max_usdg cap. Modal boots the GPU for that job and shuts it down immediately after.`
- **Q: What happens if a job uses less than my max_usdg cap?**
  `Only the exact GPU seconds consumed are settled. Unused authorization is never charged.`
- **Q: What if the worker crashes?**
  `Infrastructure or worker failures settle at $0 USDG.`
- **Q: Is the compute trustless?**
  `No. GPUs run on managed Modal serverless infrastructure. ExecPod writes verifiable execution receipts (input hash, output hash, duration, cost) to Robinhood Chain. Smart contracts are currently unaudited.`
- **Q: Can I test without connecting a wallet?**
  `Yes. Both the Browser Playground (quotes and API/MCP snippets) and the Live Receipt Explorer work in read-only mode without a wallet.`

- **Q: Does my agent wallet need ETH for gas?** *(v2)*
  `Only for a one-time USDG approval to Permit2, unless gas-sponsored approval is enabled. Job payments themselves are settled by the ExecPod facilitator.`
- **Q: How do I verify a receipt?** *(v2)*
  `Open /receipts/<job_id>. It compares the API record with ExecPodReceiptRegistry on Robinhood Chain and links the USDG payment transaction.`

### Section 9: Footer
- Left: `ExecPod ($EPOD) · Robinhood Chain · Unaudited smart contracts`
- Right links (placeholders): `[X]([X_URL])`, `[Docs]([DOCS_URL])`, `[Telegram]([TELEGRAM_URL])`, `[Blockscout]([BLOCKSCOUT_URL]/address/[CONTRACT_ADDRESS])`

---

## 14. Design System (Strict Clean Web3 — Zero LARP, Zero AI Slop)

Follow these visual rules without exception:

- **Color Palette (Strict & Limited):**
  - Background primary: `#0A0A0A`
  - Surface / cards: `#111111`
  - Borders: `1px solid #222222` (hover `#333333`)
  - Primary text: `#F5F5F5`
  - Secondary / muted text: `#8A8A8A`
  - Single brand accent: **Signal Green `#22C55E`** (hover `#16A34A`, subtle tint `rgba(34, 197, 94, 0.10)` for active/verified badges only).
  - Status colors only where functional: amber `#F59E0B` for `pending/wrong_network`, red `#EF4444` for `error/failed`.
  - **FORBIDDEN:** Purple-blue gradients, neon outer glows, pervasive glassmorphism, mesh blobs, animated particle backgrounds.
- **Typography:**
  - UI & Headings: `Inter` or `Geist` (tight tracking on headings, clear size hierarchy).
  - Numbers, GPU seconds, USDG amounts, addresses, hashes, and code: `JetBrains Mono` or `Geist Mono` with `tabular-nums`.
- **Layout & Spacing:**
  - Generous whitespace, crisp CSS grid, `1px` borders, small-to-medium border radius (`6px`–`8px`).
  - Mobile-first responsiveness; accessible contrast ratios (`>= 4.5:1`) and visible keyboard focus rings.
- **Content Integrity:**
  - **STRICTLY FORBIDDEN:** Fake metrics (`$10B TVL`, `1M+ agents`, `99.999% uptime`), fake testimonials, fake partner/investor logos, emojis in headings, stock 3D orbs/robots/brains, generic AI hero illustrations, empty marketing fluff (`"Revolutionizing the future of decentralized AI"`, `"Unleash the power of"`).
  - Use real API/contract data or explicit `—` / `[PLACEHOLDER]` states.
- **Animation:** Subtle `framer-motion` transitions only (150–200ms opacity/small translateY). No bouncing icons or heavy scroll-jacking.
- **Aesthetic Reference:** Clean, utilitarian precision inspired by **Linear, Vercel, Morpho, Hyperliquid, and Uniswap** (never copy their brand assets or code).

---

---

## 15. Security & Abuse Controls

- **Keys:** three separate hot wallets — facilitator (settle gas), relayer (receipt gas), revenue (receives USDG; ideally a multisig/cold address, never a hot key on the server). Keep minimal ETH in hot wallets; alert below threshold. Contract owner = multisig.
- **Secrets:** Vercel env for the frontend; on the VPS, a root-owned `/opt/execpod/.env` (mode 600) loaded by Docker Compose, never baked into images or logged. Pino logger with redaction for `authorization`, payment headers, `*_KEY`, `*_SECRET`.
- **Payment safety:** settle amount computed server-side only, asserted `<= signed ceiling` before calling facilitator; nonce reuse checked in DB and on-chain; reject authorizations whose deadline < `now + effective_timeout + 600s`.
- **Worker isolation:** no network, allowlisted models and params, `trust_remote_code=False`, pinned images, read-only weights volume, per-job output dir cleaned after copy.
- **Input safety:** strict JSON/JSONL parsing with size limit before parse; reject NaN/huge numbers; images limited to PNG/JPEG ≤ 2 MB each, decoded with Pillow `MAX_IMAGE_PIXELS` set.
- **Abuse:** rate limits (8.1), concurrency ceilings, Modal spend alert + hard monthly budget in Modal workspace settings, kill switch env `JOBS_ENABLED=false` returning 503 before payment.
- **Content:** outputs are private by default and expire in 7 days; Terms + acceptable-use page linked in footer (no illegal content generation; model licenses apply — Llama community license notice).
- **Frontend:** CSP headers, no `dangerouslySetInnerHTML` for outputs (render as text), Blockscout links built from validated hex only.

---

## 16. Testing Strategy

| Layer | Tooling | Must cover |
|---|---|---|
| Contracts | Foundry unit + fuzz + invariant | Section 10 list, ≥ 95% line coverage |
| Workers | `pytest` + `modal run` on fixtures | each template: happy path, timeout path, malformed-after-validation path, metering returns monotonic `duration_ms`, hashes match recomputation |
| API | Vitest + Testcontainers (Postgres, Redis) + mocked Modal + mocked facilitator | every state transition, charge policy table rows, idempotency, rate limits, 402 shape, settle ≤ ceiling assertion |
| Facilitator | Vitest against an Anvil fork of Robinhood testnet (or local Anvil with Permit2 + proxy deployed) | verify/settle happy path, expired deadline, reused nonce, insufficient allowance, settle 0 → no tx |
| SDK/MCP | Vitest; MCP inspector smoke test | read-only mode without key, caps enforcement, 412 allowance message |
| Web | Playwright | landing renders with `—` telemetry when API down, playground read-only quote flow, wrong-network banner, explorer empty state, 375px no horizontal scroll, axe accessibility check |
| E2E | scripted on testnet, then mainnet | 1 paid job per template through MCP → receipt verified on Blockscout |

CI (GitHub Actions): `pnpm lint`, `pnpm typecheck`, `pnpm test`, `forge test`, `forge fmt --check`, `ruff` + `pytest` for workers. Mainnet deploy jobs are manual-only.

---

## 17. Deployment & Operations

- **web:** Vercel (decided). Preview deploys per PR; production env points at the VPS API.
- **Everything else on a VPS (decided):** one Ubuntu 24.04 VPS (start at 4 vCPU / 8 GB RAM / 160 GB SSD) running Docker Compose with: `api`, `facilitator`, `indexer` (can be a process inside `api`), `postgres`, `redis`, `minio`, and `caddy` as reverse proxy with automatic HTTPS (`api.<domain>`, `files.<domain>`). Only one `facilitator` instance runs, with a DB advisory lock so only one settle happens at a time.
- **VPS hardening:** SSH keys only, root login off, `ufw` allowing 22/80/443 only, fail2ban, unattended security upgrades; Postgres/Redis/MinIO bound to the internal Docker network, never exposed publicly.
- **Backups:** nightly `pg_dump` + MinIO bucket sync to an off-server location (e.g. another provider's object storage), 14-day retention; test a restore before mainnet.
- **Deploys:** GitHub Actions builds images, pushes to GHCR, then SSHes to the VPS and runs `docker compose pull && docker compose up -d`; DB migrations run as a one-off container before the API restarts.
- **Monitoring:** uptime check on `/v1/health`, disk/CPU alerts, container restart policy `unless-stopped`.
- **GPU workers:** stay on Modal (the VPS has no GPU).
- **workers:** `modal deploy workers/<template>.py` from CI with a dedicated Modal environment per network (`testnet`, `mainnet`).
- **Environments:** `local` (Anvil + Modal dev env), `testnet` (46630), `mainnet` (4663). Separate DBs, buckets, wallets and Modal environments.
- **Observability:** Sentry (web, api), structured JSON logs, metrics: jobs by status, p50/p95 queue and run time, settle latency, settle failures, receipt failures, hot-wallet ETH balances, Modal spend vs USDG revenue per day. Alerts to Telegram/Slack [TBD].
- **Runbooks** (in `docs/runbooks/`): stuck job, settle failure, relayer out of gas, Modal outage (flip `JOBS_ENABLED`), key rotation (add new relayer → remove old).
- **Unit economics check:** daily job compares Modal billed cost per job (from Modal usage API/dashboard export) with metered cost to detect under-billing (cold start/model load not captured).

---

## 18. Milestones & Definitions of Done (2 weeks)

| Days | Deliverable | Done when |
|---|---|---|
| 0 (prep) | Accounts & facts | Modal workspace + budget cap, VPS provisioned with Docker Compose stack (Postgres, Redis, MinIO, Caddy) and DNS, WalletConnect ID, 3 wallets funded with testnet ETH, MockUSDG deployed on 46630, Permit2 + `upto` proxy presence on 46630/4663 confirmed or deployed |
| 1–3 | Workers | 3 templates deployed to Modal testnet env, run offline with `block_network`, return schema-valid results, benchmark table (load ms, per-item ms) committed, quote coefficients set |
| 4–6 | API + facilitator | All endpoints live on testnet; full 402 → verify → run → settle(actual) loop works with a real testnet wallet; charge policy tests green; settle 0 on forced infra failure verified (no tx) |
| 7–9 | Contract | Registry deployed + verified on testnet and mainnet; relayer recording receipts; indexer populating `/v1/receipts` and `/v1/stats` |
| 10–12 | Agent + web | MCP + SDK published (npm), landing + playground + explorer + receipt verifier + docs on Vercel against testnet; Playwright suite green |
| 13–14 | Mainnet proof | Switch to 4663: 1 paid job per template via MCP, each with payment tx + receipt tx linked on Blockscout; proof log `docs/proof/mainnet.md` lists job IDs, costs, tx hashes; landing telemetry shows real numbers |

---

## 19. Acceptance Criteria

- [ ] `pnpm build`, `pnpm typecheck` (`tsc --noEmit` in every TS package) and `pnpm lint` pass with zero errors.
- [ ] Wallet connect via wagmi + viem + RainbowKit, with explicit UI for `disconnected`, `wrong_network`, `needs_allowance`, `pending_signature`, `pending_tx`, `running`, `success`, `error`.
- [ ] Playground quote/snippets and Receipt Explorer work with no wallet connected.
- [ ] Zero `lorem ipsum`, fake metrics, testimonials, partner logos, emojis in headings, purple-blue gradients or neon glows. Telemetry shows `—` until live data exists.
- [ ] 375px layout with no horizontal overflow; visible focus rings; Lighthouse Accessibility ≥ 95 and Performance ≥ 90 on landing (mobile).
- [ ] 3 locked templates on Modal with no network, hard timeouts, ms metering, allowlisted models; no arbitrary code path exists.
- [ ] API uses x402 `upto`; settled amount ≤ signed ceiling in every test; infra failure produces no settlement tx; idempotency prevents double charge.
- [ ] Registry holds zero funds, only relayers can write, duplicates revert, all Foundry tests pass, verified on Blockscout, **unaudited** notice in UI, docs and contract header.
- [ ] Receipt verifier shows matching API vs on-chain data and links the USDG payment tx.
- [ ] MCP runs read-only without a key; enforces `MAX_JOB_USDG` and `DAILY_CAP_USDG` in paid mode.
- [ ] No secrets, keys or `.env` files committed or logged; `gitleaks` CI step passes.
- [ ] Mainnet proof log completed (Milestone 13–14).

---

## 20. Founder Decisions (answered 2026-12-21) and Remaining Questions

Decided:
1. `$EPOD` launches as a token alongside the project. Decided: the token has **no role in the v1 app**; jobs are paid in USDG only. Token utility can be considered for v1.1.
2. Markup is **+10%** over Modal's per-second GPU rate (`PRICE_MARKUP_BPS=1000`).
3. Model load time inside the container **is billed**, shown as its own line; queue and container boot are not.
4. Jobs that hit the user's own `max_seconds` or spend cap pay for the time used, up to the cap.
5. Testnet uses our own `MockUSDG` (Section 10.1).
6. One model per template in v1 (★ in Section 7.2); the rest follow in v1.1.
7. Hosting: frontend on Vercel, all other services on a VPS (Section 17).

Still open (defaults apply):
- Output privacy: private by default, 7-day retention. [DEFAULT]
- Account ownership for Vercel, VPS, Modal and domain. [DEFAULT: founder owns all]
- Brand assets: domain, npm scope, X/Telegram links.

---

## 21. Ready-to-Paste Prompt for Claude

```text
Read the attached ExecPod ($EPOD) development brief v2 carefully and build it in phases.

Before writing code:
1. List unfilled placeholders ([RPC_URL], [CONTRACT_ADDRESS], [API_BASE_URL], [BLOCKSCOUT_URL], [WALLETCONNECT_PROJECT_ID], storage/DB URLs, social links) and use .env.example placeholders so everything builds locally.
2. Confirm the monorepo layout in Section 4 (pnpm + Turborepo).
3. Verify the remaining Day-0 facts in Section 2 (Permit2 and the upto proxy were already confirmed on 4663/46630 on 2026-12-21; re-check with eth_getCode only; Modal block_network on GPU functions, current x402 header names) against current docs and report anything that differs before building on it.
4. Follow the decisions in Section 20; apply [DEFAULT] choices for anything still open.

Build order (stop for my confirmation between phases):
- Phase 1: packages/shared + Modal workers (Section 7) with benchmarks.
- Phase 2: facilitator + API + DB + indexer (Sections 6, 8, 9) on testnet.
- Phase 3: ExecPodReceiptRegistry + MockUSDG (testnet) + Foundry tests + deploy scripts (Section 10).
- Phase 4: SDK + MCP (Section 11).
- Phase 5: web — landing (Section 13 copy), playground, explorer, receipt verifier, docs (Section 12), design system (Section 14).
- Phase 6: mainnet proof run (Section 18, days 13–14).

Non-negotiable rules:
- Payment = x402 `upto` (Permit2). Settled amount must never exceed the signed ceiling; infra failures settle $0.
- Workers run only the 3 locked templates, offline, with allowlisted models. No arbitrary code or shell.
- Registry is zero-custody and labeled unaudited everywhere.
- Strict Section 14 design system; no fake data anywhere.
- Check every item in Section 19 at the end of each phase and report results honestly, including failures.
```
