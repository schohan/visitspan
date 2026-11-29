import { createHash, randomBytes } from "node:crypto";

export function hashApiKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function generateApiKey(): { raw: string; prefix: string; hashedKey: string } {
  const secret = randomBytes(24).toString("base64url");
  const prefix = secret.slice(0, 8);
  const raw = `vs_${secret}`;
  return { raw, prefix, hashedKey: hashApiKey(raw) };
}

export function generateInviteToken(): string {
  return randomBytes(32).toString("base64url");
}
