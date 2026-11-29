import { describe, expect, it } from "vitest";
import { ROLE_NAMES } from "@/lib/types";
import type { Db } from "mongodb";
import { getMongoDb, setMongoDb } from "@/lib/db-config";
import { runBoot } from "@/lib/boot";
import { healthResponse } from "@/lib/modules/health/health";
import { assertRoleMutable } from "@/lib/boot";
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

  it("reports health from the database ping", async () => {
    const up = await healthResponse();
    expect(up.status).toBe(200);
    await expect(up.json()).resolves.toEqual({ ok: true });

    const real = await getMongoDb();
    setMongoDb({
      command: async () => {
        throw new Error("down");
      },
    } as unknown as Db);
    const down = await healthResponse();
    setMongoDb({
      command: async () => {
        throw new Error("connect failed mongodb://user:secret@127.0.0.1:27017/visitspan");
      },
    } as unknown as Db);
    const leaked = await healthResponse();
    setMongoDb(real);
    expect(down.status).toBe(503);
    await expect(down.json()).resolves.toEqual({
      ok: false,
      error: "Database unavailable",
      detail: "down",
      code: "DB_UNAVAILABLE",
    });
    const leakedBody = await leaked.json();
    expect(leakedBody.detail).toBe("database_error");
    expect(JSON.stringify(leakedBody)).not.toContain("mongodb");
  });

  it("refuses to rename a system role", () => {
    expect(() => assertRoleMutable({ isSystem: true })).toThrow(HttpError);
  });
});
