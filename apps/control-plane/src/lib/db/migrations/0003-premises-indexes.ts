import type { Db } from "mongodb";

export async function premisesIndexes(db: Db): Promise<void> {
  await db.collection("locations").createIndex({ organizationId: 1, name: 1 }, { unique: true });
  await db.collection("cameras").createIndex({ organizationId: 1, locationId: 1, name: 1 }, { unique: true });
  await db.collection("cameraSecrets").createIndex({ organizationId: 1, cameraId: 1 }, { unique: true });
  await db.collection("personCategories").createIndex({ organizationId: 1, name: 1 }, { unique: true });
  await db.collection("people").createIndex({ organizationId: 1, status: 1, displayName: 1 });
  await db.collection("faceProfiles").createIndex({ organizationId: 1, personId: 1, createdAt: 1 });
  await db.collection("pipelines").createIndex({ organizationId: 1, name: 1, version: 1 }, { unique: true });
  await db.collection("personEvents").createIndex({ organizationId: 1, sourceTimestamp: 1 });
  await db.collection("visits").createIndex({ organizationId: 1, status: 1, entryTimestamp: 1 });
}
