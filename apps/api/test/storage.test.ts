import { describe, expect, inject, it } from "vitest";
import { s3Storage } from "../src/lib/storage.js";

describe("S3 storage against SeaweedFS", () => {
  const storage = s3Storage({
    endpoint: inject("s3Endpoint"),
    region: "us-east-1",
    bucket: `execpod-test-${Date.now()}`,
    accessKeyId: "test",
    secretAccessKey: "test-secret",
  });

  it("creates the bucket, stores, sizes, reads and deletes objects", async () => {
    await storage.ensureBucket();
    await storage.ensureBucket(); // idempotent
    const body = new TextEncoder().encode('{"id":"a","prompt":"hi"}\n');
    await storage.put("inputs/x", body, "application/jsonl");
    expect(await storage.size("inputs/x")).toBe(body.length);
    expect(await storage.get("inputs/x", 1024)).toEqual(body);
    await expect(storage.get("inputs/x", 4)).rejects.toThrow(/larger/);
    await storage.delete("inputs/x");
    expect(await storage.size("inputs/x")).toBeNull();
  });

  it("treats a bucket created concurrently as success", async () => {
    const racer = s3Storage({
      endpoint: inject("s3Endpoint"),
      region: "us-east-1",
      bucket: `execpod-race-${Date.now()}`,
      accessKeyId: "test",
      secretAccessKey: "test-secret",
    });
    await expect(
      Promise.all([racer.ensureBucket(), racer.ensureBucket(), racer.ensureBucket()]),
    ).resolves.toHaveLength(3);
  });

  it("serves pre-signed PUT and GET URLs", async () => {
    await storage.ensureBucket();
    const data = "hello upload";
    const put = await storage.presignPut("uploads/u1", "application/jsonl", data.length, 600);
    const pr = await fetch(put, {
      method: "PUT",
      body: data,
      headers: { "content-type": "application/jsonl" },
    });
    expect(pr.status).toBe(200);
    const get = await storage.presignGet("uploads/u1", 600, "output.jsonl");
    const gr = await fetch(get);
    expect(gr.status).toBe(200);
    expect(await gr.text()).toBe(data);
    expect(gr.headers.get("content-disposition")).toContain("output.jsonl");
    const tampered = get.replace(/X-Amz-Signature=[0-9a-f]+/, "X-Amz-Signature=" + "0".repeat(64));
    expect((await fetch(tampered)).status).toBe(403);
  });
});
