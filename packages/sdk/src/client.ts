import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { UptoEvmScheme } from "@x402/evm/upto/client";
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  getAddress,
  hexToString,
  http,
  isAddressEqual,
  maxUint256,
  parseEventLogs,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from "viem";
import {
  ADDRESSES,
  MAX_INLINE_INPUT_BYTES,
  RECEIPT_STATUS,
  caip2,
  createJobResponseSchema,
  formatUsdg,
  getChain,
  hashBytes,
  isSupportedChainId,
  jobResponseSchema,
  mockUsdgAbi,
  parseUsdg,
  quoteResponseSchema,
  receiptItemSchema,
  receiptRegistryAbi,
  receiptsResponseSchema,
  statsResponseSchema,
  templateIdHash,
  templatesResponseSchema,
  uploadResponseSchema,
  type JobResponse,
  type SupportedChainId,
} from "@execpod/shared";
import type { z } from "zod";
import { ExecPodApiError, ExecPodSafetyError, ExecPodTimeoutError } from "./errors.js";

export type TemplatesResponse = Omit<
  z.infer<typeof templatesResponseSchema>,
  "usdg_address" | "registry_address"
> & {
  usdg_address: Address | null;
  registry_address: Address | null;
};
export type QuoteResponse = z.infer<typeof quoteResponseSchema>;
export type ReceiptItem = z.infer<typeof receiptItemSchema>;
export type ReceiptsResponse = z.infer<typeof receiptsResponseSchema>;
export type StatsResponse = z.infer<typeof statsResponseSchema>;
export type CreatedJob = z.infer<typeof createJobResponseSchema>;
export type { JobResponse };

export const PERMIT2_ADDRESS = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;

export interface ExecPodClientOptions {
  /** e.g. https://api.execpod.xyz */
  apiBaseUrl: string;
  /** Payer for `run` (a viem local account, e.g. privateKeyToAccount). Omit for read-only use. */
  account?: LocalAccount;
  /** 46630 (testnet, default) or 4663 (mainnet). */
  chainId?: SupportedChainId;
  /** JSON-RPC for chain reads (receipt verification, allowance). Defaults to the public RPC. */
  rpcUrl?: string;
  /** Override fetch (tests, custom agents). */
  fetch?: typeof fetch;
}

export interface JobInput {
  templateId: string;
  model: string;
  params?: Record<string, unknown>;
  /** Raw input: JSONL (batch-inference, light-finetune) or JSON `{"texts":[...]}` (embedding). */
  input: string | Uint8Array;
  maxSeconds: number;
}

export interface RunOptions extends JobInput {
  /** Spend ceiling in USDG, e.g. "0.50". The signed Permit2 authorization never exceeds it. */
  maxUsdg: string;
  /** Reuse to make retries safe: same key + same wallet within 24h never charges twice. */
  idempotencyKey?: string;
  /**
   * Called with the ceiling (base units) right before the payment is signed. Throw to abort
   * (the MCP server uses this for its spend caps).
   */
  onAuthorize?: (info: { ceilingBase: bigint; requirements: PaymentRequirements }) => void | Promise<void>;
}

export interface OutputAuth {
  /** The `access_token` from the 202; otherwise the client signs an EIP-191 message with `account`. */
  accessToken?: string;
}

export interface ReceiptCheck {
  name: string;
  ok: boolean;
  api: unknown;
  chain: unknown;
  note?: string;
}

export interface VerifyReceiptResult {
  verified: boolean;
  job_id: Hex;
  chain_id: number;
  registry: Address | null;
  registry_source: "sdk" | "api" | "none";
  checks: ReceiptCheck[];
  output_verified: boolean | null;
}

const FINAL_STATUSES = new Set(["completed", "failed", "timeout"]);

/** True once the job's outcome and its money are settled (receipt may still be pending). */
export function isJobSettled(job: JobResponse): boolean {
  return FINAL_STATUSES.has(job.status) && job.settlement_status !== "pending";
}

export class ExecPodClient {
  readonly chainId: SupportedChainId;
  readonly apiBaseUrl: string;
  private readonly account?: LocalAccount;
  private readonly fetchFn: typeof fetch;
  private readonly rpcUrl: string;
  private publicClient?: PublicClient;
  private templatesCache?: TemplatesResponse;

  constructor(opts: ExecPodClientOptions) {
    const chainId = opts.chainId ?? 46630;
    if (!isSupportedChainId(chainId)) throw new Error(`Unsupported chain ${chainId}`);
    this.chainId = chainId;
    this.apiBaseUrl = opts.apiBaseUrl.replace(/\/+$/, "");
    this.account = opts.account;
    this.fetchFn = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.rpcUrl = opts.rpcUrl ?? getChain(chainId).rpcUrls.default.http[0]!;
  }

