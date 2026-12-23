/**
 * Opt-in end-to-end on an Anvil fork of Robinhood Chain Testnet (RUN_FORK_TESTS=1; needs `anvil` on PATH
 * and network access to the testnet RPC).
 *
 * Real: Permit2 + x402 upto proxy, Multicall3, our deployed MockUSDG and ExecPodReceiptRegistry (all forked;
 * the SDK bundles their pinned addresses and refuses any others), the facilitator HTTP service with the
 * official x402 upto scheme, the API, orchestrator, relayer and indexer on Postgres. Fake: only the GPU worker.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { x402Facilitator } from "@x402/core/facilitator";
import { UptoEvmScheme as UptoFacilitator } from "@x402/evm/upto/facilitator";
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  maxUint256,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { desc, eq } from "drizzle-orm";
import { createServer as createMcpServer, SpendLedger } from "execpod-mcp";
import { ExecPodClient } from "@execpod/sdk";
import { getTemplate } from "@execpod/shared";
import { jobs as jobsTable } from "../src/db/schema.js";
import { ADDRESSES, caip2, getChain, mockUsdgAbi, receiptRegistryAbi } from "@execpod/shared";
import { createApp as createFacilitatorApp } from "../../facilitator/src/app.js";
import { memoryLock } from "../../facilitator/src/lock.js";
import { createSigner } from "../../facilitator/src/signer.js";
import { createApp } from "../src/app.js";
import { httpFacilitator } from "../src/lib/facilitator.js";
import { memoryRateLimiter } from "../src/lib/redis.js";
import { viemRelayer } from "../src/lib/relayer.js";
import { memoryStorage } from "../src/lib/storage.js";
import { Indexer } from "../src/services/indexer.js";
import { JobRepo } from "../src/services/jobs.js";
import { Orchestrator } from "../src/services/orchestrator.js";
import {
  db,
  fakeWorkers,
  jobBody,
  okResult,
  pg,
  post,
  readJson,
  resetDb,
  SECRET,
  signPayment,
  silentLog,
  submitPaid,
} from "./helpers.js";

const RUN = process.env.RUN_FORK_TESTS === "1";
const FORK_URL = process.env.RPC_URL_TESTNET ?? "https://rpc.testnet.chain.robinhood.com";
const CHAIN_ID = 46630;
const chain = getChain(CHAIN_ID);
const PERMIT2 = ADDRESSES[CHAIN_ID].permit2;
const ownableAbi = parseAbi([
  "function owner() view returns (address)",
  "function transferOwnership(address newOwner)",
]);

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

describe.skipIf(!RUN)("fork e2e: paid job → upto settle → receipt → indexer (Robinhood testnet fork)", () => {
  let anvil: ChildProcess;
  let facServer: ServerType;
  let rpc: string;
  let pub: ReturnType<typeof createPublicClient>;
  const keys = {
    minter: generatePrivateKey(),
    facilitator: generatePrivateKey(),
    relayer: generatePrivateKey(),
  };
  const revenue = privateKeyToAccount(generatePrivateKey()).address;
  const usdg = ADDRESSES[CHAIN_ID].usdg!;
  const registry = ADDRESSES[CHAIN_ID].receiptRegistry!;
  let h: ReturnType<typeof build>;

  const rpcCall = (method: string, params: unknown[]) =>
    fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }).then((r) => r.json() as Promise<{ result?: unknown; error?: unknown }>);

  const fund = (a: Address) => rpcCall("anvil_setBalance", [a, "0x56BC75E2D63100000"]); // 100 ETH

  let deployBlock = 0n;

  /** Send a transaction as a contract's real owner. Only possible on the local fork. */
  async function asOwner(address: Address, abi: Abi, functionName: string, args: readonly unknown[]) {
    const owner = await pub.readContract({ address, abi: ownableAbi, functionName: "owner" });
    await fund(owner);
    await rpcCall("anvil_impersonateAccount", [owner]);
    const w = createWalletClient({ chain, transport: http(rpc), account: owner });
    const hash = await w.writeContract({ address, abi, functionName, args });
    const rc = await pub.waitForTransactionReceipt({ hash });
    await rpcCall("anvil_stopImpersonatingAccount", [owner]);
    expect(rc.status).toBe("success");
    return rc;
  }

  /** A wallet with ETH for gas, optionally `amount` MockUSDG and a Permit2 approval. */
  async function payer(opts: { usdg: bigint; approve: boolean }): Promise<PrivateKeyAccount> {
    const acct = privateKeyToAccount(generatePrivateKey());
    await fund(acct.address);
    const w = createWalletClient({ chain, transport: http(rpc), account: acct });
    if (opts.usdg > 0n) {
      const owner = createWalletClient({
        chain,
        transport: http(rpc),
        account: privateKeyToAccount(keys.minter),
      });
      await pub.waitForTransactionReceipt({
        hash: await owner.writeContract({
          address: usdg,
          abi: mockUsdgAbi,
          functionName: "mint",
          args: [acct.address, opts.usdg],
        }),
      });
    }
    if (opts.approve) {
      await pub.waitForTransactionReceipt({
        hash: await w.writeContract({
          address: usdg,
          abi: erc20Abi,
          functionName: "approve",
          args: [PERMIT2, maxUint256],
        }),
      });
    }
    return acct;
  }

  const balance = (a: Address) =>
    pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [a] });

  function build(facUrl: string, facKey: string) {
    const settings = {
      chainId: CHAIN_ID,
      publicBaseUrl: "http://api.test",
      webOrigin: "http://web.test",
      usdg,
      payTo: revenue,
      registry,
      markupBps: 1000,
      minJobFeeBase: 0n,
      apiSecret: SECRET,
      jobsEnabled: true,
      maxConcurrency: 10,
    };
    const repo = new JobRepo(db);
    const storage = memoryStorage();
    const workers = fakeWorkers();
    const facilitator = httpFacilitator(facUrl, facKey);
    const relayer = viemRelayer({ chainId: CHAIN_ID, rpcUrl: rpc, privateKey: keys.relayer, registry });
    const orchestrator = new Orchestrator({
      db,
      repo,
      workers,
      storage,
      facilitator,
      relayer,
      log: silentLog,
      pollWaitMs: 10,
    });
    const app = createApp({
      settings,
      db,
      repo,
      limiter: memoryRateLimiter(),
      storage,
      facilitator,
      orchestrator: { kick: () => {} },
      log: silentLog,
    });
    const indexer = new Indexer({
      db,
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      registry,
      deployBlock,
      log: silentLog,
    });
    return { app, repo, workers, orchestrator, indexer, facilitator, storage };
  }

  const storageAwareFetch = ((u: string | URL | Request, i?: RequestInit) => {
    const url = String(u);
    const get = url.match(/^http:\/\/storage\.test\/get\/(.+)$/);
    if (get) {
      const obj = h.storage.objects.get(decodeURIComponent(get[1]!));
      return Promise.resolve(obj ? new Response(obj) : new Response(null, { status: 404 }));
    }
    return h.app.request(url, i);
  }) as typeof fetch;

  beforeAll(async () => {
    await resetDb();
    const port = await freePort();
    rpc = `http://127.0.0.1:${port}`;
    anvil = spawn("anvil", ["--fork-url", FORK_URL, "--port", String(port), "--silent"], { stdio: "ignore" });
    for (let i = 0; i < 120; i++) {
      try {
        if ((await rpcCall("eth_chainId", [])).result === "0xb626") break;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    pub = createPublicClient({ chain, transport: http(rpc) });
    expect(await pub.getChainId()).toBe(CHAIN_ID);
    for (const k of Object.values(keys)) await fund(privateKeyToAccount(k).address);

    // Hand this run's keys the two roles it needs; index only what happens after the fork.
    await asOwner(usdg, ownableAbi, "transferOwnership", [privateKeyToAccount(keys.minter).address]);
    const relayer = privateKeyToAccount(keys.relayer).address;
    deployBlock = (await asOwner(registry, receiptRegistryAbi, "setRelayer", [relayer, true])).blockNumber;

    const facKey = "f".repeat(40);
    const { signer } = createSigner({
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      privateKey: keys.facilitator,
      confirmationTimeoutMs: 30_000,
    });
    const core = new x402Facilitator().register(caip2(CHAIN_ID), new UptoFacilitator(signer));
    const facApp = createFacilitatorApp({
      core,
      lock: memoryLock(),
      apiKey: facKey,
      chainId: CHAIN_ID,
      usdgAddress: usdg,
      revenueWallet: revenue,
    });
    const facPort = await freePort();
    facServer = serve({ fetch: facApp.fetch, port: facPort, hostname: "127.0.0.1" });
    h = build(`http://127.0.0.1:${facPort}`, facKey);
  }, 120_000);

  afterAll(async () => {
    facServer?.close();
    anvil?.kill();
    await pg.end();
  });

  it("forked chain has the real Permit2, upto proxy and Multicall3", async () => {
    for (const a of [
      PERMIT2,
      ADDRESSES[CHAIN_ID].uptoPermit2Proxy,
      "0xcA11bde05977b3631167028862bE2a173976CA11",
    ] as Address[]) {
      expect((await pub.getCode({ address: a }))?.length ?? 0).toBeGreaterThan(2);
    }
  });

  it("completed job: settles exactly the metered cost on-chain, records and indexes the receipt", async () => {
    const acct = await payer({ usdg: 10_000_000n, approve: true });
    const before = { payer: await balance(acct.address), revenue: await balance(revenue) };
    const { res, json } = await submitPaid(h as never, jobBody(), acct);
    if (res.status !== 202) throw new Error(JSON.stringify(json));
    const jobId = json.job_id as Hex;

    const job = (await h.orchestrator.drive(jobId, 30))!;
    if (job.state !== "receipt_recorded")
      throw new Error(
        JSON.stringify({
          state: job.state,
          err: job.errorCode,
          ev: (await h.repo.events(jobId)).map((e) => [e.toState, e.detail]),
        }),
      );
    expect(job.costBase).toBe(2852n);

    // Exactly the metered cost moved payer → revenue wallet; the 0.50 ceiling did not.
    expect(await balance(acct.address)).toBe(before.payer - 2852n);
    expect(await balance(revenue)).toBe(before.revenue + 2852n);
    const settleRc = await pub.getTransactionReceipt({ hash: job.paymentTx! });
    expect(settleRc.status).toBe("success");

    const onchain = await pub.readContract({
      address: registry,
      abi: receiptRegistryAbi,
      functionName: "receipts",
      args: [jobId],
    });
    expect(onchain).toMatchObject({
      requester: acct.address,
      status: 1,
      inputHash: job.inputHash,
      outputHash: job.outputHash,
      paymentTx: job.paymentTx,
      durationMs: 12_400,
      costUsdg: 2852n,
    });

    expect(await h.indexer.syncOnce()).toBe(1);
    const r = await readJson(h.app.request(`/v1/receipts/${jobId}`));
    expect(r).toMatchObject({
      job_id: jobId,
      payment_tx: job.paymentTx,
      cost_usdg: "0.002852",
      status: "completed",
    });
    expect(await readJson(h.app.request("/v1/stats"))).toMatchObject({
      completed_jobs: 1,
      total_usdg_settled: "0.002852",
    });
  }, 120_000);

  it("infra failure: $0 and no settlement transaction", async () => {
    const acct = await payer({ usdg: 10_000_000n, approve: true });
    const facAddr = privateKeyToAccount(keys.facilitator).address;
    const nonceBefore = await pub.getTransactionCount({ address: facAddr });
    const balBefore = await balance(acct.address);
    h.workers.respond((j) => ({
      kind: "done",
      result: okResult(j, {
        exit_status: "failed_infra",
        error_code: "WORKER_ERROR",
        output_hash: null,
        output_inline: null,
        output_encoding: null,
      }),
    }));
    const { json } = await submitPaid(h as never, jobBody(), acct);
    const job = (await h.orchestrator.drive(json.job_id as Hex))!;
    h.workers.respond((j) => ({ kind: "done", result: okResult(j) }));
    expect(job.state).toBe("not_charged");
    expect(await pub.getTransactionCount({ address: facAddr })).toBe(nonceBefore);
    expect(await balance(acct.address)).toBe(balBefore);
  }, 120_000);

  it("a settled authorization cannot be settled again", async () => {
    const acct = await payer({ usdg: 10_000_000n, approve: true });
    const { json, header } = await submitPaid(h as never, jobBody(), acct);
    const job = (await h.orchestrator.drive(json.job_id as Hex))!;
    expect(job.state).toBe("receipt_recorded");
    const { decodePaymentSignatureHeader } = await import("@x402/core/http");
    const payload = decodePaymentSignatureHeader(header);
    const again = await h.facilitator.settle(payload, { ...payload.accepted, amount: "1" });
    expect(again.success).toBe(false);
  }, 120_000);

  it("missing Permit2 approval → 412 PERMIT2_ALLOWANCE_REQUIRED (diagnosed on-chain)", async () => {
    const acct = await payer({ usdg: 10_000_000n, approve: false });
    const body = jobBody();
    const r402 = await post(h as never, "/v1/jobs", body);
    const sig = await signPayment(acct, await readJson(r402));
    const r = await post(h as never, "/v1/jobs", body, { "payment-signature": sig });
    expect(r.status).toBe(412);
    expect((await readJson(r)).error.code).toBe("PERMIT2_ALLOWANCE_REQUIRED");
  }, 120_000);

  it("balance below the ceiling → INSUFFICIENT_USDG, nothing moves", async () => {
    const acct = await payer({ usdg: 1_000n, approve: true });
    const body = jobBody();
    const r402 = await post(h as never, "/v1/jobs", body);
    const sig = await signPayment(acct, await readJson(r402));
    const r = await post(h as never, "/v1/jobs", body, { "payment-signature": sig });
    expect((await readJson(r)).error.code).toBe("INSUFFICIENT_USDG");
    expect(await balance(acct.address)).toBe(1_000n);
  }, 120_000);

  it("SDK: faucet → ensurePermit2Allowance → run → verifyReceipt against the chain", async () => {
    const acct = await payer({ usdg: 0n, approve: false });
    const client = new ExecPodClient({
      apiBaseUrl: "http://api.test",
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      account: acct,
      fetch: ((u: string | URL | Request, i?: RequestInit) => {
        const url = String(u);
        const get = url.match(/^http:\/\/storage\.test\/get\/(.+)$/);
        if (get) {
          const obj = h.storage.objects.get(decodeURIComponent(get[1]!));
          return Promise.resolve(obj ? new Response(obj) : new Response(null, { status: 404 }));
        }
        return h.app.request(url, i);
      }) as typeof fetch,
    });
    await client.claimTestUsdg();
    expect((await client.usdgBalance()).usdg).toBe("100");
    expect((await client.ensurePermit2Allowance()).alreadyApproved).toBe(false);
    expect((await client.ensurePermit2Allowance()).alreadyApproved).toBe(true);

    const { template_id, model, params, input, max_seconds } = jobBody();
    const created = await client.run({
      templateId: template_id,
      model,
      params,
      input,
      maxSeconds: max_seconds,
      maxUsdg: "0.50",
    });
    await h.orchestrator.drive(created.job_id as Hex, 30);
    const job = await client.waitForJob(created.job_id, {
      accessToken: created.access_token,
      untilReceipt: true,
      intervalMs: 50,
    });
    expect(job.receipt_status).toBe("recorded");

    const v = await client.verifyReceipt(created.job_id, { accessToken: created.access_token });
    expect(v.registry_source).toBe("sdk");
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    expect(v).toMatchObject({ verified: true, output_verified: true });
    expect(v.checks.find((c) => c.name === "payment_transfer")!.chain).toMatchObject({
      status: "success",
      usdg_transferred: "2852",
    });
    expect((await client.usdgBalance()).base).toBe(100_000_000n - 2852n);
  }, 120_000);

  it("SDK: verifyReceipt fails for a job the registry does not have", async () => {
    const client = new ExecPodClient({
      apiBaseUrl: "http://api.test",
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      fetch: ((u: string, i?: RequestInit) => h.app.request(u, i)) as typeof fetch,
    });
    const err = await client.verifyReceipt("0x" + "12".repeat(32)).catch((e) => e);
    expect(err.code).toBe("JOB_NOT_FOUND");
  }, 60_000);

  it("MCP: one paid job per template via run_job, each verified on chain via verify_receipt", async () => {
    const fixture = (f: string) =>
      readFileSync(new URL("../../../workers/tests/fixtures/" + f, import.meta.url), "utf8");
    const runs = [
      {
        template_id: "batch-inference",
        model: "Qwen/Qwen2.5-7B-Instruct",
        input: fixture("batch_small.jsonl"),
      },
      { template_id: "embedding", model: "BAAI/bge-large-en-v1.5", input: fixture("embedding_small.json") },
      {
        template_id: "light-finetune",
        model: "Qwen/Qwen2.5-1.5B-Instruct",
        input: fixture("finetune_small.jsonl"),
        params: { epochs: 1 },
      },
    ];
    const acct = await payer({ usdg: 10_000_000n, approve: true });
    const client = new ExecPodClient({
      apiBaseUrl: "http://api.test",
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      account: acct,
      fetch: storageAwareFetch,
    });
    const home = await mkdtemp(join(tmpdir(), "execpod-mcp-e2e-"));
    const ledger = new SpendLedger(join(home, "spend.json"));
    const server = createMcpServer({
      client,
      ledger,
      paid: true,
      config: { maxJobBase: 500_000n, dailyCapBase: 5_000_000n, workdir: home },
      log: { info: () => {}, warn: () => {} },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const mcp = new McpClient({ name: "e2e", version: "0" });
    await Promise.all([server.connect(a), mcp.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await mcp.callTool({ name, arguments: args }, undefined, { timeout: 110_000 });
      return { isError: Boolean(r.isError), data: JSON.parse((r.content as { text: string }[])[0]!.text) };
    };
    // The fake worker reports each template's own GPU.
    h.workers.respond((j) => ({
      kind: "done",
      result: okResult(j, { gpu_type: getTemplate(String(j.template_version).split("@")[0]!)!.gpu_type }),
    }));

    let expectedSpend = 0n;
    for (const j of runs) {
      const before = await balance(acct.address);
      // run_job waits for the result; meanwhile drive the orchestrator (normally a background loop).
      const pending = call("run_job", { ...j, max_seconds: 120, max_usdg: "0.50", wait: true });
      let jobId: Hex | undefined;
      for (let i = 0; i < 200 && !jobId; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const [row] = await db
          .select()
          .from(jobsTable)
          .where(eq(jobsTable.requester, acct.address.toLowerCase() as Hex))
          .orderBy(desc(jobsTable.createdAt))
          .limit(1);
        if (row && row.templateId === j.template_id) jobId = row.jobId as Hex;
      }
      expect(jobId).toBeDefined();
      await h.orchestrator.drive(jobId!, 30);
      const r = await pending;
      expect(r.isError).toBe(false);
      const t = getTemplate(j.template_id)!;
      // +10% markup over the Runpod per-second rate, ceil to base units; 12.4 s metered by the fake worker.
      const price = 230n; // every template runs on AMPERE_24 (209 × 1.1, rounded up)
      const cost = (12_400n * price + 999n) / 1000n;
      expect(r.data).toMatchObject({
        status: "completed",
        settlement_status: "settled",
        gpu_type: t.gpu_type,
      });
      expect(BigInt(Math.round(Number(r.data.cost_usdg) * 1e6))).toBe(cost);
      expect(await balance(acct.address)).toBe(before - cost);
      expectedSpend += cost;

      const v = await call("verify_receipt", { job_id: jobId });
      expect(v.data.checks.filter((c: { ok: boolean }) => !c.ok)).toEqual([]);
      expect(v.data).toMatchObject({ verified: true, output_verified: true });
    }
    // Once settled, the ledger holds actual costs rather than ceilings.
    expect(await ledger.spent24h()).toBe(expectedSpend);
    h.workers.respond((j) => ({ kind: "done", result: okResult(j) }));
    await mcp.close();
  }, 120_000);

  it("MockUSDG faucet works on the fork", async () => {
    const acct = await payer({ usdg: 0n, approve: false });
    const w = createWalletClient({ chain, transport: http(rpc), account: acct });
    await pub.waitForTransactionReceipt({
      hash: await w.writeContract({ address: usdg, abi: mockUsdgAbi, functionName: "faucet" }),
    });
    expect(await balance(acct.address)).toBe(100_000_000n);
  }, 60_000);
});
