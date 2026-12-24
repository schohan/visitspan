import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type Sealed = { iv: string; tag: string; ciphertext: string };

export function sealText(key: Buffer, value: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
}

export function openText(key: Buffer, message: Sealed): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(message.iv, "base64"));
  decipher.setAuthTag(Buffer.from(message.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(message.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
