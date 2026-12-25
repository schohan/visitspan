import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { createCamera, updateCamera } from "@/lib/modules/premises/cameras";
import { PremisesCollections } from "@/lib/modules/premises/documents";
import { createLocation } from "@/lib/modules/premises/locations";
import { freshOrg, jsonRequest } from "@/test/helpers";

it("renames a camera and changes nothing else about it", async () => {
  const org = await freshOrg("rename-camera");
  const other = await freshOrg("rename-camera-other");
  const base = `http://localhost/api/orgs/${org.orgId}`;
  const { location } = await (await createLocation(
    jsonRequest(`${base}/locations`, org.cookie, "POST", { name: "Lobby", timezone: "UTC" }), org.orgId,
  )).json();
  const add = async (name: string) => (await (await createCamera(
    jsonRequest(`${base}/cameras`, org.cookie, "POST", { locationId: location.id, name, role: "entrance", source: "file", storageKey: "recordings/door" }), org.orgId,
  )).json()).camera;
  const camera = await add("Front door");
  await add("Back door");
  const rename = (name: string, as = org) =>
    updateCamera(jsonRequest(`http://localhost/api/orgs/${as.orgId}/cameras/${camera.id}`, as.cookie, "PATCH", { name }), as.orgId, camera.id);

  const renamed = await rename("Main entrance");
  expect(renamed.status).toBe(200);
  expect((await renamed.json()).camera).toEqual({ ...camera, name: "Main entrance", updatedAt: expect.any(String) });

  const taken = await rename("Back door");
  expect(taken.status).toBe(409);
  expect((await taken.json()).code).toBe("NAME_TAKEN");
  expect((await rename("  ")).status).toBe(400);
  expect((await rename("Stolen", other)).status).toBe(404);

  const stored = await (await getMongoDb()).collection(PremisesCollections.cameras).findOne({ _id: new ObjectId(camera.id as string) });
  expect(stored?.name).toBe("Main entrance");
});
