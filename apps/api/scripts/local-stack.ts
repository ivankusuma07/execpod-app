/**
 * Local development stack for the web app (not used in production):
 *
 *   Anvil fork of Robinhood Chain Testnet (real Permit2 + x402 upto proxy) → our MockUSDG and
 *   ExecPodReceiptRegistry deployed from contracts/out → facilitator HTTP service → API with the real
 *   orchestrator, relayer and indexer on a throwaway Postgres container.
 *
 * Only the GPU worker is SIMULATED: no Runpod call is made, outputs say so ("simulated": true), and the
 * metered duration is the template's quote estimate. Use it to click through the paid flow with test
 * USDG; never point a mainnet build at it.
 *
 *   pnpm --filter @execpod/api local-stack          # needs Docker, anvil, and `forge build` in contracts/
 *
 * Writes the addresses and an ephemeral funded payer key to .local-stack.json (gitignored; the key only
 * holds fork ETH and MockUSDG).
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { x402Facilitator } from "@x402/core/facilitator";
import { UptoEvmScheme as UptoFacilitator } from "@x402/evm/upto/facilitator";
import { Hono } from "hono";
import pino from "pino";
import { createPublicClient, createWalletClient, http, keccak256, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  caip2,
  estimateDurationMs,
  getChain,
  getTemplate,
  hashBytes,
  mockUsdgAbi,
  receiptRegistryAbi,
  type WorkerResult,
  DEFAULT_JOB_FEE_BASE,
} from "@execpod/shared";
import { createApp as createFacilitatorApp } from "../../facilitator/src/app.js";
import { memoryLock } from "../../facilitator/src/lock.js";
import { createSigner } from "../../facilitator/src/signer.js";
import { createApp } from "../src/app.js";
import { createDb } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import { httpFacilitator } from "../src/lib/facilitator.js";
import { memoryRateLimiter } from "../src/lib/redis.js";
import { viemRelayer } from "../src/lib/relayer.js";
import { memoryStorage } from "../src/lib/storage.js";
import type { CallOutcome, WorkerClient } from "../src/lib/workers.js";
import { Indexer } from "../src/services/indexer.js";
import { JobRepo } from "../src/services/jobs.js";
import { Orchestrator } from "../src/services/orchestrator.js";

const CHAIN_ID = 46630;
const chain = getChain(CHAIN_ID);
const FORK_URL = process.env.RPC_URL_TESTNET ?? "https://rpc.testnet.chain.robinhood.com";
const ANVIL_PORT = Number(process.env.ANVIL_PORT ?? 8545);
const API_PORT = Number(process.env.PORT ?? 8787);
const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://localhost:3000";
const OUT = process.env.LOCAL_STACK_OUT ?? join(process.cwd(), ".local-stack.json");
const API_URL = `http://127.0.0.1:${API_PORT}`;
const RPC = `http://127.0.0.1:${ANVIL_PORT}`;

// Fixed deployer → MockUSDG and the registry land at the same addresses every run (nonce 0 and 1),
// so a web build can point at them. Derived from a label, so it is not a key anyone uses on testnet.
const DEPLOYER = keccak256(toHex("execpod-local-stack-deployer-v1"));
const keys = {
  facilitator: generatePrivateKey(),
  relayer: generatePrivateKey(),
  payer: generatePrivateKey(),
};
const revenue = privateKeyToAccount(generatePrivateKey()).address;
const log = pino({ level: process.env.LOG_LEVEL ?? "info" });

const rpcCall = (method: string, params: unknown[]) =>
  fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }).then((r) => r.json() as Promise<{ result?: unknown }>);

function anvilBin(): string {
  const foundry = join(homedir(), ".foundry", "bin", process.platform === "win32" ? "anvil.exe" : "anvil");
  return existsSync(foundry) ? foundry : "anvil";
}

function artifact(name: string): Hex {
  const p = new URL(`../../../contracts/out/${name}.sol/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(p, "utf8")).bytecode.object as Hex;
}

/** Simulated worker: deterministic outputs in the real templates' formats, clearly labelled. */
function simulatedWorkers(): WorkerClient {
  const calls = new Map<string, { at: number; job: Record<string, unknown>; templateId: string }>();
  return {
    async spawn(templateId, job) {
      const id = `sim-${calls.size + 1}`;
      calls.set(id, { at: Date.now(), job, templateId });
      return id;
    },
    async poll(callId): Promise<CallOutcome> {
      const c = calls.get(callId);
      if (!c) return { kind: "error", error: "unknown call", retryable: false };
      const age = Date.now() - c.at;
      if (age < 3_000) return { kind: "pending", started: age >= 1_000 };
      // The simulator reads inline inputs only (up to 6 MiB); a URL input fails as infra ($0).
      if (typeof c.job.input_b64 !== "string")
        return { kind: "error", error: "SIMULATOR_INLINE_ONLY", retryable: false };
      return { kind: "done", result: simulate(c.templateId, c.job) };
    },
    async cancel() {},
  };
}

