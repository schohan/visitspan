import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json, rethrowDuplicate } from "@/lib/errors";
import { auditMutation, runTenant, withRequest } from "@/lib/middleware/tenant";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import {
  CATEGORY_KINDS,
  PremisesCollections,
  publicCategory,
  publicFaceProfile,
  publicPerson,
  publicVisit,
  type FaceProfileDoc,
  type PersonCategoryDoc,
  type PersonDoc,
  type StoredVisit,
} from "@/lib/modules/premises/documents";
import { assessFace, type FaceSample } from "@/lib/modules/premises/quality";
import { boundedString, isDuplicateKey, jsonBody, oneOf, optionalBounded, optionalQueryId } from "@/lib/modules/premises/shared";
import { isRecord, pageArgs, requireName, requireObjectId } from "@/lib/validate";

const DEFAULT_CATEGORIES: Array<[string, (typeof CATEGORY_KINDS)[number], string]> = [
  ["Employee", "employee", "People employed by the organization"],
  ["Contractor", "contractor", "Contracted people who are not employees"],
  ["Visitor", "visitor", "People visiting a location"],
  ["Guest", "guest", "Guests of the organization"],
  ["Vendor", "vendor", "Vendors and suppliers"],
  ["Customer", "customer", "Customers on the premises"],
  ["Security", "employee", "Security staff"],
  ["Other", "other", "People who do not fit another category"],
];

const IMAGE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/;

export function listCategories(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.view", async (tenant) => {
      await ensureDefaultCategories(tenant.db, tenant.orgId);
      const items = await tenant.db
        .collection<PersonCategoryDoc>(PremisesCollections.categories)
        .find({ organizationId: tenant.orgId })
        .sort({ name: 1 })
        .limit(100)
        .toArray();
      return json({ items: items.map(publicCategory) });
    }),
  );
}

export function createCategory(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.manage", async (tenant) => {
      const body = await jsonBody(request);
      const now = new Date();
      const category: PersonCategoryDoc = {
        _id: new ObjectId(),
        organizationId: tenant.orgId,
        name: requireName(body.name),
        description: optionalBounded(body.description, "description", 200) ?? "",
        kind: body.kind === undefined ? "other" : oneOf(body.kind, "kind", CATEGORY_KINDS),
        createdAt: now,
        updatedAt: now,
      };
      try {
        await tenant.db.collection<PersonCategoryDoc>(PremisesCollections.categories).insertOne(category);
      } catch (error) {
        rethrowDuplicate(error, "Category name already exists", "NAME_TAKEN");
      }
      await auditMutation(tenant, "personCategory.create", "personCategory", category._id.toHexString(), null, publicCategory(category));
      return json({ category: publicCategory(category) }, 201);
    }),
  );
}

export function listPeople(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.view", async (tenant) => {
      const url = new URL(request.url);
      const { limit, cursor } = pageArgs(url);
      const filter: Record<string, unknown> = { organizationId: tenant.orgId, status: { $ne: "deleted" } };
      const categoryId = optionalQueryId(url, "categoryId");
      if (categoryId) filter.categoryId = categoryId;
      const status = url.searchParams.get("status");
      if (status) {
        if (status !== "active" && status !== "inactive") throw new HttpError(400, "status must be active or inactive", "VALIDATION_ERROR");
        filter.status = status;
      }
      if (cursor) filter._id = { $gt: cursor };
      const items = await tenant.db
        .collection<PersonDoc>(PremisesCollections.people)
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: items.map(publicPerson),
        nextCursor: items.length === limit ? items[items.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export function createPerson(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.manage", async (tenant) => {
      const body = await jsonBody(request);
      const categoryId = await optionalCategory(tenant.db, tenant.orgId, body.categoryId);
      const now = new Date();
      const person: PersonDoc = {
        _id: new ObjectId(),
        organizationId: tenant.orgId,
        displayName: requireName(body.displayName, "displayName"),
        categoryId,
        status: "active",
        enrollmentStatus: "none",
        metadata: parseMetadata(body.metadata),
        classificationHistory: [
          { categoryId: categoryId?.toHexString() ?? null, at: now, actorId: tenant.actor.userId.toHexString() },
        ],
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await tenant.db.collection<PersonDoc>(PremisesCollections.people).insertOne(person);
      await auditMutation(tenant, "person.create", "person", person._id.toHexString(), null, publicPerson(person));
      return json({ person: publicPerson(person) }, 201);
    }),
  );
}

export function getPerson(request: Request, orgId: string, personId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.view", async (tenant) => {
      const person = await findPerson(tenant.db, tenant.orgId, requireObjectId(personId, "INVALID_PERSON_ID"));
      if (!person || person.status === "deleted") throw new HttpError(404, "Person not found", "PERSON_NOT_FOUND");
      return json({ person: publicPerson(person) });
    }),
  );
}

