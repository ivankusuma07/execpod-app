import { expect, main, test, verifiedReceipt } from "./fixtures";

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
  await verifiedReceipt(page, ID);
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
