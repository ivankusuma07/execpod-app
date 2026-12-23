import { base64ToBytes } from "../src/services/bytes.js";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type {
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import { UptoEvmScheme } from "@x402/evm/upto/client";
import { inject, vi } from "vitest";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { ADDRESSES, hashBytes, type WorkerResult } from "@execpod/shared";
import { createApp } from "../src/app.js";
import type { AppSettings } from "../src/context.js";
import { createDb } from "../src/db/client.js";
import type { FacilitatorClient } from "../src/lib/facilitator.js";
import { memoryRateLimiter } from "../src/lib/redis.js";
import type { ReceiptInput, Relayer } from "../src/lib/relayer.js";
import { memoryStorage } from "../src/lib/storage.js";
import type { CallOutcome, WorkerClient } from "../src/lib/workers.js";
import { JobRepo } from "../src/services/jobs.js";
import { Orchestrator } from "../src/services/orchestrator.js";

// Tests run on chain 46630, where the SDK only accepts the pinned MockUSDG address.
export const USDG = ADDRESSES[46630].usdg!;
export const PAYTO = "0x2000000000000000000000000000000000000002" as const;
export const FACILITATOR = "0x3000000000000000000000000000000000000003" as const;
export const SECRET = "s".repeat(40);
export const TX = ("0x" + "ab".repeat(32)) as Hex;
export const RECEIPT_TX = ("0x" + "cd".repeat(32)) as Hex;

const { db, sql: pg } = createDb(inject("databaseUrl"), 4);
export { db, pg };

export async function resetDb() {
  await db.execute(sql`truncate jobs, job_events, uploads, receipts_index, indexer_state, daily_spend`);
}

export const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

/** Worker fake: records spawned jobs; the test decides what each call returns. */
export function fakeWorkers() {
  const spawned: Record<string, unknown>[] = [];
  let outcome: (job: Record<string, unknown>) => CallOutcome = (job) => ({
    kind: "done",
    result: okResult(job),
  });
  const w: WorkerClient & { spawned: typeof spawned; respond: (f: typeof outcome) => void } = {
    spawned,
    respond: (f) => (outcome = f),
    spawn: vi.fn(async (_t, job) => {
      spawned.push(job);
      return `fc-${spawned.length}`;
    }),
    poll: vi.fn(async (callId) => outcome(spawned[Number(callId.slice(3)) - 1]!)),
    cancel: vi.fn(async () => {}),
  };
  return w;
}

export function okResult(job: Record<string, unknown>, over: Partial<WorkerResult> = {}): WorkerResult {
  const out = '{"id":"q1","completion":"ok","finish_reason":"stop"}\n';
  return {
    job_id: job.job_id as string,
    template_version: job.template_version as string,
    exit_status: "completed",
    error_code: null,
    error_message: null,
    gpu_type: "AMPERE_24",
    started_at: "2026-12-21T12:00:00.000Z",
    finished_at: "2026-12-21T12:00:12.400Z",
    duration_ms: 12_400,
    load_ms: 2_400,
    run_ms: 10_000,
    input_hash: hashBytes(base64ToBytes(job.input_b64 as string)),
    output_hash: hashBytes(out),
    output_inline: out,
    output_encoding: "utf8",
    output_content_type: "application/jsonl",
    output_filename: "output.jsonl",
    output_uploaded: false,
    output_bytes: out.length,
    metrics: { items: 1 },
    ...over,
  };
}

export function fakeFacilitator() {
  const settles: PaymentRequirements[] = [];
  let verifyRes: VerifyResponse = { isValid: true, payer: "0x" };
  let settleRes: (r: PaymentRequirements) => SettleResponse = (r) => ({
    success: true,
    transaction: TX,
    network: r.network,
    amount: r.amount,
  });
  const f: FacilitatorClient & {
    settles: typeof settles;
    setVerify: (v: VerifyResponse) => void;
    setSettle: (s: typeof settleRes) => void;
  } = {
    settles,
    setVerify: (v) => (verifyRes = v),
    setSettle: (s) => (settleRes = s),
    verify: vi.fn(async () => verifyRes),
    settle: vi.fn(async (_p: PaymentPayload, r: PaymentRequirements) => {
      settles.push(r);
      return settleRes(r);
    }),
    facilitatorAddress: async () => FACILITATOR,
  };
  return f;
}

export function fakeRelayer() {
  const records: ReceiptInput[] = [];
  const r: Relayer & { records: ReceiptInput[] } = {
    records,
    record: vi.fn(async (x: ReceiptInput) => {
      records.push(x);
      return { tx: RECEIPT_TX, alreadyRecorded: false };
    }),
  };
  return r;
}

export function harness(over: Partial<AppSettings> = {}) {
  const settings: AppSettings = {
    chainId: 46630,
    publicBaseUrl: "http://api.test",
    webOrigin: "http://web.test",
    usdg: USDG,
    payTo: PAYTO,
    registry: null,
    markupBps: 1000,
    minJobFeeBase: 0n,
    apiSecret: SECRET,
    jobsEnabled: true,
    maxConcurrency: 10,
    ...over,
  };
  const repo = new JobRepo(db);
  const storage = memoryStorage();
  const workers = fakeWorkers();
  const facilitator = fakeFacilitator();
  const relayer = fakeRelayer();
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
  const kicked: Hex[] = [];
  const app = createApp({
    settings,
    db,
    repo,
    limiter: memoryRateLimiter(),
    storage,
    facilitator,
    orchestrator: { kick: (id: Hex) => void kicked.push(id) },
    log: silentLog,
  });
  return { app, repo, storage, workers, facilitator, relayer, orchestrator, kicked, settings };
}

export type Harness = ReturnType<typeof harness>;

export function jobBody(over: Record<string, unknown> = {}) {
  return {
    template_id: "batch-inference",
    model: "Qwen/Qwen2.5-7B-Instruct",
    params: { max_tokens: 64 },
    input: '{"id":"q1","prompt":"hello"}\n',
    max_usdg: "0.50",
    max_seconds: 120,
    idempotency_key: randomUUID(),
    ...over,
  };
}

export function post(h: Harness, path: string, body: unknown, headers: Record<string, string> = {}) {
  return h.app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export function newWallet(): PrivateKeyAccount {
  return privateKeyToAccount(generatePrivateKey());
}

/** Sign the 402's requirements with the official x402 upto client, like an agent would. */
export async function signPayment(account: PrivateKeyAccount, pr: PaymentRequired): Promise<string> {
  const req = pr.accepts[0]!;
  const created = await new UptoEvmScheme(account).createPaymentPayload(2, req);
  const payload: PaymentPayload = {
    x402Version: 2,
    resource: pr.resource,
    accepted: req,
    payload: created.payload,
  };
  return encodePaymentSignatureHeader(payload);
}

/** 402 → sign → 202. Returns the accepted response JSON. */
export async function submitPaid(h: Harness, body = jobBody(), account = newWallet()) {
  const r402 = await post(h, "/v1/jobs", body);
  if (r402.status !== 402) throw new Error(`expected 402, got ${r402.status}: ${await r402.text()}`);
  const header = await signPayment(account, (await r402.json()) as PaymentRequired);
  const r = await post(h, "/v1/jobs", body, { "payment-signature": header });
  return { res: r, json: (await r.json()) as Record<string, unknown>, account, body, header };
}

/** Test-only: read a JSON response body loosely typed. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJson(r: Response | Promise<Response>): Promise<any> {
  return (await r).json();
}
