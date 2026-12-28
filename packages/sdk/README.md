# @execpod/sdk

Website: [execpod.run](https://www.execpod.run) · Docs: [execpod.run/docs](https://www.execpod.run/docs) · X: [@execpod_run](https://x.com/execpod_run)

TypeScript client for ExecPod: run one of three locked GPU templates (batch inference, embeddings, light LoRA
fine-tune) and pay per GPU-second in USDG on Robinhood Chain via x402 `upto`. You sign a Permit2 authorization for a
**ceiling** (`maxUsdg`); after the job, only the metered cost (GPU seconds plus a flat fee per
job, never above the ceiling) is settled. Infrastructure failures cost $0.
Every paid job gets an on-chain receipt you can verify.

> The receipt registry holds zero funds. A receipt shows what ExecPod's relayer recorded and links
> the USDG payment. It does not prove the computation was correct.

```ts
import { ExecPodClient } from "@execpod/sdk";
import { privateKeyToAccount } from "viem/accounts";

const ep = new ExecPodClient({
  apiBaseUrl: process.env.EXECPOD_API_BASE_URL!,
  chainId: 46630, // testnet; 4663 for mainnet
  account: privateKeyToAccount(process.env.EXECPOD_PRIVATE_KEY as `0x${string}`), // optional: omit for read-only
});

await ep.listTemplates();
await ep.quote({ templateId: "embedding", model: "BAAI/bge-large-en-v1.5", input: '{"texts":["hi"]}', maxSeconds: 60 });

await ep.ensurePermit2Allowance(); // one-time USDG approve(Permit2, max); costs a little ETH gas

const job = await ep.run({
  templateId: "batch-inference",
  model: "Qwen/Qwen2.5-7B-Instruct",
  params: { max_tokens: 128 },
  input: '{"id":"q1","prompt":"Explain Permit2 in one sentence."}\n',
  maxUsdg: "0.50", // hard ceiling; the SDK refuses to sign anything larger
  maxSeconds: 120,
});
const done = await ep.waitForJob(job.job_id, { accessToken: job.access_token });
const output = await ep.getOutput(done); // bytes, checked against output_hash
const proof = await ep.verifyReceipt(job.job_id, { accessToken: job.access_token });
console.log(done.cost_usdg, proof.verified);
```

## What the SDK checks for you

- **Before signing:** it refuses a 402 that asks for more than `maxUsdg`, a different network, a non-USDG asset, or no
  facilitator. It also refuses an API whose `chain_id` differs from the client's.
- **Outputs:** `getOutput` recomputes keccak256 over the bytes and compares it with `output_hash`.
- **`verifyReceipt`:** reads the registry on chain and compares requester, status, template, input/output hashes,
  payment tx, duration, cost and GPU. It also checks that the payment tx is a successful USDG transfer of exactly the
  receipt's cost from the requester, and recomputes the output hash when you can read the output.
- **Retries:** pass `idempotencyKey`. The same key and wallet within 24h returns the original job, never a second charge.

## Private outputs

Outputs are private by default. Use the `access_token` from `run()`; otherwise the client signs
`ExecPod output access <job_id> <timestamp>` with its account (EIP-191, valid 5 minutes).

## Testnet

`claimTestUsdg()` calls the MockUSDG faucet (100 test USDG per 24h, **no value**). Test ETH for gas:
https://faucet.testnet.chain.robinhood.com

## Errors

- `ExecPodApiError` carries `{status, code, message, details}` from the API. For example, `PERMIT2_ALLOWANCE_REQUIRED`
  (412) means you should call `ensurePermit2Allowance()`.
- `ExecPodSafetyError` means the client refused to proceed.
- `ExecPodTimeoutError` comes from `waitForJob`.
