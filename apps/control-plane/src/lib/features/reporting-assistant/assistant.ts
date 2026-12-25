import type { Db, ObjectId } from "mongodb";
import { PremisesCollections } from "@/lib/modules/premises/documents";
import type { OrganizationDoc } from "@/lib/types";
import type { PendingRequest, Reply } from "./contracts";
import { textInterpreter } from "./interpreter";
import { renderReport } from "./messages";
import { prepareTurn, type Preferences, type ReportingLocation } from "./processor";
import { runReport } from "./reports";
import { reserveAiRequest } from "./usage";

export type Turn = {
  text: string;
  receivedAt: Date;
  previous: PendingRequest | null;
  preferences?: Preferences;
  modelAllowed?: boolean;
};

export async function answerReport(db: Db, org: OrganizationDoc, turn: Turn, userId: ObjectId, channel: "web" | "whatsapp") {
  const locations = await db.collection<ReportingLocation>(PremisesCollections.locations)
    .find({ organizationId: org._id, status: "active" }, { projection: { _id: 1, name: 1, timezone: 1, type: 1 } }).toArray();
  const prepared = await prepareTurn(turn.text, turn.receivedAt, {
    locations, organizationTimezone: org.settings.timezone, preferences: turn.preferences,
  }, textInterpreter(turn.modelAllowed ?? true, () => reserveAiRequest(db)), turn.previous);
  if ("reply" in prepared) return { reply: prepared.reply, pending: prepared.pending };

  const result = await runReport(db, org._id, prepared.query);
  await db.collection("reportingAudit").insertOne({
    organizationId: org._id, userId, channel, metric: prepared.query.metric,
    coverage: result.coverage, createdAt: new Date(),
  });
  const reply: Reply = { kind: "report", text: renderReport(prepared, result) };
  return { reply, pending: null };
}

