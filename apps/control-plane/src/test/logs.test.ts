import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { appendLog, keepLogs, LOG_FILES, logError, logInfo, logPath, outsideRequest, withLogContext, type LogService } from "@/lib/log";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { listLogs } from "@/lib/modules/admin/logs";
import { updateOrganization } from "@/lib/modules/organization/service";
import { adminCookie, freshOrg, jsonRequest } from "@/test/helpers";

const base = "http://localhost/api";
const read = (cookie: string, query: Record<string, string> = {}) => listLogs(jsonRequest(`${base}/admin/logs?${new URLSearchParams(query)}`, cookie, "GET"));
type Page = { items: { message: string; [key: string]: unknown }[]; nextCursor: string | null; searchedTo: string | null };
const search = async (query: Record<string, string>): Promise<Page> => (await read(await adminCookie(), query)).json();
const messages = (page: Page) => page.items.map((item) => item.message);

const start = Date.UTC(2026, 5, 1, 12);
function write(service: LogService, seconds: number, fields: object, maxBytes?: number) {
  appendLog(service, `${JSON.stringify({ level: "info", time: new Date(start + seconds * 1000).toISOString(), ...fields })}\n`, maxBytes);
}

let directory = "";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "visitspan-logs-"));
  process.env.LOG_DIR = directory;
});
afterEach(() => {
  keepLogs(null);
  delete process.env.LOG_DIR;
  rmSync(directory, { recursive: true, force: true });
  resetRateLimiter();
});

