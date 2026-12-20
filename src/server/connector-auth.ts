import { createHash, randomBytes, timingSafeEqual } from "crypto";

export function generateOpaqueToken(prefix: string): string {
  return `${prefix}${randomBytes(24).toString("hex")}`;
}

export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function tokenHashEquals(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashOpaqueToken(token), "utf8");
  const expected = Buffer.from(expectedHash, "utf8");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
