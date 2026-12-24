import net from "node:net";
import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/lib/auth";
import { getMongoDb } from "@/lib/db-config";
import { withRequest } from "@/lib/middleware/tenant";
import { acceptInvite, createInvite } from "@/lib/modules/invite/service";
import { isPublicAddress, probeTcp } from "@/lib/modules/premises/connect";
import { bodyLimitError, securityHeaders } from "@/lib/middleware/http";
import { settingsProblems } from "@/lib/settings";
import { cookieFor, freshOrg, jsonRequest } from "@/test/helpers";

afterEach(() => vi.unstubAllEnvs());

async function join(org: { orgId: string; cookie: string }, role: string, teamId?: string) {
  const email = `${role}-${crypto.randomUUID()}@visitspan.test`;
  const cookie = await cookieFor(email, role);
  const invited = await invite(org.orgId, org.cookie, { email, role, teamId });
  const { invite: created } = await invited.json();
  const token = new URL(`http://localhost${created.acceptPath}`).searchParams.get("token");
  const accepted = await acceptInvite(jsonRequest("http://localhost/api/invites/accept", cookie, "POST", { token }));
  expect(accepted.status).toBe(201);
  return cookie;
}

function invite(orgId: string, cookie: string, body: Record<string, unknown>) {
  return createInvite(jsonRequest(`http://localhost/api/orgs/${orgId}/invites`, cookie, "POST", body), orgId);
}

describe("invitations", () => {
  it("lets a team admin grant only roles whose permissions they hold", async () => {
    const org = await freshOrg("grant");
    const teamAdmin = await join(org, "team_admin", org.teamId);
    const email = `guest-${crypto.randomUUID()}@visitspan.test`;
    for (const role of ["org_admin", "org_member", "viewer", "location_admin"]) {
      const response = await invite(org.orgId, teamAdmin, { email, role });
      expect(response.status, role).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ code: "ROLE_NOT_GRANTABLE" });
    }
    const allowed = await invite(org.orgId, teamAdmin, { email, role: "team_member", teamId: org.teamId });
    expect(allowed.status).toBe(201);
  });

  it("keeps the invitation link out of the audit log", async () => {
    const org = await freshOrg("audit-link");
    const response = await invite(org.orgId, org.cookie, { email: "someone@visitspan.test", role: "viewer" });
    const { invite: created } = await response.json();
    const row = await (await getMongoDb()).collection("auditLogs").findOne({ action: "invite.create", resourceId: created.id });
    expect(row?.after).toEqual({ email: "someone@visitspan.test", role: "viewer" });
  });
});

describe("sign-up", () => {
  async function signUp(email: string) {
    const auth = await getAuth();
    return auth.handler(new Request("http://localhost:4321/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:4321" },
      body: JSON.stringify({ email, password: "password-123", name: "New" }),
    }));
  }

  it("is open to anyone, unless it is set to invitations only", async () => {
    expect((await signUp(`open-${crypto.randomUUID()}@visitspan.test`)).status).toBe(200);
    vi.stubEnv("VISITSPAN_SIGNUP", "invite");
    const org = await freshOrg("signup");
    const stranger = `stranger-${crypto.randomUUID()}@visitspan.test`;
    const refused = await signUp(stranger);
    expect(refused.status).toBe(403);
    expect(await (await getMongoDb()).collection("user").findOne({ email: stranger })).toBeNull();

    const guest = `guest-${crypto.randomUUID()}@visitspan.test`;
    await invite(org.orgId, org.cookie, { email: guest, role: "viewer" });
    expect((await signUp(guest.toUpperCase())).status).toBe(200);

    const late = `late-${crypto.randomUUID()}@visitspan.test`;
    await invite(org.orgId, org.cookie, { email: late, role: "viewer" });
    await (await getMongoDb()).collection("invites").updateOne({ email: late }, { $set: { expiresAt: new Date(0) } });
    expect((await signUp(late)).status).toBe(403);

    vi.stubEnv("VISITSPAN_SIGNUP", "open");
    expect((await signUp(stranger)).status).toBe(200);
  });
});

