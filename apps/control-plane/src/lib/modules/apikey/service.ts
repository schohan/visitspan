import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { accessIn, auditMutation, refuseWhileActing, runTenant, withRequest } from "@/lib/middleware/tenant";
import { generateApiKey } from "@/lib/modules/apikey/keys";
import type { ApiKeyDoc } from "@/lib/types";
import { isRecord, readJson, requireName, requireObjectId } from "@/lib/validate";

export function createApiKey(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "apikey.create", async (tenant) => {
      refuseWhileActing(tenant);
      const body = await readJson(request);
      if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
      const name = requireName(body.name);
      const requested = Array.isArray(body.permissions) ? body.permissions.filter((item): item is string => typeof item === "string") : [];
      if (requested.length === 0) throw new HttpError(400, "permissions are required", "VALIDATION_ERROR");
      const held = tenant.actor.type === "user"
        ? tenant.permissions
        : (await accessIn(tenant.db, { type: "user", userId: tenant.actor.userId, email: tenant.actor.email }, tenant.orgId)).permissions;
      const unique = [...new Set(requested)];
      if (unique.some((key) => !held.has(key))) {
        throw new HttpError(403, "API key permissions must be a subset of yours", "INSUFFICIENT_PERMISSION");
      }
      let expiresAt: Date | null = null;
      if (body.expiresAt !== undefined && body.expiresAt !== null) {
        if (typeof body.expiresAt !== "string" || Number.isNaN(Date.parse(body.expiresAt))) {
          throw new HttpError(400, "expiresAt is invalid", "VALIDATION_ERROR");
        }
        expiresAt = new Date(body.expiresAt);
        if (expiresAt.getTime() <= Date.now()) throw new HttpError(400, "expiresAt is in the past", "VALIDATION_ERROR");
      }
      const generated = generateApiKey();
      const doc: ApiKeyDoc = {
        _id: new ObjectId(),
        organizationId: tenant.orgId,
        name,
        hashedKey: generated.hashedKey,
        prefix: generated.prefix,
        permissions: unique,
        createdBy: tenant.actor.userId,
        expiresAt,
        revokedAt: null,
        createdAt: new Date(),
      };
      await tenant.db.collection<ApiKeyDoc>("apiKeys").insertOne(doc);
      await auditMutation(tenant, "apikey.create", "apiKey", doc._id.toHexString(), null, publicKey(doc));
      return json({ apiKey: { ...publicKey(doc), key: generated.raw } }, 201);
    }),
  );
}

export function listApiKeys(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "apikey.create", async (tenant) => {
      const rows = await tenant.db
        .collection<ApiKeyDoc>("apiKeys")
        .find({ organizationId: tenant.orgId })
        .sort({ _id: 1 })
        .limit(50)
        .toArray();
      return json({ items: rows.map(publicKey) });
    }),
  );
}

export function revokeApiKey(request: Request, orgId: string, keyId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "apikey.revoke", async (tenant) => {
      const id = requireObjectId(keyId, "INVALID_API_KEY_ID");
      const current = await tenant.db.collection<ApiKeyDoc>("apiKeys").findOne({ _id: id, organizationId: tenant.orgId });
      if (!current || current.revokedAt) throw new HttpError(404, "API key not found", "API_KEY_NOT_FOUND");
      const revokedAt = new Date();
      await tenant.db.collection<ApiKeyDoc>("apiKeys").updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { revokedAt } },
      );
      await auditMutation(tenant, "apikey.revoke", "apiKey", id.toHexString(), publicKey(current), publicKey({ ...current, revokedAt }));
      return new Response(null, { status: 204 });
    }),
  );
}

function publicKey(doc: ApiKeyDoc) {
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    prefix: doc.prefix,
    permissions: doc.permissions,
    expiresAt: doc.expiresAt?.toISOString() ?? null,
    revokedAt: doc.revokedAt?.toISOString() ?? null,
    createdAt: doc.createdAt.toISOString(),
  };
}
