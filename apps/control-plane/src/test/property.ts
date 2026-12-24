import { ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { queryReport } from "@/lib/features/reporting-assistant/web";
import { traffic } from "@/lib/modules/premises/analytics";
import { PremisesCollections } from "@/lib/modules/premises/documents";
import { freshOrg, jsonRequest } from "@/test/helpers";

export const DAY = "2026-10-10";
export const at = (clock: string, day = DAY) => new Date(`${day}T${clock}:00Z`);

export type Passage = [clock: string, direction: "entry" | "exit"];

/** A location with doors whose recordings finished counting. Times are UTC. */
export async function property(hours: { start: string; end: string } | null = { start: "08:00", end: "18:00" }) {
  const org = await freshOrg("Traffic");
  const db = await getMongoDb();
  const scope = { organizationId: new ObjectId(org.orgId), locationId: new ObjectId() };
  await db.collection(PremisesCollections.locations).insertOne({
    _id: scope.locationId, organizationId: scope.organizationId, name: "Warehouse", status: "active", timezone: "UTC",
    configuration: { operatingHours: hours },
  });

  async function door(role = "combined") {
    const _id = new ObjectId();
    await db.collection(PremisesCollections.cameras).insertOne({ ...scope, _id, name: `Door ${_id}`, role, status: "active", retentionDays: null });
    return _id;
  }

  /** One recording that finished the default door count. */
  async function counted(cameraId: ObjectId, from: Date, until: Date, passages: Passage[], day = DAY) {
    const videoFileId = new ObjectId();
    const processingJobId = new ObjectId();
    const entries = passages.filter(([, direction]) => direction === "entry").length;
    await db.collection(VideoCollections.files).insertOne({
      ...scope, _id: videoFileId, cameraId, checksumSha256: videoFileId.toHexString(), sourceStart: from, sourceEnd: until,
      byteSize: 1, storageKey: "/nonexistent/clip.mp4", status: "ready", createdAt: from,
    });
    await db.collection(VideoCollections.jobs).insertOne({
      ...scope, _id: processingJobId, videoFileId, cameraId, kind: "direction-count", status: "completed", createdAt: from,
      pipelineVersion: "door-camera-v4", segmentIndex: -1,
      result: { crossingCount: passages.length, enteredCount: entries, leftCount: passages.length - entries },
    });
    if (passages.length) await db.collection(VideoCollections.crossings).insertMany(passages.map(([clock, direction], index) => ({
      ...scope, cameraId, videoFileId, processingJobId, trackKey: `t${index}`, direction, sourceTimestamp: at(clock, day),
    })));
    return videoFileId;
  }

  const base = `http://localhost/api/orgs/${org.orgId}`;
  const read = async (period = DAY, location = scope.locationId, cameraId?: ObjectId) => {
    const query = new URLSearchParams({ locationId: location.toHexString(), period, ...(cameraId ? { cameraId: cameraId.toHexString() } : {}) });
    const response = await traffic(jsonRequest(`${base}/analytics/traffic?${query}`, org.cookie, "GET"), org.orgId);
    return { status: response.status, body: await response.json() };
  };
  const report = async (day = DAY) => (await queryReport(jsonRequest(`${base}/reporting/query`, org.cookie, "POST", {
    metric: "movement", locationId: scope.locationId.toHexString(), from: `${day}T00:00:00Z`,
    until: new Date(at("00:00", day).getTime() + 86_400_000).toISOString(),
  }), org.orgId)).json();
  return { ...org, ...scope, db, base, door, counted, read, report };
}

export const workday: Passage[] = [["09:00", "entry"], ["09:30", "entry"], ["10:00", "exit"], ["12:00", "entry"], ["13:30", "exit"], ["14:00", "exit"]];
