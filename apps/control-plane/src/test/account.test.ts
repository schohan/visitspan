import { ObjectId } from "mongodb";
import { afterEach, expect, it, vi } from "vitest";
import { getAuth, resetAuth } from "@/lib/auth";
import { getMongoDb } from "@/lib/db-config";
import { deliverUploadAlerts, manageConnections } from "@/lib/modules/premises/connections";
import { freshOrg, jsonRequest } from "./helpers";

function enableTestMail() {
  const mail: { to: string[]; text: string; subject: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.resend.com/emails");
    mail.push(JSON.parse(String(init.body)));
    return Response.json({ id: "accepted" });
  });
  vi.stubEnv("VISITSPAN_EMAIL_ENABLED", "true");
  vi.stubEnv("RESEND_API_KEY", "test-only");
  vi.stubEnv("VISITSPAN_EMAIL_FROM", "test@visitspan.test");
  resetAuth();
  return mail;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetAuth();
});

it("requires verification and lets the owner reset a password once", async () => {
  const mail = enableTestMail();
  const { api } = await getAuth();
  const email = "hotel@visitspan.test";
  const body = { email, password: "original-password" };
  const signup = await api.signUpEmail({ body: { ...body, name: "Hotel" } });
  expect(signup.token).toBeNull();
  const url = new URL(mail[0]!.text.split("\n")[2]!);
  expect((await api.signInEmail({ body, asResponse: true })).status).toBe(403);
  await api.verifyEmail({ query: { token: url.searchParams.get("token")! } });
  const login = await api.signInEmail({ body });
  expect(login.token).toBeTruthy();
  await api.requestPasswordReset({ body: { email, redirectTo: "http://localhost:4321/recover" } });
  const reset = new URL(mail.at(-1)!.text.split("\n")[2]!);
  const change = { newPassword: "updated-password", token: reset.pathname.split("/").pop()! };
  await api.resetPassword({ body: change });
  expect((await api.resetPassword({ body: change, asResponse: true })).ok).toBe(false);
  expect((await api.signInEmail({ body, asResponse: true })).ok).toBe(false);
  expect((await api.signInEmail({ body: { email, password: change.newPassword } })).token).toBeTruthy();
  expect(await (await getMongoDb()).collection("session").findOne({ token: login.token })).toBeNull();
});

it("emails the verified owner once per overdue period and stops after membership removal", async () => {
  const { orgId, cookie, email } = await freshOrg("alert-owner");
  const db = await getMongoDb();
  const organizationId = new ObjectId(orgId);
  const owner = (await db.collection("users").findOne({ email }))!._id;
  const _id = new ObjectId();
  const key = { _id, organizationId };
  await db.collection("folderConnections").insertOne({ ...key, owner, createdAt: new Date(0), alertMinutes: 30 });
  const mail = enableTestMail();
  const enable = () => manageConnections(jsonRequest("http://localhost/api", cookie, "PATCH", { id: String(_id), emailAlert: true }), orgId);
  expect((await enable()).status).toBe(403);
  await db.collection("user").updateOne({ email }, { $set: { emailVerified: true } });
  expect((await enable()).ok).toBe(true);
  const tick = () => deliverUploadAlerts(db, organizationId, new Date());
  await tick();
  await tick();
  expect(mail).toHaveLength(1);
  expect(mail[0]!.to).toEqual([email]);
  await db.collection("folderConnections").updateOne(key, { $set: { lastUpload: new Date(100) } });
  await tick();
  expect(mail).toHaveLength(2);
  await db.collection("memberships").updateMany({ organizationId, userId: owner }, { $set: { status: "deactivated" } });
  await db.collection("folderConnections").updateOne(key, { $set: { lastUpload: new Date(200) } });
  await tick();
  expect(mail).toHaveLength(2);
});
