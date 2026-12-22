import type { TemplateId } from "@execpod/shared/templates";

export interface InputCheck {
  bytes: number;
  items: number;
  error: string | null;
}

const fmtBytes = (n: number) =>
  n >= 1024 * 1024
    ? `${(n / 1024 / 1024).toFixed(1)} MB`
    : n >= 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${n} B`;
export { fmtBytes };

/**
 * Client-side size and item-count check before anything is sent (Section 12). The API repeats every
 * check; this only gives instant feedback. Mirrors apps/api/src/services/validate.ts.
 */
export function checkInput(
  templateId: TemplateId,
  text: string,
  limits: { maxBytes: number; maxItems: number },
): InputCheck {
  const bytes = new TextEncoder().encode(text).length;
  const res = (items: number, error: string | null): InputCheck => ({ bytes, items, error });
  if (bytes === 0) return res(0, "Input is empty.");
  if (bytes > limits.maxBytes)
    return res(0, `Input is ${fmtBytes(bytes)}; this template accepts up to ${fmtBytes(limits.maxBytes)}.`);

  if (templateId === "embedding") {
    let obj: unknown;
    try {
      obj = JSON.parse(text);
    } catch {
      return res(0, 'Input must be JSON: {"texts": ["…", "…"]}.');
    }
    const texts = (obj as { texts?: unknown } | null)?.texts;
    if (!Array.isArray(texts) || texts.length === 0)
      return res(0, 'Expected {"texts": [non-empty list of strings]}.');
    if (texts.some((t) => typeof t !== "string" || t.length === 0))
      return res(texts.length, "Every text must be a non-empty string.");
    if (texts.length > limits.maxItems)
      return res(texts.length, `${texts.length} texts; the limit is ${limits.maxItems}.`);
    return res(texts.length, null);
  }

  const fields = templateId === "batch-inference" ? ["id", "prompt"] : ["prompt", "completion"];
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (lines.length > limits.maxItems)
    return res(lines.length, `${lines.length} rows; the limit is ${limits.maxItems}.`);
  for (let i = 0; i < lines.length; i++) {
    let row: unknown;
    try {
      row = JSON.parse(lines[i]!);
    } catch {
      return res(lines.length, `Line ${i + 1} is not valid JSON (JSONL: one object per line).`);
    }
    for (const f of fields) {
      const v = (row as Record<string, unknown> | null)?.[f];
      if (typeof v !== "string" || v.length === 0)
        return res(lines.length, `Line ${i + 1} needs a non-empty "${f}" string.`);
    }
  }
  return res(lines.length, null);
}
