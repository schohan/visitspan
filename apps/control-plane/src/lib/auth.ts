import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";

let authPromise: ReturnType<typeof createAuth> | null = null;

export function resetAuth(): void {
  authPromise = null;
}

export function getAuth(): ReturnType<typeof createAuth> {
  if (!authPromise) {
    authPromise = createAuth().catch((error: unknown) => {
      authPromise = null;
      throw error;
    });
  }
  return authPromise;
}

async function createAuth() {
  const db = await getMongoDb();
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required");
  const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

  return betterAuth({
    secret,
    baseURL,
    trustedOrigins: [baseURL],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
    },
    rateLimit: {
      enabled: process.env.NODE_ENV === "production",
    },
    database: mongodbAdapter(db),
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            const current = await getMongoDb();
            const now = new Date();
            const email = user.email.toLowerCase();
            await current.collection("users").updateOne(
              { email },
              {
                $setOnInsert: {
                  email,
                  deletedAt: null,
                  createdAt: now,
                },
                $set: { authUserId: user.id, name: user.name, updatedAt: now },
              },
              { upsert: true },
            );
          },
        },
      },
    },
  });
}

export function authUserIdFromDocument(id: unknown): string {
  if (id instanceof ObjectId) return id.toHexString();
  return String(id);
}
