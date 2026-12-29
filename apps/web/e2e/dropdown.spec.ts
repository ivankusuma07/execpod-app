import AxeBuilder from "@axe-core/playwright";
import { apiEmpty, expect, test } from "./fixtures";

test("status filter: mouse, outside click and nothing cut off", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/explorer");
  const box = page.getByRole("combobox", { name: "Status" });
  const list = page.getByRole("listbox", { name: "Status" });
  await expect(box).toHaveText("StatusAll");
  await box.click();
  await expect(list.getByRole("option")).toHaveText(["All", "Completed", "Timeout"]);
  await expect(list.getByRole("option", { name: "All" })).toHaveAttribute("aria-selected", "true");
  // The option is really on top at its own centre, not clipped by the frame around the filters.
  const onTop = await list.getByRole("option", { name: "Timeout" }).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  expect(onTop).toBe(true);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(axe.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""))).toEqual([]);

  await page.mouse.click(5, 300);
  await expect(list).toHaveCount(0);
  await box.click();
  await list.getByRole("option", { name: "Completed" }).click();
  await expect(page).toHaveURL(/status=completed/);
  await expect(box).toHaveText("StatusCompleted");
});

test("status filter: keyboard", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/explorer?status=completed");
  const box = page.getByRole("combobox", { name: "Status" });
  const list = page.getByRole("listbox", { name: "Status" });
  await box.focus();
  await page.keyboard.press("ArrowDown");
  await expect(list).toBeVisible();
  await page.keyboard.press("ArrowDown");
  const active = await box.getAttribute("aria-activedescendant");
  await expect(list.getByRole("option", { name: "Timeout" })).toHaveAttribute("id", active!);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(page).toHaveURL(/status=completed/);
  await expect(box).toBeFocused();
  await page.keyboard.press("t");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/status=timeout/);
});

test("playground: a parameter picked in the dropdown reaches the quote", async ({ page }) => {
  let params: Record<string, unknown> = {};
  await apiEmpty(page, (route, path) => {
    if (path === "/v1/quote" && route.request().method() === "POST")
      params = route.request().postDataJSON().params;
  });
  await page.goto("/playground?template=embedding");
  await page.getByRole("radio", { name: /embedding/ }).click();
  await expect(page.getByLabel("Model")).toHaveAttribute("readonly", "");
  await page.getByRole("combobox", { name: "normalize" }).click();
  await page.getByRole("option", { name: "false" }).click();
  await page.getByRole("combobox", { name: "output_format" }).click();
  await page.getByRole("option", { name: "npy" }).click();
  await expect.poll(() => params).toMatchObject({ normalize: false, output_format: "npy" });
});

test("phone menus close after a link, an outside tap and Escape", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await apiEmpty(page);
  await page.goto("/");
  const toggle = page.locator('summary[aria-label="Menu"]');
  const nav = page.getByRole("navigation", { name: "Mobile" });
  await toggle.click();
  await page.keyboard.press("Escape");
  await expect(nav).toBeHidden();
  await toggle.click();
  await page.mouse.click(20, 500);
  await expect(nav).toBeHidden();
  await toggle.click();
  await nav.getByRole("link", { name: "Docs" }).click();
  await expect(page).toHaveURL(/\/docs/);
  await expect(nav).toBeHidden();

  const docs = page.locator("details", { has: page.getByText("Docs menu") });
  await docs.locator("summary").click();
  await docs.getByRole("link").nth(1).click();
  await expect(docs).not.toHaveAttribute("open");
});
