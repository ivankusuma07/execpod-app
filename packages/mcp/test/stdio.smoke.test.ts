/**
 * Spawns the built bin over stdio (what `npx -y execpod-mcp` runs) and lists tools, like the MCP
 * inspector does. Requires `pnpm build` first; CI builds before testing.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("../dist/index.js", import.meta.url));

describe.skipIf(!existsSync(BIN))("stdio smoke (built bin)", () => {
  async function start(env: Record<string, string>) {
    const stderr: string[] = [];
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN],
      env: {
        PATH: process.env.PATH ?? "",
        EXECPOD_API_BASE_URL: "http://127.0.0.1:9",
        EXECPOD_HOME: "./.execpod-test",
        ...env,
      },
      stderr: "pipe",
    });
    transport.stderr?.on("data", (d: Buffer) => stderr.push(d.toString()));
    const client = new Client({ name: "smoke", version: "0" });
    await client.connect(transport);
    return { client, stderr };
  }

  it("read-only: four tools and one explanatory stderr line", async () => {
    const { client, stderr } = await start({});
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["get_job_result", "list_templates", "quote_job", "verify_receipt"]);
    // API unreachable: tool returns a structured error instead of crashing the server
    const r = await client.callTool({ name: "list_templates", arguments: {} });
    expect(r.isError).toBe(true);
    await client.close();
    expect(stderr.join("")).toContain("read-only mode: run_job is disabled");
  }, 30_000);

  it("paid mode: run_job present; the key never appears on stderr", async () => {
    const key = generatePrivateKey();
    const { client, stderr } = await start({ EXECPOD_PRIVATE_KEY: key, MAX_JOB_USDG: "0.25" });
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name)).toContain("run_job");
    const r = await client.callTool({
      name: "run_job",
      arguments: {
        template_id: "embedding",
        model: "BAAI/bge-large-en-v1.5",
        input: '{"texts":["a"]}',
        max_seconds: 30,
        max_usdg: "0.30",
      },
    });
    expect(JSON.stringify(r.content)).toContain("MAX_JOB_USDG_EXCEEDED");
    await client.close();
    expect(stderr.join("")).toContain("paid mode");
    expect(stderr.join("")).not.toContain(key.slice(2));
  }, 30_000);

  it("a bad private key fails fast without echoing it", async () => {
    const { spawnSync } = await import("node:child_process");
    const bad = "0x" + "zz".repeat(32);
    const r = spawnSync(process.execPath, [BIN], {
      env: {
        PATH: process.env.PATH ?? "",
        EXECPOD_API_BASE_URL: "http://127.0.0.1:9",
        EXECPOD_PRIVATE_KEY: bad,
      },
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("EXECPOD_PRIVATE_KEY");
    expect(r.stderr).not.toContain("zzzz");
  });
});