describe("kept logs", () => {
  beforeEach(() => keepLogs("reporting"));

  it("never keep a password, key, invitation link or camera address", () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    logError({
      msg: "Could not open rtsp://viewer:hunter2@10.0.0.4:554/stream1",
      error: "mongodb+srv://app:hunter2@db.example/visits refused, then Bearer hunter2-abc and vs_hunter2hunter2hunter2hunter2",
      note: "https://hotel.example/accept-invite?token=hunter2 token=hunter2 password: hunter2 {\"apiKey\":\"hunter2\"}",
      password: "hunter2", nested: { accessToken: "hunter2", list: ["rtsps://10.0.0.4/hunter2"] },
    });
    const kept = readFileSync(logPath("reporting"), "utf8");
    expect(printed.mock.calls[0]![0] + "\n").toBe(kept);
    printed.mockRestore();
    expect(kept).not.toMatch(/hunter2|10\.0\.0\.4|db\.example/);
    expect(JSON.parse(kept)).toMatchObject({ msg: "Could not open [address removed]", password: "[removed]" });
  });

  it("carry the request they belong to, but not into work that outlives it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await withLogContext({ requestId: "request-1" }, async () => {
      await Promise.resolve();
      logInfo({ msg: "inside" });
      outsideRequest(() => logInfo({ msg: "timer" }));
    });
    vi.restoreAllMocks();
    const [inside, timer] = readFileSync(logPath("reporting"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(inside.requestId).toBe("request-1");
    expect(timer).not.toHaveProperty("requestId");
  });

  it("stay within their size by dropping the oldest", async () => {
    for (let index = 0; index < 100; index += 1) write("web", index, { msg: `line ${index}` }, 500);
    const sizes = Array.from({ length: LOG_FILES + 1 }, (_, index) => statSync(logPath("web", index), { throwIfNoEntry: false })?.size ?? 0);
    expect(sizes[LOG_FILES]).toBe(0);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(500);
    const kept = messages(await search({ limit: "50" }));
    expect(kept.length).toBeGreaterThan(20);
    expect(kept).toEqual(Array.from({ length: kept.length }, (_, index) => `line ${99 - index}`));
  });

  it("do not stop the app when they cannot be written", () => {
    process.env.LOG_DIR = "/dev/null/logs";
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    logInfo({ msg: "one" });
    logInfo({ msg: "two" });
    expect(errors).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe("log search", () => {
  it("is only for superadmins", async () => {
    const org = await freshOrg("nosy");
    expect((await read("")).status).toBe(401);
    expect((await read(org.cookie)).status).toBe(403);
  });

  it("follows one request from the web app to the worker, newest first", async () => {
    const jobId = new ObjectId().toHexString();
    write("web", 0, { requestId: "upload-1", method: "POST", path: "/api/orgs/x/videos", status: 201, ms: 40 });
    write("web", 1, { requestId: "other", msg: "unrelated" });
    write("worker", 5, { level: "error", requestId: "upload-1", jobId, msg: "video job failed", error: "no frames" });
    const page = await search({ request: "upload-1" });
    expect(page.items).toMatchObject([
      { service: "worker", level: "error", message: "video job failed", jobId, details: [{ name: "error", value: "no frames" }] },
      { service: "web", message: "POST /api/orgs/x/videos", status: 201, ms: 40 },
    ]);
    expect(messages(await search({ request: jobId }))).toEqual(["video job failed"]);
    // An ID is matched whole, so part of one never mixes two requests.
    expect((await search({ request: "upload" })).items).toEqual([]);
  });

  it("finds lines by tenant, person, level, service and time", async () => {
    const org = await freshOrg("logged-hotel");
    const user = await (await getMongoDb()).collection("users").findOne({ email: org.email });
    write("web", 0, { msg: "by person", userId: String(user!._id), organizationId: org.orgId });
    write("web", 10, { msg: "by account", accountId: user!.authUserId });
    write("worker", 20, { level: "warning", msg: "slow", organizationId: org.orgId });
    write("web", 30, { level: "error", msg: "broken" });

    expect(messages(await search({ tenant: org.slug }))).toEqual(["slow", "by person"]);
    const person = await search({ person: org.email });
    expect(messages(person)).toEqual(["by account", "by person"]);
    expect(person.items.map((item) => [item.person, item.organization])).toEqual([[org.email, null], [org.email, "logged-hotel"]]);
    expect(messages(await search({ level: "warning" }))).toEqual(["broken", "slow"]);
    expect(messages(await search({ level: "error" }))).toEqual(["broken"]);
    expect(messages(await search({ service: "worker" }))).toEqual(["slow"]);
    expect(messages(await search({ from: new Date(start + 10_000).toISOString(), before: new Date(start + 30_000).toISOString() }))).toEqual(["slow", "by account"]);
    expect((await search({ tenant: "no-such-hotel" })).items).toEqual([]);
    for (const query of [{ level: "loud" }, { service: "../web" }, { cursor: "x" }, { from: "soon" }]) {
      expect((await read(await adminCookie(), query as unknown as Record<string, string>)).status).toBe(400);
    }
  });

  it("pages through every line once, even when many share one time", async () => {
    for (let index = 0; index < 60; index += 1) write(index % 2 ? "web" : "worker", Math.floor(index / 20), { msg: `line ${index}` });
    appendLog("web", '{"level":"info","time":"2026-06');
    const seen: string[] = [];
    let cursor: string | null = "";
    do {
      const page: Page = await search({ limit: "7", ...(cursor ? { cursor } : {}) });
      seen.push(...messages(page));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
  });

  it("stops a long search part way, and finds an old line by going on", async () => {
    write("web", 0, { msg: "needle", requestId: "needle" });
    const filler = Array.from({ length: 1000 }, () => "x".repeat(400));
    for (let batch = 0; batch < 100; batch += 1) {
      appendLog("web", filler.map((text, index) => `${JSON.stringify({ level: "info", time: new Date(start + 1000 + batch * 1000 + index).toISOString(), msg: text })}\n`).join(""));
    }
    const first = await search({ request: "needle" });
    expect(first.items).toEqual([]);
    expect(first.searchedTo).toEqual(expect.any(String));
    expect(messages(await search({ request: "needle", cursor: first.nextCursor! }))).toEqual(["needle"]);
  });

  it("knows the tenant and person of a request", async () => {
    const org = await freshOrg("tagged");
    keepLogs("web");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const response = await updateOrganization(jsonRequest(`${base}/orgs/${org.orgId}`, org.cookie, "PATCH", { name: "Tagged Hotel" }), org.orgId);
    vi.restoreAllMocks();
    const page = await search({ request: response.headers.get("x-request-id")! });
    expect(page.items).toMatchObject([{ message: `PATCH /api/orgs/${org.orgId}`, status: 200, person: org.email, organization: "Tagged Hotel" }]);
  });
});
