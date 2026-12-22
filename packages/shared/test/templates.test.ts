import { describe, expect, it } from "vitest";
import { enabledModels, getTemplate, paramsSchema, TEMPLATES, templateVersionTag } from "../src/templates.js";

describe("templates", () => {
  it("loads all three locked templates with one enabled model each (v1)", () => {
    for (const t of Object.values(TEMPLATES)) {
      expect(enabledModels(t)).toHaveLength(1);
      expect(t.min_timeout_sec).toBeLessThan(t.hard_cap_sec);
    }
    expect(templateVersionTag(TEMPLATES["batch-inference"])).toBe("batch-inference@1.0.0");
    expect(getTemplate("nope")).toBeUndefined();
  });

  it("validates params with defaults and ranges", () => {
    const s = paramsSchema(TEMPLATES["batch-inference"]);
    expect(s.parse({})).toEqual({ max_tokens: 256, temperature: 0.7, top_p: 1, seed: 0 });
    expect(s.safeParse({ max_tokens: 2048 }).success).toBe(false);
    expect(s.safeParse({ temperature: -0.1 }).success).toBe(false);
    expect(s.safeParse({ top_p: 0 }).success).toBe(false);
    expect(s.safeParse({ max_tokens: 1.5 }).success).toBe(false);
    expect(s.safeParse({ unknown: 1 }).success).toBe(false);

    const e = paramsSchema(TEMPLATES["embedding"]);
    expect(e.parse({ output_format: "npy" })).toEqual({ normalize: true, output_format: "npy" });
    expect(e.safeParse({ output_format: "csv" }).success).toBe(false);

    const f = paramsSchema(TEMPLATES["light-finetune"]);
    expect(f.safeParse({ lr: 1e-3 }).success).toBe(false);
    expect(f.safeParse({ rank: 32 }).success).toBe(false);
    expect(f.parse({ epochs: 3 }).epochs).toBe(3);
  });
});
