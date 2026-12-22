import { buildOpenApiDocument, type OpenApiOperation } from "@execpod/shared/openapi";
import { env } from "@/lib/env";
import { Pill } from "../ui/pill";

type Schema = {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: unknown[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  description?: string;
  pattern?: string;
  format?: string;
  const?: unknown;
};

const doc = buildOpenApiDocument(env.apiBaseUrl);
const components = (doc.components?.schemas ?? {}) as Record<string, Schema>;

function resolve(s: Schema | undefined, depth = 0): Schema | undefined {
  if (!s || depth > 8) return s;
  if (s.$ref) return resolve(components[s.$ref.split("/").pop()!], depth + 1);
  return s;
}

function typeName(raw: Schema | undefined): string {
  const s = resolve(raw);
  if (!s) return "any";
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((e) => JSON.stringify(e)).join(" | ");
  const alts = s.anyOf ?? s.oneOf;
  if (alts) return [...new Set(alts.map(typeName))].join(" | ");
  const t = Array.isArray(s.type) ? s.type.join(" | ") : s.type;
  if (t === "array") return `${typeName(s.items)}[]`;
  if (t === "string" && s.pattern === "^0x[0-9a-fA-F]{64}$") return "bytes32";
  if (t === "string" && s.pattern === "^0x[0-9a-fA-F]{40}$") return "address";
  return t ?? "object";
}

/** Object properties of a schema, looking through anyOf/oneOf of objects (e.g. nullable wrappers). */
function fields(
  raw: Schema | undefined,
): { name: string; type: string; required: boolean; description?: string }[] {
  const s = resolve(raw);
  if (!s) return [];
  if (!s.properties) {
    const alt = (s.anyOf ?? s.oneOf)?.map(resolve).find((a) => a?.properties);
    return alt ? fields(alt) : [];
  }
  const req = new Set(s.required ?? []);
  return Object.entries(s.properties).map(([name, p]) => ({
    name,
    type: typeName(p),
    required: req.has(name),
    description: resolve(p)?.description,
  }));
}

function FieldTable({ title, schema }: { title: string; schema: unknown }) {
  const rows = fields(schema as Schema);
  if (!rows.length) return null;
  const notes = rows.some((r) => r.description);
  return (
    <div className="mb-4">
      <div className="lbl mb-2">{title}</div>
      <div className="cut-s bg-line p-px">
        <div className="cut-s overflow-x-auto bg-surface">
          <table className="dt text-[13px] [&_td]:whitespace-normal">
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Type</th>
                {notes ? <th scope="col">Notes</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td className="mono">
                    {r.name}
                    {r.required ? <span className="text-amber"> *</span> : null}
                  </td>
                  <td className="mono text-muted">{r.type}</td>
                  {notes ? <td className="text-muted">{r.description ?? ""}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

const slug = (method: string, path: string) =>
  `${method}-${path}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

function Operation({ method, path, op }: { method: string; path: string; op: OpenApiOperation }) {
  const body = op.requestBody?.content["application/json"]?.schema;
  const ok = Object.entries(op.responses).find(([code]) => code.startsWith("2"));
  const okSchema = ok?.[1].content?.["application/json"]?.schema;
  const params = op.parameters ?? [];
  return (
    <section className="mb-10 border-t border-line pt-8">
      <h3
        id={slug(method, path)}
        data-toc={`${method.toUpperCase()} ${path}`}
        className="mono m-0 mb-2 flex scroll-mt-24 flex-wrap items-center gap-2.5 text-[15px]"
      >
        <span
          className={`rounded px-2 py-0.5 text-xs font-semibold ${method === "get" ? "bg-wash" : "bg-green-wash text-green-ink"}`}
        >
          {method.toUpperCase()}
        </span>
        {path}
        {op.tags?.map((t) => (
          <Pill key={t} tone={t === "paid" ? "amber" : "neutral"}>
            {t}
          </Pill>
        ))}
      </h3>
      {op.summary ? <p className="mt-0 mb-4 text-[15px] leading-[1.7] text-ink-soft">{op.summary}</p> : null}
      {params.length ? (
        <div className="mb-4">
          <div className="lbl mb-2">Parameters</div>
          <ul className="m-0 list-none space-y-1 p-0 text-[13px]">
            {params.map((p) => (
              <li key={`${p.in}-${p.name}`}>
                <code className="mono rounded bg-wash px-1.5 py-0.5">{p.name}</code>{" "}
                <span className="mono text-muted">
                  {p.in} · {typeName(p.schema as Schema)}
                  {p.required ? " · required" : ""}
                </span>
                {p.description ? <span className="text-muted"> · {p.description}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {body ? <FieldTable title="Request body" schema={body} /> : null}
      {okSchema ? <FieldTable title={`Response ${ok![0]}`} schema={okSchema} /> : null}
      <div className="lbl mb-2">Status codes</div>
      <ul className="m-0 list-none space-y-1 p-0 text-[13px]">
        {Object.entries(op.responses).map(([code, r]) => (
          <li key={code}>
            <span
              className={`mono ${code.startsWith("2") ? "text-green-ink" : code === "402" ? "text-amber" : "text-muted"}`}
            >
              {code}
            </span>{" "}
            <span className="text-muted">{r.description}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The REST reference, rendered from the same OpenAPI 3.1 document the API serves at /v1/openapi.json. */
export function OpenApiReference() {
  const ops = Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ path, method, op })),
  );
  return (
    <>
      <p className="mt-0 mb-4 text-base leading-[1.7] text-ink-soft">
        Base URL <code className="mono rounded bg-wash px-1.5 py-0.5 text-[0.88em]">{env.apiBaseUrl}</code>.
        The machine-readable document is at{" "}
        <a href={`${env.apiBaseUrl}/v1/openapi.json`} className="text-green-ink underline underline-offset-2">
          /v1/openapi.json
        </a>{" "}
        (OpenAPI {doc.openapi}). <span className="text-amber">*</span> marks required fields.
      </p>
      <h2 id="endpoints" className="h-display mt-10 mb-3.5 scroll-mt-24 text-[28px] tracking-[-0.01em]">
        Endpoints
      </h2>
      <ul className="mono mt-0 mb-8 list-none space-y-1 p-0 text-[13px]">
        {ops.map(({ path, method }) => (
          <li key={method + path}>
            <a href={`#${slug(method, path)}`} className="text-green-ink">
              {method.toUpperCase().padEnd(5, "\u00a0")} {path}
            </a>
          </li>
        ))}
      </ul>
      {ops.map(({ path, method, op }) => (
        <Operation key={method + path} method={method} path={path} op={op} />
      ))}
    </>
  );
}
