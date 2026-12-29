import type { Page } from "@playwright/test";
import { ADDRESSES } from "@execpod/shared";
import { apiEmpty, expect, main, SIGNING_WALLET, test } from "./fixtures";

const JOB = `0x${"ab".repeat(32)}`;
/** Served from the API origin: the page's CSP blocks connections to unknown hosts. */
const FILE_PATH = "/test-files/output.jsonl";
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization,content-type,payment-signature",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};

const job = (receipt: "pending" | "recorded", origin: string) => ({
  job_id: JOB,
  template_id: "batch-inference",
  template_version: "batch-inference@1.0.0",
  model: "Qwen/Qwen2.5-7B-Instruct",
  requester: "0x1111111111111111111111111111111111111111",
  status: "completed",
  settlement_status: "settled",
  receipt_status: receipt,
  gpu_type: "AMPERE_24",
  duration_sec: 20.163,
  duration_ms: 20_163,
  load_ms: 15_836,
  run_ms: 4_327,
  cost_usdg: "0.019638",
  cost_base_units: "19638",
  job_fee_usdg: "0.015",
  max_usdg: "0.5",
  output_inline: null,
  output_encoding: null,
  output_url: origin + FILE_PATH,
  input_hash: `0x${"11".repeat(32)}`,
  output_hash: `0x${"44".repeat(32)}`,
  payment_tx: `0x${"22".repeat(32)}`,
  receipt_tx: receipt === "recorded" ? `0x${"33".repeat(32)}` : null,
  metrics: null,
  error: null,
  created_at: new Date().toISOString(),
  started_at: new Date().toISOString(),
  finished_at: new Date().toISOString(),
});

/** Mocked API, chain and wallet: nothing is signed for real and nothing can move funds. */
async function startPaidJob(
  page: Page,
  receipt: () => "pending" | "recorded",
  overrides: () => Record<string, unknown> = () => ({}),
  opts: { code?: string; submitError?: object; run?: boolean } = {},
) {
  await page.addInitScript(SIGNING_WALLET);
  await apiEmpty(page);
  await page.route(/\/v1\/jobs/, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (req.method() === "GET")
      return route.fulfill({
        json: { ...job(receipt(), new URL(req.url()).origin), ...overrides() },
        headers: cors,
      });
    if (!req.headers()["payment-signature"]) {
      // The SDK reads the requirements from the body when the PAYMENT-REQUIRED header is absent.
      const pr = {
        x402Version: 2,
        resource: { url: req.url(), description: "job", mimeType: "application/json" },
        accepts: [
          {
            scheme: "upto",
            network: "eip155:46630",
            amount: "500000",
            asset: ADDRESSES[46630].usdg!,
            payTo: "0x2000000000000000000000000000000000000002",
            maxTimeoutSeconds: 1020,
            extra: {
              name: "Global Dollar",
              version: "1",
              facilitatorAddress: "0x3000000000000000000000000000000000000003",
            },
          },
        ],
      };
      return route.fulfill({ status: 402, json: pr, headers: cors });
    }
    if (opts.submitError)
      return route.fulfill({ status: 402, json: { error: opts.submitError }, headers: cors });
    return route.fulfill({
      status: 202,
      headers: cors,
      json: {
        job_id: JOB,
        status: "queued",
        poll_url: `/v1/jobs/${JOB}`,
        max_usdg: "0.5",
        effective_timeout_sec: 120,
        access_token: "epat_test",
      },
    });
  });
  // Every chain read (USDG balance and Permit2 allowance) returns 1,000,000 USDG.
  await page.route(
    () => true,
    async (route) => {
      const body = route.request().postData();
      if (!body?.includes('"jsonrpc"')) return route.fallback();
      const one = (c: { id: number; method: string }) => ({
        jsonrpc: "2.0",
        id: c.id,
        result:
          c.method === "eth_chainId"
            ? "0xb626"
            : c.method === "eth_getCode"
              ? (opts.code ?? "0x")
              : `0x${(10n ** 12n).toString(16).padStart(64, "0")}`,
      });
      const calls = JSON.parse(body);
      return route.fulfill({ json: Array.isArray(calls) ? calls.map(one) : one(calls), headers: cors });
    },
  );

  await page.goto("/playground");
  const panel = main(page).getByTestId("run-panel");
  await panel.getByRole("button", { name: "Connect wallet" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /MetaMask|Browser Wallet|Injected/i })
    .first()
    .click();
  if (opts.run === false) return panel;
  await expect(panel).toHaveAttribute("data-phase", "ready");
  await panel.getByRole("button", { name: "Run paid job" }).click();
  return panel;
}

