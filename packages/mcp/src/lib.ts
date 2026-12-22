/** Library entry (embedding the server, tests). The `execpod-mcp` bin is dist/index.js. */
export { createServer, VERSION, type ServerDeps, type Logger } from "./server.js";
export { SpendLedger, DailyCapError, type LedgerEntry } from "./ledger.js";
export { loadConfig, type McpConfig } from "./config.js";
