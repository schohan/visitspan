import type { ObjectId } from "mongodb";
import type { LocationType } from "@/lib/modules/premises/wording";
import type { InterpretText, PendingRequest, Reply, ReportFields, ReportQuery, RequiredField } from "./contracts";
import { reportingMessages } from "./messages";
import { canonicalTimezone, reportingWindow } from "./time";

export type ReportingLocation = { _id: ObjectId; name: string; timezone: string; type?: LocationType };
export type Preferences = { timezone?: string; locationId?: ObjectId };
export type RequestContext = {
  locations: ReportingLocation[];
  organizationTimezone: string;
  preferences?: Preferences;
};
type PreparedTurn =
  | { reply: Reply; pending: PendingRequest | null }
  | { query: ReportQuery; timezone: string; scope: string; type?: LocationType | undefined };

export async function prepareTurn(
  text: string,
  now: Date,
  context: RequestContext,
  interpret: InterpretText,
  previous: PendingRequest | null = null,
): Promise<PreparedTurn> {
  const { unsupported, ...input } = await interpret(text, previous?.awaiting);
  if (unsupported) return {
    reply: { kind: "help", text: reportingMessages.unsupported },
    pending: null,
  };
  const continuing = previous && (!input.metric || previous.awaiting === "metric" || previous.fields.metric === input.metric);
  const reference = continuing ? previous.reference : now;
  const fields: ReportFields = { ...(continuing ? previous.fields : {}), ...input };
  function ask(field: RequiredField, message = reportingMessages.questions[field]): PreparedTurn {
    return { reply: { kind: "clarification", text: message }, pending: { fields, awaiting: field, reference } };
  }

  if (!fields.metric) return ask("metric");

  const explicitLocation = fields.location?.trim();
  const locations = context.locations;
  const defaultLocation = locations.find((location) => location._id.equals(context.preferences?.locationId));
  const location = explicitLocation
    ? locations.find((item) => item.name.toLowerCase() === explicitLocation.toLowerCase())
    : defaultLocation ?? (locations.length === 1 ? locations[0] : undefined);
  if (!location && explicitLocation !== "*") {
    if (locations.length === 0) return {
      reply: { kind: "help", text: reportingMessages.noLocations }, pending: null,
    };
    return ask("location", reportingMessages.locationOptions(locations.slice(0, 5).map((item) => item.name)));
  }

  const timezone = fields.timezone ? canonicalTimezone(fields.timezone) :
    canonicalTimezone(context.preferences?.timezone) ?? canonicalTimezone(location?.timezone) ?? canonicalTimezone(context.organizationTimezone);
  if (!timezone) return ask("timezone");
  if (!fields.period) return ask("period");

  const window = reportingWindow(fields.period, timezone, reference);
  if (!window) return ask("period", reportingMessages.invalidPeriod);

  const thresholdSeconds = fields.thresholdSeconds;
  if (fields.metric === "longVisits" && (!Number.isFinite(thresholdSeconds) || thresholdSeconds! <= 0)) {
    return ask("thresholdSeconds");
  }

  return {
    query: {
      ...window,
      metric: fields.metric,
      locationId: location?._id ?? null,
      ...(fields.metric === "longVisits" ? { thresholdSeconds, inclusive: fields.inclusive === true } : {}),
    },
    timezone,
    scope: location?.name ?? "all locations",
    type: location?.type,
  };
}
