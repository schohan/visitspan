import net from "node:net";
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { acceptInvite, createInvite } from "@/lib/modules/invite/service";
import { updateOrganization } from "@/lib/modules/organization/service";
import { occupancy, visitDuration } from "@/lib/modules/premises/analytics";
import { createCamera, listCameras, testCameraConnection } from "@/lib/modules/premises/cameras";
import { correctEvent, listEvents } from "@/lib/modules/premises/events";
import { createLocation, updateLocation } from "@/lib/modules/premises/locations";
import { createPerson, enrollPerson, listCategories } from "@/lib/modules/premises/people";
import { activatePipeline, createPipeline, getPipeline, listPipelineExecutions } from "@/lib/modules/premises/pipelines";
import { PremisesCollections } from "@/lib/modules/premises/documents";
import { openSecret } from "@/lib/modules/premises/secrets";
import { closeVisit, correctVisit } from "@/lib/modules/premises/visits";
import { cookieFor, freshOrg, jsonRequest } from "@/test/helpers";

const gate = {
  stages: [
    { id: "detect", module: "person_detection", strategy: "parallel", providers: ["yolo", "rt_detr"] },
    { id: "merge", module: "detection_aggregation", dependsOn: ["detect"] },
    { id: "events", module: "event_generation", dependsOn: ["merge"] },
  ],
};

