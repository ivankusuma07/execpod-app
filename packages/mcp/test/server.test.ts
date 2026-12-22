import { mkdtemp, readFile, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { ExecPodClient } from "@execpod/sdk";
import { SpendLedger } from "../src/ledger.js";
import { createServer } from "../src/server.js";
import { BASE, fakeApi, JOB } from "./fake-api.js";

const KEY = generatePrivateKey();
let dir: string;
let work: string;
let logs: string[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "execpod-mcp-"));
  work = join(dir, "work");
  await mkdir(work);
  logs = [];
});

async function connect(
  o: { paid?: boolean; api?: ReturnType<typeof fakeApi>; maxJob?: bigint; daily?: bigint } = {},
) {
  const api = o.api ?? fakeApi();
  const paid = o.paid ?? true;
  const client = new ExecPodClient({
    apiBaseUrl: BASE,
    fetch: api.fetch,
    ...(paid ? { account: privateKeyToAccount(KEY) } : {}),
  });
  const ledger = new SpendLedger(join(dir, "home", "spend.json"));
  const server = createServer({
    client,
    ledger,
    paid,
    config: { maxJobBase: o.maxJob ?? 500_000n, dailyCapBase: o.daily ?? 5_000_000n, workdir: work },
    log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await mcp.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    return { isError: Boolean(r.isError), data: JSON.parse(text), text };
  };
  return { mcp, call, api, ledger };
}

const job = {
  template_id: "batch-inference",
  model: "Qwen/Qwen2.5-7B-Instruct",
  input: '{"id":"q1","prompt":"hi"}\n',
  max_seconds: 120,
};

describe("tool registration", () => {
  it("read-only mode does not register run_job at all", async () => {
    const { mcp } = await connect({ paid: false });
    const names = (await mcp.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["get_job_result", "list_templates", "quote_job", "verify_receipt"]);
  });

  it("paid mode registers all five tools", async () => {
    const { mcp } = await connect();
    const tools = (await mcp.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_job_result",
      "list_templates",
      "quote_job",
      "run_job",
      "verify_receipt",
    ]);
    expect(tools.find((t) => t.name === "run_job")!.annotations?.readOnlyHint).toBe(false);
  });
});

describe("free tools", () => {
  it("list_templates reports mode and caps", async () => {
    const { call } = await connect({ paid: false });
    const r = await call("list_templates");
    expect(r.data).toMatchObject({
      chain_id: 46630,
      paid_mode: false,
      caps: { max_job_usdg: "0.5", daily_cap_usdg: "5" },
    });
  });

  it("quote_job reads input_path inside the working directory", async () => {
    await writeFile(join(work, "in.jsonl"), job.input);
    const { call, api } = await connect({ paid: false });
    const { input: _i, ...rest } = job;
    const r = await call("quote_job", { ...rest, input_path: "in.jsonl" });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ valid: true, estimate_measured: false, worst_case_cost_usdg: "0.02724" });
    expect(JSON.parse(api.calls.find((c) => c.path === "/v1/quote")!.body!).input).toBe(job.input);
  });

  it.each(["../secret.txt", join("..", "..", "etc", "passwd")])(
    "refuses input_path outside the working directory: %s",
    async (p) => {
      await writeFile(join(dir, "secret.txt"), "top secret");
      const { call, api } = await connect({ paid: false });
      const { input: _i, ...rest } = job;
      const r = await call("quote_job", { ...rest, input_path: p });
      expect(r.isError).toBe(true);
      expect(r.data.error.code).toBe("PATH_NOT_ALLOWED");
      expect(api.calls.some((c) => c.path === "/v1/quote")).toBe(false);
    },
  );

  it("refuses an input_path symlink that escapes the working directory", async (ctx) => {
    await writeFile(join(dir, "secret.txt"), "top secret");
    try {
      await symlink(join(dir, "secret.txt"), join(work, "link.jsonl"));
    } catch {
      ctx.skip(); // symlinks need privileges on Windows
    }
    const { call } = await connect({ paid: false });
    const { input: _i, ...rest } = job;
    const r = await call("quote_job", { ...rest, input_path: "link.jsonl" });
    expect(r.data.error.code).toBe("PATH_NOT_ALLOWED");
  });

  it("requires exactly one of input / input_path", async () => {
    const { call } = await connect({ paid: false });
    expect((await call("quote_job", { ...job, input_path: "x" })).data.error.code).toBe("INVALID_REQUEST");
  });

  it("get_job_result works read-only (public fields) and refuses save_to outside", async () => {
    const { call } = await connect({ paid: false });
    const r = await call("get_job_result", { job_id: JOB });
    expect(r.data).toMatchObject({ job_id: JOB, status: "completed", cost_usdg: "0.002815" });
    const bad = await call("get_job_result", { job_id: JOB, save_to: "../out.jsonl" });
    expect(bad.data.error.code).toBe("PATH_NOT_ALLOWED");
  });

  it("get_job_result writes output to save_to inside the working directory", async () => {
    const { call, api } = await connect({ paid: false });
    const r = await call("get_job_result", { job_id: JOB, save_to: "out/result.jsonl" });
    expect(r.data.output).toMatchObject({ available: true, saved_to: join("out", "result.jsonl") });
    expect(await readFile(join(work, "out", "result.jsonl"), "utf8")).toBe(api.output);
  });
});