  get address(): Address | undefined {
    return this.account?.address;
  }

  // ---------------------------------------------------------------- free endpoints

  async listTemplates(opts: { refresh?: boolean } = {}): Promise<TemplatesResponse> {
    if (this.templatesCache && !opts.refresh) return this.templatesCache;
    const t = templatesResponseSchema.parse(await this.json("GET", "/v1/templates")) as TemplatesResponse;
    if (t.chain_id !== this.chainId) {
      throw new ExecPodSafetyError(
        "WRONG_NETWORK",
        `API is on chain ${t.chain_id} but this client is configured for ${this.chainId}.`,
      );
    }
    this.templatesCache = t;
    return t;
  }

  async quote(q: JobInput & { maxUsdg?: string }): Promise<QuoteResponse> {
    const body: Record<string, unknown> = {
      template_id: q.templateId,
      model: q.model,
      params: q.params ?? {},
      max_seconds: q.maxSeconds,
      ...(q.maxUsdg ? { max_usdg: q.maxUsdg } : {}),
    };
    const bytes = toBytes(q.input);
    if (bytes.length <= MAX_INLINE_INPUT_BYTES) body.input = toText(bytes);
    else body.input_ref = await this.upload(q.templateId, bytes);
    return quoteResponseSchema.parse(await this.json("POST", "/v1/quote", body));
  }

  async getStats(): Promise<StatsResponse> {
    return statsResponseSchema.parse(await this.json("GET", "/v1/stats"));
  }

  async listReceipts(
    q: {
      templateId?: string;
      requester?: Address;
      status?: "completed" | "timeout";
      /** Payment tx or receipt tx hash. */
      tx?: string;
      cursor?: string;
      limit?: number;
    } = {},
  ) {
    const p = new URLSearchParams();
    if (q.templateId) p.set("template_id", q.templateId);
    if (q.requester) p.set("requester", q.requester);
    if (q.status) p.set("status", q.status);
    if (q.tx) p.set("tx", q.tx);
    if (q.cursor) p.set("cursor", q.cursor);
    if (q.limit) p.set("limit", String(q.limit));
    const qs = p.toString();
    return receiptsResponseSchema.parse(await this.json("GET", `/v1/receipts${qs ? `?${qs}` : ""}`));
  }

  async getReceipt(id: string): Promise<ReceiptItem | null> {
    const jobId = asJobId(id);
    try {
      return receiptItemSchema.parse(await this.json("GET", `/v1/receipts/${jobId}`));
    } catch (e) {
      if (e instanceof ExecPodApiError && e.status === 404) return null;
      throw e;
    }
  }

  // ---------------------------------------------------------------- paid flow

  /**
   * Submits a paid job: 402 → validate the requirements → sign a Permit2 `upto` authorization for the
   * ceiling → 202. The server later settles only the metered cost (≤ ceiling).
   */
  async run(o: RunOptions): Promise<CreatedJob> {
    const account = this.requireAccount();
    const ceiling = parseUsdg(o.maxUsdg);
    const templates = await this.listTemplates();
    const bytes = toBytes(o.input);
    const body: Record<string, unknown> = {
      template_id: o.templateId,
      model: o.model,
      params: o.params ?? {},
      max_usdg: o.maxUsdg,
      max_seconds: o.maxSeconds,
      idempotency_key: o.idempotencyKey ?? globalThis.crypto.randomUUID(),
    };
    if (bytes.length <= MAX_INLINE_INPUT_BYTES) body.input = toText(bytes);
    else body.input_ref = await this.upload(o.templateId, bytes);

    const first = await this.request("POST", "/v1/jobs", body);
    if (first.status !== 402) throw await apiError(first);
    const pr = await readPaymentRequired(first);
    const requirements = this.checkRequirements(pr, ceiling, templates);

    await o.onAuthorize?.({ ceilingBase: ceiling, requirements });

    const created = await new UptoEvmScheme(account).createPaymentPayload(pr.x402Version, requirements);
    const payload: PaymentPayload = {
      x402Version: pr.x402Version,
      resource: pr.resource,
      accepted: requirements,
      payload: created.payload,
    };
    const res = await this.request("POST", "/v1/jobs", body, {
      "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload),
    });
    if (res.status !== 202 && res.status !== 200) throw await apiError(res);
    return createJobResponseSchema.parse(await res.json());
  }

