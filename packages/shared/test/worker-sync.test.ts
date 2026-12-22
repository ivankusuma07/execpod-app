import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { workerResultSchema } from "../src/schemas/worker.js";

// The Python runner asserts its result keys against the same fixture, so both sides stay in sync.
const fixture = fileURLToPath(new URL("../../../workers/tests/fixtures/worker_result_keys.json", import.meta.url));

describe("worker result contract", () => {
  it("Zod schema keys match the Python worker result keys", () => {
    const keys = JSON.parse(readFileSync(fixture, "utf8")) as string[];
    expect(Object.keys(workerResultSchema.shape).sort()).toEqual([...keys].sort());
  });
});