describe("responses", () => {
  it("hides the cause of a server error", async () => {
    const response = await withRequest(new Request("http://localhost/api/x"), async () => {
      throw new Error("secret detail at /srv/visitspan");
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Unexpected error", code: "INTERNAL" });
  });

  it("sets security headers and limits request bodies outside uploads", () => {
    expect(securityHeaders(true, true)["x-robots-tag"]).toContain("noindex");
    expect(securityHeaders(true)).not.toHaveProperty("x-robots-tag");
    const headers = securityHeaders(true);
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["strict-transport-security"]).toBeTruthy();
    expect(securityHeaders(false)["strict-transport-security"]).toBeUndefined();

    const post = (path: string, extra: Record<string, string>) =>
      bodyLimitError(new Request(`http://localhost${path}`, { method: "POST", headers: extra, body: "x" }))?.status;
    expect(post("/api/auth/sign-in/email", { "content-length": "2000000" })).toBe(413);
    expect(post("/api/auth/sign-in/email", { "transfer-encoding": "chunked" })).toBe(411);
    expect(post("/api/auth/sign-in/email", { "content-length": "200" })).toBeUndefined();
    expect(post(`/api/orgs/${new ObjectId()}/videos`, { "content-length": "2000000" })).toBeUndefined();
  });
});

describe("camera connection test", () => {
  it("knows which addresses are public", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.18.0.2", "192.168.1.9", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "not-an-address"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPublicAddress(address), address).toBe(true);
  });

  it("never connects to an internal address, by number or by name", async () => {
    let connections = 0;
    const server = net.createServer((socket) => { connections += 1; socket.destroy(); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    vi.stubEnv("CAMERA_TEST_ALLOW_PRIVATE", "false");
    for (const host of ["127.0.0.1", "localhost", "[::ffff:127.0.0.1]"]) expect(await probeTcp(host, port), host).toBe("blocked");
    expect(connections).toBe(0);
    vi.stubEnv("CAMERA_TEST_ALLOW_PRIVATE", "true");
    expect(await probeTcp("127.0.0.1", port)).toBe("online");
    server.close();
  });
});

describe("settings", () => {
  const good = {
    NODE_ENV: "production",
    VISITSPAN_ENV: "production",
    MONGODB_URI: "mongodb://visitspan:pw@mongo:27017/?authSource=admin",
    MONGODB_DB: "visitspan",
    BETTER_AUTH_SECRET: "a".repeat(64),
    BETTER_AUTH_URL: "https://visitspan.example.com",
    CAMERA_CREDENTIAL_KEY: "b".repeat(64),
    VISITSPAN_EMAIL_ENABLED: "true",
    VISITSPAN_EMAIL_FROM: "Visitspan <hello@visitspan.example.com>",
    RESEND_API_KEY: "test-only",
    VIDEO_STORAGE_DIR: "/var/lib/visitspan/video-storage",
    VIDEO_ARTIFACT_DIR: "/var/lib/visitspan/video-artifacts",
  };

  it("accepts a complete production configuration and names each unsafe value", () => {
    expect(settingsProblems(good)).toEqual([]);
    expect(settingsProblems({ ...good, VISITSPAN_ENV: "staging", MONGODB_DB: "visitspan-staging" })).toEqual([]);
    const unsafe: Record<string, string>[] = [
      { MONGODB_URI: "" }, { MONGODB_URI: "mongodb://mongo:27017" }, { MONGODB_DB: "visitspan-staging" },
      { BETTER_AUTH_SECRET: "short" }, { BETTER_AUTH_URL: "http://visitspan.example.com" },
      { CAMERA_CREDENTIAL_KEY: "" }, { VISITSPAN_EMAIL_ENABLED: "false" }, { RESEND_API_KEY: "" },
      { VIDEO_DETECTOR: "scripted-crossing" }, { CAMERA_TEST_ALLOW_PRIVATE: "true" },
      { VISITSPAN_SIGNUP: "yes" }, { VISITSPAN_ENV: "prod" }, { VIDEO_STORAGE_DIR: "" },
      { VIDEO_UPLOAD_MAX_MB: "9000" }, { VISITSPAN_EMAIL_API_URL: "http://mail.example.com" },
      { VISITSPAN_EMAIL_API_URL: "mail.example.com:8025" }, { VISITSPAN_EMAIL_API_URL: "https://user:pw@mail.example.com" },
    ];
    for (const change of unsafe) {
      const [name] = Object.keys(change);
      expect(settingsProblems({ ...good, ...change }).join("\n"), name).toContain(name);
    }
  });

  it("lets staging use its own mail server without a key, but not production", () => {
    const own = { ...good, VISITSPAN_EMAIL_API_URL: "http://mail:8025", RESEND_API_KEY: "" };
    expect(settingsProblems({ ...own, VISITSPAN_ENV: "staging", MONGODB_DB: "visitspan-staging" })).toEqual([]);
    expect(settingsProblems({ ...good, VISITSPAN_EMAIL_API_URL: "https://mail.example.com" })).toEqual([]);
    expect(settingsProblems({ ...own, VISITSPAN_EMAIL_API_URL: "https://mail.example.com" })).toEqual(["RESEND_API_KEY is required."]);
    expect(settingsProblems({ ...good, VISITSPAN_ENV: "staging", MONGODB_DB: "visitspan-staging", RESEND_API_KEY: "" })).toEqual(["RESEND_API_KEY is required."]);
  });

  it("treats a production build with no environment name as production", () => {
    expect(settingsProblems({ ...good, VISITSPAN_ENV: "", VIDEO_DETECTOR: "scripted-crossing" }).join()).toContain("VIDEO_DETECTOR");
    expect(settingsProblems({ MONGODB_URI: "mongodb://127.0.0.1", BETTER_AUTH_SECRET: "development-secret" })).toEqual([]);
  });
});