  /** Refuse anything other than exactly what we asked for: never sign more than max_usdg. */
  private checkRequirements(pr: PaymentRequired, ceiling: bigint, t: TemplatesResponse): PaymentRequirements {
    const network = caip2(this.chainId);
    const req = pr.accepts.find((a) => a.scheme === "upto" && a.network === network);
    if (!req) throw new ExecPodSafetyError("PAYMENT_UNSUPPORTED", `No upto requirement for ${network}.`);
    if (!/^\d+$/.test(req.amount) || BigInt(req.amount) > ceiling) {
      throw new ExecPodSafetyError(
        "CEILING_EXCEEDED",
        `Server asked to authorize ${req.amount} base units; max_usdg allows ${ceiling}. Refusing to sign.`,
      );
    }
    const expectedAsset = ADDRESSES[this.chainId].usdg ?? t.usdg_address;
    if (!expectedAsset || !isAddressEqual(req.asset as Address, expectedAsset)) {
      throw new ExecPodSafetyError(
        "WRONG_ASSET",
        `Payment asset ${req.asset} is not USDG on chain ${this.chainId}.`,
      );
    }
    const fac = (req.extra as Record<string, unknown> | undefined)?.facilitatorAddress;
    if (typeof fac !== "string")
      throw new ExecPodSafetyError("PAYMENT_UNSUPPORTED", "402 lacks facilitatorAddress.");
    return req;
  }

  async getJob(id: string, auth: OutputAuth = {}): Promise<JobResponse> {
    const jobId = asJobId(id);
    const headers = await this.outputHeaders(jobId, auth);
    return jobResponseSchema.parse(await this.json("GET", `/v1/jobs/${jobId}`, undefined, headers));
  }

  /** Polls until the job finished and its settlement is final (or `untilReceipt`: receipt too). */
  async waitForJob(
    jobId: string,
    o: OutputAuth & { timeoutMs?: number; intervalMs?: number; untilReceipt?: boolean } = {},
  ): Promise<JobResponse> {
    const deadline = Date.now() + (o.timeoutMs ?? 15 * 60_000);
    let last: JobResponse | null = null;
    for (;;) {
      last = await this.getJob(jobId, o);
      const done = isJobSettled(last) && (!o.untilReceipt || last.receipt_status !== "pending");
      if (done) return last;
      if (Date.now() >= deadline) throw new ExecPodTimeoutError(`Job ${jobId} still ${last.status}`, last);
      await sleep(o.intervalMs ?? 2_000);
    }
  }

  /** Output bytes, checked against the job's output_hash. null if no output or not authorized. */
  async getOutput(job: JobResponse): Promise<Uint8Array | null> {
    let bytes: Uint8Array | null = null;
    if (job.output_inline != null) {
      bytes =
        job.output_encoding === "base64"
          ? base64ToBytes(job.output_inline)
          : new TextEncoder().encode(job.output_inline);
    } else if (job.output_url) {
      const r = await this.fetchFn(job.output_url);
      if (!r.ok)
        throw new ExecPodApiError(
          r.status,
          "OUTPUT_DOWNLOAD_FAILED",
          `Output download failed (${r.status}).`,
        );
      bytes = new Uint8Array(await r.arrayBuffer());
    }
    if (bytes && job.output_hash && hashBytes(bytes) !== job.output_hash) {
      throw new ExecPodSafetyError("OUTPUT_HASH_MISMATCH", "Downloaded output does not match output_hash.");
    }
    return bytes;
  }

  // ---------------------------------------------------------------- chain

