<script lang="ts">
  import { onMount, tick } from "svelte";

  type Location = { id: string; name: string; timezone: string; status: string; address: string };
  type Camera = {
    id: string;
    name: string;
    role: string;
    status: string;
    locationId: string;
    stream: { source: string; host: string | null; path: string | null; hasCredentials: boolean };
    health: { status: string };
  };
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
  let locationName = $state("");
  let timezone = $state("UTC");
  let zones = $state(["UTC"]);
  let useHours = $state(false);
  let hoursStart = $state("08:00");
  let hoursEnd = $state("18:00");
  let cameraName = $state("");
  let cameraRole = $state<keyof typeof cameraRoles>("entrance");
  let cameraLocation = $state("");
  let saving = $state<Stage | null>(null);
  let locationError = $state("");
  let cameraError = $state("");
  let feedback = $state("");

  const activeLocations = $derived(locations.filter((item) => item.status === "active"));
  const hasLocation = $derived(activeLocations.length > 0);
  const hasCamera = $derived(cameras.some((item) => item.status === "active"));
  const showLocationForm = $derived(locationForm ?? !hasLocation);
  const showCameraForm = $derived(cameraForm ?? !hasCamera);
  const currentStage = $derived<Stage | null>(!hasLocation && !hasCamera ? "location" : !hasCamera ? "camera" : hasRecording === false ? "recording" : null);
  const steps = $derived([
    { id: "location", label: "Add your property", done: hasLocation || hasCamera },
    { id: "camera", label: "Add a camera", done: hasCamera },
    { id: "recording", label: "Upload a recording", done: hasRecording === true },
  ]);

  onMount(() => {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    zones = [...new Set(["UTC", timezone, ...(Intl.supportedValuesOf?.("timeZone") ?? [])])];
  });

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

  async function addLocation(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    feedback = "";
    locationError = "";
    if (!locationName.trim()) {
      locationError = "Enter a location name.";
      return;
    }
    saving = "location";
    try {
      const location = await create<Location>("locations", "location", {
        name: locationName.trim(),
        timezone,
        ...(useHours ? { operatingHours: { start: hoursStart, end: hoursEnd } } : {}),
      });
      const firstLocation = !hasLocation;
      onlocation(location);
      if (firstLocation) cameraLocation = location.id;
      feedback = `${location.name} was added.`;
      locationName = "";
      useHours = false;
      locationForm = false;
      await focusControl(firstLocation && canManageCameras && !hasCamera ? "setup-camera-name" : "setup-add-location");
    } catch (reason) {
      locationError = reason instanceof Error ? reason.message : "Could not save the location.";
    } finally {
      saving = null;
    }
  }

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
            <h2 id="recording-setup-heading" class="text-2xl">{currentStage ? "Set up your first hotel recording" : "Recording setup complete"}</h2>
            <p class="mt-1 text-muted">{currentStage
              ? "Add your property and a fixed entrance camera, then try a short clip."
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
              <p class="text-sm text-muted">For scheduled DVR or NVR exports, connect a dedicated folder on a hotel computer. Use one folder per camera.</p>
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
              <p class="mt-1 text-sm text-muted">Add each hotel as a location. Check its local time zone and opening hours.</p>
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
                  <p class="font-semibold">{location.name}</p>
                  <p class="text-sm text-muted">{location.timezone.replaceAll("_", " ")}{location.status !== "active" ? " · Inactive" : ""}</p>
                </li>
              {/each}
            </ul>
          {:else if !canManageLocations}
            <p class="text-sm text-muted">No locations yet.</p>
          {/if}
          {#if canManageLocations && showLocationForm}
            <form class="grid gap-4" onsubmit={addLocation} aria-busy={saving === "location"}>
              <label class="grid gap-2 text-sm font-semibold">
                Location name
                <input class="ui-field text-base" id="setup-location-name" placeholder="e.g. Grand Plaza Midtown" bind:value={locationName} required maxlength="80" readonly={saving === "location"} />
              </label>
              <label class="grid gap-2 text-sm font-semibold">
                Time zone
                <select class="ui-field text-base" bind:value={timezone} disabled={saving === "location"}>
                  {#each zones as zone (zone)}<option value={zone}>{zone.replaceAll("_", " ").replaceAll("/", " / ")}</option>{/each}
                </select>
              </label>
              <label class="flex min-h-8 items-center gap-2 text-sm font-semibold">
                <input type="checkbox" bind:checked={useHours} disabled={saving === "location"} />
                Set operating hours
              </label>
              {#if useHours}
                <div class="grid gap-3 sm:grid-cols-2">
                  <label class="grid gap-2 text-sm font-semibold">Opening time
                    <input class="ui-field text-base" type="time" bind:value={hoursStart} required readonly={saving === "location"} />
                  </label>
                  <label class="grid gap-2 text-sm font-semibold">Closing time
                    <input class="ui-field text-base" type="time" bind:value={hoursEnd} required readonly={saving === "location"} />
                  </label>
                </div>
              {/if}
              {#if locationError}<p class="text-sm text-accent" role="alert">{locationError}</p>{/if}
              <div class="flex flex-wrap gap-2">
                <button class="ui-button ui-button--primary" type="submit" disabled={saving !== null}>{saving === "location" ? "Saving…" : "Save location"}</button>
                {#if hasLocation}
                  <button class="ui-button" type="button" disabled={saving === "location"} onclick={() => {
                    locationForm = false;
                    locationError = "";
                    void focusControl("setup-add-location");
                  }}>Cancel</button>
                {/if}
              </div>
            </form>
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
                <li class="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div>
                    <p class="font-semibold">{camera.name}</p>
                    <p class="text-sm text-muted">
                      {locations.find((item) => item.id === camera.locationId)?.name ?? "Location"} · {cameraRoles[camera.role as keyof typeof cameraRoles] ?? camera.role}
                      {#if camera.status !== "active"} · Inactive
                      {:else if camera.stream.source === "rtsp"} · {statusLabel(camera.health.status)}
                      {/if}
                    </p>
                  </div>
                  {#if canManageCameras && camera.status === "active" && camera.stream.source === "rtsp"}
                    <button class="ui-link text-sm" type="button" onclick={() => ontest(camera.id)}>Test connection</button>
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
