import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getAuth } from "@/lib/auth";
import { closeMongo, getMongoDb } from "@/lib/db-config";
import { HttpError } from "@/lib/errors";
import { logAudit } from "@/lib/middleware/audit";
import type { UserDoc } from "@/lib/types";
import { requireEmail } from "@/lib/validate";

const USAGE = `Usage:
  pass.sh add <email> [--name <name>] [--password <password>]
  pass.sh reset <email> [--password <password>]

Creates a sign-in account, or sets a new password on an existing account.
Omit --password to type it without echo. A reset signs out existing sessions.
`;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

type Command = "add" | "reset";

export type PassArgs = {
  command: Command;
  email: string;
  name?: string;
  password?: string;
};

type CredentialContext = {
  password: {
    hash: (password: string) => Promise<string>;
    verify: (input: { hash: string; password: string }) => Promise<boolean>;
    config: { minPasswordLength: number; maxPasswordLength: number };
  };
  internalAdapter: {
    findUserByEmail: (email: string) => Promise<{ user: { id: string } } | null>;
    findCredentialAccount: (userId: string) => Promise<{ password?: string | null } | null>;
    updatePassword: (userId: string, password: string) => Promise<void>;
    createAccount: (account: {
      userId: string;
      providerId: string;
      accountId: string;
      password: string;
    }) => Promise<unknown>;
    deleteUserSessions: (userId: string) => Promise<void>;
  };
};

export function parsePassArgs(argv: string[]): PassArgs {
  const [command, ...rest] = argv;
  if (command !== "add" && command !== "reset") {
    throw new UsageError("Command must be add or reset.");
  }
  let email = "";
  let name: string | undefined;
  let password: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? "";
    if (arg === "--email" || arg === "--name" || arg === "--password") {
      const value = rest[index + 1];
      if (!value || value.startsWith("--")) throw new UsageError(`${arg} needs a value.`);
      index += 1;
      if (arg === "--email") email = value;
      if (arg === "--name") name = value;
      if (arg === "--password") password = value;
      continue;
    }
    if (arg.startsWith("-")) throw new UsageError(`Unknown option ${arg}.`);
    if (email) throw new UsageError("Unexpected extra argument.");
    email = arg;
  }
  if (!email) throw new UsageError("Email is required.");
  if (command === "reset" && name !== undefined) throw new UsageError("--name is only valid with add.");
  return { command, email: normalizeEmail(email), name, password };
}

export async function addAccount(input: { email: string; password: string; name?: string }): Promise<void> {
  const email = normalizeEmail(input.email);
  const name = displayName(input.name, email);
  const auth = await getAuth();
  const ctx = await credentialContext(auth);
  assertPassword(input.password, ctx);
  const existing = await ctx.internalAdapter.findUserByEmail(email);
  if (existing) throw new Error(`An account already exists for ${email}.`);

  const created = await auth.api.signUpEmail({ body: { email, password: input.password, name } });
  const authUserId = created.user.id;
  const profile = await ensureProfile(email, name, authUserId);
  await ctx.internalAdapter.deleteUserSessions(authUserId);
  await recordAudit("user.create", profile._id.toHexString(), { email, name });
}

export async function resetAccountPassword(input: { email: string; password: string }): Promise<{ deletedProfile: boolean }> {
  const email = normalizeEmail(input.email);
  const auth = await getAuth();
  const ctx = await credentialContext(auth);
  assertPassword(input.password, ctx);
  const existing = await ctx.internalAdapter.findUserByEmail(email);
  if (!existing) throw new Error(`No account found for ${email}.`);

  const authUserId = existing.user.id;
  const hash = await ctx.password.hash(input.password);
  const account = await ctx.internalAdapter.findCredentialAccount(authUserId);
  if (account) await ctx.internalAdapter.updatePassword(authUserId, hash);
  else {
    await ctx.internalAdapter.createAccount({
      userId: authUserId,
      providerId: "credential",
      accountId: authUserId,
      password: hash,
    });
  }
  const stored = await ctx.internalAdapter.findCredentialAccount(authUserId);
  const matches = stored?.password ? await ctx.password.verify({ hash: stored.password, password: input.password }) : false;
  if (!matches) throw new Error(`Password was not updated for ${email}.`);
  await ctx.internalAdapter.deleteUserSessions(authUserId);

  const profile = await findProfile(email);
  const resourceId = profile?._id.toHexString() ?? authUserId;
  await recordAudit("user.password_reset", resourceId, { email });
  return { deletedProfile: Boolean(profile?.deletedAt) };
}

