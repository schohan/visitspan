import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { hashApiKey } from "@/lib/modules/apikey/keys";
import { createApiKey, listApiKeys, revokeApiKey } from "@/lib/modules/apikey/service";
import { startCheckout } from "@/lib/modules/billing/checkout";
import { resolveFlag } from "@/lib/modules/flags/flags";
import { checkRateLimit, consume, resetRateLimiter, setRateLimitClock } from "@/lib/middleware/rate-limit";
import { createTeam, listTeams } from "@/lib/modules/team/service";
import { freshOrg, jsonRequest } from "@/test/helpers";

describe("phase 2 gates", () => {
  it("resolves flags from the org, then the tier, then the global value", async () => {
    const db = await getMongoDb();
    const orgId = new ObjectId();
    await db.collection("systemConfig").insertMany([
      { key: "test.sample", value: "global", valueType: "string", scope: "global", scopeId: null },
      { key: "test.sample", value: "tier", valueType: "string", scope: "tier", scopeId: "team" },
      { key: "test.sample", value: "org", valueType: "string", scope: "org", scopeId: orgId.toHexString() },
    ]);
    await expect(resolveFlag(db, "test.sample", orgId, "team")).resolves.toBe("org");
    await expect(resolveFlag(db, "test.sample", null, "team")).resolves.toBe("tier");
    await expect(resolveFlag(db, "test.sample", null, "free")).resolves.toBe("global");
    await expect(resolveFlag(db, "enableSsoSaml", null, "enterprise")).resolves.toBe(true);
    await expect(resolveFlag(db, "enableSsoSaml", null, "free")).resolves.toBe(false);
  });

  it("keeps checkout disabled", async () => {
    const org = await freshOrg("billing");
    const response = await startCheckout(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/billing/checkout`, org.cookie, "POST"),
      org.orgId,
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "BILLING_CHECKOUT_DISABLED" });
  });

  it("stores a hash, returns the raw key once, and rejects a revoked key", async () => {
    const org = await freshOrg("keys");
    const created = await createApiKey(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/api-keys`, org.cookie, "POST", {
        name: "CI",
        permissions: ["team.view", "team.update"],
      }),
      org.orgId,
    );
    expect(created.status).toBe(201);
    const body = await created.json();
    const raw = body.apiKey.key as string;
    expect(raw.startsWith("vs_")).toBe(true);
    const db = await getMongoDb();
    const stored = await db.collection("apiKeys").findOne({ hashedKey: hashApiKey(raw) });
    expect(stored?.hashedKey).toBe(hashApiKey(raw));
    expect(JSON.stringify(stored)).not.toContain(raw);

    const listed = await listApiKeys(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/api-keys`, org.cookie, "GET"),
      org.orgId,
    );
    const listBody = await listed.json();
    expect(JSON.stringify(listBody)).not.toContain(raw);

    const allowed = await listTeams(
      new Request(`http://localhost/api/orgs/${org.orgId}/teams`, { headers: { authorization: `Bearer ${raw}` } }),
      org.orgId,
    );
    expect(allowed.status).toBe(200);

    const revoked = await revokeApiKey(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/api-keys/${body.apiKey.id}`, org.cookie, "DELETE"),
      org.orgId,
      body.apiKey.id,
    );
    expect(revoked.status).toBe(204);
    const denied = await listTeams(
      new Request(`http://localhost/api/orgs/${org.orgId}/teams`, { headers: { authorization: `Bearer ${raw}` } }),
      org.orgId,
    );
    expect(denied.status).toBe(401);

    const audit = await db.collection("auditLogs").findOne({ action: "apikey.create", resourceId: body.apiKey.id });
    expect(audit?.actor.type).toBe("user");
    const update = await createTeam(
      new Request(`http://localhost/api/orgs/${org.orgId}/teams`, {
        method: "POST",
        headers: { authorization: `Bearer ${raw}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Should fail" }),
      }),
      org.orgId,
    );
    expect(update.status).toBe(401);
  });

  it("resets the rate limit window and returns 429 when the burst exceeds it", async () => {
    resetRateLimiter();
    setRateLimitClock(() => 1_000);
    expect((await consume("window", 2, 500)).ok).toBe(true);
    expect((await consume("window", 2, 500)).ok).toBe(true);
    expect((await consume("window", 2, 500)).ok).toBe(false);
    setRateLimitClock(() => 1_500);
    expect((await consume("window", 2, 500)).ok).toBe(true);
    resetRateLimiter();

    process.env.RATE_LIMIT_PER_WINDOW = "2";
    const org = await freshOrg("burst");
    resetRateLimiter();
    const call = () => listTeams(jsonRequest(`http://localhost/api/orgs/${org.orgId}/teams`, org.cookie, "GET"), org.orgId);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);
    process.env.RATE_LIMIT_PER_WINDOW = "60";
    resetRateLimiter();
  });

  it("does not let one busy member use up the whole organization's requests", async () => {
    process.env.RATE_LIMIT_PER_WINDOW = "2";
    process.env.RATE_LIMIT_ORG_PER_WINDOW = "3";
    try {
      resetRateLimiter();
      const org = new ObjectId();
      const busy = new ObjectId();
      const results = [];
      for (let i = 0; i < 5; i += 1) results.push((await checkRateLimit(org, busy)).ok);
      expect(results).toEqual([true, true, false, false, false]);
      expect((await checkRateLimit(org, new ObjectId())).ok).toBe(true);
      expect((await checkRateLimit(org, new ObjectId())).ok).toBe(false);
    } finally {
      process.env.RATE_LIMIT_PER_WINDOW = "60";
      delete process.env.RATE_LIMIT_ORG_PER_WINDOW;
      resetRateLimiter();
    }
  });
});
