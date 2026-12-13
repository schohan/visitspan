import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { it, expect } from "vitest";
import { ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { createCamera } from "@/lib/modules/premises/cameras";
import { createLocation } from "@/lib/modules/premises/locations";
import { manageConnections, syncFolder } from "@/lib/modules/premises/connections";
import { listVideos } from "@/lib/modules/premises/videos";
import { freshOrg, jsonRequest } from "@/test/helpers";

const run = promisify(execFile);
it("sends stable exports to one camera, deduplicates and denies revoked or foreign tokens", async () => {
  const { orgId, cookie } = await freshOrg("folder-sync");
  const base = "http://localhost/api/orgs/" + orgId;
  const location = await createLocation(jsonRequest(base + "/locations", cookie, "POST", { name: "Lobby", timezone: "UTC" }), orgId);
  const camera = await createCamera(jsonRequest(base + "/cameras", cookie, "POST", {
    locationId: (await location.json()).location.id, name: "Door", role: "entrance", source: "file", storageKey: "camera/lobby",
  }), orgId);
  const cameraId = (await camera.json()).camera.id;
  const manage = (method: string, body?: object) => manageConnections(jsonRequest(base + "/connections", cookie, method, body), orgId);
  const created = await manage("POST", { cameraId });
  expect(created.status).toBe(201);
  const { token } = await created.json();
  const id = String(token).split(".")[0]!;
  expect((await manage("PATCH", { id, alertMinutes: -1 })).status).toBe(400);
  expect((await manage("PATCH", { id, alertMinutes: 60 })).status).toBe(200);
  const store = (await getMongoDb()).collection("folderConnections");
  const key = { _id: new ObjectId(id), organizationId: new ObjectId(orgId) };
  await store.updateOne(key, { $set: { createdAt: new Date(0) } });
  const probe = (org: string) => syncFolder(new Request(base, { method: "POST", headers: { authorization: "Bearer " + token } }), org);
  expect((await probe((await freshOrg("other-hotel")).orgId)).status).toBe(401);
  const folder = await mkdtemp(join(tmpdir(), "visitspan-agent-"));
  const clip = join(folder, "test door.mp4");
  await run("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", clip]);
  await copyFile(clip, join(folder, "duplicate.mp4"));
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await syncFolder(new Request(base, {
      method: req.method!, headers: req.headers as Record<string, string>, body: Buffer.concat(chunks),
    }), orgId);
    res.writeHead(response.status);
    res.end(await response.text());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const result = await run(process.execPath, ["public/visitspan-sync.mjs", "http://127.0.0.1:" + address.port, folder, "--once"], {
      env: { ...process.env, HOME: folder, VISITSPAN_TOKEN: token },
    });
    expect(result.stdout.match(/Delivered/g)).toHaveLength(2);
    const videos = await listVideos(new Request(base + "/videos", { headers: { cookie } }), orgId);
    expect((await videos.json()).items).toMatchObject([{ cameraId, directionCount: { status: "queued" } }]);
    const list = await manageConnections(new Request(base + "/connections", { headers: { cookie } }), orgId);
    const { items } = await list.json();
    expect(items).toMatchObject([{ cameraId, pending: 0, failed: 0, lastUpload: expect.any(String) }]);
    expect(items[0]).not.toHaveProperty("digest");
    expect(items[0]).toMatchObject({ alertMinutes: 60, overdue: false, lastLateArrival: items[0].lastUpload });
    expect((await manage("DELETE", { id: items[0]._id })).status).toBe(200);
    expect((await probe(orgId)).status).toBe(401);
  } finally {
    server.close();
  }
}, 60000);
