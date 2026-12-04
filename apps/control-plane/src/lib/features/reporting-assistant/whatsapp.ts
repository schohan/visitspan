import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Db, ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { checkRateLimit } from "@/lib/middleware/rate-limit";
import { isRecord } from "@/lib/validate";
import { answerReport } from "./assistant";
import type { PendingRequest } from "./contracts";
import { openText, sealText, type Sealed } from "./storage";
import { whatsappConfig, type WhatsAppConfig } from "./whatsapp-config";
import { authorizeWhatsAppLink, links, redeemLink } from "./whatsapp-link";

const serviceWindow = 24 * 60 * 60_000;
const inboxRetention = 8 * serviceWindow;
const leaseDuration = 120_000;

type State = "received" | "ready" | "sending" | "sent" | "unknown" | "failed" | "expired";
type Recipient = { field: "to" | "recipient"; value: string };
type Inbox = {
  _id: string;
  account: string;
  senderKey: string;
  recipient: Sealed;
  input?: Sealed;
  kind: "text" | "tooLong" | "unsupported";
  state: State;
  receivedAt: Date;
  messageAt: Date;
  ordinal: number;
  expiresAt: Date;
  readyAt: Date;
  linkVersion?: ObjectId;
  organizationId?: ObjectId;
  userId?: ObjectId;
  nextPending?: Sealed;
  reply?: Sealed;
  outboundId?: string;
  delivery?: string;
  deliveryRank?: number;
  attempts?: number;
  sendAttempts?: number;
};

const inbox = (db: Db) => db.collection<Inbox>("reportingInbox");

function validSignature(body: Buffer, signature: string | null, secret: string) {
  if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature.slice(7), "hex"), createHmac("sha256", secret).update(body).digest());
}

async function webhookBody(request: Request): Promise<Buffer | null> {
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks, length);
    length += value.byteLength;
    if (length > 3 * 1024 * 1024) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

export async function whatsappWebhook(request: Request): Promise<Response> {
  const config = whatsappConfig();
  if (!config) return new Response(null, { status: 404 });
  if (request.method === "GET") {
    if (!config.verifyToken) return new Response(null, { status: 403 });
    const params = new URL(request.url).searchParams;
    const provided = Buffer.from(params.get("hub.verify_token") ?? "");
    const expected = Buffer.from(config.verifyToken);
    return params.get("hub.mode") === "subscribe" && provided.length === expected.length && timingSafeEqual(provided, expected)
      ? new Response(params.get("hub.challenge") ?? "") : new Response(null, { status: 403 });
  }

  const bytes = await webhookBody(request);
  if (!bytes) return new Response(null, { status: 413 });
  if (!validSignature(bytes, request.headers.get("x-hub-signature-256"), config.appSecret)) return new Response(null, { status: 401 });
  let payload: unknown;
  try {
    payload = JSON.parse(bytes.toString("utf8"));
  } catch {
    return new Response(null, { status: 400 });
  }
  try {
    await acceptWhatsApp(await getMongoDb(), config, payload, new Date());
    return new Response(null, { status: 200 });
  } catch {
    return new Response(null, { status: 503 });
  }
}

