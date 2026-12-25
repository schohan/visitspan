<script lang="ts">
  import { tick } from "svelte";
  import { locationTypes } from "@/lib/modules/premises/wording";
  import CameraNameForm from "./CameraNameForm.svelte";
  import LocationForm from "./LocationForm.svelte";
  import type { Camera, Location } from "./equipment.svelte";

  type Stage = "location" | "camera" | "recording";

  const cameraRoles = {
    entrance: "Entrance",
    exit: "Exit",
    combined: "Entrance and exit",
    internal: "Internal",
    restricted: "Restricted area",
    occupancy: "Occupancy",
  };

  let {
    organizationId, locations, cameras, hasRecording, canViewLocations, canViewCameras, canManageLocations,
    canManageCameras, loading, loadError, onretry, onlocation, oncamera, ontest, onrecordings, onconnect,
  }: {
    organizationId: string;
    locations: Location[];
    cameras: Camera[];
    hasRecording: boolean | null;
    canViewLocations: boolean;
    canViewCameras: boolean;
    canManageLocations: boolean;
    canManageCameras: boolean;
    loading: boolean;
    loadError: string;
    onretry: () => void;
    onlocation: (item: Location) => void;
    oncamera: (item: Camera) => void;
    ontest: (id: string) => Promise<void>;
    onconnect?: (() => void) | undefined;
    onrecordings: (upload: boolean) => void;
  } = $props();

  let locationForm = $state<boolean | null>(null);
  let cameraForm = $state<boolean | null>(null);
  /** The location being changed. */
  let editing = $state("");
  /** The camera being renamed. */
  let renaming = $state("");
  let cameraName = $state("");
  let cameraRole = $state<keyof typeof cameraRoles>("entrance");
  let cameraLocation = $state("");
  let saving = $state<Stage | null>(null);
  let cameraError = $state("");
  let feedback = $state("");

  const activeLocations = $derived(locations.filter((item) => item.status === "active"));
  const hasLocation = $derived(activeLocations.length > 0);
  const hasCamera = $derived(cameras.some((item) => item.status === "active"));
  const showLocationForm = $derived(locationForm ?? !hasLocation);
  const showCameraForm = $derived(cameraForm ?? !hasCamera);
  const currentStage = $derived<Stage | null>(!hasLocation && !hasCamera ? "location" : !hasCamera ? "camera" : hasRecording === false ? "recording" : null);
  const steps = $derived([
    { id: "location", label: "Add your location", done: hasLocation || hasCamera },
    { id: "camera", label: "Add a camera", done: hasCamera },
    { id: "recording", label: "Upload a recording", done: hasRecording === true },
  ]);

  $effect(() => {
    if (!activeLocations.some((item) => item.id === cameraLocation)) cameraLocation = activeLocations[0]?.id ?? "";
  });

  async function focusControl(id: string) {
    await tick();
    document.getElementById(id)?.focus();
  }

  async function create<T>(resource: string, key: string, body: object): Promise<T> {
    const response = await fetch(`/api/orgs/${organizationId}/${resource}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error ?? "Could not save. Try again.");
    if (!result[key]) throw new Error("The server did not confirm the save. Refresh the page before trying again.");
    return result[key] as T;
  }

  async function added(location: Location) {
    const firstLocation = !hasLocation;
    onlocation(location);
    if (firstLocation) cameraLocation = location.id;
    feedback = `${location.name} was added.`;
    locationForm = false;
    await focusControl(firstLocation && canManageCameras && !hasCamera ? "setup-camera-name" : "setup-add-location");
  }

  async function changed(location: Location) {
    onlocation(location);
    feedback = `${location.name} was changed.`;
    await closeEditor(location.id);
  }

  async function closeEditor(id: string) {
    editing = "";
    await focusControl(`change-${id}`);
  }

  async function renamed(camera: Camera) {
    oncamera(camera);
    feedback = `The camera is now called ${camera.name}.`;
    await closeRename(camera.id);
  }

  async function closeRename(id: string) {
    renaming = "";
    await focusControl(`rename-${id}`);
  }

  const about = (location: Location) => {
    const { operatingHours: hours, capacity } = location.configuration;
    return [location.type !== "other" && locationTypes[location.type], location.timezone.replaceAll("_", " "), hours && `${hours.start}–${hours.end}`,
      capacity && `holds ${capacity.toLocaleString()}`, location.status !== "active" && "Inactive"].filter(Boolean).join(" · ");
  };

  async function addCamera(event: SubmitEvent) {
    event.preventDefault();
    if (saving || !cameraLocation) return;
    feedback = "";
    cameraError = "";
    if (!cameraName.trim()) {
      cameraError = "Enter a camera name.";
      return;
    }
    saving = "camera";
    try {
      const key = cameraName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "camera";
      const camera = await create<Camera>("cameras", "camera", {
        locationId: cameraLocation,
        name: cameraName.trim(),
        role: cameraRole,
        source: "file",
        storageKey: `recordings/${key}`,
      });
      const firstCamera = !hasCamera;
      oncamera(camera);
      feedback = `${camera.name} was added.`;
      cameraName = "";
      cameraForm = false;
      await focusControl(firstCamera && hasRecording === false ? "setup-recording-action" : "setup-add-camera");
    } catch (reason) {
      cameraError = reason instanceof Error ? reason.message : "Could not save the camera.";
    } finally {
      saving = null;
    }
  }

  function statusLabel(status: string) {
    return status.charAt(0).toUpperCase() + status.slice(1);
  }
</script>

{#if canViewLocations || canViewCameras}
  {#if loading && !loadError}
    <p class="ui-panel p-5 text-muted" role="status">Loading locations and cameras…</p>
  {:else if loadError}
    <div class="ui-panel grid justify-items-start gap-3 p-5">
      <p class="text-sm text-accent" role="alert">{loadError}</p>
      <button class="ui-button" type="button" onclick={onretry} disabled={loading}>Try again</button>
    </div>
  {:else}
    {#if canManageLocations && canManageCameras && hasRecording !== null}
      <section class="ui-panel overflow-hidden" aria-labelledby="recording-setup-heading">
        <div class="flex flex-wrap items-center justify-between gap-4 bg-[var(--ui-surface-subtle)] px-5 py-5 sm:px-6">
          <div>
            <h2 id="recording-setup-heading" class="text-2xl">{currentStage ? "Set up your first recording" : "Recording setup complete"}</h2>
            <p class="mt-1 text-muted">{currentStage
              ? "Add your location and a fixed camera at its door, then try a short clip."
              : "Open Recordings to check processing and compare the counts with your clip."}</p>
          </div>
          {#if hasCamera}
            <button id="setup-recording-action" class="ui-button ui-button--primary" type="button" onclick={() => onrecordings(!hasRecording)}>
              {hasRecording ? "View recordings" : "Upload a recording"}
            </button>
          {/if}
        </div>
        <ol class="grid divide-y divide-line border-t border-line sm:grid-cols-3 sm:divide-x sm:divide-y-0" aria-label="Recording setup progress">
          {#each steps as step (step.id)}
            <li class="flex items-center gap-3 px-5 py-3 sm:px-6" aria-current={currentStage === step.id ? "step" : undefined}>
              <span class="grid size-7 shrink-0 place-items-center rounded-full border text-sm font-semibold
                {step.done ? 'border-transparent bg-[var(--ui-accent-soft)] text-accent'
                  : currentStage === step.id ? 'border-transparent bg-accent text-accent-ink' : 'border-line bg-panel text-muted'}"
                aria-hidden="true">{step.done ? "✓" : currentStage === step.id ? "●" : "○"}</span>
              <div>
                <p class="text-sm font-semibold">{step.label}</p>
                <p class="text-sm text-muted">{step.done ? "Complete" : currentStage === step.id ? "Up next" : "Pending"}</p>
              </div>
            </li>
          {/each}
        </ol>
        {#if hasCamera && onconnect}
          <div class="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-6">
            <div class="max-w-lg">
              <h3 class="font-semibold">Send future recordings automatically</h3>
              <p class="text-sm text-muted">For scheduled DVR or NVR exports, connect a dedicated folder on a computer there. Use one folder per camera.</p>
            </div>
            <button class="ui-button" type="button" onclick={onconnect}>Connect a folder</button>
          </div>
        {/if}
        <p class="border-t border-line px-5 py-3 text-sm text-muted sm:px-6">Using a DVR or NVR? <a class="ui-link" href="/help#export" target="_blank" rel="noopener">Learn how to export a recording ↗</a></p>
      </section>
    {:else if canViewCameras && canManageCameras && hasCamera}
      <section class="ui-panel flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6" aria-label="Recording setup">
        <p class="text-sm text-muted">{hasRecording === null ? "Recording progress is unavailable. Open Recordings to check your uploads." : "Your cameras are ready for recordings."}</p>
        <button class="ui-button" type="button" onclick={() => onrecordings(false)}>Open recordings</button>
      </section>
    {/if}

    <p class="sr-only" role="status">{feedback}</p>

    <div class="grid items-start gap-4 lg:grid-cols-2">
      {#if canViewLocations}
        <section class="ui-panel grid gap-5 p-5 sm:p-6" aria-labelledby="setup-locations">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="setup-locations" class="text-2xl">Locations</h2>
              <p class="mt-1 text-sm text-muted">Add each building or vehicle. Its type sets the words you see, and its hours decide when footage is expected.</p>
            </div>
            {#if canManageLocations && !showLocationForm}
              <button id="setup-add-location" class="ui-button" type="button" onclick={() => {
                locationForm = true;
                void focusControl("setup-location-name");
              }}>Add location</button>
            {/if}
          </div>
          {#if locations.length}
            <ul class="divide-y divide-line border-y border-line">
              {#each locations as location (location.id)}
                <li class="py-3">
                  {#if editing === location.id}
                    <LocationForm {organizationId} {location} onsaved={changed} oncancel={() => closeEditor(location.id)} />
                  {:else}
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p class="font-semibold">{location.name}</p>
                        <p class="text-sm text-muted">{about(location)}</p>
                      </div>
                      {#if canManageLocations}<button id={`change-${location.id}`} class="ui-link text-sm" type="button" aria-label={`Change ${location.name}`} onclick={() => (editing = location.id)}>Change</button>{/if}
                    </div>
                  {/if}
                </li>
              {/each}
            </ul>
          {:else if !canManageLocations}
            <p class="text-sm text-muted">No locations yet.</p>
          {/if}
          {#if canManageLocations && showLocationForm}
            <LocationForm {organizationId} onsaved={added} oncancel={hasLocation ? () => {
              locationForm = false;
              void focusControl("setup-add-location");
            } : undefined} />
          {/if}
        </section>
      {/if}

      {#if canViewCameras}
        <section class="ui-panel grid gap-5 p-5 sm:p-6" aria-labelledby="setup-cameras">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="setup-cameras" class="text-2xl">Cameras</h2>
              <p class="mt-1 text-sm text-muted">Choose a fixed camera with a clear view of the doorway. Adding a camera labels your uploads. It does not sync footage automatically.</p>
            </div>
            {#if canManageCameras && hasLocation && !showCameraForm}
              <button id="setup-add-camera" class="ui-button" type="button" onclick={() => {
                cameraForm = true;
                void focusControl("setup-camera-name");
              }}>Add camera</button>
            {/if}
          </div>
          {#if cameras.length}
            <ul class="divide-y divide-line border-y border-line">
              {#each cameras as camera (camera.id)}
                <li class="py-3">
                  {#if renaming === camera.id}
                    <CameraNameForm {organizationId} {camera} onsaved={renamed} oncancel={() => closeRename(camera.id)} />
                  {:else}
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p class="font-semibold">{camera.name}</p>
                        <p class="text-sm text-muted">
                          {locations.find((item) => item.id === camera.locationId)?.name ?? "Location"} · {cameraRoles[camera.role as keyof typeof cameraRoles] ?? camera.role}
                          {#if camera.status !== "active"} · Inactive
                          {:else if camera.stream.source === "rtsp"} · {statusLabel(camera.health.status)}
                          {/if}
                        </p>
                      </div>
                      {#if canManageCameras}
                        <div class="flex flex-wrap gap-4">
                          {#if camera.status === "active" && camera.stream.source === "rtsp"}
                            <button class="ui-link text-sm" type="button" onclick={() => ontest(camera.id)}>Test connection</button>
                          {/if}
                          <button id={`rename-${camera.id}`} class="ui-link text-sm" type="button" aria-label={`Rename ${camera.name}`} onclick={() => {
                            renaming = camera.id;
                            void focusControl(`camera-name-${camera.id}`);
                          }}>Rename</button>
                        </div>
                      {/if}
                    </div>
                  {/if}
                </li>
              {/each}
            </ul>
          {:else if !canManageCameras || !hasLocation}
            <p class="rounded-lg bg-[var(--ui-surface-subtle)] p-4 text-sm text-muted">
              {canManageCameras && canManageLocations ? "Add a location first. Then you can add its camera here." : "No cameras yet."}
            </p>
          {/if}

          {#if canManageCameras && hasLocation && showCameraForm}
            <form class="grid gap-4" onsubmit={addCamera} aria-busy={saving === "camera"}>
              <label class="grid gap-2 text-sm font-semibold">
                Camera name
                <input class="ui-field text-base" id="setup-camera-name" placeholder="e.g. Main lobby entrance" bind:value={cameraName} required maxlength="80" readonly={saving === "camera"} />
              </label>
              <label class="grid gap-2 text-sm font-semibold">
                Location
                <select class="ui-field text-base" bind:value={cameraLocation} disabled={saving === "camera"}>
                  {#each activeLocations as location (location.id)}<option value={location.id}>{location.name}</option>{/each}
                </select>
              </label>
              <label class="grid gap-2 text-sm font-semibold">
                Camera role
                <select class="ui-field text-base" bind:value={cameraRole} disabled={saving === "camera"}>
                  {#each Object.entries(cameraRoles) as [role, label] (role)}<option value={role}>{label}</option>{/each}
                </select>
              </label>
              {#if cameraError}<p class="text-sm text-accent" role="alert">{cameraError}</p>{/if}
              <div class="flex flex-wrap gap-2">
                <button class="ui-button ui-button--primary" type="submit" disabled={saving !== null}>{saving === "camera" ? "Saving…" : "Save camera"}</button>
                {#if hasCamera}
                  <button class="ui-button" type="button" disabled={saving === "camera"} onclick={() => {
                    cameraForm = false;
                    cameraError = "";
                    void focusControl("setup-add-camera");
                  }}>Cancel</button>
                {/if}
              </div>
            </form>
          {/if}
        </section>
      {/if}
    </div>
  {/if}
{/if}
