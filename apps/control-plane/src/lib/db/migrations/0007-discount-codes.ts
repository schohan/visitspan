import type { Db } from "mongodb";

export async function discountCodes(db: Db): Promise<void> {
  await db.collection("discountCodes").createIndex({ code: 1 }, { unique: true });
  // An organization uses a code once, and holds one unused discount at a time.
  await db.collection("discountRedemptions").createIndex({ organizationId: 1, codeId: 1 }, { unique: true });
  await db.collection("discountRedemptions").createIndex(
    { organizationId: 1 },
    { name: "one_open_discount", unique: true, partialFilterExpression: { open: true } },
  );
}