function records(rows: unknown) {
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

function inboundRecipient(message: Record<string, unknown>): Recipient | null {
  const scoped = message.from_user_id;
  if (typeof scoped === "string" && /^[A-Z]{2}\.[a-z0-9]{1,128}$/i.test(scoped)) return { field: "recipient", value: scoped };
  const phone = message.from;
  if (typeof phone === "string" && /^\d{7,15}$/.test(phone)) return { field: "to", value: phone };
  return null;
}

async function storeInbound(db: Db, config: WhatsAppConfig, message: Record<string, unknown>, now: Date, ordinal: number) {
  const recipient = inboundRecipient(message);
  if (!recipient || message.group_id || typeof message.id !== "string" || message.id.length > 256 ||
    typeof message.timestamp !== "string" || !/^\d{10}$/.test(message.timestamp)) return;
  const messageAt = new Date(Number(message.timestamp) * 1000);
  if (now.getTime() - messageAt.getTime() >= serviceWindow || messageAt.getTime() - now.getTime() > 60_000) return;

  const senderKey = createHmac("sha256", config.storageKey).update(recipient.field + ":" + recipient.value).digest("hex");
  const key = createHash("sha256").update(config.account + ":" + message.id).digest("hex");
  const current = await links(db).findOne({ account: config.account, senderKey });
  const text = message.type === "text" && isRecord(message.text) && typeof message.text.body === "string"
    ? message.text.body.trim() : null;
  const kind = text === null ? "unsupported" : text.length > 1000 ? "tooLong" : "text";
  await inbox(db).updateOne({ _id: key }, { $setOnInsert: {
    account: config.account, senderKey, kind,
    recipient: sealText(config.storageKey, JSON.stringify(recipient)),
    ...(kind === "text" ? { input: sealText(config.storageKey, text!) } : {}),
    ...(current && current.verifiedAt && messageAt.getTime() >= Math.floor(current.verifiedAt.getTime() / 1000) * 1000
      ? { organizationId: current.organizationId, userId: current.userId, linkVersion: current.version } : {}),
    state: "received", messageAt, ordinal, receivedAt: now, readyAt: now,
    expiresAt: new Date(now.getTime() + inboxRetention),
  } }, { upsert: true });
}

const deliveryRanks = new Map([["sent", 1], ["failed", 2], ["delivered", 3], ["read", 4]]);

async function recordStatus(db: Db, config: WhatsAppConfig, status: Record<string, unknown>) {
  if (typeof status.id !== "string" || status.id.length > 256 || typeof status.status !== "string") return;
  const rank = deliveryRanks.get(status.status);
  if (!rank) return;
  const callback = status.biz_opaque_callback_data;
  const lookup = typeof callback === "string" && /^[a-f0-9]{64}$/.test(callback)
    ? { _id: callback } : { outboundId: status.id };
  await inbox(db).updateOne({
    ...lookup, account: config.account, state: { $in: ["sending", "sent", "unknown"] },
    $or: [{ deliveryRank: { $exists: false } }, { deliveryRank: { $lt: rank } }],
  }, { $set: { delivery: status.status, deliveryRank: rank, outboundId: status.id, state: "sent" } });
}

export async function acceptWhatsApp(db: Db, config: WhatsAppConfig, data: unknown, now: Date) {
  if (!isRecord(data) || data.object !== "whatsapp_business_account") return;
  let ordinal = 0;
  for (const entry of records(data.entry)) {
    for (const change of records(entry.changes)) {
      const value = change.value;
      if (change.field !== "messages" || !isRecord(value) || !isRecord(value.metadata) || value.metadata.phone_number_id !== config.phoneNumberId) continue;
      for (const message of records(value.messages)) await storeInbound(db, config, message, now, ordinal++);
      for (const status of records(value.statuses)) await recordStatus(db, config, status);
    }
  }
}

async function currentAccess(db: Db, config: WhatsAppConfig, job: Inbox) {
  if (!job.linkVersion || !job.organizationId || !job.userId) return null;
  const link = await links(db).findOne({
    account: config.account, senderKey: job.senderKey, version: job.linkVersion,
    organizationId: job.organizationId, userId: job.userId,
  });
  const auth = link && await authorizeWhatsAppLink(db, config, link);
  return auth && link ? { org: auth.org, link } : null;
}

async function prepareReply(db: Db, config: WhatsAppConfig, job: Inbox, now: Date) {
  const input = job.input ? openText(config.storageKey, job.input) : "";
  const code = input.match(/^LINK\s+([a-z0-9_-]{24})$/i)?.[1];
  let text: string;
  let pending: PendingRequest | null = null;
  let binding = {};
  if (code) {
    const linked = await redeemLink(db, config, job.senderKey, code, job._id, now);
    if (linked) binding = { linkVersion: linked.version, organizationId: linked.organizationId, userId: linked.userId };
    text = linked
      ? "WhatsApp is linked to VisitSpan. Try “How many entries were there yesterday?”"
      : "That link code could not be used. Open Reporting chat in VisitSpan to get a fresh code.";
  } else {
    const access = await currentAccess(db, config, job);
    if (!access) text = "Open Reporting chat in VisitSpan to link this WhatsApp account and check your access.";
    else if (!(await checkRateLimit(access.org._id, access.link.userId)).ok) text = "You’ve sent several requests. Please try again in a minute.";
    else if (job.kind !== "text") text = job.kind === "tooLong"
      ? "Please send a reporting question of up to 1,000 characters."
      : "Please type your reporting question as a text message.";
    else {
      const previous = await inbox(db).find({
        account: config.account, senderKey: job.senderKey, linkVersion: access.link.version,
        state: { $in: ["sent", "unknown"] },
        receivedAt: { $gt: new Date(job.receivedAt.getTime() - 20 * 60_000), $lte: job.receivedAt }, _id: { $ne: job._id },
      }).sort({ receivedAt: -1, messageAt: -1, ordinal: -1, _id: -1 }).limit(1).next();
      let previousRequest: PendingRequest | null = null;
      if (previous?.nextPending) {
        const saved = JSON.parse(openText(config.storageKey, previous.nextPending));
        previousRequest = { ...saved, reference: new Date(saved.reference) };
      }
      const result = await answerReport(db, access.org, {
        text: input, receivedAt: job.messageAt, previous: previousRequest,
        preferences: { timezone: access.link.timezone }, modelAllowed: config.modelAllowed,
      }, access.link.userId, "whatsapp");
      text = result.reply.text;
      pending = result.pending;
    }
  }
  return inbox(db).findOneAndUpdate({ _id: job._id, state: "received" }, {
    $set: {
      ...binding, state: "ready", reply: sealText(config.storageKey, text), readyAt: now,
      ...(pending ? { nextPending: sealText(config.storageKey, JSON.stringify(pending)) } : {}),
    }, $unset: { input: "" },
  }, { returnDocument: "after" });
}

async function sendReply(db: Db, config: WhatsAppConfig, job: Inbox) {
  if (!job.reply || (job.linkVersion && !await currentAccess(db, config, job))) {
    await inbox(db).updateOne({ _id: job._id }, { $set: { state: "expired" }, $unset: { reply: "", nextPending: "" } });
    return;
  }
  const destination: Recipient = JSON.parse(openText(config.storageKey, job.recipient));
  const body = openText(config.storageKey, job.reply);
  const current = await inbox(db).findOneAndUpdate({ _id: job._id, state: "ready" }, {
    $set: { state: "sending" }, $inc: { sendAttempts: 1 },
  }, { returnDocument: "after" });
  if (!current) return;

  let change: Partial<Inbox>;
  try {
    const response = await fetch(config.messagesUrl, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
      headers: {
        "content-type": "application/json",
        ...(config.accessToken ? { authorization: "Bearer " + config.accessToken } : {}),
      },
      body: JSON.stringify({
        messaging_product: "whatsapp", recipient_type: "individual", type: "text",
        [destination.field]: destination.value, text: { body, preview_url: false },
        biz_opaque_callback_data: job._id,
      }),
    });
    if (response.ok) {
      const payload = await response.json();
      const outboundId: unknown = payload.messages?.[0]?.id;
      change = typeof outboundId === "string" ? { state: "sent", outboundId } : { state: "unknown" };
    } else if (response.status === 429 && (current.sendAttempts ?? 0) < 4) {
      change = { state: "ready", readyAt: new Date(Date.now() + 5000 * (current.sendAttempts ?? 1)) };
    } else {
      change = { state: response.status >= 500 ? "unknown" : "failed" };
    }
  } catch {
    // The provider may have accepted the message before a timeout or broken connection.
    change = { state: "unknown" };
  }
  await inbox(db).updateOne({ _id: job._id, state: "sending" }, { $set: change });
  if (change.state !== "ready") await inbox(db).updateOne({ _id: job._id }, { $unset: { reply: "" } });
}

