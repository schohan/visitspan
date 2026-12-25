import type { Db } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { reportingWindow } from "@/lib/features/reporting-assistant/time";
import { runTenant, withRequest, type TenantContext } from "@/lib/middleware/tenant";
import { PremisesCollections, type LocationDoc } from "@/lib/modules/premises/documents";
import { optionalQueryId } from "@/lib/modules/premises/shared";
import { measureTraffic } from "@/lib/modules/premises/traffic";
import { locationTypes } from "@/lib/modules/premises/wording";

/** Each location takes several queries. */
const AT_ONCE = 4;
const MOST = 100;

/** The traffic of every active location, or of one, for a period in each location's own time zone. */
async function measureLocations(tenant: TenantContext, url: URL) {
  const locationId = optionalQueryId(url, "locationId");
  const period = url.searchParams.get("period") ?? "last 7 days";
  const locations = await tenant.db.collection<LocationDoc>(PremisesCollections.locations)
    .find({ organizationId: tenant.orgId, ...(locationId ? { _id: locationId } : { status: "active" }) })
    .sort({ _id: 1 }).limit(MOST + 1).toArray();
  if (locationId && !locations.length) throw new HttpError(404, "Location not found", "LOCATION_NOT_FOUND");
  const now = new Date();
  const items: Awaited<ReturnType<typeof measureOne>>[] = [];
  for (let index = 0; index < Math.min(MOST, locations.length); index += AT_ONCE) {
    items.push(...await Promise.all(locations.slice(index, Math.min(MOST, index + AT_ONCE)).map((location) => measureOne(tenant.db, location, period, now))));
  }
  return { items, truncated: locations.length > MOST };
}

async function measureOne(db: Db, location: LocationDoc, period: string, now: Date) {
  const window = reportingWindow(period, location.timezone, now);
  if (!window) throw new HttpError(400, "Use a day or a range of up to one year", "INVALID_PERIOD");
  return {
    locationId: location._id.toHexString(), name: location.name, type: location.type ?? "other", capacity: location.configuration?.capacity ?? null,
    ...await measureTraffic(db, location.organizationId, location, window),
  };
}

export type TrafficReport = Awaited<ReturnType<typeof measureLocations>>;

export function trafficReport(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) => runTenant(ctx, orgId, "analytics.view", async (tenant) => {
    const response = json(await measureLocations(tenant, new URL(request.url)));
    response.headers.set("cache-control", "private, no-store");
    return response;
  }));
}

/** The same numbers as a spreadsheet file: a row for each hour of one or two days, or for each day of a longer period. */
export function exportTraffic(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) => runTenant(ctx, orgId, "analytics.view", async (tenant) => {
    const { items } = await measureLocations(tenant, new URL(request.url));
    const rows: (string | number)[][] = [["Location", "Type", "Date", "Hour", "Entered", "Exited", "Footage"]];
    for (const item of items) {
      const place = [item.name, locationTypes[item.type]];
      const dateOf = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: item.timezone });
      const hourOf = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: item.timezone });
      const known = item.entries !== null && item.exits !== null;
      const timed = item.series.reduce((sum, step) => ({ entries: sum.entries + step.entries, exits: sum.exits + step.exits }), { entries: 0, exits: 0 });
      const untimed = known && (timed.entries !== item.entries || timed.exits !== item.exits);
      for (const step of item.series) {
        const start = new Date(step.start);
        const some = step.entries + step.exits > 0;
        const missing = !known || (step.missing && !some);
        // An empty cell is unknown. Zero would look like nobody came.
        const numbers = missing || (untimed && !some) ? ["", ""] : [step.entries, step.exits];
        rows.push([...place, dateOf.format(start), item.unit === "hour" ? hourOf.format(start) : "", ...numbers,
          missing ? "Missing" : step.missing ? "Some missing" : "Complete"]);
      }
      // Older counts have no times.
      if (untimed) rows.push([...place, "Time unknown", "", item.entries! - timed.entries, item.exits! - timed.exits, ""]);
    }
    return new Response(`\ufeff${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${fileName(items[0])}"`,
        "cache-control": "private, no-store",
      },
    });
  }));
}

/** Spreadsheets run text that starts like a formula, and a tenant chooses its location names. */
function cell(value: string | number): string {
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function fileName(item: TrafficReport["items"][number] | undefined): string {
  if (!item) return "visitspan.csv";
  const date = (moment: Date) => moment.toLocaleDateString("en-CA", { timeZone: item.timezone });
  const [first, last] = [date(item.from), date(new Date(item.until.getTime() - 1))];
  return `visitspan-${first === last ? first : `${first}-to-${last}`}.csv`;
}