function simulate(templateId: string, job: Record<string, unknown>): WorkerResult {
  const t = getTemplate(templateId)!;
  const input = new Uint8Array(Buffer.from(job.input_b64 as string, "base64"));
  const text = new TextDecoder().decode(input);
  let out: string;
  let metrics: Record<string, unknown>;
  let items: number;
  let contentType = "application/jsonl";
  let filename = "output.jsonl";
  if (templateId === "embedding") {
    const texts = (JSON.parse(text) as { texts: string[] }).texts;
    items = texts.length;
    const dim = 1024;
    const vectors = texts.map((s, i) =>
      Array.from({ length: dim }, (_, j) => Number((Math.sin((i + 1) * (j + 1) + s.length) / 32).toFixed(6))),
    );
    out = JSON.stringify({ simulated: true, dim, count: items, vectors });
    metrics = { items, items_completed: items, dim, truncated_texts: 0, simulated: true };
    contentType = "application/json";
    filename = "embeddings.json";
  } else if (templateId === "light-finetune") {
    items = text.split("\n").filter((l) => l.trim()).length;
    const curve = Array.from({ length: 8 }, (_, i) => ({
      step: i + 1,
      epoch: 1,
      loss: Number((2.1 * Math.exp(-i / 4) + 0.3).toFixed(6)),
    }));
    out = JSON.stringify({
      simulated: true,
      note: "No adapter was trained: local simulated worker.",
      loss_curve: curve,
    });
    metrics = {
      rows: items,
      steps: curve.length,
      final_loss: curve.at(-1)!.loss,
      loss_curve: curve,
      simulated: true,
    };
    contentType = "application/json";
    filename = "simulated-adapter.json";
  } else {
    const rows = text
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { id: string; prompt: string });
    items = rows.length;
    out = rows
      .map(
        (r) =>
          JSON.stringify({
            id: r.id,
            completion: `[simulated] ${r.prompt.slice(0, 60)}`,
            finish_reason: "stop",
          }) + "\n",
      )
      .join("");
    metrics = {
      items,
      items_completed: items,
      input_tokens: Math.ceil(input.length / 4),
      output_tokens: items * 12,
      simulated: true,
    };
  }
  const est = estimateDurationMs(t, items, Math.ceil(input.length / 4));
  const started = new Date(Date.now() - est.estimatedMs);
  return {
    job_id: job.job_id as string,
    template_version: job.template_version as string,
    exit_status: "completed",
    error_code: null,
    error_message: null,
    gpu_type: t.gpu_type,
    started_at: started.toISOString(),
    finished_at: new Date().toISOString(),
    duration_ms: est.estimatedMs,
    load_ms: est.loadMs,
    run_ms: est.runMs,
    input_hash: hashBytes(input),
    output_hash: hashBytes(out),
    output_inline: out,
    output_encoding: "utf8",
    output_content_type: contentType,
    output_filename: filename,
    output_uploaded: false,
    output_bytes: new TextEncoder().encode(out).length,
    metrics,
  };
}

