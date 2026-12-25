import { wordsFor, type LocationType } from "@/lib/modules/premises/wording";
import type { ReportQuery, ReportResult, RequiredField } from "./contracts";

export const reportingMessages = {
  questions: {
    metric: "Would you like entry counts, exit counts, both, or completed visits over a certain length?",
    period: "What date or date range should I use? For example, “10 Oct” or “since yesterday.”",
    location: "Which location should I use?",
    thresholdSeconds: "How long should the completed visits have lasted? For example, “more than 2 hours.”",
    timezone: "Which timezone should I use? For example, “America/New_York” or “UTC.”",
  } satisfies Record<RequiredField, string>,
  unsupported: "I can report observed entries, exits, and counts of completed visits over a duration. What would you like to see?",
  noLocations: "There are no active locations with reporting in this workspace yet.",
  invalidPeriod: "Which date or date range did you mean? Use a named month or YYYY-MM-DD, and a range of up to one year. For a repeated clock time, include an unambiguous time or use UTC.",
  locationOptions(names: string[]) {
    return this.questions.location + " Available locations include " + names.join(", ") + ". You can also say “all locations.”";
  },
};

type PreparedReport = { query: ReportQuery; scope: string; timezone: string; type?: LocationType | undefined };

export function renderReport({ query, scope, timezone, type }: PreparedReport, result: ReportResult): string {
  const { from, until, thresholdSeconds, inclusive } = query;
  const clock = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23", timeZone: timezone });
  const wholeDays = clock.format(from) === "00:00:00" && clock.format(until) === "00:00:00" &&
    from.getUTCMilliseconds() === 0 && until.getUTCMilliseconds() === 0;
  const date = new Intl.DateTimeFormat("en", {
    dateStyle: "medium", ...(wholeDays ? {} : { timeStyle: "short" }), timeZone: timezone,
  });
  const period = date.formatRange(from, wholeDays ? new Date(until.getTime() - 1) : until);
  const range = scope + ", " + period + " (" + timezone + ").";
  if (result.coverage === "unavailable") return "No processed data is available for " + range;

  const number = new Intl.NumberFormat("en");
  const { completedVisits, entries, exits } = result.counts;
  const movements: string[] = [];
  const words = wordsFor(type);
  const name = (count: number, one: string, many: string, verb: string) => number.format(count) + " " + (type === "bus" ? verb.toLowerCase() : count === 1 ? one : many);
  if (entries !== undefined) movements.push(name(entries, "entry", "entries", words.entered));
  if (exits !== undefined) movements.push(name(exits, "exit", "exits", words.exited));
  const unit = thresholdSeconds && thresholdSeconds % 3600 === 0 ? "hour"
    : thresholdSeconds && thresholdSeconds % 60 === 0 ? "minute" : "second";
  const amount = (thresholdSeconds ?? 0) / (unit === "hour" ? 3600 : unit === "minute" ? 60 : 1);
  const report = completedVisits === undefined ? "Recorded " + movements.join(" and ")
    : number.format(completedVisits) + (completedVisits === 1 ? " completed visit lasted " : " completed visits lasted ")
      + (inclusive ? "at least " : "more than ") + number.format(amount) + " " + unit + (amount === 1 ? "" : "s")
      + " and ended";
  return report + " at " + range + (result.coverage === "partial"
    ? " Coverage is incomplete. Counts reflect the processed data available." : "");
}
