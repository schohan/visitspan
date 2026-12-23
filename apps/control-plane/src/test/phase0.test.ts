import { describe, expect, it } from "vitest";
import { ROLE_NAMES } from "@/lib/types";
import type { Db } from "mongodb";
import { getMongoDb, setMongoDb } from "@/lib/db-config";
import { runBoot } from "@/lib/boot";
import { aliveResponse, readyResponse } from "@/lib/modules/health/health";
import { assertRoleMutable } from "@/lib/boot";
import { isMigrated } from "@/lib/modules/rbac/migrate";
import { listTeams } from "@/lib/modules/team/service";
import { HttpError } from "@/lib/errors";

describe("phase 0", () => {
  it("returns 401 when a tenant route has no session", async () => {
    const response = await listTeams(
      new Request("http://localhost/api/orgs/000000000000000000000001/teams"),
      "000000000000000000000001",
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("keeps one role set and one superadmin when boot runs twice", async () => {
    const db = await getMongoDb();
    await runBoot(db);
    await runBoot(db);
    expect(await db.collection("roles").countDocuments()).toBe(ROLE_NAMES.length);
    expect(await db.collection("schemaMigrations").countDocuments({ id: "0001-platform-indexes" })).toBe(1);
    const role = await db.collection("roles").findOne({ name: "superadmin" });
    expect(await db.collection("memberships").countDocuments({ roleId: role?._id, organizationId: null })).toBe(1);
    expect(await db.collection("users").countDocuments({ email: "admin@visitspan.test" })).toBe(1);
  });

  it("reports readiness from the database, and stays alive without it", async () => {
    const up = await readyResponse();
    expect(up.status).toBe(200);
    await expect(up.json()).resolves.toEqual({ ok: true });

    const real = await getMongoDb();
    setMongoDb({
      command: async () => {
        throw new Error("down");
      },
    } as unknown as Db);
    const down = await readyResponse();
    setMongoDb({
      command: async () => {
        throw new Error("connect failed mongodb://user:secret@127.0.0.1:27017/visitspan");
      },
    } as unknown as Db);
    expect(aliveResponse().status).toBe(200);
    const leaked = await readyResponse();
    setMongoDb(real);
    expect(down.status).toBe(503);
    await expect(down.json()).resolves.toEqual({
      ok: false,
      error: "Not ready",
      code: "NOT_READY",
    });
    const leakedBody = await leaked.json();
    expect(leakedBody).not.toHaveProperty("detail");
    expect(JSON.stringify(leakedBody)).not.toContain("mongodb");
  });

  it("removes invitation links from older audit rows", async () => {
    const db = await getMongoDb();
    await db.collection("auditLogs").insertOne({ action: "invite.create", after: { email: "a@visitspan.test", acceptPath: "/app/invites/accept?token=x" } });
    await db.collection("schemaMigrations").deleteOne({ id: "0006-remove-audit-invite-links" });
    expect(await isMigrated(db)).toBe(false);
    await runBoot(db);
    expect(await isMigrated(db)).toBe(true);
    expect(await db.collection("auditLogs").countDocuments({ "after.acceptPath": { $exists: true } })).toBe(0);
  });

  it("refuses to rename a system role", () => {
    expect(() => assertRoleMutable({ isSystem: true })).toThrow(HttpError);
  });
});
