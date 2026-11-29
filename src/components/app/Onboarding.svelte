<script lang="ts">
  let {
    organizationId,
    locations,
    cameras,
    onchanged,
    onrecordings,
  }: {
    organizationId: string;
    locations: Array<{ id: string; name: string; timezone: string }>;
    cameras: Array<{ id: string; name: string; role: string; locationId: string }>;
    onchanged: () => Promise<void> | void;
    onrecordings?: () => void;
  } = $props();

  let step = $state(1);
  let error = $state("");
  let notice = $state("");
  let locationName = $state("");
  let timezone = $state("UTC");
  let hoursStart = $state("08:00");
  let hoursEnd = $state("18:00");
  let cameraName = $state("");
  let cameraRole = $state("entrance");
  let cameraLocation = $state("");

  $effect(() => {
    if (!cameraLocation && locations[0]) cameraLocation = locations[0].id;
  });

  async function send(path: string, method: string, body?: unknown): Promise<boolean> {
    error = "";
    const response = await fetch(path, {
      method,
      headers: body instanceof FormData ? undefined : { "content-type": "application/json" },
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok && response.status !== 422) {
      error = payload.error ?? "Request failed";
      return false;
    }
    if (response.status === 422) notice = payload.items?.[0]?.unsupportedReason ?? "The recording needs a different file";
    return true;
  }

  async function addLocation(event: SubmitEvent) {
    event.preventDefault();
    const ok = await send(`/api/orgs/${organizationId}/locations`, "POST", {
      name: locationName,
      timezone,
      operatingHours: { start: hoursStart, end: hoursEnd },
    });
    if (!ok) return;
    locationName = "";
    notice = "Location saved";
    step = 2;
    await onchanged();
  }

  async function addCamera(event: SubmitEvent) {
    event.preventDefault();
    const key = `recordings/${cameraName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "camera"}`;
    const ok = await send(`/api/orgs/${organizationId}/cameras`, "POST", {
      locationId: cameraLocation,
      name: cameraName,
      role: cameraRole,
      source: "file",
      storageKey: key,
    });
    if (!ok) return;
    cameraName = "";
    notice = "Camera saved";
    await onchanged();
  }

</script>

<section class="flex flex-col gap-4 rounded-2xl border border-line bg-panel p-4">
  <div class="flex items-center justify-between gap-3">
    <h2 class="text-2xl">Set up a location</h2>
    <p class="text-sm text-stone-600">Step {step} of 3</p>
  </div>
  {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
  {#if notice}<p class="text-sm">{notice}</p>{/if}

  {#if step === 1}
    <form class="flex flex-col gap-2" onsubmit={addLocation}>
      <p class="text-sm text-stone-600">Name the place and the hours it is open.</p>
      <input class="rounded-md border border-line px-3 py-2" placeholder="Location name" bind:value={locationName} required />
      <input class="rounded-md border border-line px-3 py-2" placeholder="Timezone" bind:value={timezone} />
      <div class="grid grid-cols-2 gap-2">
        <input class="min-w-0 rounded-md border border-line px-3 py-2" aria-label="Opening time" bind:value={hoursStart} />
        <input class="min-w-0 rounded-md border border-line px-3 py-2" aria-label="Closing time" bind:value={hoursEnd} />
      </div>
      <button class="w-fit rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Save location</button>
      {#if locations.length > 0}
        <button class="w-fit text-sm underline" type="button" onclick={() => (step = 2)}>Use an existing location</button>
      {/if}
    </form>
  {:else if step === 2}
    <form class="flex flex-col gap-2" onsubmit={addCamera}>
      <p class="text-sm text-stone-600">Add a fixed door camera facing the path people walk.</p>
      <select class="rounded-md border border-line px-3 py-2" bind:value={cameraLocation}>
        {#each locations as location (location.id)}
          <option value={location.id}>{location.name}</option>
        {/each}
      </select>
      <input class="rounded-md border border-line px-3 py-2" placeholder="Camera name" bind:value={cameraName} required />
      <select class="rounded-md border border-line px-3 py-2" bind:value={cameraRole}>
        <option value="entrance">entrance</option>
        <option value="exit">exit</option>
        <option value="combined">combined</option>
      </select>
      <button class="w-fit rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Add camera</button>
      {#if cameras.length > 0}
        <button class="w-fit text-sm underline" type="button" onclick={() => (step = 3)}>Continue to recordings</button>
      {/if}
    </form>
  {:else}
    <div class="flex flex-col gap-2">
      <p class="text-sm text-stone-600">Upload a clip in the recording library, then choose Review recording to inspect the movement tracks.</p>
      <button class="w-fit rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="button" onclick={() => onrecordings?.()}>Open recording library</button>
    </div>
  {/if}
</section>
