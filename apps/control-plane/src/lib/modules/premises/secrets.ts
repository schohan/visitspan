import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { HttpError } from "@/lib/errors";

let cached: { secret: string; key: Buffer } | null = null;

function credentialKey(): Buffer {
  const secret = process.env.CAMERA_CREDENTIAL_KEY || process.env.BETTER_AUTH_SECRET || "";
  if (secret.length < 16) {
    throw new HttpError(500, "Camera credential key is not configured", "CREDENTIAL_KEY_MISSING");
  }
  if (cached?.secret === secret) return cached.key;
  const key = scryptSync(secret, "visitspan-camera-v1", 32);
  cached = { secret, key };
  return key;
}

export type SealedSecret = {
  iv: string;
  tag: string;
  ciphertext: string;
};

export function sealSecret(plain: string): SealedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function openSecret(box: SealedSecret): string {
  const decipher = createDecipheriv("aes-256-gcm", credentialKey(), Buffer.from(box.iv, "base64"));
  decipher.setAuthTag(Buffer.from(box.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(box.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
