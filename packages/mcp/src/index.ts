import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { privateKeyToAccount } from "viem/accounts";
import { ExecPodClient } from "@execpod/sdk";
import { loadConfig } from "./config.js";
import { SpendLedger } from "./ledger.js";
import { createServer, VERSION } from "./server.js";

// stdout carries the MCP protocol; everything human-readable goes to stderr.
const log = {
  info: (m: string) => process.stderr.write(`[execpod-mcp] ${m}\n`),
  warn: (m: string) => process.stderr.write(`[execpod-mcp] warning: ${m}\n`),
};

async function main() {
  const cmd = process.argv[2];
  const config = loadConfig();
  const account = config.privateKey ? privateKeyToAccount(config.privateKey) : undefined;
  const client = new ExecPodClient({
    apiBaseUrl: config.apiBaseUrl,
    chainId: config.chainId,
    ...(config.rpcUrl ? { rpcUrl: config.rpcUrl } : {}),
    ...(account ? { account } : {}),
  });

  if (cmd === "approve" || cmd === "faucet") {
    if (!account) throw new Error("Set EXECPOD_PRIVATE_KEY to use this command.");
    if (cmd === "approve") {
      const r = await client.ensurePermit2Allowance();
      log.info(
        r.alreadyApproved
          ? `${account.address} already approved Permit2 for USDG.`
          : `Approved Permit2 for USDG: tx ${r.tx}`,
      );
    } else {
      log.info(`Claimed 100 test USDG (no value): tx ${await client.claimTestUsdg()}`);
    }
    return;
  }
  if (cmd && cmd !== "serve")
    throw new Error(`Unknown command ${cmd}. Use: execpod-mcp [serve|approve|faucet]`);

  const server = createServer({
    client,
    config,
    ledger: new SpendLedger(config.ledgerPath),
    paid: Boolean(account),
    log,
  });
  if (!account) {
    log.info(
      "read-only mode: run_job is disabled. Set EXECPOD_PRIVATE_KEY (a dedicated low-balance wallet) to enable paid jobs.",
    );
  } else {
    log.info(
      `v${VERSION} paid mode for ${account.address} on chain ${config.chainId}; caps MAX_JOB_USDG and DAILY_CAP_USDG apply.`,
    );
  }
  await server.connect(new StdioServerTransport());
}

main().catch((e: unknown) => {
  log.warn(e instanceof Error ? e.message : "fatal error");
  process.exit(1);
});
