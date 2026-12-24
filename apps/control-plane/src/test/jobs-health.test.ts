import { ObjectId, type Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { setTenantFeature } from "@/lib/modules/admin/features";
import { systemHealth } from "@/lib/modules/admin/health";
import { listJobs, retryJob } from "@/lib/modules/admin/jobs";
import { getTenant } from "@/lib/modules/admin/tenants";
import { startCheckout } from "@/lib/modules/billing/checkout";
import { heartbeat } from "@/lib/modules/health/heartbeat";
import { adminCookie, freshOrg, jsonRequest } from "@/test/helpers";

const base = "http://localhost/api/admin";
let db: Db;
let admin: string;

beforeEach(async () => {
  db = await getMongoDb();
  admin = await adminCookie();
  for (const name of [VideoCollections.jobs, "workerHeartbeats", "maintenance"]) await db.collection(name).deleteMany({});
});
afterEach(() => { vi.unstubAllEnvs(); resetRateLimiter(); });

async function recording(orgId: string, fields: object = {}) {
  const _id = new ObjectId();
  await db.collection(VideoCollections.files).insertOne({
    _id, organizationId: new ObjectId(orgId), cameraId: new ObjectId(), checksumSha256: _id.toHexString(), status: "ready", originalName: "Secret guest.mp4", ...fields,
  });
  return _id;
}

async function job(orgId: string, videoFileId: ObjectId, fields: object = {}) {
  const _id = new ObjectId();
  await db.collection(VideoCollections.jobs).insertOne({
    _id, organizationId: new ObjectId(orgId), videoFileId, kind: "direction-count", pipelineVersion: _id.toHexString(), segmentIndex: 0, status: "failed",
    error: "Stopped", attempt: 3, claims: 3, diagnosticsStage: "track", createdAt: new Date(), startedAt: new Date(), completedAt: new Date(), ...fields,
  });
  return _id;
}

const stored = (id: ObjectId) => db.collection(VideoCollections.jobs).findOne({ _id: id });
const retry = (id: ObjectId, cookie = admin) => retryJob(jsonRequest(`${base}/jobs/${id}/retry`, cookie, "POST"), id.toHexString());
const search = async (query: Record<string, string> = {}) => (await listJobs(jsonRequest(`${base}/jobs?${new URLSearchParams(query)}`, admin, "GET"))).json();
const health = async () => Object.fromEntries((await (await systemHealth(jsonRequest(`${base}/health`, admin, "GET"))).json()).items.map((item: { id: string }) => [item.id, item]));

describe("jobs of every tenant", () => {
  it("are found by tenant and status, page by page, without naming recordings", async () => {
    const [one, two] = [await freshOrg("jobs-one"), await freshOrg("jobs-two")];
    const first = await job(one.orgId, await recording(one.orgId), { error: "Could not open rtsp://viewer:hunter2@10.0.0.4/door" });
    const second = await job(two.orgId, await recording(two.orgId), { status: "completed", error: null });
    const third = await job(one.orgId, await recording(one.orgId), { status: "running", leaseUntil: new Date(0) });
    const ids = (page: { items: { id: string }[] }) => page.items.map((item) => item.id);

    const everything = await search();
    expect(ids(everything)).toEqual([third, second, first].map(String));
    expect(JSON.stringify(everything)).not.toMatch(/Secret guest|hunter2/);
    expect(everything.items[0]).toMatchObject({ organization: "jobs-one", canRetry: false, note: expect.stringContaining("stopped responding") });
    expect(ids(await search({ tenant: one.slug }))).toEqual([third, first].map(String));
    expect(ids(await search({ tenant: one.slug, status: "failed" }))).toEqual([String(first)]);
    const page = await search({ limit: "2" });
    expect(ids(await search({ limit: "2", cursor: page.nextCursor }))).toEqual([String(first)]);
    expect((await listJobs(jsonRequest(`${base}/jobs?status=odd`, admin, "GET"))).status).toBe(400);
  });

  it("can be tried again once, and the change is recorded without workspace data", async () => {
    const org = await freshOrg("jobs-retry");
    const id = await job(org.orgId, await recording(org.orgId));
    const answers = await Promise.all([retry(id), retry(id)]);
    expect(answers.map((response) => response.status).sort()).toEqual([200, 409]);
    const after = await stored(id);
    expect(after).toMatchObject({ status: "queued", error: null, claims: 0, attempt: 3, completedAt: null });
    expect(after).not.toHaveProperty("diagnosticsStage");
    expect(await db.collection("auditLogs").find({ action: "job.retry", resourceId: String(id) }).toArray())
      .toMatchObject([{ organizationId: new ObjectId(org.orgId), after: { status: "queued" } }]);
  });

  it("are left alone when trying again could do harm", async () => {
    const org = await freshOrg("jobs-refuse");
    const file = await recording(org.orgId);
    const old = await job(org.orgId, file, { createdAt: new Date(Date.now() - 60_000) });
    await job(org.orgId, file, { status: "completed" });
    const cases = [
      [old, "newer run"],
      [await job(org.orgId, await recording(org.orgId, { status: "deleted" })), "deleted"],
      [await job(org.orgId, await recording(org.orgId, { status: "unsupported" })), "format"],
      [await job(org.orgId, await recording(org.orgId), { status: "running" }), "stopped responding"],
      [await job(org.orgId, await recording(org.orgId), { status: "completed" }), "Only a failed job"],
    ] as const;
    for (const [id, reason] of cases) {
      const before = await stored(id);
      const response = await retry(id);
      expect(response.status).toBe(409);
      expect((await response.json()).error).toContain(reason);
      expect(await stored(id)).toEqual(before);
    }
    const waiting = await job(org.orgId, await recording(org.orgId));
    await db.collection("organizations").updateOne({ _id: new ObjectId(org.orgId) }, { $set: { status: "suspended" } });
    expect((await (await retry(waiting)).json()).error).toContain("Activate this tenant");
    expect((await retry(new ObjectId())).status).toBe(404);
  });

  it("are for superadmins only, like health and features", async () => {
    const org = await freshOrg("jobs-outsider");
    const id = await job(org.orgId, await recording(org.orgId));
    const answers = await Promise.all([
      listJobs(jsonRequest(`${base}/jobs`, org.cookie, "GET")),
      retry(id, org.cookie),
      systemHealth(jsonRequest(`${base}/health`, org.cookie, "GET")),
      setTenantFeature(jsonRequest(base, org.cookie, "PUT", { key: "enableBillingCheckout", value: true }), org.orgId),
    ]);
    expect(answers.map((response) => response.status)).toEqual([403, 403, 403, 403]);
    expect(await stored(id)).toMatchObject({ status: "failed" });
  });
});

describe("health", () => {
  it("tells an idle worker, a busy one and a stopped one apart", async () => {
    expect((await health()).worker).toMatchObject({ state: "problem", detail: expect.stringContaining("Never seen") });
    const beat = heartbeat(db, "worker");
    await beat();
    expect((await health()).worker.state).toBe("ok");
    const seenAt = new Date(Date.now() - 180_000);
    await db.collection("workerHeartbeats").updateMany({}, { $set: { seenAt } });
    await beat(); // Too soon after the last, so nothing is written.
    expect((await health()).worker).toMatchObject({ state: "problem", at: seenAt.toISOString() });
    await job(String(new ObjectId()), new ObjectId(), { status: "running", leaseUntil: new Date(Date.now() + 60_000) });
    expect((await health()).worker).toMatchObject({ state: "ok", detail: "Working on a job." });
  });

  it("notices a queue nobody works on, and an overdue clean-up", async () => {
    const org = String(new ObjectId());
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await job(org, new ObjectId(), { startedAt: old });
    await job(org, new ObjectId(), { status: "queued", createdAt: old, startedAt: null, completedAt: null });
    expect((await health()).queue).toMatchObject({ state: "problem", detail: expect.stringContaining("1 waiting, 0 running, 1 failed") });
    await job(org, new ObjectId(), { status: "completed" });
    expect((await health()).queue.state).toBe("ok");

    const schedule = db.collection<{ _id: string; dueAt: Date; ranAt?: Date }>("maintenance");
    await schedule.insertOne({ _id: "retention", dueAt: new Date() });
    expect((await health()).daily.state).toBe("off");
    await schedule.updateOne({ _id: "retention" }, { $set: { ranAt: new Date(Date.now() - 27 * 60 * 60 * 1000) } });
    expect((await health()).daily.state).toBe("problem");
  });

  it("reports storage and database changes, and one broken check hides no other", async () => {
    vi.stubEnv("VIDEO_STORAGE_DIR", import.meta.dirname);
    const now = await health();
    expect(now.database).toMatchObject({ state: "ok" });
    expect(now.storage.detail).toMatch(/^The disk is \d+% full, with [\d.]+ GB free\.$/);
    expect(now.reporting.state).toBe("off");
    vi.stubEnv("VIDEO_STORAGE_DIR", `${import.meta.filename}/inside-a-file`);
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = await health();
    printed.mockRestore();
    expect(broken.storage).toMatchObject({ state: "problem", detail: "Could not be checked. The reason is in the logs." });
    expect(broken.database.state).toBe("ok");
  });
});

describe("feature switches", () => {
  it("apply to one tenant, override the default, and go back to it", async () => {
    const [org, other] = [await freshOrg("feature"), await freshOrg("feature-other")];
    const set = (value: unknown, key = "enableBillingCheckout") => setTenantFeature(jsonRequest(base, admin, "PUT", { key, value }), org.orgId);
    const shown = async (id: string) => (await (await getTenant(jsonRequest(base, admin, "GET"), id)).json()).features[0];
    const checkout = async (target: typeof org) => (await (await startCheckout(jsonRequest(base, target.cookie, "POST", {}), target.orgId)).json()).code;

    expect(await shown(org.orgId)).toMatchObject({ value: null, standard: false });
    expect((await set(true)).status).toBe(200);
    expect(await shown(org.orgId)).toMatchObject({ value: true });
    expect(await shown(other.orgId)).toMatchObject({ value: null });
    expect(await checkout(org)).toBe("CHECKOUT_NOT_CONFIGURED");
    expect(await checkout(other)).toBe("BILLING_CHECKOUT_DISABLED");
    await set(true); // Nothing changes, so nothing is recorded.
    expect((await set(null)).status).toBe(200);
    expect(await checkout(org)).toBe("BILLING_CHECKOUT_DISABLED");

    expect((await set("yes")).status).toBe(400);
    expect((await set(true, "enableSsoSaml")).status).toBe(400);
    const entries = await db.collection("auditLogs").find({ organizationId: new ObjectId(org.orgId), action: "feature.set" }).sort({ _id: 1 }).toArray();
    expect(entries.map((entry) => entry.after)).toEqual([{ enableBillingCheckout: true }, { enableBillingCheckout: "default" }]);
  });
});
