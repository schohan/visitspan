import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listTeams } from "@/lib/modules/team/service";
import { cookieFor, freshOrg, jsonRequest } from "@/test/helpers";
import { testMongoUri } from "@/test/setup";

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

  it("does not let the worker module import pages", () => {
    expect(() => walk(path.resolve("src/worker.ts"))).not.toThrow();
  });

  it("exits 0 when the worker is idle", async () => {
    const result = await runWorker(testMongoUri());
    expect(result.code, result.stderr).toBe(0);
  });
});

function walk(file: string, seen = new Set<string>()): void {
  const absolute = path.resolve(file);
  if (seen.has(absolute)) return;
  seen.add(absolute);
  if (absolute.includes(`${path.sep}pages${path.sep}`)) throw new Error(`worker graph reached ${absolute}`);
  const source = readFileSync(absolute, "utf8");
  for (const match of source.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
    const base = path.resolve(path.dirname(absolute), match[1] ?? "");
    const next = [base, `${base}.ts`, path.join(base, "index.ts")].find((candidate) => {
      try {
        return statSync(candidate).isFile();
      } catch {
        return false;
      }
    });
    if (next) walk(next, seen);
  }
}

function runWorker(uri: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["exec", "tsx", "src/worker.ts"], {
      env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: "worker-check" },
      cwd: process.cwd(),
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code: number | null) => resolve({ code, stderr }));
  });
}
