import type { Page } from "@playwright/test";
import { ADDRESSES } from "@execpod/shared";
import { apiEmpty, expect, SIGNING_WALLET, test } from "./fixtures";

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
  cost_usdg: "0.004638",
  cost_base_units: "4638",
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
async function startPaidJob(page: Page, receipt: () => "pending" | "recorded") {
  await page.addInitScript(SIGNING_WALLET);
  await apiEmpty(page);
  await page.route(/\/v1\/jobs/, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (req.method() === "GET")
      return route.fulfill({ json: job(receipt(), new URL(req.url()).origin), headers: cors });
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
        result: c.method === "eth_chainId" ? "0xb626" : `0x${(10n ** 12n).toString(16).padStart(64, "0")}`,
      });
      const calls = JSON.parse(body);
      return route.fulfill({ json: Array.isArray(calls) ? calls.map(one) : one(calls), headers: cors });
    },
  );

  await page.goto("/playground");
  const panel = page.getByTestId("run-panel");
  await panel.getByRole("button", { name: "Connect wallet" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /MetaMask|Browser Wallet|Injected/i })
    .first()
    .click();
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
  await expect(page.getByTestId("run-notice")).toContainText("Payment settled. Recording the receipt");

  receipt = "recorded";
  const result = page.getByTestId("run-result");
  await expect(result).toContainText("Job completed and settled");
  await expect(panel).toHaveAttribute("data-phase", "success");
  await expect(result.getByTestId("charged")).toHaveText("0.004638");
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
  const result = page.getByTestId("run-result");
  await expect(result).toContainText("Job completed and settled");
  await expect(result.getByTestId("output-status")).toContainText("could not be downloaded");
  await expect(result.getByRole("link", { name: /View receipt/ })).toBeVisible();
});
