# ExecPod contracts (Foundry)

> **Unaudited.** `ExecPodReceiptRegistry` is a minimal, write-once receipt log that holds **zero user funds**:
> no payable functions, no `receive`/`fallback`, no token logic. Payments move payer → revenue wallet through
> Permit2 and the x402 `upto` proxy; a receipt only links to that transfer (`paymentTx`). A receipt records what
> ExecPod's relayer attested. It does not prove the computation was correct.

| Contract | Purpose | Networks |
|---|---|---|
| `ExecPodReceiptRegistry` | Relayer-written, write-once job receipts (`JobReceiptRecorded`) | testnet 46630, mainnet 4663 |
| `MockUSDG` | **Test only, no value.** USDG stand-in with the mainnet EIP-712 domain (`Global Dollar`, `1`, 6 decimals), EIP-2612, EIP-3009, `faucet()` (100 USDG / 24h) | testnet 46630 only; the deploy script refuses mainnet |

Owner powers (an `Ownable2Step` owner, multisig recommended): add/remove relayers, pause/unpause recording. Renouncing
ownership is disabled, so a leaked relayer key can always be rotated out. Existing receipts stay readable while paused.

## Build and test

```bash
forge build
forge test                      # unit + fuzz + invariant (receiptCount == events, write-once, holds no ETH)
forge coverage --no-match-coverage "(test|script|lib)/" --report summary   # 100% lines/branches/functions
forge snapshot --check --no-match-contract Invariant --no-match-test testFuzz
```

After changing an ABI, run `pnpm --filter @execpod/shared gen:abi` (CI fails if `abi.generated.ts` is stale).

## Deploy

The signer comes from a Foundry keystore (`cast wallet import deployer --interactive`) or a Ledger, never from a file in the repo.

```bash
export REGISTRY_OWNER=0x...        # multisig recommended
export RELAYER_ADDRESS=0x...       # address of the API's RELAYER_PRIVATE_KEY (gas only)

# Testnet: registry + MockUSDG
DEPLOY_MOCK_USDG=true forge script script/Deploy.s.sol --rpc-url robinhood_testnet --account deployer --broadcast \
  --verify --verifier blockscout --verifier-url https://explorer.testnet.chain.robinhood.com/api/

# Mainnet: registry only
forge script script/Deploy.s.sol --rpc-url robinhood --account deployer --broadcast \
  --verify --verifier blockscout --verifier-url https://robinhoodchain.blockscout.com/api/
```

The script writes `deployments/<chainId>.json` (addresses and deploy block). Then:

0. Fix `deployBlock`. On Arbitrum chains `block.number` inside the script is the parent chain's block, so take the
   registry transaction's `blockNumber` from `broadcast/Deploy.s.sol/<chainId>/run-latest.json` instead:
   `jq -r '[.receipts[].blockNumber] | min' broadcast/Deploy.s.sol/<chainId>/run-latest.json` (hex).
1. Commit it and copy the addresses into `packages/shared/src/addresses.ts`.
2. Set `RECEIPT_REGISTRY_ADDRESS` and `REGISTRY_DEPLOY_BLOCK` for the API (it refuses a registry without a deploy block,
   which would make the indexer scan from genesis). On testnet, also set `USDG_ADDRESS` / `NEXT_PUBLIC_USDG_ADDRESS` to MockUSDG.
3. When verifying MockUSDG on Blockscout, put "Test only, no value" in the description.

## End-to-end on a fork

`apps/api/test/fork.e2e.test.ts` deploys both contracts onto an Anvil fork of testnet and runs a paid job through the
real Permit2 + upto proxy, facilitator, relayer and indexer:

```bash
forge build && cd ../apps/api && RUN_FORK_TESTS=1 pnpm vitest run test/fork.e2e.test.ts
```
