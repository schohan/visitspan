import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { CrossingDraft } from "@/lib/features/video-processing/crossings/detect";

export type PersonEventType = "entered" | "exited";

export type ReviewStatus = "unreviewed" | "pending_review" | "corrected";

export type IdentityStatus = "known" | "unknown" | "ambiguous" | "pending_review" | "verified";

export type PersonEventDraft = {
  trackKey: string;
  linkKey: string | null;
  eventType: PersonEventType;
  sourceTimestamp: Date;
  confidence: number;
  personId: string | null;
  identityStatus: IdentityStatus;
};

export type PersonEventDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  videoFileId: ObjectId;
  processingJobId: ObjectId;
  pipelineVersion: string;
  personId: ObjectId | null;
  trackKey: string;
  eventType: PersonEventType;
  sourceTimestamp: Date;
  confidence: number;
  reviewStatus: ReviewStatus;
  linkKey?: string | null;
  identityStatus?: IdentityStatus;
  createdAt: Date;
};

export function eventsFromCrossings(crossings: CrossingDraft[]): PersonEventDraft[] {
  return crossings.map((crossing) => ({
    trackKey: crossing.trackKey,
    linkKey: crossing.linkKey ?? `track:${crossing.trackKey}`,
    eventType: crossing.direction === "entry" ? "entered" : "exited",
    sourceTimestamp: crossing.sourceTimestamp,
    confidence: crossing.confidence,
    personId: null,
    identityStatus: "unknown",
  }));
}

export async function insertPersonEvents(db: Db, events: PersonEventDoc[]): Promise<void> {
  if (events.length === 0) return;
  await db.collection<PersonEventDoc>(VideoCollections.events).insertMany(events);
}
