import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { dailyReports, refreshDaily } from "@/lib/modules/premises/daily";
import { uploadOverdue } from "@/lib/modules/premises/connections";
import { launcherUrl } from "@/components/app/launcher";
import { freshOrg } from "@/test/helpers";

it("summarizes local days across DST, skips foreign records and refreshes late data", async () => {
  const db = await getMongoDb();
  const organizationId = new ObjectId();
  const locationId = new ObjectId();
  const scope = { organizationId, locationId };
  await db.collection("locations").insertOne({
    _id: locationId, organizationId, status: "active", timezone: "America/New_York", name: "Grand Hotel",
  });
  const now = new Date("2026-03-09T08:00:00Z");
  const [empty] = await refreshDaily(db, organizationId, now);
  expect(empty).toMatchObject({
    from: new Date("2026-03-08T05:00:00Z"), until: new Date("2026-03-09T04:00:00Z"), coverage: "unavailable",
  });
  const event = { ...scope, processingJobId: new ObjectId(), trackKey: "lobby", sourceTimestamp: empty!.from, eventType: "entered" };
  await db.collection("personEvents").insertMany([
    event, { ...event, processingJobId: new ObjectId(), organizationId: new ObjectId() }, { ...event, sourceTimestamp: empty!.until },
    { ...event, eventType: "exited" },
  ]);
  expect((await refreshDaily(db, organizationId, now))[0]?.coverage).toBe("unavailable");
  const updated = await refreshDaily(db, organizationId, new Date(+now + 3600000));
  expect(updated).toMatchObject([{ counts: { entries: 1, exits: 1 }, coverage: "partial" }]);
  expect(await db.collection("dailySummaries").countDocuments({ organizationId })).toBe(1);
});

it("requires organization access for daily reports", async () => {
  const owner = await freshOrg("daily");
  const other = await freshOrg("guest");
  const response = await dailyReports(new Request("http://localhost/api", { headers: { cookie: other.cookie } }), owner.orgId);
  expect(response.status).toBe(403);
});

it("uses the last delivery or creation time and respects disabled thresholds", () => {
  const createdAt = new Date(0);
  expect(uploadOverdue({ createdAt }, 99999999)).toBe(false);
  expect(uploadOverdue({ createdAt, alertMinutes: 30 }, 1800000)).toBe(true);
  expect(uploadOverdue({ createdAt, alertMinutes: 30, lastUpload: new Date(1) }, 1800000)).toBe(false);
});

it("builds a token-free launcher only for a connection endpoint", () => {
  const path = "https://app.example/api/orgs/" + new ObjectId() + "/connections/sync";
  const script = decodeURIComponent(launcherUrl(path)!);
  expect(script).toContain("FolderBrowserDialog");
  expect(script).toContain("-AsSecureString");
  expect(script).toContain(path);
  expect(launcherUrl(path + "?secret=123")).toBeUndefined();
});