export function updatePerson(request: Request, orgId: string, personId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.manage", async (tenant) => {
      const id = requireObjectId(personId, "INVALID_PERSON_ID");
      const before = await findPerson(tenant.db, tenant.orgId, id);
      if (!before || before.status === "deleted") throw new HttpError(404, "Person not found", "PERSON_NOT_FOUND");
      const body = await jsonBody(request);
      const next: PersonDoc = { ...before, classificationHistory: [...before.classificationHistory], updatedAt: new Date() };
      if (body.displayName !== undefined) next.displayName = requireName(body.displayName, "displayName");
      if (body.metadata !== undefined) next.metadata = parseMetadata(body.metadata);
      if (body.status !== undefined) {
        if (body.status !== "active" && body.status !== "inactive") {
          throw new HttpError(400, "status must be active or inactive", "VALIDATION_ERROR");
        }
        next.status = body.status;
      }
      if (body.categoryId !== undefined) {
        const categoryId = await optionalCategory(tenant.db, tenant.orgId, body.categoryId);
        const previous = before.categoryId?.toHexString() ?? null;
        const incoming = categoryId?.toHexString() ?? null;
        next.categoryId = categoryId;
        if (previous !== incoming) {
          next.classificationHistory = [
            ...before.classificationHistory,
            { categoryId: incoming, at: next.updatedAt, actorId: tenant.actor.userId.toHexString() },
          ].slice(-50);
        }
      }
      await tenant.db.collection<PersonDoc>(PremisesCollections.people).replaceOne(
        { _id: id, organizationId: tenant.orgId },
        next,
      );
      await auditMutation(tenant, "person.update", "person", id.toHexString(), publicPerson(before), publicPerson(next));
      return json({ person: publicPerson(next) });
    }),
  );
}

export function deletePerson(request: Request, orgId: string, personId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.manage", async (tenant) => {
      const id = requireObjectId(personId, "INVALID_PERSON_ID");
      const before = await findPerson(tenant.db, tenant.orgId, id);
      if (!before || before.status === "deleted") throw new HttpError(404, "Person not found", "PERSON_NOT_FOUND");
      const updatedAt = new Date();
      await tenant.db.collection(PremisesCollections.faces).deleteMany({ organizationId: tenant.orgId, personId: id });
      await tenant.db.collection<PersonDoc>(PremisesCollections.people).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { status: "deleted", deletedAt: updatedAt, updatedAt, enrollmentStatus: "none" } },
      );
      const next: PersonDoc = { ...before, status: "deleted", deletedAt: updatedAt, updatedAt, enrollmentStatus: "none" };
      await auditMutation(tenant, "person.delete", "person", id.toHexString(), publicPerson(before), publicPerson(next));
      return json({ person: publicPerson(next) });
    }),
  );
}

export function enrollPerson(request: Request, orgId: string, personId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "person.manage", async (tenant) => {
      const id = requireObjectId(personId, "INVALID_PERSON_ID");
      const person = await findPerson(tenant.db, tenant.orgId, id);
      if (!person || person.status === "deleted") throw new HttpError(404, "Person not found", "PERSON_NOT_FOUND");
      const body = await jsonBody(request);
      if (!Array.isArray(body.samples) || body.samples.length === 0 || body.samples.length > 8) {
        throw new HttpError(400, "samples must contain 1 to 8 face samples", "VALIDATION_ERROR");
      }
      const biometric = tenant.org.settings.biometricProcessing === true;
      const now = new Date();
      const profiles = body.samples.map((sample) => {
        const parsed = parseSample(sample);
        const assessment = assessFace(parsed);
        const profile: FaceProfileDoc = {
          _id: new ObjectId(),
          organizationId: tenant.orgId,
          personId: id,
          modelProvider: "none",
          modelVersion: null,
          qualityScore: assessment.score,
          accepted: assessment.accepted,
          reasons: assessment.reasons,
          usableForMatch: false,
          embeddingPresent: false,
          imageReference: parsed.imageReference,
          createdAt: now,
        };
        return profile;
      });
      await tenant.db.collection<FaceProfileDoc>(PremisesCollections.faces).insertMany(profiles);
      const anyAccepted = profiles.some((profile) => profile.accepted);
      const enrollmentStatus = anyAccepted ? "pending" : "rejected";
      await tenant.db.collection<PersonDoc>(PremisesCollections.people).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { enrollmentStatus, updatedAt: now } },
      );
      const reason = anyAccepted
        ? biometric
          ? "no licensed face model is configured"
          : "biometric processing is off for this organization"
        : "face sample quality is too low for recognition";
      await auditMutation(tenant, "person.enroll", "person", id.toHexString(), { enrollmentStatus: person.enrollmentStatus }, {
        enrollmentStatus,
        accepted: profiles.filter((profile) => profile.accepted).length,
        embeddingGenerated: false,
      });
      return json({
        person: publicPerson({ ...person, enrollmentStatus, updatedAt: now }),
        profiles: profiles.map(publicFaceProfile),
        embeddingGenerated: false,
        reason,
      });
    }),
  );
}