export async function workWhatsApp(db: Db, config: WhatsAppConfig, now = new Date()): Promise<boolean> {
  const leases = db.collection<{ _id: string; token: string; expiresAt: Date }>("reportingWorkerLeases");
  const token = crypto.randomUUID();
  try {
    await leases.insertOne({ _id: config.account, token, expiresAt: new Date(now.getTime() + leaseDuration) });
  } catch (error) {
    if (!isRecord(error) || error.code !== 11000) throw error;
    const claimed = await leases.updateOne({ _id: config.account, expiresAt: { $lte: now } }, {
      $set: { token, expiresAt: new Date(now.getTime() + leaseDuration) },
    });
    if (!claimed.modifiedCount) return false;
  }
  try {
    await inbox(db).updateMany({ account: config.account, state: "sending" }, {
      $set: { state: "unknown" }, $unset: { reply: "" },
    });
    const job = await inbox(db).find({ account: config.account, state: { $in: ["received", "ready"] } })
      .sort({ receivedAt: 1, messageAt: 1, ordinal: 1, _id: 1 }).limit(1).next();
    if (!job || job.readyAt > now) return false;
    if (now.getTime() - job.messageAt.getTime() >= serviceWindow) {
      await inbox(db).updateOne({ _id: job._id }, { $set: { state: "expired" }, $unset: { input: "", reply: "", nextPending: "" } });
      return true;
    }
    try {
      const prepared = job.state === "received" ? await prepareReply(db, config, job, now) : job;
      if (prepared) await sendReply(db, config, prepared);
    } catch {
      const attempts = (job.attempts ?? 0) + 1;
      if (attempts >= 5) await inbox(db).updateOne({ _id: job._id, state: { $in: ["received", "ready"] } }, {
        $set: { state: "failed", attempts }, $unset: { input: "", reply: "", nextPending: "" },
      });
      else await inbox(db).updateOne({ _id: job._id, state: { $in: ["received", "ready"] } }, {
        $set: { attempts, readyAt: new Date(Date.now() + attempts * 5000) },
      });
    }
    return true;
  } finally {
    await leases.deleteOne({ _id: config.account, token });
  }
}