  /**
   * Compares the API's view with the registry and the USDG transfer on chain, and recomputes the
   * output hash when the output is accessible.
   */
  async verifyReceipt(id: string, auth: OutputAuth = {}): Promise<VerifyReceiptResult> {
    const jobId = asJobId(id);
    const pub = this.chain();
    const t = await this.listTemplates();
    const sdkRegistry = ADDRESSES[this.chainId].receiptRegistry;
    const registry = sdkRegistry ?? t.registry_address;
    const registrySource = sdkRegistry ? "sdk" : t.registry_address ? "api" : "none";
    const job = await this.getJob(jobId, auth);
    const checks: ReceiptCheck[] = [];
    const add = (name: string, api: unknown, chain: unknown, ok = eq(api, chain), note?: string) =>
      checks.push({ name, ok, api, chain, ...(note ? { note } : {}) });

    if (!registry) {
      add("registry_configured", null, null, false, "No receipt registry is configured for this chain yet.");
      return {
        verified: false,
        job_id: jobId,
        chain_id: this.chainId,
        registry: null,
        registry_source: "none",
        checks,
        output_verified: null,
      };
    }
    if (sdkRegistry && t.registry_address && !isAddressEqual(sdkRegistry, t.registry_address)) {
      add("registry_address", t.registry_address, sdkRegistry, false, "API reports a different registry.");
    }

    const r = await pub.readContract({
      address: registry,
      abi: receiptRegistryAbi,
      functionName: "receipts",
      args: [jobId],
    });
    const exists = r.status !== RECEIPT_STATUS.None;
    add("receipt_exists", job.receipt_status, exists ? "recorded" : "missing", exists);
    if (exists) {
      const apiStatus =
        job.status === "timeout"
          ? RECEIPT_STATUS.Timeout
          : job.status === "completed"
            ? RECEIPT_STATUS.Completed
            : -1;
      add("requester", getAddress(job.requester), getAddress(r.requester));
      add("status", apiStatus, r.status);
      // The API reports template_version as the full tag ("batch-inference@1.0.0"), the exact hashed string.
      const tag = job.template_version.includes("@")
        ? job.template_version
        : `${job.template_id}@${job.template_version}`;
      add("template_id", templateIdHash(tag), r.templateId);
      add("input_hash", job.input_hash, r.inputHash);
      add("output_hash", job.output_hash, r.outputHash);
      add("payment_tx", job.payment_tx, r.paymentTx);
      add("duration_ms", job.duration_ms, r.durationMs);
      add("cost_base_units", job.cost_base_units, r.costUsdg.toString());
      add("gpu_type", job.gpu_type, hexToString(r.gpuType, { size: 32 }).replace(/\0+$/, ""));

      // The receipt's paymentTx must be a successful USDG transfer requester → payee of exactly costUsdg.
      const usdg = ADDRESSES[this.chainId].usdg ?? t.usdg_address;
      let transfer: { ok: boolean; chain: unknown; note?: string } = {
        ok: false,
        chain: null,
        note: "no payment tx",
      };
      if (r.paymentTx && usdg) {
        try {
          const rc = await pub.getTransactionReceipt({ hash: r.paymentTx });
          const logs = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: rc.logs }).filter(
            (l) => isAddressEqual(l.address, usdg) && isAddressEqual(l.args.from, r.requester),
          );
          const moved = logs.reduce((s, l) => s + l.args.value, 0n);
          transfer = {
            ok: rc.status === "success" && moved === r.costUsdg,
            chain: { status: rc.status, usdg_transferred: moved.toString() },
          };
        } catch (e) {
          transfer = { ok: false, chain: null, note: `payment tx not found: ${String(e).slice(0, 120)}` };
        }
      }
      add("payment_transfer", r.costUsdg.toString(), transfer.chain, transfer.ok, transfer.note);
    }

    let outputVerified: boolean | null = null;
    if (exists) {
      try {
        const out = await this.getOutput(job);
        if (out) {
          outputVerified = hashBytes(out) === r.outputHash;
          add("output_bytes_hash", hashBytes(out), r.outputHash, outputVerified);
        }
      } catch (e) {
        outputVerified = false;
        add("output_bytes_hash", String(e).slice(0, 120), r.outputHash, false);
      }
    }
    return {
      verified: checks.every((c) => c.ok),
      job_id: jobId,
      chain_id: this.chainId,
      registry,
      registry_source: registrySource,
      checks,
      output_verified: outputVerified,
    };
  }

  /** One-time `approve(Permit2, max)` for USDG. Costs ETH gas; no-op when already approved. */
  async ensurePermit2Allowance(
    o: { minimum?: bigint } = {},
  ): Promise<{ alreadyApproved: boolean; tx: Hex | null }> {
    const account = this.requireAccount();
    const usdg = await this.usdgAddress();
    const pub = this.chain();
    const allowance = await pub.readContract({
      address: usdg,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account.address, PERMIT2_ADDRESS],
    });
    if (allowance >= (o.minimum ?? maxUint256 / 2n)) return { alreadyApproved: true, tx: null };
    const wallet = createWalletClient({
      chain: getChain(this.chainId),
      transport: http(this.rpcUrl),
      account,
    });
    const tx = await wallet.writeContract({
      address: usdg,
      abi: erc20Abi,
      functionName: "approve",
      args: [PERMIT2_ADDRESS, maxUint256],
    });
    const rc = await pub.waitForTransactionReceipt({ hash: tx });
    if (rc.status !== "success") throw new Error("approve reverted");
    return { alreadyApproved: false, tx };
  }

  async usdgBalance(owner?: Address): Promise<{ base: bigint; usdg: string }> {
    const who = owner ?? this.requireAccount().address;
    const base = await this.chain().readContract({
      address: await this.usdgAddress(),
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [who],
    });
    return { base, usdg: formatUsdg(base) };
  }

  /** Testnet only: MockUSDG faucet (100 test USDG per 24h, no value). */
  async claimTestUsdg(): Promise<Hex> {
    if (this.chainId !== 46630)
      throw new ExecPodSafetyError("TESTNET_ONLY", "The USDG faucet exists on testnet only.");
    const account = this.requireAccount();
    const wallet = createWalletClient({
      chain: getChain(this.chainId),
      transport: http(this.rpcUrl),
      account,
    });
    const tx = await wallet.writeContract({
      address: await this.usdgAddress(),
      abi: mockUsdgAbi,
      functionName: "faucet",
    });
    await this.chain().waitForTransactionReceipt({ hash: tx });
    return tx;
  }

  // ---------------------------------------------------------------- internals

  private requireAccount(): LocalAccount {
    if (!this.account)
      throw new ExecPodSafetyError("NO_WALLET", "This call needs a wallet (account option).");
    return this.account;
  }

  private async usdgAddress(): Promise<Address> {
    const a = ADDRESSES[this.chainId].usdg ?? (await this.listTemplates()).usdg_address;
    if (!a) throw new ExecPodSafetyError("NO_USDG", `USDG address unknown for chain ${this.chainId}.`);
    return a;
  }

  private chain(): PublicClient {
    this.publicClient ??= createPublicClient({ chain: getChain(this.chainId), transport: http(this.rpcUrl) });
    return this.publicClient;
  }

  private async outputHeaders(jobId: Hex, auth: OutputAuth): Promise<Record<string, string>> {
    if (auth.accessToken) return { authorization: `Bearer ${auth.accessToken}` };
    if (!this.account?.signMessage) return {};
    const ts = Math.floor(Date.now() / 1000);
    const signature = await this.account.signMessage({ message: `ExecPod output access ${jobId} ${ts}` });
    return { "x-execpod-signature": signature, "x-execpod-timestamp": String(ts) };
  }

  private async upload(templateId: string, bytes: Uint8Array): Promise<string> {
    const contentType = templateId === "embedding" ? "application/json" : "application/jsonl";
    const u = uploadResponseSchema.parse(
      await this.json("POST", "/v1/uploads", {
        template_id: templateId,
        size_bytes: bytes.length,
        content_type: contentType,
      }),
    );
    const r = await this.fetchFn(u.upload_url, {
      method: "PUT",
      body: bytes,
      headers: { "content-type": contentType },
    });
    if (!r.ok) throw new ExecPodApiError(r.status, "UPLOAD_FAILED", `Input upload failed (${r.status}).`);
    return u.input_ref;
  }

  private request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.fetchFn(`${this.apiBaseUrl}${path}`, {
      method,
      headers: {
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  private async json(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<unknown> {
    const r = await this.request(method, path, body, headers);
    if (!r.ok) throw await apiError(r);
    return r.json();
  }
}

async function readPaymentRequired(r: Response): Promise<PaymentRequired> {
  const h = r.headers.get("PAYMENT-REQUIRED");
  if (h) return decodePaymentRequiredHeader(h);
  return (await r.json()) as PaymentRequired;
}

async function apiError(r: Response): Promise<ExecPodApiError> {
  let body: { error?: { code?: string; message?: string; details?: Record<string, unknown> } } = {};
  try {
    body = (await r.json()) as typeof body;
  } catch {
    /* non-JSON */
  }
  const code = body.error?.code ?? (r.status === 402 ? "PAYMENT_REQUIRED" : "HTTP_ERROR");
  let message = body.error?.message ?? `HTTP ${r.status}`;
  if (code === "PERMIT2_ALLOWANCE_REQUIRED") message += " Run `await client.ensurePermit2Allowance()` once.";
  return new ExecPodApiError(r.status, code, message, body.error?.details ?? {});
}

/** Job ids are bytes32 hex; reject anything else before it reaches a URL or the chain. */
export function asJobId(id: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(id))
    throw new ExecPodSafetyError("INVALID_JOB_ID", "job_id must be 0x + 64 hex chars.");
  return id.toLowerCase() as Hex;
}

/** atob works in browsers and Node 16+; Buffer does not exist in browsers. */
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === "string" ? new TextEncoder().encode(input) : input;
}

function toText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function eq(a: unknown, b: unknown): boolean {
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