export function listPersonVisits(request: Request, orgId: string, personId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "visit.view", async (tenant) => {
      const id = requireObjectId(personId, "INVALID_PERSON_ID");
      const person = await findPerson(tenant.db, tenant.orgId, id);
      if (!person || person.status === "deleted") throw new HttpError(404, "Person not found", "PERSON_NOT_FOUND");
      const { limit, cursor } = pageArgs(new URL(request.url));
      const filter: Record<string, unknown> = { organizationId: tenant.orgId, personId: id };
      if (cursor) filter._id = { $gt: cursor };
      const items = await tenant.db
        .collection<StoredVisit>(VideoCollections.visits)
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: items.map(publicVisit),
        nextCursor: items.length === limit ? items[items.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export async function findPerson(db: Db, organizationId: ObjectId, id: ObjectId): Promise<PersonDoc | null> {
  return db.collection<PersonDoc>(PremisesCollections.people).findOne({ _id: id, organizationId });
}

async function ensureDefaultCategories(db: Db, organizationId: ObjectId): Promise<void> {
  const collection = db.collection<PersonCategoryDoc>(PremisesCollections.categories);
  const count = await collection.countDocuments({ organizationId });
  if (count > 0) return;
  const now = new Date();
  try {
    await collection.insertMany(
      DEFAULT_CATEGORIES.map(([name, kind, description]) => ({
        _id: new ObjectId(),
        organizationId,
        name,
        description,
        kind,
        createdAt: now,
        updatedAt: now,
      })),
      { ordered: false },
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
}

async function optionalCategory(db: Db, organizationId: ObjectId, value: unknown): Promise<ObjectId | null> {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new HttpError(400, "categoryId is invalid", "VALIDATION_ERROR");
  const id = requireObjectId(value, "INVALID_CATEGORY_ID");
  const category = await db.collection(PremisesCollections.categories).findOne({ _id: id, organizationId });
  if (!category) throw new HttpError(400, "categoryId is not in this organization", "VALIDATION_ERROR");
  return id;
}

function parseMetadata(value: unknown): Record<string, string | number | boolean> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new HttpError(400, "metadata must be an object", "VALIDATION_ERROR");
  const entries = Object.entries(value);
  if (entries.length > 20) throw new HttpError(400, "metadata accepts at most 20 fields", "VALIDATION_ERROR");
  const metadata: Record<string, string | number | boolean> = {};
  for (const [key, entry] of entries) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(key)) throw new HttpError(400, "metadata keys must be short identifiers", "VALIDATION_ERROR");
    if (typeof entry === "string") {
      if (entry.length > 200) throw new HttpError(400, "metadata values are too long", "VALIDATION_ERROR");
      metadata[key] = entry;
    } else if (typeof entry === "number" && Number.isFinite(entry)) metadata[key] = entry;
    else if (typeof entry === "boolean") metadata[key] = entry;
    else throw new HttpError(400, "metadata values must be text, numbers, or booleans", "VALIDATION_ERROR");
  }
  return metadata;
}

function parseSample(value: unknown): FaceSample {
  if (!isRecord(value)) throw new HttpError(400, "sample must be an object", "VALIDATION_ERROR");
  return {
    width: pixel(value.width, "width"),
    height: pixel(value.height, "height"),
    blur: unitOrNull(value.blur, "blur"),
    brightness: unitOrNull(value.brightness, "brightness"),
    contrast: unitOrNull(value.contrast, "contrast"),
    occlusion: unitOrNull(value.occlusion, "occlusion"),
    imageReference: imageReference(value.imageReference),
  };
}

function pixel(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 10000) {
    throw new HttpError(400, `${field} must be a whole number of pixels`, "VALIDATION_ERROR");
  }
  return value;
}

function unitOrNull(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new HttpError(400, `${field} must be a number from 0 to 1`, "VALIDATION_ERROR");
  }
  return value;
}

function imageReference(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const key = boundedString(value, "imageReference", 200);
  if (key.includes("..") || key.startsWith("/") || !IMAGE_KEY.test(key)) {
    throw new HttpError(400, "imageReference must be a relative object key", "VALIDATION_ERROR");
  }
  return key;
}
