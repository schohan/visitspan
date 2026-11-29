import type { Db } from "mongodb";

export async function runIdle(db: Db): Promise<void> {
  await db.command({ ping: 1 });
}
