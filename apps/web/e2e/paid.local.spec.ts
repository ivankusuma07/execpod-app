import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { expect, main, test } from "./fixtures";

/**
 * Opt-in: the full paid flow through the Playground against the local stack
 * (`pnpm --filter @execpod/api local-stack`, with the web build pointing at it).
 *   E2E_LOCAL_STACK=../api/.local-stack.json pnpm e2e paid.local
 * The wallet is an EIP-1193 shim whose signing runs here in Node with the stack's ephemeral test
 * payer key; the key never enters the page.
 */
const stackPath = process.env.E2E_LOCAL_STACK;
test.skip(!stackPath, "set E2E_LOCAL_STACK to the local stack's .local-stack.json");

test("paid job: sign the cap, run, settle, verify the receipt", async ({ page }) => {
  test.setTimeout(180_000);
  const stack = JSON.parse(readFileSync(stackPath!, "utf8")) as {
    chainId: number;
    rpcUrl: string;
    payer: { privateKey: Hex };
  };
  const account = privateKeyToAccount(stack.payer.privateKey);
  const chain = defineChain({
    id: stack.chainId,
    name: "local",
    nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [stack.rpcUrl] } },
  });
  const pub = createPublicClient({ chain, transport: http(stack.rpcUrl) });
  const wallet = createWalletClient({ account, chain, transport: http(stack.rpcUrl) });
  const signed: string[] = [];
  let connected = false; // like a real wallet: no accounts until the user connects

  await page.exposeFunction("__execpodWallet", async (method: string, params: unknown[] = []) => {
    switch (method) {
      case "eth_requestAccounts":
        connected = true;
        return [account.address];
      case "eth_accounts":
        return connected ? [account.address] : [];
      case "eth_chainId":
        return `0x${stack.chainId.toString(16)}`;
      case "wallet_switchEthereumChain":
        return null;
      case "eth_signTypedData_v4": {
        const td = JSON.parse(params[1] as string) as {
          domain: Record<string, unknown>;
          types: Record<string, { name: string; type: string }[]>;
          primaryType: string;
          message: Record<string, unknown>;
        };
        delete td.types.EIP712Domain;
        signed.push(`typed:${td.primaryType}`);
        return account.signTypedData(td as Parameters<typeof account.signTypedData>[0]);
      }
      case "personal_sign":
        signed.push("personal_sign");
        return account.signMessage({ message: { raw: params[0] as Hex } });
      case "eth_sendTransaction": {
        const tx = params[0] as { to: Hex; data?: Hex; value?: Hex };
        signed.push("tx");
        return wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n });
      }
      default:
        return pub.request({ method, params } as Parameters<typeof pub.request>[0]);
    }
  });
  await page.addInitScript(() => {
    const call = (window as unknown as { __execpodWallet: (m: string, p?: unknown[]) => Promise<unknown> })
      .__execpodWallet;
    (window as unknown as { ethereum: unknown }).ethereum = {
      isMetaMask: true,
      request: ({ method, params }: { method: string; params?: unknown[] }) => call(method, params),
      on() {
        return this;
      },
      removeListener() {
        return this;
      },
    };
  });

  await page.goto("/playground");
  await page.getByRole("radio", { name: /^embedding/ }).click();
  await expect(main(page).getByTestId("quote-est")).toHaveText(/≈ 0\.\d+/);

  await main(page).getByTestId("run-panel").getByRole("button", { name: "Connect wallet" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /MetaMask|Browser Wallet|Injected/i })
    .first()
    .click();

  const panel = main(page).getByTestId("run-panel");
  await expect(panel).not.toHaveAttribute("data-phase", "disconnected");
  if ((await panel.getAttribute("data-phase")) === "needs_allowance") {
    await panel.getByRole("button", { name: "Approve USDG for Permit2" }).click();
  }
  await expect(panel).toHaveAttribute("data-phase", "ready", { timeout: 30_000 });

  await panel.getByRole("button", { name: "Run paid job" }).click();
  const result = main(page).getByTestId("run-result");
  await expect(result).toBeVisible({ timeout: 120_000 });
  expect(signed).toContain("typed:PermitWitnessTransferFrom");

  const charged = Number(await result.getByTestId("charged").textContent());
  expect(charged).toBeGreaterThan(0);
  expect(charged).toBeLessThanOrEqual(0.5);

  await result.getByRole("link", { name: /View receipt/ }).click();
  await expect(main(page).getByTestId("verify-banner")).toContainText("Verified", { timeout: 30_000 });

  // The Playground session's access token lets the browser recompute the output hash.
  await page.getByRole("button", { name: "Recompute hash" }).click();
  await expect(main(page).getByTestId("verify-banner")).toContainText("3 of 3", { timeout: 30_000 });
});
