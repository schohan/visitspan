import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { getAuth } from "@/lib/auth";
import { getMongoDb } from "@/lib/db-config";
import { addAccount, parsePassArgs, resetAccountPassword, UsageError } from "@/scripts/pass";

describe("pass CLI", () => {
  it("parses add and reset arguments", () => {
    expect(parsePassArgs(["add", "Ada@Example.com", "--name", "Ada Lovelace", "--password", "correct-horse"])).toEqual({
      command: "add",
      email: "ada@example.com",
      name: "Ada Lovelace",
      password: "correct-horse",
    });
    expect(parsePassArgs(["reset", "--email", "ada@example.com"])).toEqual({
      command: "reset",
      email: "ada@example.com",
      name: undefined,
      password: undefined,
    });
    expect(() => parsePassArgs(["reset", "ada@example.com", "--name", "Ada"])).toThrow(UsageError);
    expect(() => parsePassArgs(["drop", "ada@example.com"])).toThrow(UsageError);
  });

  it("creates an account and replaces the password", async () => {
    const email = `pass-${crypto.randomUUID()}@visitspan.test`;
    const first = "first-password";
    const second = "second-password";
    await addAccount({ email, password: first, name: "Pass User" });

    const db = await getMongoDb();
    const profile = await db.collection("users").findOne({ email });
    const authUserId = new ObjectId(String(profile?.authUserId));
    const account = await db.collection("account").findOne({ userId: authUserId });
    expect(profile?.name).toBe("Pass User");
    expect(profile?.deletedAt).toBeNull();
    expect(account?.password).toEqual(expect.any(String));
    expect(String(account?.password)).not.toContain(first);
    expect(await db.collection("session").countDocuments({ userId: authUserId })).toBe(0);

    const auth = await getAuth();
    const signedIn = await auth.api.signInEmail({ body: { email, password: first } });
    expect(signedIn.user.email).toBe(email);
    expect(await db.collection("session").countDocuments({ userId: authUserId })).toBe(1);

    await expect(addAccount({ email, password: first })).rejects.toThrow(`An account already exists for ${email}.`);
    await resetAccountPassword({ email, password: second });
    expect(await db.collection("session").countDocuments({ userId: authUserId })).toBe(0);
    await expect(auth.api.signInEmail({ body: { email, password: first } })).rejects.toThrow();
    await expect(auth.api.signInEmail({ body: { email, password: second } })).resolves.toMatchObject({
      user: { email },
    });

    const audits = await db.collection("auditLogs").find({ resourceId: profile?._id.toHexString() }).toArray();
    const serialized = JSON.stringify(audits);
    expect(audits.map((entry) => entry.action).sort()).toEqual(["user.create", "user.password_reset"]);
    expect(serialized).not.toContain(first);
    expect(serialized).not.toContain(second);

    await expect(resetAccountPassword({ email: "missing@visitspan.test", password: second })).rejects.toThrow(
      "No account found for missing@visitspan.test.",
    );
    await expect(addAccount({ email: `short-${crypto.randomUUID()}@visitspan.test`, password: "short" })).rejects.toThrow(
      "Password must be at least 8 characters.",
    );
  });
});
