import type { IdentityStatus, PersonEventDoc } from "@/lib/features/video-processing/person-event/events";
import type { VisitDoc } from "@/lib/features/video-processing/visit/correlate";

export type ReviewFindingKind = "uncertain_match" | "missing_event";

export type ReviewFindingDraft = {
  kind: ReviewFindingKind;
  reason: string;
  visitId: string | null;
  eventId: string | null;
};

export function reviewFindings(
  visits: Array<Pick<VisitDoc, "_id" | "status" | "exitTimestamp">>,
  events: Array<Pick<PersonEventDoc, "_id" | "identityStatus">>,
): ReviewFindingDraft[] {
  const findings: ReviewFindingDraft[] = [];
  for (const visit of visits) {
    if (visit.status === "needs_review") {
      findings.push({
        kind: "uncertain_match",
        reason: "More than one open visit could match this exit",
        visitId: visit._id.toHexString(),
        eventId: null,
      });
    }
    if (visit.status === "incomplete" || (visit.status === "open" && visit.exitTimestamp === null)) {
      findings.push({
        kind: "missing_event",
        reason: "Entrance or exit is missing",
        visitId: visit._id.toHexString(),
        eventId: null,
      });
    }
  }
  for (const event of events) {
    if (uncertainIdentity(event.identityStatus)) {
      findings.push({
        kind: "uncertain_match",
        reason: "Identity is uncertain",
        visitId: null,
        eventId: event._id.toHexString(),
      });
    }
  }
  return findings;
}

function uncertainIdentity(status: IdentityStatus | undefined): boolean {
  return status === "ambiguous" || status === "pending_review";
}
