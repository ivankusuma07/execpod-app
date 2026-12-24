/**
 * Opt-in mainnet rehearsal on a local Anvil fork of Robinhood Chain (RUN_FORK_TESTS=1; needs `anvil` and `forge`).
 * Nothing here is sent to the real chain. Real: USDG, Permit2 and the x402 upto proxy as they are on mainnet, our
 * registry (deployed on the fork), the facilitator, API, orchestrator, relayer and indexer. Fake: the GPU worker.
 * The two hot wallets start with only the gas we plan to give them.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { x402Facilitator } from "@x402/core/facilitator";
import { UptoEvmScheme as UptoFacilitator } from "@x402/evm/upto/facilitator";
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  parseAbiItem,
  parseEther,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ExecPodClient } from "@execpod/sdk";
import { ADDRESSES, caip2, DEFAULT_JOB_FEE_BASE, getChain, receiptRegistryAbi } from "@execpod/shared";
import { createApp as createFacilitatorApp } from "../../facilitator/src/app.js";
import { memoryLock } from "../../facilitator/src/lock.js";
import { createSigner } from "../../facilitator/src/signer.js";
import { httpFacilitator } from "../src/lib/facilitator.js";
import { viemRelayer } from "../src/lib/relayer.js";
import { Indexer } from "../src/services/indexer.js";
import { Orchestrator } from "../src/services/orchestrator.js";
import { createApp } from "../src/app.js";
import {
  db,
  harness,
  jobBody,
  okResult,
  pg,
  readJson,
  resetDb,
  SECRET,
  silentLog,
  submitPaid,
  type Harness,
} from "./helpers.js";
import { memoryRateLimiter } from "../src/lib/redis.js";

const RUN = process.env.RUN_FORK_TESTS === "1";
const FORK_URL = process.env.RPC_URL_MAINNET ?? "https://rpc.mainnet.chain.robinhood.com";
const CHAIN_ID = 4663;
const chain = getChain(CHAIN_ID);
const usdg = ADDRESSES[CHAIN_ID].usdg!;
const contracts = fileURLToPath(new URL("../../../contracts", import.meta.url));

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

/**
 * Passes JSON-RPC to Anvil, but reports no priority fee, like the real chain. Anvil suggests 1 gwei, about 40 times
 * the whole mainnet gas price, which would make the planned gas balances look far too small.
 */
