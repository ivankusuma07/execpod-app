import { ADDRESSES, templateIdHash } from "@execpod/shared";
import { receiptRegistryAbi } from "@execpod/shared/abi";
import { encodeEventTopics, encodeFunctionResult, erc20Abi, numberToHex, stringToHex } from "viem";
import { apiEmpty, expect, main, test } from "./fixtures";

const ID = `0x${"5f".repeat(32)}`;

// The page is rendered on the server, where the API is not mocked and not running: the general card.
test("a receipt link has its own preview card", async ({ request }) => {
  const html = await (
    await request.get(`/receipts/${ID}`, { headers: { "user-agent": "Twitterbot" } })
  ).text();
  expect(html).toContain('<meta name="twitter:card" content="summary_large_image"/>');
  expect(html).toContain('<meta name="robots" content="noindex"/>');
  const src = /<meta name="twitter:image" content="([^"]+)"/.exec(html)?.[1];
  expect(src).toContain(`/receipts/${ID}/card.png`);
  const { pathname, search } = new URL(src!);

  const card = await request.get(pathname + search);
  expect(card.status()).toBe(200);
  expect(card.headers()["content-type"]).toBe("image/png");
  // Without a verified receipt the picture must not stick in caches.
  expect(card.headers()["cache-control"]).toContain("s-maxage=60");

  expect((await request.get(pathname.replace(ID, "0x1234"))).status()).toBe(404);
});

test("robots.txt lets link-preview bots read receipts and keeps search engines out", async ({ request }) => {
  const groups = (await (await request.get("/robots.txt")).text()).split(/\n\s*\n/);
  expect(groups.find((g) => /user-agent: \*/i.test(g))).toContain("Disallow: /receipts/");
  const bots = groups.find((g) => /user-agent: twitterbot/i.test(g));
  expect(bots).toContain("Allow: /");
  expect(bots).not.toContain("Disallow");
});

test("a verified receipt shows its card with share, copy and download", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const h = (b: string) => `0x${b.repeat(32)}` as const;
  const requester = "0x1111111111111111111111111111111111111111";
  const receipt = {
    job_id: ID,
    template_id: "embedding",
    template_version: "embedding@1.0.0",
    requester,
    status: "completed",
    gpu_type: "AMPERE_24",
    duration_ms: 20_163,
    cost_usdg: "0.019638",
    input_hash: h("11"),
    output_hash: h("44"),
    payment_tx: h("22"),
    receipt_tx: h("33"),
    block_number: 1,
    recorded_at: new Date().toISOString(),
  };
  const cors = { "access-control-allow-origin": "*" };
  await apiEmpty(page);
  await page.route(`**/v1/receipts/${ID}`, (route) =>
    route.fulfill({ headers: cors, json: { ...receipt, blockscout_url: "https://example.com/tx" } }),
  );
  await page.route(`**/v1/jobs/${ID}`, (route) =>
    route.fulfill({
      headers: cors,
      json: {
        ...receipt,
        model: "m",
        settlement_status: "settled",
        receipt_status: "recorded",
        duration_sec: 20.163,
        load_ms: 1,
        run_ms: 1,
        cost_base_units: "19638",
        job_fee_usdg: "0.015",
        max_usdg: "0.5",
        output_inline: null,
        output_encoding: null,
        output_url: null,
        metrics: null,
        error: null,
        created_at: receipt.recorded_at,
        started_at: receipt.recorded_at,
        finished_at: receipt.recorded_at,
      },
    }),
  );
  // The chain agrees with the API: the same receipt, paid by one USDG transfer of the same amount.
  const onChain = encodeFunctionResult({
    abi: receiptRegistryAbi,
    functionName: "receipts",
    result: {
      requester,
      status: 1,
      recordedAt: 1n,
      templateId: templateIdHash("embedding@1.0.0"),
      inputHash: h("11"),
      outputHash: h("44"),
      paymentTx: h("22"),
      durationMs: 20_163,
      costUsdg: 19_638n,
      gpuType: stringToHex("AMPERE_24", { size: 32 }),
    } as never,
  });
  const log = {
    address: ADDRESSES[46630].usdg,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: requester, to: requester },
    }),
    data: numberToHex(19_638n, { size: 32 }),
    blockHash: h("66"),
    blockNumber: "0x1",
    logIndex: "0x0",
    transactionHash: h("22"),
    transactionIndex: "0x0",
    removed: false,
  };
  await page.route(
    () => true,
    async (route) => {
      const body = route.request().postData();
      if (!body?.includes('"jsonrpc"')) return route.fallback();
      const one = (c: { id: number; method: string }) => ({
        jsonrpc: "2.0",
        id: c.id,
        result:
          c.method === "eth_getTransactionReceipt"
            ? { status: "0x1", logs: [log], transactionHash: h("22"), blockNumber: "0x1", type: "0x2" }
            : c.method === "eth_chainId"
              ? "0xb626"
              : onChain,
      });
      const calls = JSON.parse(body);
      return route.fulfill({ json: Array.isArray(calls) ? calls.map(one) : one(calls), headers: cors });
    },
  );

  await page.goto(`/receipts/${ID}`);
  await expect(main(page).getByTestId("verify-banner")).toContainText("Verified");
  const card = main(page).getByTestId("share-card");
  const img = card.getByRole("img");
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1200);
  await expect(card.getByRole("link", { name: "Share on X" })).toHaveAttribute(
    "href",
    /^https:\/\/x\.com\/intent\/post\?text=20\.2\+GPU\+seconds/,
  );

  await card.getByRole("button", { name: "Copy link" }).click();
  await expect(card.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/receipts/${ID}`);

  const download = page.waitForEvent("download");
  await card.getByRole("link", { name: "Image" }).click();
  expect((await download).suggestedFilename()).toBe("execpod-receipt-5f5f5f5f.png");
});