async function main() {
  log.info("starting Postgres container");
  const pg = await new PostgreSqlContainer("postgres:16-alpine").start();
  await runMigrations(pg.getConnectionUri());
  const { db } = createDb(pg.getConnectionUri(), 4);

  log.info({ fork: FORK_URL, port: ANVIL_PORT }, "starting anvil fork");
  const anvil = spawn(
    anvilBin(),
    ["--fork-url", FORK_URL, "--port", String(ANVIL_PORT), "--host", "127.0.0.1", "--silent"],
    {
      stdio: "ignore",
    },
  );
  for (let i = 0; ; i++) {
    try {
      if ((await rpcCall("eth_chainId", [])).result === "0xb626") break;
    } catch {
      /* booting */
    }
    if (i > 120) throw new Error("anvil did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  const pub = createPublicClient({ chain, transport: http(RPC) });
  for (const k of [DEPLOYER, ...Object.values(keys)])
    await rpcCall("anvil_setBalance", [privateKeyToAccount(k).address, "0x56BC75E2D63100000"]);

  const deployer = createWalletClient({
    chain,
    transport: http(RPC),
    account: privateKeyToAccount(DEPLOYER),
  });
  const deploy = async (name: "MockUSDG" | "ExecPodReceiptRegistry", args: readonly unknown[]) => {
    const abi = name === "MockUSDG" ? mockUsdgAbi : receiptRegistryAbi;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hash = await deployer.deployContract({ abi, bytecode: artifact(name), args } as any);
    return pub.waitForTransactionReceipt({ hash });
  };
  const owner = deployer.account.address;
  const usdg = (await deploy("MockUSDG", [owner])).contractAddress! as Address;
  const regRc = await deploy("ExecPodReceiptRegistry", [owner, privateKeyToAccount(keys.relayer).address]);
  const registry = regRc.contractAddress! as Address;
  const payer = privateKeyToAccount(keys.payer);
  await pub.waitForTransactionReceipt({
    hash: await deployer.writeContract({
      address: usdg,
      abi: mockUsdgAbi,
      functionName: "mint",
      args: [payer.address, 50_000_000n],
    }),
  });

  const facKey = "f".repeat(40);
  const { signer } = createSigner({
    chainId: CHAIN_ID,
    rpcUrl: RPC,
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
  const facPort = API_PORT + 1;
  serve({ fetch: facApp.fetch, port: facPort, hostname: "127.0.0.1" });

  // Memory storage, served by this process so browsers can follow the presigned URLs.
  const mem = memoryStorage();
  const storage = {
    ...mem,
    presignPut: async (key: string) => `${API_URL}/__local_storage/${encodeURIComponent(key)}`,
    presignGet: async (key: string) => `${API_URL}/__local_storage/${encodeURIComponent(key)}`,
  };
  const repo = new JobRepo(db);
  const facilitator = httpFacilitator(`http://127.0.0.1:${facPort}`, facKey);
  const relayer = viemRelayer({ chainId: CHAIN_ID, rpcUrl: RPC, privateKey: keys.relayer, registry });
  const orchestrator = new Orchestrator({
    db,
    repo,
    workers: simulatedWorkers(),
    storage,
    facilitator,
    relayer,
    log,
  });
  orchestrator.start(1_000);
  const indexer = new Indexer({
    db,
    chainId: CHAIN_ID,
    rpcUrl: RPC,
    registry,
    deployBlock: regRc.blockNumber,
    log,
  });
  indexer.start(2_000);

  const api = createApp({
    settings: {
      chainId: CHAIN_ID,
      publicBaseUrl: API_URL,
      webOrigin: WEB_ORIGIN,
      usdg,
      payTo: revenue,
      registry,
      markupBps: 1000,
      minJobFeeBase: DEFAULT_JOB_FEE_BASE,
      apiSecret: "local-stack-".padEnd(40, "x"),
      jobsEnabled: true,
      maxConcurrency: 10,
    },
    db,
    repo,
    limiter: memoryRateLimiter(),
    storage,
    facilitator,
    orchestrator,
    log,
  });
  const app = new Hono();
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, PUT",
    "access-control-allow-headers": "content-type",
  };
  app.options("/__local_storage/:key", () => new Response(null, { status: 204, headers: cors }));
  app.get("/__local_storage/:key", (c) => {
    const obj = mem.objects.get(c.req.param("key"));
    return obj
      ? new Response(obj, { headers: cors })
      : new Response("not found", { status: 404, headers: cors });
  });
  app.put("/__local_storage/:key", async (c) => {
    mem.objects.set(c.req.param("key"), new Uint8Array(await c.req.arrayBuffer()));
    return new Response(null, { status: 200, headers: cors });
  });
  app.route("/", api);
  serve({ fetch: app.fetch, port: API_PORT, hostname: "127.0.0.1" });

  const info = {
    chainId: CHAIN_ID,
    apiBaseUrl: API_URL,
    rpcUrl: RPC,
    usdg,
    registry,
    registryDeployBlock: Number(regRc.blockNumber),
    payer: { address: payer.address, privateKey: keys.payer, note: "ephemeral fork-only test key" },
    worker: "simulated",
  };
  writeFileSync(OUT, JSON.stringify(info, null, 2));
  log.info({ api: API_URL, rpc: RPC, usdg, registry, out: OUT }, "local stack ready (simulated GPU worker)");
  log.info(
    `web: NEXT_PUBLIC_API_BASE_URL=${API_URL} NEXT_PUBLIC_RPC_URL=${RPC} NEXT_PUBLIC_USDG_ADDRESS=${usdg} NEXT_PUBLIC_RECEIPT_REGISTRY_ADDRESS=${registry}`,
  );

  const stop = async () => {
    orchestrator.stop();
    indexer.stop();
    anvil.kill();
    await pg.stop().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e) => {
  log.error({ err: String(e) }, "local stack failed");
  process.exit(1);
});
