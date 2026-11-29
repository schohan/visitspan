import type { Db } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { PremisesCollections } from "@/lib/modules/premises/documents";

export async function ensurePremisesIndexes(db: Db): Promise<void> {
  await db.collection(PremisesCollections.locations).createIndex(
    { organizationId: 1, name: 1 },
    { unique: true },
  );
  await db.collection(PremisesCollections.cameras).createIndex(
    { organizationId: 1, locationId: 1, name: 1 },
    { unique: true },
  );
  await db.collection(PremisesCollections.secrets).createIndex(
    { organizationId: 1, cameraId: 1 },
    { unique: true },
  );
  await db.collection(PremisesCollections.categories).createIndex(
    { organizationId: 1, name: 1 },
    { unique: true },
  );
  await db.collection(PremisesCollections.people).createIndex({ organizationId: 1, status: 1, displayName: 1 });
  await db.collection(PremisesCollections.faces).createIndex({ organizationId: 1, personId: 1, createdAt: 1 });
  await db.collection(PremisesCollections.pipelines).createIndex(
    { organizationId: 1, name: 1, version: 1 },
    { unique: true },
  );
  await db.collection(VideoCollections.events).createIndex({ organizationId: 1, sourceTimestamp: 1 });
  await db.collection(VideoCollections.visits).createIndex({ organizationId: 1, status: 1, entryTimestamp: 1 });
}
