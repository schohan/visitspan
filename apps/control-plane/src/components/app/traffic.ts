import type { Unknown } from "@/lib/modules/premises/traffic";
import type { Words } from "@/lib/modules/premises/wording";

/** "2 h 10 min" */
export function length(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** "Up 12% from 340". The percentage needs all footage of both periods. */
export function change(now: number, then: number | null, full: boolean): string {
  if (then === null) return "";
  const percent = full && then > 0 ? Math.round(((now - then) / then) * 100) : null;
  if (percent === null) return then.toLocaleString();
  return `${percent === 0 ? "Same as" : `${percent > 0 ? "Up" : "Down"} ${Math.abs(percent)}% from`} ${then.toLocaleString()}`;
}

/** What the period before is called. */
export function before(period: string, from: Date | string, until: Date | string): string {
  const days = Math.max(1, Math.round((Date.parse(String(until)) - Date.parse(String(from))) / 86_400_000));
  return period === "today" ? "by this time yesterday" : days === 1 ? "the day before" : `in the ${days} days before`;
}

/** Why a number is unknown. */
export const whyUnknown = (reason: Unknown, words: Words): string => ({
  no_footage: "No processed footage", gaps: `Needs footage from every door for all ${words.hours}`, no_times: "Older counts have no times",
  always_open: `Needs a location that closes, with ${words.hours}`, not_finished: "Known after closing time", unbalanced: `The numbers of ${words.both} differ too much`,
  no_visits: words.nobodyCame, started_earlier: "This opening began the day before", one_door: "Choose all cameras to see this",
})[reason];
