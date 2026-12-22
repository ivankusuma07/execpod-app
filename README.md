# ExecPod

Serverless pay-per-job GPU execution for AI agents on Robinhood Chain. Pay per GPU second in USDG via x402 `upto`, and get a receipt recorded on-chain.

> Contracts are **unaudited**. ExecPod provides verifiable execution receipts over managed serverless GPUs (Runpod). A receipt proves what ExecPod reported, not that the computation was correct.

## Layout

```
apps/web          Next.js app (landing, playground, explorer, receipts, docs)
apps/api          Hono REST API + orchestrator
apps/facilitator  x402 facilitator (verify / settle / supported)
workers/          Runpod Serverless worker images, one per template
contracts/        Foundry project (ExecPodReceiptRegistry, MockUSDG)
packages/shared   Zod schemas, template constants, pricing, ABI, chain config
packages/sdk      TypeScript SDK
packages/mcp      MCP server (execpod-mcp)
```

## Development

Requirements: Node 22+, pnpm 11, [uv](https://docs.astral.sh/uv/) (Python 3.12), Foundry, Docker (worker images).

```bash
pnpm install
pnpm build && pnpm typecheck && pnpm lint && pnpm test
cd workers && uv sync && uv run pytest
```

Copy `.env.example` to `.env` and fill the placeholders. Never commit `.env` files.

The full build brief is in [`execpod-dev-brief-v2.md`](execpod-dev-brief-v2.md).
