import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { safeErrorMessage } from "@/lib/errors";
import { logError } from "@/lib/log";
import type { SignInDoc, UserDoc } from "@/lib/types";
import { emailEnabled, mailConfig, sendMail } from "@/lib/mail";
import { settings } from "@/lib/settings";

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
  const secret = settings.authSecret;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required");
  const baseURL = settings.origin;

  const mail = emailEnabled();
  if (mail) mailConfig();
  return betterAuth({
    secret,
    baseURL,
    trustedOrigins: [baseURL],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      requireEmailVerification: mail,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: mail ? async ({ user, url }) => {
        await sendMail(user.email, "Reset your Visitspan password", {
          heading: "Reset your password",
          body: "Choose a new password for your Visitspan account. This link works for one hour.",
          action: { label: "Choose a new password", url },
          note: "If you did not ask for this, ignore this email. Your password stays the same.",
        });
      } : undefined,
      resetPasswordTokenExpiresIn: 3600,
    },
    emailVerification: mail ? {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 3600,
      async sendVerificationEmail({ user, url }) {
        await sendMail(user.email, "Verify your Visitspan email", {
          heading: "Confirm your email address",
          body: "Confirm this address to open your Visitspan workspace. This link works for one hour.",
          action: { label: "Confirm email address", url },
          note: "If you did not create a Visitspan account, ignore this email.",
        });
      },
    } : undefined,
    user: {
      changeEmail: { enabled: false },
    },
    rateLimit: {
      enabled: settings.isProductionBuild,
    },
    database: mongodbAdapter(db),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Only requests from outside carry ctx.request. Setup and `visitspan pass` do not.
        if (ctx.path !== "/sign-up/email" || !ctx.request || settings.signupOpen) return;
        const email = typeof ctx.body?.email === "string" ? ctx.body.email.trim().toLowerCase() : "";
        const invite = email && await (await getMongoDb()).collection("invites").findOne({
          email, acceptedAt: null, expiresAt: { $gt: new Date() },
        });
        if (!invite) {
          throw new APIError("FORBIDDEN", {
            code: "INVITATION_REQUIRED",
            message: "Accounts are by invitation. Use the email address your invitation was sent to.",
          });
        }
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // Runs after the password is checked, so it tells a stranger nothing.
          before: async (session) => {
            const profile = await (await getMongoDb()).collection<UserDoc>("users").findOne({ authUserId: String(session.userId) });
            if (profile?.suspendedAt) {
              throw new APIError("FORBIDDEN", { code: "ACCOUNT_SUSPENDED", message: "This account is suspended. Contact Visitspan support." });
            }
          },
          after: async (session, ctx) => {
            // Only requests from outside carry ctx.request. Setup and `visitspan pass` are not people signing in.
            if (!ctx?.request) return;
            const signIn: SignInDoc = { authUserId: String(session.userId), at: new Date(), ip: session.ipAddress ?? "", userAgent: session.userAgent ?? "" };
            // History only. A failure here must not stop anyone signing in.
            await (await getMongoDb()).collection<SignInDoc>("signIns").insertOne(signIn)
              .catch((error: unknown) => logError({ code: "SIGN_IN_NOT_RECORDED", msg: safeErrorMessage(error) }));
          },
        },
      },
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

/** Ends every session of one sign-in account. */
export async function signOutEverywhere(authUserId: string): Promise<void> {
  await (await (await getAuth()).$context).internalAdapter.deleteUserSessions(authUserId);
}

export function authUserIdFromDocument(id: unknown): string {
  if (id instanceof ObjectId) return id.toHexString();
  return String(id);
}