async function rpcProxy(target: string): Promise<{ url: string; server: Server }> {
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      const call = JSON.parse(body) as { id?: unknown; method?: string };
      res.setHeader("content-type", "application/json");
      if (call.method === "eth_fillTransaction") {
        // Anvil would fill in its own 1 gwei tip; without this method viem asks for the fees itself.
        const error = {
          code: -32601,
          message: "the method eth_fillTransaction does not exist/is not available",
        };
        res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, error }));
        return;
      }
      if (call.method === "eth_maxPriorityFeePerGas") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: "0x0" }));
        return;
      }
      fetch(target, { method: "POST", headers: { "content-type": "application/json" }, body })
        .then((r) => r.text())
        .then((t) => res.end(t))
        .catch(() => res.writeHead(502).end());
    });
  });
  const port = await freePort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${port}`, server };
}

describe.skipIf(!RUN)("mainnet rehearsal: paid job in real USDG on a local fork", () => {
  let anvil: ChildProcess;
  let proxy: Server;
  let facServer: ServerType;
  let rpc: string;
  let pub: ReturnType<typeof createPublicClient>;
  let registry: Address;
  let h: Harness;
  let indexer: Indexer;
  const facilitatorKey = generatePrivateKey();
  const relayerKey = generatePrivateKey();
  const facilitatorAddr = privateKeyToAccount(facilitatorKey).address;
  const relayerAddr = privateKeyToAccount(relayerKey).address;
  const revenue = privateKeyToAccount(generatePrivateKey()).address;
  const customer = privateKeyToAccount(generatePrivateKey());

  const rpcCall = async (method: string, params: unknown[]) => {
    const r = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const j = (await r.json()) as { result?: unknown; error?: unknown };
    if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
    return j.result;
  };
  const setEth = (a: Address, eth: string) => rpcCall("anvil_setBalance", [a, toHex(parseEther(eth))]);
  const balance = (a: Address) =>
    pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [a] });

  /** Moves USDG on the fork only, from whichever recent holder has enough. */
  async function giveUsdg(to: Address, amount: bigint) {
    const head = await pub.getBlockNumber();
    const logs = await createPublicClient({ chain, transport: http(FORK_URL) }).getLogs({
      address: usdg,
      event: parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)"),
      fromBlock: head - 500n,
      toBlock: head,
    });
    for (const from of new Set(logs.map((l) => l.args.to!))) {
      if ((await balance(from)) < amount) continue;
      await setEth(from, "1");
      await rpcCall("anvil_impersonateAccount", [from]);
      const w = createWalletClient({ chain, transport: http(rpc), account: from });
      const hash = await w.writeContract({
        address: usdg,
        abi: erc20Abi,
        functionName: "transfer",
        args: [to, amount],
      });
      expect((await pub.waitForTransactionReceipt({ hash })).status).toBe("success");
      await rpcCall("anvil_stopImpersonatingAccount", [from]);
      return;
    }
    throw new Error("no recent USDG holder with enough balance");
  }

  beforeAll(async () => {
    await resetDb();
    execFileSync("forge", ["build"], { cwd: contracts, stdio: "ignore" });
    const port = await freePort();
    ({ url: rpc, server: proxy } = await rpcProxy(`http://127.0.0.1:${port}`));
    anvil = spawn("anvil", ["--fork-url", FORK_URL, "--port", String(port), "--silent"], { stdio: "ignore" });
    for (let i = 0; i < 120; i++) {
      if ((await rpcCall("eth_chainId", []).catch(() => null)) === "0x1237") break;
      await new Promise((r) => setTimeout(r, 500));
    }
    pub = createPublicClient({ chain, transport: http(rpc) });
    expect(await pub.getChainId()).toBe(CHAIN_ID);

    await setEth(facilitatorAddr, "0.002");
    await setEth(relayerAddr, "0.003");
    await setEth(customer.address, "0.0005");
    await giveUsdg(customer.address, 2_000_000n);

    const artifact = JSON.parse(
      readFileSync(`${contracts}/out/ExecPodReceiptRegistry.sol/ExecPodReceiptRegistry.json`, "utf8"),
    ) as { abi: typeof receiptRegistryAbi; bytecode: { object: Hex } };
    const deployer = privateKeyToAccount(generatePrivateKey());
    await setEth(deployer.address, "0.0005");
    const hash = await createWalletClient({
      chain,
      transport: http(rpc),
      account: deployer,
    }).deployContract({
      abi: [
        {
          type: "constructor",
          stateMutability: "nonpayable",
          inputs: [{ type: "address" }, { type: "address" }],
        },
      ],
      bytecode: artifact.bytecode.object,
      args: [revenue, relayerAddr],
    });
    const rc = await pub.waitForTransactionReceipt({ hash });
    expect(rc.status).toBe("success");
    registry = rc.contractAddress!;

    const facKey = "f".repeat(40);
    const { signer } = createSigner({
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      privateKey: facilitatorKey,
      confirmationTimeoutMs: 30_000,
    });
    const facPort = await freePort();
    facServer = serve({
      fetch: createFacilitatorApp({
        core: new x402Facilitator().register(caip2(CHAIN_ID), new UptoFacilitator(signer)),
        lock: memoryLock(),
        apiKey: facKey,
        chainId: CHAIN_ID,
        usdgAddress: usdg,
        revenueWallet: revenue,
      }).fetch,
      port: facPort,
      hostname: "127.0.0.1",
    });

    const base = harness();
    const facilitator = httpFacilitator(`http://127.0.0.1:${facPort}`, facKey);
    const settings = {
      ...base.settings,
      chainId: CHAIN_ID,
      usdg,
      payTo: revenue,
      registry,
      minJobFeeBase: DEFAULT_JOB_FEE_BASE,
      apiSecret: SECRET,
    };
    const orchestrator = new Orchestrator({
      db,
      repo: base.repo,
      workers: base.workers,
      storage: base.storage,
      facilitator,
      relayer: viemRelayer({ chainId: CHAIN_ID, rpcUrl: rpc, privateKey: relayerKey, registry }),
      log: silentLog,
      pollWaitMs: 10,
    });
    const app = createApp({
      settings,
      db,
      repo: base.repo,
      limiter: memoryRateLimiter(),
      storage: base.storage,
      facilitator,
      orchestrator: { kick: () => {} },
      log: silentLog,
    });
    h = { ...base, app, orchestrator, settings } as unknown as Harness;
    indexer = new Indexer({
      db,
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      registry,
      deployBlock: rc.blockNumber,
      log: silentLog,
    });
  }, 180_000);

  afterAll(async () => {
    facServer?.close();
    proxy?.close();
    anvil?.kill();
    await pg.end();
  });

  it("the customer approves Permit2 for real USDG through the SDK", async () => {
    const client = new ExecPodClient({
      apiBaseUrl: "http://api.test",
      chainId: CHAIN_ID,
      rpcUrl: rpc,
      account: customer,
    });
    expect((await client.usdgBalance()).usdg).toBe("2");
    expect((await client.ensurePermit2Allowance()).alreadyApproved).toBe(false);
    expect((await client.ensurePermit2Allowance()).alreadyApproved).toBe(true);
    // Mainnet has no faucet; the client must refuse rather than send a transaction.
    await expect(client.claimTestUsdg()).rejects.toThrow();
  }, 60_000);

  it("a paid job moves exactly the metered cost plus the fee, and records its receipt", async () => {
    const before = await balance(customer.address);
    const { res, json } = await submitPaid(h, jobBody(), customer);
    expect(res.status, JSON.stringify(json)).toBe(202);
    const job = (await h.orchestrator.drive(json.job_id as Hex, 30))!;
    expect(job.state, job.errorCode ?? "").toBe("receipt_recorded");

    const cost = 2852n + DEFAULT_JOB_FEE_BASE;
    expect(job.costBase).toBe(cost);
    expect(await balance(customer.address)).toBe(before - cost);
    expect(await balance(revenue)).toBe(cost);
    expect(
      await pub.readContract({
        address: registry,
        abi: receiptRegistryAbi,
        functionName: "receipts",
        args: [job.jobId as Hex],
      }),
    ).toMatchObject({ requester: customer.address, status: 1, paymentTx: job.paymentTx, costUsdg: cost });
    expect(await indexer.syncOnce()).toBe(1);
    expect(await readJson(h.app.request(`/v1/receipts/${job.jobId}`))).toMatchObject({
      cost_usdg: "0.017852",
      status: "completed",
    });

    // The planned gas lasts for hundreds of jobs. A fork leaves out the small extra fee for posting data to Ethereum.
    const spent = {
      facilitator: parseEther("0.002") - (await pub.getBalance({ address: facilitatorAddr })),
      relayer: parseEther("0.003") - (await pub.getBalance({ address: relayerAddr })),
    };
    expect(spent.facilitator).toBeGreaterThan(0n);
    expect(spent.relayer).toBeGreaterThan(0n);
    expect(spent.facilitator * 300n).toBeLessThan(parseEther("0.002"));
    expect(spent.relayer * 300n).toBeLessThan(parseEther("0.003"));
    if (process.env.PRINT_GAS)
      process.stderr.write(`gas wei per job: ${spent.facilitator} ${spent.relayer}\n`);
  }, 120_000);

  it("an infrastructure failure moves no USDG and sends no settlement", async () => {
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
    const before = await balance(customer.address);
    const nonce = await pub.getTransactionCount({ address: facilitatorAddr });
    const { json } = await submitPaid(h, jobBody(), customer);
    expect((await h.orchestrator.drive(json.job_id as Hex))!.state).toBe("not_charged");
    expect(await balance(customer.address)).toBe(before);
    expect(await pub.getTransactionCount({ address: facilitatorAddr })).toBe(nonce);
  }, 120_000);
});
