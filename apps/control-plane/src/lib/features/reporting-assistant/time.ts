const dayMs = 86_400_000;
const monthNames = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const month = "(?:" + monthNames.map((name) => name.slice(0, 3) + "(?:" + name.slice(3) + ")?").join("|") + ")";
const namedDay = new RegExp("\\b(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(" + month + ")|(" + month + ")\\s+(\\d{1,2})(?:st|nd|rd|th)?)(?:,?\\s+(\\d{4}))?\\b", "i");
export const dateExpression = new RegExp(
  "\\b(?:last\\s+\\d+\\s+days?|today|yesterday|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?)\\b|" + namedDay.source,
  "i",
);

export function canonicalTimezone(value: string | null | undefined): string | null {
  if (!value || !/^[a-z][a-z0-9_+-]*(?:\/[a-z0-9_+-]+)*$/i.test(value)) return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function calendarFormatter(timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
}

function wallClock(formatter: Intl.DateTimeFormat, instant: number): number {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
}

// A local clock time can map to two instants when clocks fall back or none when they spring forward.
function instantsAt(formatter: Intl.DateTimeFormat, local: number): number[] {
  const offsets = new Set([-2, -1, 0, 1, 2].map((days) => {
    const sample = local + days * dayMs;
    return wallClock(formatter, sample) - sample;
  }));
  return [...offsets].map((offset) => local - offset)
    .filter((candidate) => wallClock(formatter, candidate) === local);
}

function instantAt(formatter: Intl.DateTimeFormat, local: number): Date | null {
  const candidates = instantsAt(formatter, local);
  return candidates.length === 1 ? new Date(candidates[0]!) : null;
}

/** For schedules, which need an answer: the first of two instants, or the one just after a skipped hour. */
function scheduledAt(formatter: Intl.DateTimeFormat, local: number): Date {
  const candidates = instantsAt(formatter, local);
  if (candidates.length) return new Date(Math.min(...candidates));
  const dayBefore = local - dayMs;
  return new Date(local - (wallClock(formatter, dayBefore) - dayBefore));
}

export type Range = { start: Date; end: Date };
export type OpeningHours = { start: string; end: string } | null | undefined;

const minutesOf = (clock: string) => {
  const [hour, minute] = clock.split(":").map(Number);
  return hour! * 60 + minute!;
};

/** No hours, or the same start and end, means open all day. */
export function alwaysOpen(hours: OpeningHours): boolean {
  return !hours || minutesOf(hours.start) === minutesOf(hours.end);
}

/** The opening times that touch a window, whole, even where they reach outside it. Always open gives calendar days. */
export function openRanges(from: Date, until: Date, timezone: string, hours: OpeningHours): Range[] {
  const formatter = calendarFormatter(timezone);
  const opens = alwaysOpen(hours) ? 0 : minutesOf(hours!.start);
  let closes = alwaysOpen(hours) ? 24 * 60 : minutesOf(hours!.end);
  if (closes <= opens) closes += 24 * 60;
  const ranges: Range[] = [];
  // Start a day early for a place that closes after midnight.
  for (let day = Math.floor(wallClock(formatter, from.getTime()) / dayMs) * dayMs - dayMs; ; day += dayMs) {
    const start = scheduledAt(formatter, day + opens * 60_000);
    if (start >= until) return ranges;
    const end = scheduledAt(formatter, day + closes * 60_000);
    if (end > from && end > start) ranges.push({ start, end });
  }
}

/** The same length of time just before: today until 15:00 gives yesterday until 15:00, on the local clock. */
export function previousWindow({ from, until }: { from: Date; until: Date }, timezone: string): { from: Date; until: Date } {
  const formatter = calendarFormatter(timezone);
  const start = wallClock(formatter, from.getTime());
  const end = wallClock(formatter, until.getTime());
  const back = Math.max(1, Math.ceil((end - start) / dayMs)) * dayMs;
  return { from: scheduledAt(formatter, start - back), until: scheduledAt(formatter, end - back) };
}

function calendarDay(year: number, monthIndex: number, day: number): number | null {
  if (year < 1900 || year > 9998) return null;
  const value = new Date(Date.UTC(year, monthIndex, day));
  return value.getUTCMonth() === monthIndex && value.getUTCDate() === day ? value.getTime() : null;
}

function localPoint(input: string, today: number): { day: number; clock: number | null } | null {
  const clockMatch = input.match(/\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  const date = (clockMatch ? input.slice(0, clockMatch.index) : input).trim();
  let day: number | null = null;

  if (date === "today" || date === "yesterday") {
    day = date === "today" ? today : today - dayMs;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const [year, monthNumber, dayNumber] = date.split("-").map(Number);
    day = calendarDay(year!, monthNumber! - 1, dayNumber!);
  } else {
    const match = date.match(namedDay);
    if (!match || match[0] !== date) return null;
    const monthIndex = monthNames.findIndex((name) => name.startsWith((match[2] ?? match[3]!).slice(0, 3)));
    const dayNumber = Number(match[1] ?? match[4]);
    const year = new Date(today).getUTCFullYear();
    if (match[5]) day = calendarDay(Number(match[5]), monthIndex, dayNumber);
    else {
      for (let candidateYear = year; day === null && candidateYear >= year - 8; candidateYear--) {
        const candidate = calendarDay(candidateYear, monthIndex, dayNumber);
        if (candidate !== null && candidate <= today) day = candidate;
      }
    }
  }

  if (day === null) return null;
  if (!clockMatch) return { day, clock: null };
  let hours = Number(clockMatch[1]);
  const minutes = Number(clockMatch[2] ?? "0");
  if (minutes > 59 || (clockMatch[3] ? hours < 1 || hours > 12 : hours > 23)) return null;
  if (clockMatch[3]) hours = hours % 12 + (clockMatch[3] === "pm" ? 12 : 0);
  return { day, clock: (hours * 60 + minutes) * 60_000 };
}

export function reportingWindow(period: string, timezone: string, reference: Date) {
  const formatter = calendarFormatter(timezone);
  const today = Math.floor(wallClock(formatter, reference.getTime()) / dayMs) * dayMs;
  const input = period.trim().toLowerCase();
  const recent = input.match(/^last (\d+) days?$/);
  const between = input.match(/^(?:between|from) (.+?) (?:and|to|through) (.+)$/);
  const since = input.startsWith("since ");
  const first = localPoint(between?.[1] ?? input.replace(/^(?:on|since) /, ""), today);
  const last = between ? localPoint(between[2]!, today) : null;
  if ((!recent && !first) || (between && !last) || (first?.clock != null && !since && !between)) return null;
  const localStart = recent ? today - Number(recent[1]) * dayMs : first!.day + (first!.clock ?? 0);
  const localEnd = last ? last.day + (last.clock ?? dayMs) : recent ? today : first!.day + dayMs;
  if (!Number.isFinite(localStart) || (!since && (localEnd - localStart > 367 * dayMs))) return null;
  const from = instantAt(formatter, localStart);
  const endsToday = between ? last?.day === today && last.clock === null : !recent && first?.day === today;
  const until = since || endsToday ? reference : instantAt(formatter, localEnd);
  if (!from || !until || until <= from || until.getTime() - from.getTime() > 367 * dayMs) return null;
  return { from, until };
}
