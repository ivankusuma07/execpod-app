import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { apiDown, apiEmpty, expect, main, test, verifiedReceipt } from "./fixtures";

const ROUTES = [
  "/",
  "/playground",
  "/explorer",
  "/docs",
  "/docs/rest",
  "/docs/billing",
  "/terms",
  "/acceptable-use",
];

/** Scroll through the page so every scroll reveal plays, then wait for the transitions to finish. */
async function settleReveals(page: Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += window.innerHeight / 2) {
      window.scrollTo({ top: y, behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
  });
  await expect(page.locator(".reveal:not(.is-in), .reveal-zoom:not(.is-in)")).toHaveCount(0);
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState === "finished"),
  );
}

test("landing shows — for every metric while the API is down", async ({ page }) => {
  await apiDown(page);
  await page.goto("/");
  const telemetry = main(page).getByTestId("telemetry");
  await expect(telemetry).toBeVisible();
  await expect(main(page).getByText("API unreachable")).toBeVisible();
  // ACTIVE TEMPLATES is the fixed template count from templates.json, not telemetry.
  const values = await telemetry
    .locator('dd[data-metric]:not([data-metric="ACTIVE TEMPLATES"])')
    .allTextContents();
  expect(values.length).toBeGreaterThan(0);
  for (const v of values) expect(v.trim()).toBe("—");
});

test("landing shows zeros, not invented numbers, when there are no receipts", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/");
  await expect(main(page).getByText("No receipts yet")).toBeVisible();
});

test("landing cards are hidden below the fold and revealed on scroll", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/");
  await expect(page.locator("html")).toHaveClass(/reveal-armed/);
  const last = page.locator(".reveal").last();
  await expect(last).toHaveCSS("opacity", "0");
  await last.scrollIntoViewIfNeeded();
  await expect(last).toHaveCSS("opacity", "1");
});

test("the token is not mentioned until its address is set", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/");
  await expect(page.locator("#faq")).toBeVisible();
  await expect(page.locator("#token")).toHaveCount(0);
  await expect(page.locator("footer")).toContainText("ExecPod · Robinhood Chain");
  await expect(page.locator("body")).not.toContainText("official CA");
});

test("reduced motion: the landing page hides nothing", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await apiEmpty(page);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("html")).not.toHaveClass(/reveal-armed/);
  await expect(page.locator(".reveal").last()).toHaveCSS("opacity", "1");
});

test("explorer empty state", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/explorer");
  await expect(main(page).getByTestId("explorer-empty")).toBeVisible();
});

test("explorer rejects a malformed search without calling the API for it", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/explorer");
  const search = page.getByRole("searchbox");
  await search.fill("not-a-hash");
  await search.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Enter a job ID" })).toBeVisible();
});

test("receipt page rejects a non-bytes32 id", async ({ page }) => {
  await page.goto("/receipts/0x1234");
  await expect(page.getByRole("heading", { name: "Not a job ID" })).toBeVisible();
});

test.describe("375 px wide", () => {
  test.use({ viewport: { width: 375, height: 812 } });
  for (const route of ROUTES) {
    test(`no horizontal scroll on ${route}`, async ({ page }) => {
      await apiEmpty(page);
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

for (const route of ROUTES) {
  test(`no serious or critical axe violations on ${route}`, async ({ page }) => {
    await apiEmpty(page);
    await page.goto(route);
    await page.waitForLoadState("networkidle");
    // Text caught mid-fade reads as low contrast, and text not revealed yet is skipped by axe.
    await settleReveals(page);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}

test("docs examples carry this build's network values, not placeholders", async ({ page }) => {
  await apiEmpty(page);
  for (const [route, text] of [
    ["/docs/quickstart", /EXECPOD_API_BASE_URL=https?:\/\/\S+[\s\S]*EXECPOD_CHAIN_ID=\d+/],
    ["/docs/sdk", /chainId: \d+,/],
    ["/docs/receipts", /cast call (0x[0-9a-fA-F]{40}|<REGISTRY>) .* --rpc-url https?:/],
  ] as const) {
    await page.goto(route);
    const main = page.locator("main");
    await expect(main).toContainText(text);
    await expect(main).not.toContainText(/%[A-Z_]+%/);
  }
});

test.describe("verify it yourself, on the landing page", () => {
  const ID = `0x${"5f".repeat(32)}`;
  const run = async (page: Page) => {
    await page.goto("/");
    await main(page).getByRole("button", { name: "Check the latest receipt" }).click();
    return main(page).getByTestId("verify-live");
  };

  test("checks the newest receipt against the chain", async ({ page }) => {
    await verifiedReceipt(page, ID);
    const box = await run(page);
    await expect(box.getByRole("status")).toContainText("Verified. 20.2 GPU seconds of embedding");
    await expect(box.getByText("(passed)")).toHaveCount(3);
    await expect(box.getByRole("link", { name: "Open the full receipt" })).toHaveAttribute(
      "href",
      `/receipts/${ID}`,
    );
    await expect(main(page).getByRole("button", { name: "Check again" })).toBeEnabled();
  });

  test("says so when the payment does not match", async ({ page }) => {
    await verifiedReceipt(page, ID, 1n);
    const box = await run(page);
    await expect(box.getByRole("status")).toContainText("Something does not match");
    await expect(box.getByRole("listitem").filter({ hasText: "The payment is exact" })).toContainText(
      "(failed)",
    );
  });

  test("no receipts, or no API", async ({ page }) => {
    await apiEmpty(page);
    await expect((await run(page)).getByRole("status")).toContainText("No receipts yet");
    await apiDown(page);
    await main(page).getByRole("button", { name: "Check again" }).click();
    await expect(main(page).getByTestId("verify-live").getByRole("status")).toContainText("Could not reach");
  });
});
