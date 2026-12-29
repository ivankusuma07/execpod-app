import { apiEmpty, expect, SIGNING_WALLET, test, WRONG_NETWORK_WALLET } from "./fixtures";

for (const [name, wallet, label] of [
  ["a connected wallet shows its address", SIGNING_WALLET, /^Wallet 0x/],
  ["a wallet on another network is asked to switch", WRONG_NETWORK_WALLET, "Switch network"],
] as const) {
  test(`header: ${name}`, async ({ page }) => {
    await page.addInitScript(wallet);
    await apiEmpty(page);
    await page.goto("/playground");
    const header = page.getByRole("banner");
    await header.getByRole("button", { name: "Connect wallet" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /MetaMask|Browser Wallet|Injected/i })
      .first()
      .click();
    await header.getByRole("button", { name: label }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
}

test("narrow header: one line, buttons of one height, nothing cut off", async ({ page }) => {
  await apiEmpty(page);
  for (const [path, role, name] of [
    ["/", "link", "Playground"],
    ["/playground", "button", "Connect wallet"],
  ] as const) {
    await page.setViewportSize({ width: 360, height: 700 });
    await page.goto(path);
    const header = page.getByRole("banner");
    const button = header.getByRole(role, { name, exact: true });
    await expect(button).toBeVisible();
    expect((await button.boundingBox())!.height).toBe(40);
    expect((await header.locator("summary").boundingBox())!.height).toBe(40);
    for (const width of [320, 360, 521, 761, 1024]) {
      await page.setViewportSize({ width, height: 700 });
      const at = `${path} at ${width}`;
      expect((await header.boundingBox())!.height, at).toBe(69);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow, at).toBeLessThanOrEqual(0);
    }
  }
});

test("the menu links stay in place from page to page", async ({ page }) => {
  await apiEmpty(page);
  const x = [];
  for (const path of ["/explorer", "/playground"]) {
    await page.goto(path);
    const docs = page.getByRole("banner").getByRole("link", { name: "Docs" });
    x.push((await docs.boundingBox())!.x);
  }
  expect(Math.abs(x[0]! - x[1]!)).toBeLessThan(4); // the current page's label is slightly bolder
});
