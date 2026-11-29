import type { Db, Filter } from "mongodb";
import { ObjectId } from "mongodb";
import type { TeamDoc } from "@/lib/types";

export class TeamRepository {
  constructor(
    private readonly db: Db,
    private readonly orgId: ObjectId,
  ) {}

  private collection() {
    return this.db.collection<TeamDoc>("teams");
  }

  findById(id: ObjectId): Promise<TeamDoc | null> {
    return this.collection().findOne({ _id: id, organizationId: this.orgId });
  }

  findByName(name: string): Promise<TeamDoc | null> {
    return this.collection().findOne({ organizationId: this.orgId, name });
  }

  list(limit: number, cursor: ObjectId | null): Promise<TeamDoc[]> {
    const filter: Filter<TeamDoc> = { organizationId: this.orgId };
    if (cursor) filter._id = { $gt: cursor };
    return this.collection().find(filter).sort({ _id: 1 }).limit(limit).toArray();
  }

  async insert(doc: TeamDoc): Promise<void> {
    await this.collection().insertOne(doc);
  }

  updateName(id: ObjectId, name: string, slug: string, updatedAt: Date): Promise<TeamDoc | null> {
    return this.collection().findOneAndUpdate(
      { _id: id, organizationId: this.orgId },
      { $set: { name, slug, updatedAt } },
      { returnDocument: "after" },
    );
  }
}
