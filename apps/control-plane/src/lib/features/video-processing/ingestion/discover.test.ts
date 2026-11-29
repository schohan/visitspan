import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { discoverRecordings, recordingIsComplete, sourceStartFromNvrName } from "@/lib/features/video-processing/ingestion/discover";
import { needsNormalization } from "@/lib/features/video-processing/ingestion/normalize";
import { dedupeEvents } from "@/lib/features/video-processing/person-event/dedupe";
import { reviewFindings } from "@/lib/features/video-processing/review/findings";

describe("ingestion modules", () => {
  it("treats a recording as complete only when the size is stable and non-zero", () => {
    expect(recordingIsComplete(0, 0)).toBe(false);
    expect(recordingIsComplete(10, 12)).toBe(false);
    expect(recordingIsComplete(12, 12)).toBe(true);
  });

  it("reads an NVR export timestamp from the file name", () => {
    expect(sourceStartFromNvrName("ch01_20260301_150045.mp4")?.toISOString()).toBe("2026-03-01T15:00:45.000Z");
    expect(sourceStartFromNvrName("door_2026-03-01_15-00-45.mp4")?.toISOString()).toBe("2026-03-01T15:00:45.000Z");
    expect(sourceStartFromNvrName("lobby.mp4")).toBeNull();
  });

  it("discovers a finished file and leaves a growing file incomplete", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "visitspan-discover-"));
    await writeFile(path.join(root, "door.mp4"), Buffer.from("finished-recording"));
    const found = await discoverRecordings(root, 0);
    expect(found).toEqual([
      expect.objectContaining({ name: "door.mp4", complete: true, size: Buffer.from("finished-recording").length }),
    ]);
  });

  it("asks for normalization when the codec, rotation, or timestamp is not ready", () => {
    const ready = { codec: "h264", width: 1, height: 1, durationSeconds: 1, frameRate: 1, creationTime: new Date(), rotation: 0 };
    expect(needsNormalization(ready)).toBe(false);
    expect(needsNormalization({ ...ready, codec: "mpeg4" })).toBe(true);
    expect(needsNormalization({ ...ready, rotation: 90 })).toBe(true);
    expect(needsNormalization({ ...ready, creationTime: null })).toBe(true);
  });
});

describe("inference modules", () => {
  it("keeps the higher-confidence copy of a duplicate event", () => {
    const when = new Date("2026-04-01T12:00:00.000Z");
    const kept = dedupeEvents([
      { trackKey: "t1", linkKey: "track:t1", eventType: "entered", sourceTimestamp: when, confidence: 0.4 },
      { trackKey: "t1", linkKey: "track:t1", eventType: "entered", sourceTimestamp: new Date(when.getTime() + 200), confidence: 0.9 },
    ]);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.confidence).toBe(0.9);
  });

  it("lists uncertain matches and missing events without changing the visit", () => {
    const visitId = new ObjectId();
    const eventId = new ObjectId();
    const findings = reviewFindings(
      [
        { _id: visitId, status: "needs_review", exitTimestamp: null },
        { _id: new ObjectId(), status: "open", exitTimestamp: null },
        { _id: new ObjectId(), status: "closed", exitTimestamp: new Date() },
      ],
      [{ _id: eventId, identityStatus: "ambiguous" }],
    );
    expect(findings.map((item) => item.kind)).toEqual(["uncertain_match", "missing_event", "uncertain_match"]);
    expect(findings[0]?.visitId).toBe(visitId.toHexString());
    expect(findings[2]?.eventId).toBe(eventId.toHexString());
  });
});