describe("run_job guardrails", () => {
  it("refuses max_usdg above MAX_JOB_USDG before contacting the API", async () => {
    const { call, api } = await connect();
    const r = await call("run_job", { ...job, max_usdg: "0.51" });
    expect(r.data.error.code).toBe("MAX_JOB_USDG_EXCEEDED");
    expect(api.calls.filter((c) => c.path === "/v1/jobs")).toHaveLength(0);
  });

  it("runs, waits, returns the output and corrects the ledger to the actual cost", async () => {
    const { call, ledger, api } = await connect();
    const r = await call("run_job", { ...job, max_usdg: "0.50" });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({
      job_id: JOB,
      status: "completed",
      cost_usdg: "0.002815",
      output: { available: true, text: api.output },
    });
    expect(api.paidCeiling()).toBe("500000");
    expect(await ledger.spent24h()).toBe(2815n);
  });

  it("enforces the rolling daily cap counting ceilings of pending jobs", async () => {
    const { call, ledger, api } = await connect({ daily: 1_000_000n });
    await ledger.reserve(600_000n, 10_000_000n); // an earlier job still pending at its ceiling
    const r = await call("run_job", { ...job, max_usdg: "0.50" });
    expect(r.data.error.code).toBe("DAILY_CAP_EXCEEDED");
    // the 402 was fetched but nothing was signed
    expect(api.calls.filter((c) => c.path === "/v1/jobs" && c.headers["PAYMENT-SIGNATURE"])).toHaveLength(0);
  });

  it("releases the reservation when the API rejects the signed payment", async () => {
    const api = fakeApi({ status: 402, errorCode: "INSUFFICIENT_USDG" });
    const { call, ledger } = await connect({ api });
    const r = await call("run_job", { ...job, max_usdg: "0.50" });
    expect(r.data.error.code).toBe("INSUFFICIENT_USDG");
    expect(await ledger.spent24h()).toBe(0n);
  });

  it("412 gives the one-line allowance fix", async () => {
    const api = fakeApi({ status: 412, errorCode: "PERMIT2_ALLOWANCE_REQUIRED" });
    const { call } = await connect({ api });
    const r = await call("run_job", { ...job, max_usdg: "0.50" });
    expect(r.data.error.code).toBe("PERMIT2_ALLOWANCE_REQUIRED");
    expect(r.data.error.message).toContain("npx -y execpod-mcp approve");
  });

  it("wait=false returns the job id without the access token", async () => {
    const { call } = await connect();
    const r = await call("run_job", { ...job, max_usdg: "0.50", wait: false });
    expect(r.data.job_id).toBe(JOB);
    expect(r.text).not.toContain("epat_secret_token");
  });

  it("never puts the private key, signatures or inputs in tool output or logs", async () => {
    const { call, api } = await connect();
    const secretInput = '{"id":"q1","prompt":"my-confidential-prompt-text"}\n';
    const r = await call("run_job", { ...job, input: secretInput, max_usdg: "0.50" });
    const sig = api.calls.find((c) => c.headers["PAYMENT-SIGNATURE"])!.headers["PAYMENT-SIGNATURE"]!;
    const everything = r.text + logs.join("\n");
    expect(everything).not.toContain(KEY.slice(2));
    expect(everything).not.toContain(sig.slice(0, 40));
    expect(everything).not.toContain("my-confidential-prompt-text");
    expect(logs.join("\n")).toContain(JOB);
  });
});