test("a settled job is shown at once, while its output file is still downloading", async ({ page }) => {
  let receipt: "pending" | "recorded" = "pending";
  let finishDownload = () => {};
  const held = new Promise<void>((r) => (finishDownload = r));
  await page.route(`**${FILE_PATH}`, async (route) => {
    await held;
    await route.fulfill({ body: '{"id":"1","completion":"hello"}\n', headers: cors });
  });
  const panel = await startPaidJob(page, () => receipt);
  await expect(main(page).getByTestId("run-notice")).toContainText("Payment settled. Recording the receipt");

  receipt = "recorded";
  const result = main(page).getByTestId("run-result");
  await expect(result).toContainText("Job completed and settled");
  await expect(panel).toHaveAttribute("data-phase", "success");
  await expect(result.getByTestId("charged")).toHaveText("0.019638");
  await expect(result).toContainText("includes 0.015 USDG job fee");
  const share = new URL((await result.getByRole("link", { name: "Share on X" }).getAttribute("href"))!);
  expect(share.origin + share.pathname).toBe("https://x.com/intent/post");
  expect(share.searchParams.get("text")).toContain("20.2 GPU seconds for 0.019638 USDG");
  expect(share.searchParams.get("url")).toContain(`/receipts/${JOB}`);
  await expect(result.getByTestId("output-status")).toContainText("Downloading");
  await expect(result.getByRole("button", { name: "Download output" })).toHaveCount(0);

  finishDownload();
  await expect(result.getByRole("button", { name: "Download output" })).toBeVisible();
  await expect(result.getByTestId("output-status")).toHaveCount(0);
  await expect(result).toContainText("hello");
});

test("a failed output download does not hide that the job is paid and done", async ({ page }) => {
  await page.route(`**${FILE_PATH}`, (route) => route.abort("connectionreset"));
  await startPaidJob(page, () => "recorded");
  const result = main(page).getByTestId("run-result");
  await expect(result).toContainText("Job completed and settled");
  await expect(result.getByTestId("output-status")).toContainText("could not be downloaded");
  await expect(result.getByRole("link", { name: /View receipt/ })).toBeVisible();
});

/** What the API returns before a job has a result. */
const unfinished = {
  settlement_status: "pending",
  receipt_status: "pending",
  duration_sec: null,
  duration_ms: null,
  load_ms: null,
  run_ms: null,
  cost_usdg: null,
  cost_base_units: null,
  output_url: null,
  output_hash: null,
  payment_tx: null,
  started_at: null,
  finished_at: null,
};

test("waiting for a GPU says it is free, how long it has been and when the job is cancelled", async ({
  page,
}) => {
  await page.clock.install();
  const cancelsAt = new Date(Date.now() + 22 * 60_000);
  let status = "queued";
  const panel = await startPaidJob(
    page,
    () => "pending",
    () => ({ ...unfinished, status, cancels_at: cancelsAt.toISOString() }),
  );
  const notice = main(page).getByTestId("run-notice");
  const time = await page.evaluate(
    (t) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
    cancelsAt.toISOString(),
  );
  await expect(notice).toContainText("Your job is in line for a GPU. Waiting is free");
  await expect(notice).toContainText(`not finished by ${time}, it is cancelled and you pay nothing`);
  await expect(panel.getByRole("button", { name: "Waiting for a GPU…" })).toBeDisabled();

  await page.clock.fastForward(6 * 60_000);
  await expect(notice).toContainText("Still waiting: getting a GPU from Runpod is taking longer");
  await expect(panel).toContainText(/waited 6 min \d+ s/);

  // Time in the queue is not counted as running time.
  status = "running";
  await page.clock.runFor(3_000);
  await expect(notice).toContainText("The job is running on a GPU");
  await expect(panel).toContainText(/running · \d+ s/);
  await expect(panel).not.toContainText("waited");
});