describe("premises", () => {
  it("keeps tenant records isolated and turns crossings into visits", async () => {
    const org = await freshOrg("premises");
    const other = await freshOrg("premises-other");
    const db = await getMongoDb();
    const organizationId = new ObjectId(org.orgId);

    const createdLocation = await createLocation(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/locations`, org.cookie, "POST", {
        name: "Lobby",
        timezone: "America/New_York",
        operatingHours: { start: "08:00", end: "18:00" },
      }),
      org.orgId,
    );
    expect(createdLocation.status).toBe(201);
    const location = await createdLocation.json();
    const locationId = location.location.id as string;

    const { port, close } = await listen();
    const password = "s3cret-token";
    const streamUri = `rtsp://user:${password}@127.0.0.1:${port}/door`;
    const createdCamera = await createCamera(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/cameras`, org.cookie, "POST", {
        locationId,
        name: "Front door",
        role: "entrance",
        source: "rtsp",
        streamUri,
        zones: [{ name: "Threshold", kind: "line", points: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }], entryDirection: "positive" }],
      }),
      org.orgId,
    );
    expect(createdCamera.status).toBe(201);
    const cameraBody = await createdCamera.json();
    expect(JSON.stringify(cameraBody)).not.toContain(password);
    expect(cameraBody.camera.stream).toMatchObject({ host: "127.0.0.1", path: "/door", hasCredentials: true });
    const cameraId = cameraBody.camera.id as string;
    const storedSecret = await db.collection(PremisesCollections.secrets).findOne({ organizationId, cameraId: new ObjectId(cameraId) });
    expect(storedSecret?.ciphertext).not.toContain(password);
    expect(openSecret(storedSecret as unknown as { iv: string; tag: string; ciphertext: string })).toBe(streamUri);

    const probed = await testCameraConnection(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/cameras/${cameraId}/test-connection`, org.cookie, "POST"),
      org.orgId,
      cameraId,
    );
    expect(probed.status).toBe(200);
    const health = await probed.json();
    expect(health.health.status).toBe("online");
    expect(JSON.stringify(health)).not.toContain(password);
    await close();

    const listed = await listCameras(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/cameras`, org.cookie, "GET"),
      org.orgId,
    );
    expect(JSON.stringify(await listed.json())).not.toContain(password);

    const categories = await listCategories(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/categories`, org.cookie, "GET"),
      org.orgId,
    );
    const categoryBody = await categories.json();
    const visitor = categoryBody.items.find((item: { name: string }) => item.name === "Visitor");
    expect(visitor?.kind).toBe("visitor");

    const createdPerson = await createPerson(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/people`, org.cookie, "POST", {
        displayName: "Ada Visitor",
        categoryId: visitor.id,
      }),
      org.orgId,
    );
    expect(createdPerson.status).toBe(201);
    const personId = (await createdPerson.json()).person.id as string;

    const rejected = await enrollPerson(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/people/${personId}/enroll`, org.cookie, "POST", {
        samples: [{ width: 40, height: 40, blur: 0.9 }],
      }),
      org.orgId,
      personId,
    );
    expect((await rejected.json()).person.enrollmentStatus).toBe("rejected");

    const settings = await updateOrganization(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}`, org.cookie, "PATCH", {
        settings: {
          biometricProcessing: true,
          retention: { videoDays: 14, faceImageDays: 7, embeddingDays: 30 },
        },
      }),
      org.orgId,
    );
    expect(settings.status).toBe(200);
    expect((await settings.json()).organization.settings.biometricProcessing).toBe(true);

    const enrolled = await enrollPerson(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/people/${personId}/enroll`, org.cookie, "POST", {
        samples: [{ width: 160, height: 180, blur: 0.1, brightness: 0.5, contrast: 0.4, occlusion: 0.1 }],
      }),
      org.orgId,
      personId,
    );
    const enrolledBody = await enrolled.json();
    expect(enrolledBody.embeddingGenerated).toBe(false);
    expect(enrolledBody.reason).toContain("licensed");
    expect(enrolledBody.profiles[0].usableForMatch).toBe(false);
    expect(enrolledBody.profiles[0].embeddingPresent).toBe(false);

    const draft = await createPipeline(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/pipelines`, org.cookie, "POST", { name: "Gate", configuration: gate }),
      org.orgId,
    );
    const pipelineId = (await draft.json()).pipeline.id as string;
    const activated = await activatePipeline(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/pipelines/${pipelineId}/activate`, org.cookie, "POST"),
      org.orgId,
      pipelineId,
    );
    expect((await activated.json()).pipeline.status).toBe("active");
    const replacement = await createPipeline(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/pipelines`, org.cookie, "POST", {
        name: "Gate",
        versionLabel: "gate-v2",
        configuration: gate,
      }),
      org.orgId,
    );
    const replacementId = (await replacement.json()).pipeline.id as string;
    await activatePipeline(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/pipelines/${replacementId}/activate`, org.cookie, "POST"),
      org.orgId,
      replacementId,
    );
    const retired = await getPipeline(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/pipelines/${pipelineId}`, org.cookie, "GET"),
      org.orgId,
      pipelineId,
    );
    expect((await retired.json()).pipeline.status).toBe("retired");
    const executions = await listPipelineExecutions(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/pipelines/${replacementId}/executions`, org.cookie, "GET"),
      org.orgId,
      replacementId,
    );
    expect((await executions.json()).items).toEqual([]);

    const entryId = new ObjectId();
    const exitId = new ObjectId();
    const laterEntryId = new ObjectId();
    const openVisitId = new ObjectId();
    const closedVisitId = new ObjectId();
    const jobId = new ObjectId();
    const entryAt = new Date("2026-11-02T15:00:00.000Z");
    const exitAt = new Date("2026-11-02T16:00:00.000Z");
    const laterAt = new Date("2026-11-02T17:00:00.000Z");
    const eventBase = {
      organizationId,
      locationId: new ObjectId(locationId),
      cameraId: new ObjectId(cameraId),
      videoFileId: new ObjectId(),
      processingJobId: jobId,
      pipelineVersion: "gate-v2",
      personId: null,
      trackKey: "track-1",
      confidence: 0.9,
      reviewStatus: "unreviewed",
      createdAt: new Date(),
    };
    await db.collection(VideoCollections.events).insertMany([
      { ...eventBase, _id: entryId, eventType: "entered", sourceTimestamp: entryAt },
      { ...eventBase, _id: exitId, eventType: "exited", sourceTimestamp: exitAt },
      { ...eventBase, _id: laterEntryId, eventType: "entered", sourceTimestamp: laterAt, trackKey: "track-2" },
    ]);
    await db.collection(VideoCollections.visits).insertMany([
      {
        _id: closedVisitId,
        organizationId,
        locationId: new ObjectId(locationId),
        processingJobId: jobId,
        pipelineVersion: "gate-v2",
        personId: null,
        entryEventId: entryId,
        exitEventId: null,
        entryTimestamp: entryAt,
        exitTimestamp: null,
        durationSeconds: null,
        status: "open",
        confidence: 0.9,
        createdAt: new Date(),
      },
      {
        _id: openVisitId,
        organizationId,
        locationId: new ObjectId(locationId),
        processingJobId: jobId,
        pipelineVersion: "gate-v2",
        personId: null,
        entryEventId: laterEntryId,
        exitEventId: null,
        entryTimestamp: laterAt,
        exitTimestamp: null,
        durationSeconds: null,
        status: "open",
        confidence: 0.8,
        createdAt: new Date(),
      },
    ]);

    const closed = await closeVisit(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/visits/${closedVisitId.toHexString()}/close`, org.cookie, "POST", {
        exitEventId: exitId.toHexString(),
      }),
      org.orgId,
      closedVisitId.toHexString(),
    );
    expect(closed.status).toBe(200);
    expect((await closed.json()).visit).toMatchObject({ status: "closed", durationSeconds: 3600, personId: null });

    const corrected = await correctEvent(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/events/${laterEntryId.toHexString()}/correct`, org.cookie, "POST", {
        personId,
        note: "Desk confirmed",
      }),
      org.orgId,
      laterEntryId.toHexString(),
    );
    expect((await corrected.json()).event).toMatchObject({ personId, reviewStatus: "corrected" });
    const audit = await db.collection("auditLogs").findOne({
      organizationId,
      action: "event.correct",
      resourceId: laterEntryId.toHexString(),
    });
    expect(audit?.actor.type).toBe("user");

    await correctVisit(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/visits/${openVisitId.toHexString()}/correct`, org.cookie, "POST", {
        personId,
        note: "Same person stayed",
      }),
      org.orgId,
      openVisitId.toHexString(),
    );

    const snapshot = await occupancy(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/analytics/occupancy`, org.cookie, "GET"),
      org.orgId,
    );
    expect(snapshot.status).toBe(200);
    const counts = await snapshot.json();
    expect(counts.observed).toBe(1);
    expect(counts.identified).toBe(1);
    expect(counts.entries).toBe(2);
    expect(counts.exits).toBe(1);
    expect(counts.averageDurationSeconds).toBe(3600);
    expect(counts.byClassification.visitor).toBe(1);
    expect(counts.usage.activeCameras).toBe(1);

    const durations = await visitDuration(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/analytics/visit-duration`, org.cookie, "GET"),
      org.orgId,
    );
    expect((await durations.json()).medianSeconds).toBe(3600);

    const events = await listEvents(
      jsonRequest(`http://localhost/api/orgs/${other.orgId}/events`, other.cookie, "GET"),
      other.orgId,
    );
    expect((await events.json()).items).toEqual([]);

    const foreign = await updateLocation(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/locations/${locationId}`, other.cookie, "PATCH", { name: "Stolen" }),
      org.orgId,
      locationId,
    );
    expect(foreign.status).toBe(403);

    const email = `viewer-${crypto.randomUUID()}@visitspan.test`;
    await cookieFor(email, "Viewer");
    const invited = await createInvite(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/invites`, org.cookie, "POST", { email, role: "viewer" }),
      org.orgId,
    );
    const token = new URL(`http://localhost${(await invited.json()).invite.acceptPath}`).searchParams.get("token");
    const viewerCookie = await cookieFor(email, "Viewer");
    expect((await acceptInvite(jsonRequest("http://localhost/api/invites/accept", viewerCookie, "POST", { token }))).status).toBe(201);
    const denied = await createLocation(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/locations`, viewerCookie, "POST", { name: "Blocked" }),
      org.orgId,
    );
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({ code: "INSUFFICIENT_PERMISSION" });
  });
});

function listen(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((socket) => {
    socket.end();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("missing port"));
        return;
      }
      resolve({
        port: address.port,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}
