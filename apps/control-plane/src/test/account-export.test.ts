import { expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { exportAccount } from "@/lib/modules/account/export";
import { freshOrg, jsonRequest } from "./helpers";

const route = "http://localhost/api/me/export";

it("gives a person their own data, without secrets or anyone else's", async () => {
  const mine = await freshOrg("export-me");
  const other = await freshOrg("export-other");
  const response = await exportAccount(jsonRequest(route, mine.cookie, "GET"));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toContain("attachment");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const text = await response.text();
  const data = JSON.parse(text);
  expect(data.account.email).toBe(mine.email);
  expect(data.memberships).toMatchObject([{ organization: "export-me", role: "org_admin", status: "active" }]);
  expect(data.sessions.length).toBeGreaterThan(0);
  expect(data.activity.map((item: { action: string }) => item.action)).toContain("org.create");
  expect(text).not.toContain(other.email);
  expect(text).not.toContain("export-other");

  const db = await getMongoDb();
  for (const session of await db.collection("session").find({}).toArray()) expect(text).not.toContain(session.token);
  expect(text).not.toMatch(/password|hashedKey|"token"/i);
  expect(await db.collection("auditLogs").countDocuments({ action: "account.export", "actor.userId": data.account.id })).toBe(1);

  expect((await exportAccount(jsonRequest(route, "", "GET"))).status).toBe(401);
});
