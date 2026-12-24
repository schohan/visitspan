import { statfs } from "node:fs/promises";
import type { Db } from "mongodb";
import { json, safeErrorMessage } from "@/lib/errors";
import { migrationStatus } from "@/lib/db/migrate";
import { whatsappConfig } from "@/lib/features/reporting-assistant/whatsapp-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { RetentionSchedule } from "@/lib/features/video-processing/retention/sweep";
import { resolveLocalPath } from "@/lib/load-env";
import { logError } from "@/lib/log";
import { emailEnabled } from "@/lib/mail";
import { requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { lastSeen, SILENT_MS } from "@/lib/modules/health/heartbeat";
import { settings } from "@/lib/settings";

const HOUR_MS = 60 * 60 * 1000;
/** The default of DISK_ALERT_PERCENT, which `visitspan status` uses. */
const DISK_FULL_PERCENT = 90;

/** `off` is something this server does not use, or cannot tell yet. */
type Result = { state: "ok" | "problem" | "off"; detail: string; at?: Date | null };

const CHECKS: { id: string; label: string; run: (db: Db, now: Date) => Promise<Result> }[] = [
  { id: "database", label: "Database", run: database },
  { id: "worker", label: "Video worker", run: videoWorker },
  { id: "queue", label: "Video jobs", run: queue },
  { id: "storage", label: "Recording storage", run: storage },
  { id: "daily", label: "Daily clean-up", run: daily },
  { id: "reporting", label: "WhatsApp replies", run: reporting },
  { id: "email", label: "Email", run: async () => emailEnabled()
    ? { state: "ok", detail: "On. Each failed email is in the logs." }
    : { state: "off", detail: "Off. Invitations and password resets are not emailed." } },
];

/** What a person would check first when something seems wrong. `visitspan status` also covers containers and backups. */
export function systemHealth(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const now = new Date();
    const items = await Promise.all(CHECKS.map(async ({ id, label, run }) => {
      try {
        const { state, detail, at } = await run(ctx.db, now);
        return { id, label, state, detail, at: at?.toISOString() ?? null };
      } catch (error) {
        // One broken check must not hide the others.
        logError({ msg: "health check failed", check: id, error: safeErrorMessage(error) });
        return { id, label, state: "problem", detail: "Could not be checked. The reason is in the logs.", at: null };
      }
    }));
    return json({ checkedAt: now.toISOString(), items });
  });
}

async function database(db: Db): Promise<Result> {
  const started = performance.now();
  await db.command({ ping: 1 });
  const ms = Math.max(1, Math.round(performance.now() - started));
  const { known, newer } = await migrationStatus(db);
  const missing = known.filter((item) => !item.appliedAt).length;
  if (missing) return { state: "problem", detail: `${missing} database ${missing === 1 ? "change is" : "changes are"} missing. Run the release step.` };
  if (newer.length) return { state: "problem", detail: "A newer version of the app has changed this database. Release that version here." };
  return { state: "ok", detail: `Answered in ${ms} ms. All ${known.length} database changes are in.` };
}

async function videoWorker(db: Db, now: Date): Promise<Result> {
  // A busy worker does not look for work, but it keeps renewing its job.
  const busy = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).findOne({ status: "running", leaseUntil: { $gt: now } });
  return busy ? { state: "ok", detail: "Working on a job." } : seen(await lastSeen(db, "worker"), now);
}

async function reporting(db: Db, now: Date): Promise<Result> {
  if (!whatsappConfig()) return { state: "off", detail: "Not set up on this server." };
  return seen(await lastSeen(db, "reporting"), now);
}

function seen(at: Date | null, now: Date): Result {
  if (!at) return { state: "problem", detail: "Never seen. Start it, or restart it after an update." };
  return now.getTime() - at.getTime() > SILENT_MS
    ? { state: "problem", detail: "Stopped responding. Last seen", at }
    : { state: "ok", detail: "Waiting for work." };
}

/** The same rule for a stuck queue as `visitspan status`. */
async function queue(db: Db, now: Date): Promise<Result> {
  const jobs = db.collection<ProcessingJobDoc>(VideoCollections.jobs);
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR_MS);
  const [waiting, running, failed, late] = await Promise.all([
    jobs.countDocuments({ status: "queued" }),
    jobs.countDocuments({ status: "running" }),
    jobs.countDocuments({ status: "failed", completedAt: { $gte: ago(24) } }),
    jobs.countDocuments({ status: "queued", createdAt: { $lt: ago(1) } }),
  ]);
  const detail = `${waiting} waiting, ${running} running, ${failed} failed in the last 24 hours.`;
  const stuck = late > 0 && running === 0 && !(await jobs.findOne({ startedAt: { $gte: ago(1) } }));
  return stuck ? { state: "problem", detail: `No job has started for an hour. ${detail}` } : { state: "ok", detail };
}

async function storage(): Promise<Result> {
  let disk;
  try {
    disk = await statfs(resolveLocalPath(settings.videoStorageDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "off", detail: "The folder does not exist yet. The first upload creates it." };
    throw error;
  }
  const used = disk.blocks - disk.bfree;
  const percent = Math.ceil((used / (used + disk.bavail)) * 100);
  const free = `${((disk.bavail * disk.bsize) / 1024 ** 3).toFixed(1)} GB free`;
  return { state: percent >= DISK_FULL_PERCENT ? "problem" : "ok", detail: `The disk is ${percent}% full, with ${free}.` };
}

async function daily(db: Db, now: Date): Promise<Result> {
  const at = (await db.collection<RetentionSchedule>("maintenance").findOne({ _id: "retention" }))?.ranAt ?? null;
  if (!at) return { state: "off", detail: "No run recorded yet. It runs once a day while the app is up." };
  return now.getTime() - at.getTime() > 26 * HOUR_MS
    ? { state: "problem", detail: "Overdue, so expired recordings may still be stored. Last run", at }
    : { state: "ok", detail: "Last run", at };
}
