import { apiDown, apiEmpty, expect, main, test, WRONG_NETWORK_WALLET } from "./fixtures";

test("read-only quote without a wallet", async ({ page }) => {
  const quotes: unknown[] = [];
  await apiEmpty(page, (route, path) => {
    if (path === "/v1/quote" && route.request().method() === "POST")
      quotes.push(route.request().postDataJSON());
  });
  await page.goto("/playground");
  await expect(main(page).getByTestId("quote-est")).toHaveText("≈ 0.025442");
  await expect(main(page).getByTestId("run-panel")).toHaveAttribute("data-phase", "disconnected");
  const body = quotes.at(-1) as Record<string, unknown>;
  await expect(main(page).getByTestId("quote")).toContainText("Flat fee per job");
  await expect(main(page).getByTestId("quote")).toContainText("0.015 USDG");
  expect(body.template_id).toBe("batch-inference");
  expect(body.max_usdg).toBe("0.50");
  expect(typeof body.input).toBe("string");
});

test("quotes are debounced while typing", async ({ page }) => {
  let calls = 0;
  await apiEmpty(page, (route, path) => {
    if (path === "/v1/quote" && route.request().method() === "POST") calls++;
  });
  await page.goto("/playground");
  await expect(main(page).getByTestId("quote-est")).toHaveText("≈ 0.025442");
  const before = calls;
  await main(page).getByLabel("max_usdg").pressSequentially("123", { delay: 50 });
  await expect(main(page).getByText("up to date")).toBeVisible();
  expect(calls - before).toBe(1);
});

test("invalid input is caught in the browser and never quoted", async ({ page }) => {
  let quoted = 0;
  await apiEmpty(page, (route, path) => {
    if (path === "/v1/quote") quoted++;
  });
  await page.goto("/playground");
  await page.getByRole("radio", { name: /^embedding/ }).click();
  await page.getByRole("radio", { name: "Paste" }).click();
  quoted = 0;
  await main(page).getByLabel("Paste input").fill('{"texts": 5}');
  await expect(main(page).getByTestId("input-meta")).toContainText('Expected {"texts"');
  await page.waitForTimeout(700);
  expect(quoted).toBe(0);
  await expect(main(page).getByTestId("quote-est")).toHaveText("—");
});

test("API down: the playground says so and still shows the template spec", async ({ page }) => {
  await apiDown(page);
  await page.goto("/playground");
  await expect(main(page).getByText("The ExecPod API is unreachable.")).toBeVisible();
  await expect(page.getByRole("radio", { name: /^light-finetune/ })).toContainText("24 GB GPU");
});

test("wrong-network wallet gets a switch prompt, not a pay button", async ({ page }) => {
  await page.addInitScript(WRONG_NETWORK_WALLET);
  await apiEmpty(page);
  await page.goto("/playground");
  await main(page).getByTestId("run-panel").getByRole("button", { name: "Connect wallet" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: /MetaMask|Browser Wallet|Injected/i })
    .first()
    .click();
  await expect(main(page).getByTestId("run-panel")).toHaveAttribute("data-phase", "wrong_network");
  await expect(main(page).getByTestId("run-notice")).toContainText("Switch to");
  await expect(page.getByRole("button", { name: /^Switch to / })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run paid job" })).toHaveCount(0);
});

test("the MCP snippet sets the API address, which the server requires", async ({ page }) => {
  await apiEmpty(page);
  await page.goto("/playground");
  await page.getByRole("tab", { name: "MCP tool" }).click();
  await expect(main(page).locator("#code-panel")).toContainText(
    /EXECPOD_API_BASE_URL=https?:\/\/\S+ -e EXECPOD_CHAIN_ID=46630 -- npx -y execpod-mcp/,
  );
});