test("the cost ticks up while the job runs, then the real charge and the receipt land", async ({ page }) => {
  await page.clock.install();
  let stage: Record<string, unknown> = { ...unfinished, status: "queued" };
  let receipt: "pending" | "recorded" = "pending";
  const panel = await startPaidJob(
    page,
    () => receipt,
    () => stage,
  );
  const meter = panel.getByTestId("cost-meter");
  const amount = async () => Number(/([\d.]+)\s*USDG/.exec((await meter.textContent()) ?? "")?.[1]);
  const step = (name: string) => panel.getByRole("listitem").filter({ hasText: name });
  await expect(meter).toContainText("0.000000");
  await expect(meter).toContainText("waiting is free");

  stage = { ...unfinished, status: "running" };
  await page.clock.runFor(3_000);
  await expect(meter).toContainText("Cost so far (estimate)");
  await expect(meter).toContainText("includes 0.015 flat fee");
  const first = await amount();
  expect(first).toBeGreaterThanOrEqual(0.015);
  await page.clock.runFor(10_000);
  // Ten more seconds at 0.00023 USDG each.
  expect((await amount()) - first).toBeCloseTo(0.0023, 3);

  // Editing the form does not change the cap of the run in progress.
  await main(page).getByLabel("max_usdg").fill("0.9");
  await expect(meter).toContainText("cap 0.50");

  stage = { ...unfinished, status: "completed", duration_ms: 20_163 };
  await page.clock.runFor(3_000);
  await expect(step("Pay in USDG")).toHaveAttribute("aria-current", "step");
  await expect(meter).toContainText("0.019638"); // the worker's time, no longer moving

  stage = {};
  await page.clock.runFor(3_000);
  await expect(step("Receipt on-chain")).toHaveAttribute("aria-current", "step");
  await expect(step("Pay in USDG").getByRole("link")).toHaveAttribute("href", /\/tx\/0x2222/);
  await expect(meter).toContainText("Charged");
  await expect(meter.getByTestId("receipt-stamp")).toHaveCount(0);

  receipt = "recorded";
  await page.clock.runFor(3_000);
  await expect(meter.getByTestId("receipt-stamp")).toBeVisible();
  await expect(step("Receipt on-chain").getByRole("link")).toHaveAttribute("href", /\/tx\/0x3333/);
});

test("an API without a cancel time still gets a clear waiting message", async ({ page }) => {
  await startPaidJob(
    page,
    () => "pending",
    () => ({ ...unfinished, status: "queued" }),
  );
  const notice = main(page).getByTestId("run-notice");
  await expect(notice).toContainText("Waiting is free.");
  await expect(notice).not.toContainText("cancelled");
});

test("a job cancelled for lack of a GPU says so in plain words and was not charged", async ({ page }) => {
  await startPaidJob(
    page,
    () => "pending",
    () => ({
      ...unfinished,
      status: "failed",
      settlement_status: "not_charged",
      receipt_status: "not_applicable",
      cost_usdg: "0.0",
      cost_base_units: "0",
      error: { code: "WORKER_DEADLINE_EXCEEDED", message: "WORKER_DEADLINE_EXCEEDED" },
      cancels_at: null,
    }),
  );
  const result = main(page).getByTestId("run-result");
  await expect(result).toContainText("Job failed · not charged");
  await expect(result).toContainText("usually because no GPU was free");
  await expect(result).not.toContainText("WORKER_DEADLINE_EXCEEDED");
  const panel = main(page).getByTestId("run-panel");
  await expect(panel.getByRole("list", { name: "Paid flow" })).toContainText("Nothing charged");
  await expect(panel.getByTestId("cost-meter")).toContainText("Not charged");
  await expect(panel.getByTestId("receipt-stamp")).toHaveCount(0);
});

test("a smart account Permit2 cannot check is turned away before it signs", async ({ page }) => {
  const panel = await startPaidJob(
    page,
    () => "pending",
    () => ({}),
    { code: "0xef010069007702764179f14f51cdce752f4f775d74e139", run: false },
  );
  await expect(panel).toHaveAttribute("data-phase", "unsupported_wallet");
  await expect(main(page).getByTestId("run-notice")).toContainText("Connect a regular wallet address");
  await expect(panel.getByRole("button", { name: "Use another wallet address" })).toBeDisabled();
});

test("a rejected signature is explained in plain words", async ({ page }) => {
  const panel = await startPaidJob(
    page,
    () => "pending",
    () => ({}),
    {
      code: "0xef0100" + "22".repeat(20), // another delegate: allowed to try
      submitError: {
        code: "PAYMENT_INVALID",
        message: "Payment verification failed (invalid_permit2_signature).",
      },
    },
  );
  await expect(panel).toHaveAttribute("data-phase", "error");
  await expect(main(page).getByTestId("run-notice")).toContainText("nothing was charged");
  await expect(main(page).getByTestId("run-notice")).toContainText("Try a regular wallet address");
});
