import { describe, expect, it } from "vitest";
import { listTeams } from "@/lib/modules/team/service";
import { cookieFor, freshOrg, jsonRequest } from "@/test/helpers";

describe("phase 3 scale shape", () => {
  it("returns the same request id on success and on 403", async () => {
    const org = await freshOrg("request");
    const requestId = "req-phase3-visitspan";
    const ok = await listTeams(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/teams`, org.cookie, "GET", undefined, {
        "x-request-id": requestId,
      }),
      org.orgId,
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-request-id")).toBe(requestId);

    const stranger = await cookieFor(`stranger-${crypto.randomUUID()}@visitspan.test`);
    const denied = await listTeams(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/teams`, stranger, "GET", undefined, {
        "x-request-id": requestId,
      }),
      org.orgId,
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get("x-request-id")).toBe(requestId);
  });
});
