import { getAuth } from "@/lib/auth";
import { assumeRole } from "@/lib/modules/admin/assume";
import { createOrganization } from "@/lib/modules/organization/service";

export async function cookieHeader(response: Response): Promise<string> {
  const rows = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const header = rows.map((row) => row.split(";")[0]).filter(Boolean).join("; ");
  if (!header) throw new Error("session cookie missing");
  return header;
}

export async function cookieFor(email: string, name = "Test User"): Promise<string> {
  const password = "password-123";
  const auth = await getAuth();
  const existing = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  if (existing.ok) return cookieHeader(existing);
  const created = await auth.api.signUpEmail({
    body: { email, password, name },
    asResponse: true,
  });
  if (!created.ok) throw new Error(`signup failed: ${created.status} ${await created.text()}`);
  const signedIn = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  if (!signedIn.ok) throw new Error(`signin failed: ${signedIn.status} ${await signedIn.text()}`);
  return cookieHeader(signedIn);
}

export async function adminCookie(): Promise<string> {
  const auth = await getAuth();
  const response = await auth.api.signInEmail({
    body: { email: "admin@visitspan.test", password: "super-secret-password" },
    asResponse: true,
  });
  if (!response.ok) throw new Error(`admin signin failed: ${response.status} ${await response.text()}`);
  return cookieHeader(response);
}

export function jsonRequest(url: string, cookie: string, method: string, body?: unknown, extra?: HeadersInit): Request {
  const headers = new Headers(extra);
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function freshOrg(label: string) {
  const email = `${label}-${crypto.randomUUID()}@visitspan.test`;
  const cookie = await cookieFor(email, label);
  const slug = `org-${crypto.randomUUID().slice(0, 8)}`;
  const response = await createOrganization(
    jsonRequest("http://localhost/api/orgs", cookie, "POST", { name: label, slug }),
  );
  const body = await response.json();
  if (response.status !== 201) throw new Error(JSON.stringify(body));
  return {
    email,
    cookie,
    slug,
    orgId: body.organization.id as string,
    teamId: body.team.id as string,
  };
}

/** The superadmin's sign-in, acting with a role in one organization. */
export async function actingCookie(organizationId: string, role: string, reason = "Test visit"): Promise<string> {
  const cookie = await adminCookie();
  const response = await assumeRole(jsonRequest("http://localhost/api/admin/role", cookie, "POST", { organizationId, role, reason }));
  if (!response.ok) throw new Error(await response.text());
  return cookie;
}
