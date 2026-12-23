import { createHmac } from "node:crypto";
import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { literalInput, textInterpreter } from "@/lib/features/reporting-assistant/interpreter";
import { reserveAiRequest } from "@/lib/features/reporting-assistant/usage";
import { prepareTurn } from "@/lib/features/reporting-assistant/processor";
import { reportingWindow } from "@/lib/features/reporting-assistant/time";
import { queryReport, webTurn } from "@/lib/features/reporting-assistant/web";
import { whatsappWebhook, workWhatsApp } from "@/lib/features/reporting-assistant/whatsapp";
import { whatsappConfig } from "@/lib/features/reporting-assistant/whatsapp-config";
import { manageLink } from "@/lib/features/reporting-assistant/whatsapp-link";
import { PremisesCollections } from "@/lib/modules/premises/documents";
import { cookieFor, freshOrg, jsonRequest } from "./helpers";

const fixed = new Date("2026-12-03T15:00:00Z");
const interpret = async (...args: Parameters<typeof literalInput>) => literalInput(...args);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function workspace() {
  const org = await freshOrg("Reporting");
  const db = await getMongoDb();
  const organizationId = new ObjectId(org.orgId);
  const locationId = new ObjectId();
  await db.collection(PremisesCollections.locations).insertOne({
    _id: locationId, name: "Downtown", status: "active", timezone: "America/New_York", organizationId,
  });
  return { ...org, db, organizationId, locationId, url: "http://localhost/api/orgs/" + org.orgId + "/reporting" };
}

