import { env, MCP_PACKAGE } from "./env";

export interface SnippetInput {
  templateId: string;
  model: string;
  params: Record<string, unknown>;
  maxUsdg: string;
  maxSeconds: number;
}

const inputFile = (t: string) => (t === "embedding" ? "input.json" : "input.jsonl");

export function curlSnippet(s: SnippetInput): string {
  const body = JSON.stringify(
    {
      template_id: s.templateId,
      model: s.model,
      params: s.params,
      max_seconds: s.maxSeconds,
      max_usdg: s.maxUsdg,
      input: "<inline, up to 256 KB>",
    },
    null,
    2,
  );
  return `# Free quote. POST /v1/jobs with the same body answers 402 (x402 upto).\ncurl -X POST ${env.apiBaseUrl}/v1/quote \\\n  -H "content-type: application/json" \\\n  -d '${body.replace(/'/g, "'\\''")}'`;
}

export function sdkSnippet(s: SnippetInput): string {
  return `import { readFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { ExecPodClient } from "@execpod/sdk";

const ep = new ExecPodClient({
  apiBaseUrl: "${env.apiBaseUrl}",
  chainId: ${env.chainId},
  account: privateKeyToAccount(process.env.EXECPOD_PRIVATE_KEY as \`0x\${string}\`),
});
await ep.ensurePermit2Allowance(); // one-time USDG approval (gas)

const job = await ep.run({
  templateId: "${s.templateId}",
  model: "${s.model}",
  params: ${JSON.stringify(s.params)},
  input: readFileSync("./${inputFile(s.templateId)}"),
  maxUsdg: "${s.maxUsdg}", // signed ceiling; you pay metered seconds plus the flat job fee
  maxSeconds: ${s.maxSeconds},
});
const result = await ep.waitForJob(job.job_id, { accessToken: job.access_token });
console.log(result.cost_usdg, result.receipt_tx);`;
}

export function mcpSnippet(s: SnippetInput): string {
  return `// claude mcp add execpod -e EXECPOD_API_BASE_URL=${env.apiBaseUrl} -e EXECPOD_CHAIN_ID=${env.chainId} -- npx -y ${MCP_PACKAGE}
run_job(${JSON.stringify(
    {
      template_id: s.templateId,
      model: s.model,
      params: s.params,
      input_path: `./${inputFile(s.templateId)}`,
      max_usdg: s.maxUsdg,
      max_seconds: s.maxSeconds,
      wait: true,
    },
    null,
    2,
  )})`;
}
