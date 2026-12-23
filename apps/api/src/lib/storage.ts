import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface Storage {
  ensureBucket(): Promise<void>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string, maxBytes: number): Promise<Uint8Array>;
  size(key: string): Promise<number | null>;
  delete(key: string): Promise<void>;
  presignPut(key: string, contentType: string, sizeBytes: number, expiresSec: number): Promise<string>;
  /** PUT URL for a worker output of unknown size; readers cap the size when they fetch it. */
  presignUpload(key: string, expiresSec: number): Promise<string>;
  presignGet(key: string, expiresSec: number, filename?: string): Promise<string>;
}

export interface S3Options {
  endpoint: string;
  /** Endpoint baked into pre-signed URLs (e.g. https://files.<domain>); defaults to endpoint. */
  publicEndpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const ENSURE_BUCKET_ATTEMPTS = 15;
const ENSURE_BUCKET_RETRY_MS = 2_000;

export function s3Storage(o: S3Options): Storage {
  const mk = (endpoint: string) =>
    new S3Client({
      endpoint,
      region: o.region,
      forcePathStyle: true,
      // The SDK otherwise bakes a checksum of the (empty) body into pre-signed PUT URLs,
      // which makes every browser/agent upload fail with BadDigest.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: { accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey },
    });
  const s3 = mk(o.endpoint);
  const pub = o.publicEndpoint ? mk(o.publicEndpoint) : s3;
  const Bucket = o.bucket;
  return {
    // Runs at startup, possibly before the S3 gateway is ready (e.g. after a reboot) or alongside another
    // instance, so an already-owned bucket counts as success and other errors are retried for ~30 s.
    async ensureBucket() {
      for (let attempt = 1; ; attempt++) {
        try {
          await s3.send(new HeadBucketCommand({ Bucket }));
          return;
        } catch {
          // Missing, or the gateway is not up yet: try to create it.
        }
        try {
          await s3.send(new CreateBucketCommand({ Bucket }));
          return;
        } catch (err) {
          if ((err as { name?: string }).name === "BucketAlreadyOwnedByYou") return;
          if (attempt >= ENSURE_BUCKET_ATTEMPTS) throw err;
          await new Promise((r) => setTimeout(r, ENSURE_BUCKET_RETRY_MS));
        }
      }
    },
    async put(key, body, contentType) {
      await s3.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
    },
    async get(key, maxBytes) {
      const r = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
      if ((r.ContentLength ?? 0) > maxBytes) throw new Error("object larger than allowed");
      const bytes = await r.Body!.transformToByteArray();
      if (bytes.length > maxBytes) throw new Error("object larger than allowed");
      return bytes;
    },
    async size(key) {
      try {
        const r = await s3.send(new HeadObjectCommand({ Bucket, Key: key }));
        return r.ContentLength ?? 0;
      } catch {
        return null;
      }
    },
    async delete(key) {
      await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    presignPut(key, contentType, sizeBytes, expiresSec) {
      return getSignedUrl(
        pub,
        new PutObjectCommand({ Bucket, Key: key, ContentType: contentType, ContentLength: sizeBytes }),
        { expiresIn: expiresSec },
      );
    },
    presignUpload(key, expiresSec) {
      return getSignedUrl(pub, new PutObjectCommand({ Bucket, Key: key }), { expiresIn: expiresSec });
    },
    presignGet(key, expiresSec, filename) {
      return getSignedUrl(
        pub,
        new GetObjectCommand({
          Bucket,
          Key: key,
          ...(filename ? { ResponseContentDisposition: `attachment; filename="${filename}"` } : {}),
        }),
        { expiresIn: expiresSec },
      );
    },
  };
}

/** In-memory storage for tests. */
export function memoryStorage(): Storage & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async ensureBucket() {},
    async put(key, body) {
      objects.set(key, body);
    },
    async get(key, maxBytes) {
      const v = objects.get(key);
      if (!v) throw new Error("not found");
      if (v.length > maxBytes) throw new Error("object larger than allowed");
      return v;
    },
    async size(key) {
      return objects.get(key)?.length ?? null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async presignPut(key) {
      return `http://storage.test/put/${encodeURIComponent(key)}`;
    },
    async presignUpload(key) {
      return `http://storage.test/upload/${encodeURIComponent(key)}`;
    },
    async presignGet(key) {
      return `http://storage.test/get/${encodeURIComponent(key)}`;
    },
  };
}