describe("reporting assistant", () => {
  it("asks for unresolved fields, carries answers across midnight, and applies trusted timezone defaults", async () => {
    const context = {
      locations: [
        { _id: new ObjectId(), name: "Downtown", timezone: "America/New_York" },
        { _id: new ObjectId(), name: "Uptown", timezone: "America/New_York" },
      ],
      organizationTimezone: "UTC",
      preferences: { timezone: "America/Los_Angeles" },
    };
    const first = await prepareTurn("How many people stayed since yesterday?", fixed, context, interpret);
    if (!("pending" in first)) throw new Error("Expected a missing-location question");
    expect(first.reply.text).toContain("Which location");
    const second = await prepareTurn("Downtown", new Date("2026-12-04T16:00:00Z"), context, interpret, first.pending);
    if (!("pending" in second)) throw new Error("Expected a missing-duration question");
    expect(second.reply.text).toContain("How long");
    const result = await prepareTurn("more than 2 hours", new Date("2026-12-04T16:00:00Z"), context, interpret, second.pending);
    if (!("query" in result)) throw new Error("Expected a prepared report");
    expect(result.query).toMatchObject({
      metric: "longVisits", thresholdSeconds: 7200, inclusive: false,
      from: new Date("2026-12-02T08:00:00Z"), until: fixed,
    });
    expect(result.timezone).toBe("America/Los_Angeles");
    expect(await prepareTurn("How many people entered or exited on 10 Oct at Downtown?", fixed, context, interpret))
      .toMatchObject({ query: { metric: "movement", from: new Date("2026-10-10T07:00:00Z"), until: new Date("2026-10-11T07:00:00Z") } });
    expect(await prepareTurn("How many entered on 10/12 at Downtown?", fixed, context, interpret))
      .toMatchObject({ pending: { awaiting: "period" } });
  });

  it("uses local calendar boundaries at DST changes and rejects ambiguous local clock times", () => {
    expect(reportingWindow("2026-03-08", "America/New_York", fixed)).toEqual({
      from: new Date("2026-03-08T05:00:00Z"), until: new Date("2026-03-09T04:00:00Z"),
    });
    expect(reportingWindow("2026-11-01", "America/New_York", fixed)).toEqual({
      from: new Date("2026-11-01T04:00:00Z"), until: new Date("2026-11-02T05:00:00Z"),
    });
    expect(reportingWindow("since 2026-11-01 at 1:30 am", "America/New_York", fixed)).toBeNull();
    expect(reportingWindow("since 2026-03-08 at 2:30 am", "America/New_York", fixed)).toBeNull();
    expect(reportingWindow("2026-02-30", "UTC", fixed)).toBeNull();
  });

  it("has the model return fields through a strict schema and validates the output shape", async () => {
    vi.stubEnv("REPORTING_OPENAI_API_KEY", "fixture");
    vi.stubEnv("REPORTING_OPENAI_MODEL", "fixture-model");
    const fetchModel = vi.fn(async (_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      expect(body.store).toBe(false);
      expect(body.response_format.json_schema.strict).toBe(true);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        metric: "entries", location: null, period: "yesterday", inclusive: null, timezone: null,
        thresholdSeconds: null, organizationId: "untrusted", unsupported: false,
      }) } }] });
    });
    vi.stubGlobal("fetch", fetchModel);
    expect(await textInterpreter(true, async () => true)("What was inbound footfall on the preceding day?"))
      .toEqual({ metric: "entries", period: "yesterday" });
    expect(fetchModel).toHaveBeenCalledOnce();
  });

  it("stops asking the AI model at the monthly limit, and still answers", async () => {
    const db = await getMongoDb();
    vi.stubEnv("REPORTING_OPENAI_API_KEY", "test-key");
    vi.stubEnv("REPORTING_OPENAI_MODEL", "fixture-model");
    vi.stubEnv("REPORTING_AI_MONTHLY_REQUESTS", "2");
    const fetchModel = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({ metric: "exits" }) } }] }));
    vi.stubGlobal("fetch", fetchModel);
    const january = new Date("2031-01-31T23:00:00Z");
    const ask = (now: Date) => textInterpreter(true, () => reserveAiRequest(db, now))("How many entered yesterday?");
    const answers = await Promise.all([ask(january), ask(january), ask(january), ask(january)]);
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(answers.map((answer) => answer.metric).sort()).toEqual(["entries", "entries", "exits", "exits"]);
    expect((await ask(new Date("2031-02-01T00:00:00Z"))).metric).toBe("exits");
  });

  it("keeps web clarification state in the authorized conversation and reads exact report counts", async () => {
    const w = await workspace();
    const eventTime = new Date("2026-10-10T12:00:00+08:00");
    await w.db.collection(VideoCollections.events).insertMany(Array.from({ length: 5003 }, (_, index) => ({
      _id: new ObjectId(), organizationId: w.organizationId, locationId: w.locationId, trackKey: "exact-" + index,
      sourceTimestamp: eventTime, eventType: "entered",
    })));
    await w.db.collection(VideoCollections.events).insertMany([
      { organizationId: new ObjectId(), locationId: w.locationId, sourceTimestamp: eventTime, eventType: "entered" },
      { organizationId: w.organizationId, locationId: w.locationId, sourceTimestamp: new Date("2026-10-11T04:00:00Z"), eventType: "exited" },
    ]);
    const range = { from: "2026-10-10T04:00:00Z", until: "2026-10-11T04:00:00Z", locationId: w.locationId.toHexString() };
    const exact = await queryReport(jsonRequest(w.url + "/query", w.cookie, "POST", { ...range, metric: "movement" }), w.orgId);
    expect(exact.status).toBe(200);
    expect(await exact.json()).toMatchObject({ counts: { entries: 5003, exits: 0 }, coverage: "partial" });
    const unauth = await queryReport(jsonRequest(w.url + "/query", await cookieFor("outsider@reporting.test"), "POST",
      { ...range, metric: "movement" }), w.orgId);
    expect(unauth.status).toBe(403);

    const conversationId = crypto.randomUUID();
    const turn = (text: string) => webTurn(jsonRequest(w.url + "/chat", w.cookie, "POST",
      { text, conversationId, timezone: "America/New_York" }), w.orgId);
    expect(await (await turn("How many entries were there?")).json())
      .toMatchObject({ kind: "clarification", text: expect.stringContaining("What date") });
    expect(await w.db.collection("reportingAudit").countDocuments({ organizationId: w.organizationId })).toBe(0);
    expect(await (await turn("2026-10-10")).json())
      .toMatchObject({ kind: "report", text: expect.stringContaining("5,003 entries") });

    const visits = w.db.collection(VideoCollections.visits);
    await visits.insertMany([7200, 7200.001, 10_000].map((durationSeconds, index) => ({
      organizationId: w.organizationId, locationId: w.locationId, status: "closed", durationSeconds,
      entryTimestamp: new Date("2026-10-09T23:00:00-03:00"),
      exitTimestamp: index === 2 ? new Date(range.until) : eventTime,
    })));
    const count = (inclusive: boolean) => queryReport(jsonRequest(w.url + "/query", w.cookie, "POST", {
      ...range, metric: "longVisits", thresholdSeconds: 7200, inclusive,
    }), w.orgId);
    expect(await (await count(false)).json()).toMatchObject({ counts: { completedVisits: 1 } });
    expect(await (await count(true)).json()).toMatchObject({ counts: { completedVisits: 2 } });
    const [sample] = await visits.aggregate([{ $match: { organizationId: w.organizationId, durationSeconds: 7200 } }, {
      $project: { dateType: { $type: "$exitTimestamp" }, entryTimestamp: 1, exitTimestamp: 1 },
    }]).toArray();
    expect(sample?.dateType).toBe("date");
    expect(sample?.entryTimestamp.toISOString()).toBe("2026-10-10T02:00:00.000Z");
    expect(sample?.exitTimestamp.toISOString()).toBe("2026-10-10T04:00:00.000Z");
  });

  it("counts the default door pipeline's timestamped crossings without duplicating legacy events", async () => {
    const w = await workspace();
    const cameraId = new ObjectId();
    const videoFileId = new ObjectId();
    const processingJobId = new ObjectId();
    const from = "2026-10-10T04:00:00Z";
    const until = "2026-10-11T04:00:00Z";
    const scope = { organizationId: w.organizationId, locationId: w.locationId };
    await w.db.collection(PremisesCollections.cameras).insertOne({ ...scope, _id: cameraId, role: "combined", status: "active" });
    await w.db.collection(VideoCollections.files).insertOne({
      ...scope, _id: videoFileId, cameraId, checksumSha256: "reporting-fixture",
      sourceStart: new Date("2026-10-10T03:00:00Z"), sourceEnd: new Date(until), status: "ready",
    });
    await w.db.collection(VideoCollections.jobs).insertOne({
      ...scope, _id: processingJobId, videoFileId, cameraId, kind: "direction-count",
      status: "completed", active: true, result: { enteredCount: 2, leftCount: 1 },
    });
    await w.db.collection(VideoCollections.crossings).insertMany([
      { trackKey: "outside", sourceTimestamp: new Date("2026-10-10T03:30:00Z"), direction: "entry" },
      { trackKey: "inside-entry", sourceTimestamp: new Date(from), direction: "entry" },
      { trackKey: "inside-exit", sourceTimestamp: new Date("2026-10-10T05:00:00Z"), direction: "exit" },
    ].map((crossing) => ({ ...scope, ...crossing, processingJobId, videoFileId })));
    await w.db.collection(VideoCollections.events).insertOne({
      ...scope, videoFileId, trackKey: "legacy-door-passage", eventType: "entered", sourceTimestamp: new Date(from),
    });
    const result = await queryReport(jsonRequest(w.url + "/query", w.cookie, "POST", {
      from, until, metric: "movement", locationId: w.locationId.toHexString(),
    }), w.orgId);
    expect(await result.json()).toMatchObject({ counts: { entries: 1, exits: 1 }, coverage: "complete" });
  });

  it.each(["meta", "whap"])("links %s, deduplicates signed webhooks, resumes a clarification, and respects revocation", async (provider) => {
    const w = await workspace();
    const variables = {
      PROVIDER: provider, API_BASE_URL: "http://127.0.0.1:3101/", PHONE_ID: "12025550103", PUBLIC_NUMBER: "12025550107",
      APP_SECRET: "fixture-app-secret", VERIFY_TOKEN: provider === "meta" ? "fixture-verify" : "",
      ACCESS_TOKEN: "fixture-token", GRAPH_VERSION: provider === "meta" ? "v27.0" : "", STORAGE_KEY: "ab".repeat(32), ORGS: w.orgId,
    };
    for (const [key, value] of Object.entries(variables)) vi.stubEnv("REPORTING_WHATSAPP_" + key, value);
    const config = whatsappConfig()!;
    const endpoint = "http://localhost/api/webhooks/whatsapp";
    const challenge = await whatsappWebhook(new Request(endpoint + "?hub.mode=subscribe&hub.verify_token=fixture-verify&hub.challenge=42"));
    if (provider === "meta") expect(await challenge.text()).toBe("42");
    else expect(challenge.status).toBe(403);
    const issued = await manageLink(jsonRequest(w.url + "/whatsapp", w.cookie, "POST", { optIn: true, timezone: "America/New_York" }), w.orgId);
    const issuedLink = await issued.json();
    const { command } = issuedLink;
    expect(command).toMatch(/^LINK /);
    expect(issuedLink.provider).toBe(provider);
    if (provider === "whap") {
      expect(issuedLink.phoneNumber).toBe(config.phoneNumberId);
      expect(issuedLink.url).toBeUndefined();
      expect(config.account).toBe("whap:" + config.phoneNumberId);
    } else {
      expect(issuedLink.url).toMatch(/^https:\/\/wa\.me\/12025550107\?/);
      expect(config.account).toBe(config.phoneNumberId);
    }
    const messages: Array<{ text: { body: string }; biz_opaque_callback_data: string }> = [];
    const sendReply = vi.fn(async (_url: string, options: RequestInit) => {
      messages.push(JSON.parse(String(options.body)));
      return Response.json({ messages: [{ id: "sent-" + messages.length }] });
    });
    vi.stubGlobal("fetch", sendReply);
    async function signed(value: object, sign = true) {
      const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{
        field: "messages", value: { metadata: { phone_number_id: config.phoneNumberId }, ...value },
      }] }] });
      const signature = "sha256=" + createHmac("sha256", config.appSecret).update(body).digest("hex");
      return whatsappWebhook(new Request(endpoint, { method: "POST", body, headers: sign ? { "x-hub-signature-256": signature } : {} }));
    }
    const send = (id: string, body: string, sign = true) => signed({ messages: [{
      id, from: "12025550105", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body },
    }] }, sign);
    expect((await send("link", command, false)).status).toBe(401);
    expect((await send("link", command)).status).toBe(200);
    expect((await send("link", command)).status).toBe(200);
    expect(await workWhatsApp(w.db, config)).toBe(true);
    expect(await workWhatsApp(w.db, config)).toBe(false);
    expect(messages[0]?.text.body).toContain("WhatsApp is linked");
    expect(messages).toHaveLength(1);
    expect(sendReply.mock.calls[0]?.[0]).toBe(provider === "whap"
      ? "http://127.0.0.1:3101/v22.0/12025550103/messages"
      : "https://graph.facebook.com/v27.0/12025550103/messages");
    expect(new Headers(sendReply.mock.calls[0]?.[1].headers).get("authorization"))
      .toBe(provider === "whap" ? null : "Bearer fixture-token");

    await send("ask", "How many people entered?");
    await workWhatsApp(w.db, config);
    expect(messages[1]?.text.body).toContain("What date");
    await send("date", "yesterday");
    await workWhatsApp(w.db, config);
    expect(messages[2]?.text.body).toContain("No processed data");
    expect(await signed({ statuses: [{
      id: "sent-3", status: "delivered", biz_opaque_callback_data: messages[2]!.biz_opaque_callback_data,
    }] })).toMatchObject({ status: 200 });
    expect(await w.db.collection("reportingInbox").findOne({ outboundId: "sent-3" })).toMatchObject({ delivery: "delivered" });

    await send("queued", "How many entries yesterday?");
    await manageLink(jsonRequest(w.url + "/whatsapp", w.cookie, "DELETE"), w.orgId);
    await workWhatsApp(w.db, config);
    expect(messages).toHaveLength(3);
  });
});
