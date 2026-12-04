import type { ObjectId } from "mongodb";

export const metrics = ["entries", "exits", "movement", "longVisits"] as const;
export type Metric = (typeof metrics)[number];
export type RequiredField = "metric" | "location" | "period" | "thresholdSeconds" | "timezone";
export type ReportFields = Partial<{
  metric: Metric;
  location: string;
  period: string;
  thresholdSeconds: number;
  inclusive: boolean;
  timezone: string;
}>;
export type ParsedInput = ReportFields & { unsupported?: boolean };
export type InterpretText = (text: string, awaiting?: RequiredField) => Promise<ParsedInput>;

export type PendingRequest = {
  fields: ReportFields;
  awaiting: RequiredField;
  reference: Date;
};
export type ReportQuery = {
  metric: Metric;
  locationId: ObjectId | null;
  from: Date;
  until: Date;
  thresholdSeconds?: number;
  inclusive?: boolean;
};
export type ReportResult = {
  counts: { entries?: number; exits?: number; completedVisits?: number };
  coverage: "complete" | "partial" | "unavailable";
};
export type Reply = { kind: "clarification" | "report" | "help"; text: string };
