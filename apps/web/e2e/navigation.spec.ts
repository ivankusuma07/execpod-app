import type { Page } from "@playwright/test";
import { apiEmpty, expect, test } from "./fixtures";

/** Clicks a main nav link and returns the names of the view-transition animations that played. */
async function clickAndRecord(page: Page, label: string) {
  await page.evaluate(() => {
    const seen = new Set<string>();
    const w = window as unknown as { seen: Set<string>; underlineX: Set<number> };
    w.seen = seen;
    w.underlineX = new Set();
    const tick = () => {
      for (const a of document.getAnimations()) {
        if (!(a instanceof CSSAnimation)) continue; // React runs its own placeholder animations
        const pseudo = (a.effect as KeyframeEffect | null)?.pseudoElement;
        if (pseudo?.startsWith("::view-transition")) seen.add(`${pseudo} ${a.animationName}`);
        if (pseudo === "::view-transition-group(nav-underline)") {
          const t = getComputedStyle(document.documentElement, pseudo).transform;
          w.underlineX.add(Math.round(new DOMMatrix(t).e));
        }
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: label, exact: true })
    .click();
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label, exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page.waitForTimeout(600);
  return page.evaluate(() => {
    const w = window as unknown as { seen: Set<string>; underlineX: Set<number> };
    return { seen: [...w.seen].join("\n"), underlineX: [...w.underlineX] };
  });
}

test("the Templates link is gone from the menu", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/");
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Templates" }),
  ).toHaveCount(0);
});

for (const [from, label] of [
  ["/explorer", "Docs"],
  ["/docs", "Playground"], // different layout: the whole header is replaced
  ["/playground", "Receipt Explorer"],
] as const) {
  test(`${from} to ${label}: the page fades and the underline slides`, async ({ page }) => {
    await apiEmpty(page);
    await page.goto(from);
    const { seen, underlineX } = await clickAndRecord(page, label);
    expect(seen).toContain("page-out");
    expect(seen).toContain("page-in");
    expect(underlineX.length).toBeGreaterThan(2);
    await expect(page.locator(".nav-underline")).toHaveCount(1);
    await expect(page.locator("main")).toHaveCount(1);
  });
}

test("reduced motion switches pages without animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await apiEmpty(page);
  await page.goto("/explorer");
  expect((await clickAndRecord(page, "Docs")).seen).toBe("");
});
