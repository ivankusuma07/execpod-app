import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { keccak256, toBytes, type Hex } from "viem";

export function hmac(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function hmacEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Short-lived bearer for private outputs; only its keccak256 is stored. */
export function newAccessToken(): { token: string; hash: Hex } {
  const token = `epat_${randomBytes(24).toString("base64url")}`;
  return { token, hash: keccak256(toBytes(token)) };
}

export function accessTokenHash(token: string): Hex {
  return keccak256(toBytes(token));
}