function normalizeEmail(value: string): string {
  try {
    return requireEmail(value);
  } catch (error) {
    if (error instanceof HttpError) throw new Error(error.message);
    throw error;
  }
}

function displayName(name: string | undefined, email: string): string {
  const trimmed = name?.trim();
  if (name !== undefined && !trimmed) throw new Error("Name is required.");
  return trimmed || email.split("@")[0] || "User";
}

function assertPassword(password: string, ctx: CredentialContext): void {
  const { minPasswordLength, maxPasswordLength } = ctx.password.config;
  if (password.length < minPasswordLength) {
    throw new Error(`Password must be at least ${minPasswordLength} characters.`);
  }
  if (password.length > maxPasswordLength) {
    throw new Error(`Password must be at most ${maxPasswordLength} characters.`);
  }
}

async function credentialContext(auth: { $context: Promise<unknown> }): Promise<CredentialContext> {
  return auth.$context as Promise<CredentialContext>;
}

async function findProfile(email: string): Promise<UserDoc | null> {
  const db = await getMongoDb();
  return db.collection<UserDoc>("users").findOne({ email });
}

async function ensureProfile(email: string, name: string, authUserId: string): Promise<UserDoc> {
  const db = await getMongoDb();
  const now = new Date();
  await db.collection<UserDoc>("users").updateOne(
    { email },
    {
      $setOnInsert: { email, deletedAt: null, createdAt: now },
      $set: { authUserId, name, updatedAt: now },
    },
    { upsert: true },
  );
  const profile = await findProfile(email);
  if (!profile) throw new Error("Account profile was not created.");
  return profile;
}

async function recordAudit(action: string, resourceId: string, after: { email: string; name?: string }): Promise<void> {
  const db = await getMongoDb();
  await logAudit(db, {
    organizationId: null,
    actor: { userId: resourceId, type: "system" },
    action,
    resourceType: "user",
    resourceId,
    before: null,
    after,
    metadata: { ip: "", userAgent: "pass.sh", correlationId: "pass-cli" },
  });
}

function isCliEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

async function readPassword(): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) {
    const lines = createInterface({ input });
    const line = await lines[Symbol.asyncIterator]().next();
    lines.close();
    const password = typeof line.value === "string" ? line.value : "";
    if (!password) throw new UsageError("Password is required. Pass --password or enter one.");
    return password;
  }
  process.stdout.write("Password: ");
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  let password = "";
  try {
    password = await new Promise((resolvePassword, reject) => {
      const onData = (chunk: string) => {
        if (chunk === "\u0003") {
          process.stdout.write("\n");
          process.exit(130);
        }
        if (chunk === "\r" || chunk === "\n") {
          process.stdout.write("\n");
          input.off("data", onData);
          resolvePassword(password);
          return;
        }
        if (chunk === "\u007f" || chunk === "\b") {
          password = password.slice(0, -1);
          return;
        }
        if (chunk < " " || chunk.startsWith("\u001b")) return;
        password += chunk;
      };
      input.on("data", onData);
      input.on("error", reject);
    });
  } finally {
    input.setRawMode(false);
    input.pause();
  }
  if (!password) throw new UsageError("Password is required. Pass --password or enter one.");
  return password;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    process.stdout.write(USAGE);
    return;
  }
  const args = parsePassArgs(argv);
  const password = args.password ?? await readPassword();
  if (args.command === "add") {
    await addAccount({ email: args.email, password, name: args.name });
    process.stdout.write(`Created ${args.email}\n`);
    return;
  }
  const reset = await resetAccountPassword({ email: args.email, password });
  if (reset.deletedProfile) process.stderr.write(`The application profile for ${args.email} is deleted.\n`);
  process.stdout.write(`Reset password for ${args.email} and signed out existing sessions.\n`);
}

if (isCliEntry()) {
  main()
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Command failed.";
      process.stderr.write(`${message}\n`);
      if (error instanceof UsageError) process.stderr.write(`\n${USAGE}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeMongo();
    });
}
