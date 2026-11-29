<script lang="ts">
  import { tick } from "svelte";
  import type { Snippet } from "svelte";
  import Onboarding from "./Onboarding.svelte";
  import ProcessingDiagnostics from "./ProcessingDiagnostics.svelte";
  import Recordings from "./Recordings.svelte";
  import Results from "./Results.svelte";
  type Location = { id: string; name: string; timezone: string; status: string; address: string };
  type Camera = {
    id: string;
    name: string;
    role: string;
    status: string;
    locationId: string;
    stream: { source: string; host: string | null; path: string | null; hasCredentials: boolean };
    health: { status: string; detail: string | null };
    zones?: Array<{ kind: string; points: Array<{ x: number; y: number }>; entryDirection?: string | null }>;
  };
  type Category = { id: string; name: string; kind: string };
  type Person = { id: string; displayName: string; categoryId: string | null; status: string; enrollmentStatus: string };
  type PersonEvent = {
    id: string;
    eventType: string;
    personId: string | null;
    sourceTimestamp: string;
    reviewStatus: string;
    identityStatus: string | null;
    videoFileId: string | null;
  };
  type Visit = {
    id: string;
    status: string;
    personId: string | null;
    durationSeconds: number | null;
    entryTimestamp: string | null;
    exitTimestamp: string | null;
    entryEventId: string | null;
    exitEventId: string | null;
  };
  type VideoSummary = {
    id: string;
    originalName: string | null;
    cameraId: string;
    jobs: Array<{ status: string; kind?: string; result: { visitCount: number; eventCount: number } | null }>;
  };
  type Pipeline = { id: string; name: string; version: number; status: string; versionLabel: string };
  type Occupancy = {
    observed: number;
    identified: number;
    entries: number;
    exits: number;
    averageDurationSeconds: number | null;
    peakOccupancy: number;
    needsReview: number;
    incomplete: number;
    byClassification: { staff: number; visitor: number; other: number; unknown: number };
    coverageComplete?: boolean;
    usage: { locations: number; activeCameras: number; people: number };
  };
  type Settings = {
    biometricProcessing?: boolean;
    retention?: { videoDays: number | null; faceImageDays: number | null; embeddingDays: number | null };
  };

  let {
    organizationId,
    permissions,
    settings,
    view = $bindable(),
    recordingId = $bindable(),
    onchanged,
    organizationSetup,
  }: {
    organizationId: string;
    permissions: string[];
    settings: Settings | undefined;
    view: "review" | "activity" | "recordings" | "setup";
    recordingId: string;
    onchanged: () => Promise<void> | void;
    organizationSetup: Snippet;
  } = $props();

  const can = (key: string) => permissions.includes(key);
  const roles = ["entrance", "exit", "combined", "internal", "restricted", "occupancy"];

  let error = $state("");
  let notice = $state("");
  let occupancy = $state<Occupancy | null>(null);
  let locations = $state<Location[]>([]);
  let cameras = $state<Camera[]>([]);
  let categories = $state<Category[]>([]);
  let people = $state<Person[]>([]);
  let events = $state<PersonEvent[]>([]);
  let visits = $state<Visit[]>([]);
  let pipelines = $state<Pipeline[]>([]);
  let videos = $state<VideoSummary[]>([]);
  let showResults = $state(false);
  type CoverageCamera = {
    cameraId: string;
    name: string;
    gaps: Array<{ start: string; end: string }>;
    failed: number;
    unsupported: number;
    backlog: number;
    processed: number;
    lastSuccess: string | null;
  };
  let coverage = $state<{ complete: boolean; cameras: CoverageCamera[] } | null>(null);

  let locationName = $state("");
  let locationZone = $state("UTC");
  let cameraName = $state("");
  let cameraLocation = $state("");
  let cameraRole = $state("entrance");
  let personName = $state("");
  let personCategory = $state("");
  let assignPersonId = $state("");
  let pipelineName = $state("Gate entry");
  let biometric = $state(false);
  let videoDays = $state("");
  let faceDays = $state("");
  let embeddingDays = $state("");

  function field(value: number | null | undefined): string {
    return value === null || value === undefined ? "" : String(value);
  }

  async function read(path: string): Promise<unknown> {
    const response = await fetch(path);
    if (!response.ok) return null;
    return response.json();
  }

  async function send(path: string, method: string, body?: unknown): Promise<boolean> {
    error = "";
    notice = "";
    const response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      error = payload.error ?? "Request failed";
      return false;
    }
    return true;
  }

  async function reload() {
    const tasks: Array<Promise<void>> = [];
    if (can("analytics.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/analytics/occupancy`).then((body) => {
          occupancy = (body as Occupancy | null) ?? null;
        }),
      );
    }
    if (can("location.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/locations`).then((body) => {
          locations = ((body as { items?: Location[] } | null)?.items ?? []);
          if (!cameraLocation && locations[0]) cameraLocation = locations[0].id;
        }),
      );
    }
    if (can("camera.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/cameras`).then((body) => {
          cameras = (body as { items?: Camera[] } | null)?.items ?? [];
        }),
      );
      tasks.push(
        read(`/api/orgs/${organizationId}/videos?limit=50`).then((body) => {
          videos = (body as { items?: VideoSummary[] } | null)?.items ?? [];
        }),
      );
    }
    if (can("person.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/categories`).then((body) => {
          categories = (body as { items?: Category[] } | null)?.items ?? [];
          if (!personCategory && categories[0]) personCategory = categories[0].id;
        }),
      );
      tasks.push(
        read(`/api/orgs/${organizationId}/people`).then((body) => {
          people = (body as { items?: Person[] } | null)?.items ?? [];
        }),
      );
    }
    if (can("event.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/events?limit=50`).then((body) => {
          events = (body as { items?: PersonEvent[] } | null)?.items ?? [];
        }),
      );
    }
    if (can("visit.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/visits?limit=50`).then((body) => {
          visits = (body as { items?: Visit[] } | null)?.items ?? [];
        }),
      );
    }
    if (can("analytics.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/analytics/coverage`).then((body) => {
          coverage = (body as { complete: boolean; cameras: CoverageCamera[] } | null) ?? null;
        }),
      );
    }
    if (can("pipeline.view")) {
      tasks.push(
        read(`/api/orgs/${organizationId}/pipelines`).then((body) => {
          pipelines = (body as { items?: Pipeline[] } | null)?.items ?? [];
        }),
      );
    }
    await Promise.all(tasks);
  }

  $effect(() => {
    void organizationId;
    biometric = settings?.biometricProcessing === true;
    videoDays = field(settings?.retention?.videoDays);
    faceDays = field(settings?.retention?.faceImageDays);
    embeddingDays = field(settings?.retention?.embeddingDays);
  });

  $effect(() => {
    void organizationId;
    void permissions.join("|");
    void reload();
  });

  $effect(() => {
    if (view === "recordings" && !can("camera.view")) view = "review";
  });

  async function addLocation(event: SubmitEvent) {
    event.preventDefault();
    const ok = await send(`/api/orgs/${organizationId}/locations`, "POST", {
      name: locationName,
      timezone: locationZone || "UTC",
    });
    if (!ok) return;
    locationName = "";
    await reload();
  }

  async function addCamera(event: SubmitEvent) {
    event.preventDefault();
    const ok = await send(`/api/orgs/${organizationId}/cameras`, "POST", {
      locationId: cameraLocation,
      name: cameraName,
      role: cameraRole,
      source: "file",
      storageKey: `recordings/${cameraName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "camera"}`,
    });
    if (!ok) return;
    cameraName = "";
    await reload();
  }

  async function testCamera(id: string) {
    const ok = await send(`/api/orgs/${organizationId}/cameras/${id}/test-connection`, "POST");
    if (!ok) return;
    notice = "Camera check finished";
    await reload();
  }

  async function addPerson(event: SubmitEvent) {
    event.preventDefault();
    const ok = await send(`/api/orgs/${organizationId}/people`, "POST", {
      displayName: personName,
      categoryId: personCategory || null,
    });
    if (!ok) return;
    personName = "";
    await reload();
  }

  async function correct(eventId: string) {
    const ok = await send(`/api/orgs/${organizationId}/events/${eventId}/correct`, "POST", {
      personId: assignPersonId || null,
      note: "Corrected from the workspace",
    });
    if (!ok) return;
    await reload();
  }

  async function saveSettings(event: SubmitEvent) {
    event.preventDefault();
    const days = (value: string) => (value.trim() === "" ? null : Number(value));
    const ok = await send(`/api/orgs/${organizationId}`, "PATCH", {
      settings: {
        biometricProcessing: biometric,
        retention: {
          videoDays: days(videoDays),
          faceImageDays: days(faceDays),
          embeddingDays: days(embeddingDays),
        },
      },
    });
    if (!ok) return;
    notice = "Organization settings saved";
    await onchanged();
  }

  async function addPipeline(event: SubmitEvent) {
    event.preventDefault();
    const ok = await send(`/api/orgs/${organizationId}/pipelines`, "POST", {
      name: pipelineName,
      configuration: {
        stages: [
          { id: "detect", module: "person_detection", strategy: "single", provider: "scripted" },
          { id: "track", module: "person_tracking", strategy: "single", dependsOn: ["detect"] },
          { id: "direction", module: "direction_detection", strategy: "single", dependsOn: ["track"] },
          { id: "events", module: "event_generation", strategy: "single", dependsOn: ["direction"] },
        ],
      },
    });
    if (!ok) return;
    await reload();
  }

  async function activate(id: string) {
    const ok = await send(`/api/orgs/${organizationId}/pipelines/${id}/activate`, "POST");
    if (!ok) return;
    await reload();
  }

  function personLabel(id: string | null): string {
    if (!id) return "Unknown";
    return people.find((person) => person.id === id)?.displayName ?? "Known person";
  }

  const processed = $derived([...videos].reverse().filter((video) => video.jobs.some((job) => job.status === "completed")));
  const attentionVisits = $derived(
    visits.filter((visit) => visit.status === "needs_review" || visit.status === "incomplete" || (visit.status === "open" && visit.exitTimestamp === null)),
  );
  const attentionEvents = $derived(
    events.filter((event) => event.identityStatus === "ambiguous" || event.identityStatus === "pending_review" || event.reviewStatus === "pending_review"),
  );

  function videoForVisit(visit: Visit): string | null {
    const entry = events.find((event) => event.id === visit.entryEventId);
    const exit = events.find((event) => event.id === visit.exitEventId);
    return entry?.videoFileId ?? exit?.videoFileId ?? null;
  }

  function cameraLabel(id: string): string {
    return cameras.find((camera) => camera.id === id)?.name ?? "Camera";
  }

  async function openRecording(id: string) {
    recordingId = id;
    showResults = false;
    view = "review";
    await tick();
    window.scrollTo(0, 0);
    document.getElementById("recording-picker")?.focus({ preventScroll: true });
  }

  async function openResults(id: string) {
    recordingId = id;
    showResults = true;
    view = "review";
    await tick();
    const review = document.getElementById("visit-review");
    review?.scrollIntoView({ block: "start" });
    review?.querySelector("summary")?.focus({ preventScroll: true });
  }

  function visitLabel(status: string): string {
    if (status === "needs_review") return "Needs review";
    if (status === "incomplete") return "Incomplete";
    if (status === "open") return "Still on site";
    return status;
  }
</script>

<section class="flex flex-col gap-5">
  {#if error}
    <p class="text-sm text-accent" role="alert">{error}</p>
  {/if}
  {#if notice}
    <p class="text-sm">{notice}</p>
  {/if}

  <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line">
    <nav class="dashboard-nav flex flex-wrap gap-x-3 sm:gap-x-7" aria-label="Dashboard">
      <button type="button" aria-current={view === "review" ? "page" : undefined} onclick={() => (view = "review")}>Review recording</button>
      <button type="button" aria-current={view === "activity" ? "page" : undefined} onclick={() => (view = "activity")}>Activity</button>
      {#if can("camera.view")}
        <button type="button" aria-current={view === "recordings" ? "page" : undefined} onclick={() => (view = "recordings")}>Recording library</button>
      {/if}
      <button type="button" aria-current={view === "setup" ? "page" : undefined} onclick={() => (view = "setup")}>Setup</button>
    </nav>
    {#if view === "review" && can("camera.manage") && cameras.length}
      <button class="mb-1.5 ml-auto min-h-9 rounded-lg border border-line bg-panel px-4 text-sm font-semibold hover:border-accent hover:text-accent" type="button" onclick={() => (view = "recordings")}>Upload recording</button>
    {/if}
  </div>

  {#if view === "review"}
    <ProcessingDiagnostics {organizationId} bind:recordingId canProcess={can("pipeline.manage")} />
    {#if recordingId && can("event.view")}
      <details id="visit-review" class="rounded-2xl border border-line bg-panel" bind:open={showResults}>
        <summary class="cursor-pointer px-5 py-4 font-semibold">Visits &amp; identity review</summary>
        {#if showResults}
          <Results {organizationId} videoId={recordingId} {cameras} {people} canCorrect={can("event.correct")} canManageVisits={can("visit.manage")} onchanged={reload} />
        {/if}
      </details>
    {/if}
  {/if}

  {#if view === "activity"}
  <h2 class="text-2xl">Today’s activity</h2>
  {#if occupancy}
    <div class="grid gap-3 sm:grid-cols-4">
      <article class="rounded-2xl border border-line bg-panel p-4">
        <p class="text-sm text-stone-600">On site</p>
        <p class="text-3xl">{occupancy.observed}</p>
        <p class="text-xs text-stone-600">{occupancy.identified} identified</p>
      </article>
      <article class="rounded-2xl border border-line bg-panel p-4">
        <p class="text-sm text-stone-600">Entries / exits</p>
        <p class="text-3xl">{occupancy.entries} / {occupancy.exits}</p>
      </article>
      <article class="rounded-2xl border border-line bg-panel p-4">
        <p class="text-sm text-stone-600">Peak</p>
        <p class="text-3xl">{occupancy.peakOccupancy}</p>
      </article>
      <article class="rounded-2xl border border-line bg-panel p-4">
        <p class="text-sm text-stone-600">Needs review</p>
        <p class="text-3xl">{occupancy.needsReview + occupancy.incomplete}</p>
      </article>
    </div>
    <p class="text-sm text-stone-600">
      Staff {occupancy.byClassification.staff} · visitors {occupancy.byClassification.visitor} · other {occupancy.byClassification.other} · unknown {occupancy.byClassification.unknown}.
      {occupancy.usage.activeCameras} active cameras across {occupancy.usage.locations} locations.
      {#if occupancy.coverageComplete === false}
        Visit counts omit periods where a recording is missing.
      {/if}
    </p>
  {/if}

  {#if can("event.view") || can("visit.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Needs review</h2>
      <ul class="flex flex-col gap-2">
        {#each attentionVisits as visit (visit.id)}
          <li class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            <span>{visitLabel(visit.status)} · {personLabel(visit.personId)}{#if visit.durationSeconds !== null} · {Math.round(visit.durationSeconds / 60)} min{/if}</span>
            {#if videoForVisit(visit)}
              <button class="rounded-full border border-line px-4 py-2" type="button" onclick={() => openResults(videoForVisit(visit) ?? "")}>Review results</button>
            {/if}
          </li>
        {/each}
        {#each attentionEvents as item (item.id)}
          <li class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            <span>{item.eventType} · {personLabel(item.personId)} · identity needs review</span>
            {#if item.videoFileId}
              <button class="rounded-full border border-line px-4 py-2" type="button" onclick={() => openResults(item.videoFileId ?? "")}>Review results</button>
            {:else if can("event.correct")}
              <span class="flex flex-wrap items-center gap-2">
                <select class="rounded-md border border-line px-3 py-2" bind:value={assignPersonId}>
                  <option value="">Unknown</option>
                  {#each people as person (person.id)}
                    <option value={person.id}>{person.displayName}</option>
                  {/each}
                </select>
                <button class="underline" type="button" onclick={() => correct(item.id)}>Save identity</button>
              </span>
            {/if}
          </li>
        {/each}
        {#if attentionVisits.length === 0 && attentionEvents.length === 0}
          <li class="text-sm text-stone-600">Nothing is waiting for review.</li>
        {/if}
      </ul>
    </section>
  {/if}

  {#if can("camera.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Processed recordings</h2>
      <ul class="flex flex-col gap-2">
        {#each processed.slice(0, 5) as video (video.id)}
          <li class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            <span>{video.originalName ?? "Recording"} · {cameraLabel(video.cameraId)}</span>
            <button class="rounded-full border border-line px-4 py-2" type="button" onclick={() => openRecording(video.id)}>Review recording</button>
          </li>
        {:else}
          <li class="text-sm text-stone-600">Process a recording to see visits and the people who crossed the line.</li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if coverage}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Recording coverage</h2>
      <ul class="flex flex-col gap-2">
        {#each coverage.cameras as camera (camera.cameraId)}
          <li class="rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            {camera.name} · processed {camera.processed} · failed {camera.failed} · unsupported {camera.unsupported} · waiting {camera.backlog}
            {#if camera.gaps.length > 0}
              · {camera.gaps.length} gap{camera.gaps.length === 1 ? "" : "s"}
            {/if}
            {#if camera.lastSuccess}
              · last success {camera.lastSuccess}
            {/if}
          </li>
        {:else}
          <li class="text-sm text-stone-600">No cameras yet.</li>
        {/each}
      </ul>
    </section>
  {/if}
  {/if}

  {#if view === "recordings" && can("camera.view")}
    <Recordings
      organizationId={organizationId}
      {cameras}
      canUpload={can("camera.manage")}
      canProcess={can("pipeline.manage")}
      canReview={can("event.view")}
      onchanged={reload}
      onreview={openRecording}
      onopen={openResults}
    />
  {/if}

  {#if view === "setup"}
  {#if can("location.manage")}
    <Onboarding organizationId={organizationId} locations={locations} cameras={cameras} onchanged={reload} onrecordings={() => (view = "recordings")} />
  {/if}

  {#if can("location.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Locations</h2>
      <ul class="flex flex-col gap-2">
        {#each locations as location (location.id)}
          <li class="rounded-xl border border-line bg-panel px-4 py-3 text-sm">{location.name} · {location.timezone} · {location.status}</li>
        {:else}
          <li class="text-sm text-stone-600">No locations yet.</li>
        {/each}
      </ul>
      {#if can("location.manage")}
        <form class="flex flex-wrap gap-2" onsubmit={addLocation}>
          <input class="rounded-md border border-line px-3 py-2" placeholder="Location name" bind:value={locationName} required />
          <input class="rounded-md border border-line px-3 py-2" placeholder="Timezone" bind:value={locationZone} />
          <button class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Add location</button>
        </form>
      {/if}
    </section>
  {/if}

  {#if can("camera.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Cameras</h2>
      <ul class="flex flex-col gap-2">
        {#each cameras as camera (camera.id)}
          <li class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            <span>{camera.name} · {camera.role} · {camera.health.status}{camera.stream.hasCredentials ? " · credentials stored" : ""}</span>
            {#if can("camera.manage") && camera.status === "active"}
              <button class="underline" type="button" onclick={() => testCamera(camera.id)}>Test connection</button>
            {/if}
          </li>
        {:else}
          <li class="text-sm text-stone-600">No cameras yet.</li>
        {/each}
      </ul>
      {#if can("camera.manage")}
        <form class="flex flex-col gap-2" onsubmit={addCamera}>
          <div class="flex flex-wrap gap-2">
            <select class="rounded-md border border-line px-3 py-2" bind:value={cameraLocation}>
              {#each locations as location (location.id)}
                <option value={location.id}>{location.name}</option>
              {/each}
            </select>
            <input class="rounded-md border border-line px-3 py-2" placeholder="Camera name" bind:value={cameraName} required />
            <select class="rounded-md border border-line px-3 py-2" bind:value={cameraRole}>
              {#each roles as role (role)}
                <option value={role}>{role}</option>
              {/each}
            </select>
          </div>
          <button class="w-fit rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Add camera</button>
        </form>
      {/if}
    </section>
  {/if}

  {#if can("person.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">People registry</h2>
      <ul class="flex flex-col gap-2">
        {#each people as person (person.id)}
          <li class="rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            {person.displayName} · {categories.find((category) => category.id === person.categoryId)?.name ?? "Uncategorized"} · {person.enrollmentStatus}
          </li>
        {:else}
          <li class="text-sm text-stone-600">No people yet.</li>
        {/each}
      </ul>
      {#if can("person.manage")}
        <form class="flex flex-wrap gap-2" onsubmit={addPerson}>
          <input class="rounded-md border border-line px-3 py-2" placeholder="Display name" bind:value={personName} required />
          <select class="rounded-md border border-line px-3 py-2" bind:value={personCategory}>
            {#each categories as category (category.id)}
              <option value={category.id}>{category.name}</option>
            {/each}
          </select>
          <button class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Add person</button>
        </form>
      {/if}
    </section>
  {/if}

  {#if can("pipeline.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Pipelines</h2>
      <ul class="flex flex-col gap-2">
        {#each pipelines as pipeline (pipeline.id)}
          <li class="flex items-center justify-between rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            <span>{pipeline.name} v{pipeline.version} · {pipeline.status} · {pipeline.versionLabel}</span>
            {#if can("pipeline.manage") && pipeline.status !== "active"}
              <button class="underline" type="button" onclick={() => activate(pipeline.id)}>Activate</button>
            {/if}
          </li>
        {:else}
          <li class="text-sm text-stone-600">No pipelines yet.</li>
        {/each}
      </ul>
      {#if can("pipeline.manage")}
        <form class="flex gap-2" onsubmit={addPipeline}>
          <input class="min-w-0 flex-1 rounded-md border border-line px-3 py-2" aria-label="Pipeline name" bind:value={pipelineName} required />
          <button class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Add draft</button>
        </form>
      {/if}
    </section>
  {/if}

  {#if can("org.manage")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Retention and biometrics</h2>
      <form class="flex flex-col gap-3" onsubmit={saveSettings}>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={biometric} />
          Allow biometric processing for this organization
        </label>
        <div class="flex flex-wrap gap-2">
          <input class="w-36 rounded-md border border-line px-3 py-2" inputmode="numeric" placeholder="Video days" bind:value={videoDays} />
          <input class="w-36 rounded-md border border-line px-3 py-2" inputmode="numeric" placeholder="Face days" bind:value={faceDays} />
          <input class="w-40 rounded-md border border-line px-3 py-2" inputmode="numeric" placeholder="Embedding days" bind:value={embeddingDays} />
        </div>
        <button class="w-fit rounded-full border border-line px-4 py-2 text-sm" type="submit">Save settings</button>
      </form>
    </section>
  {/if}
  {@render organizationSetup()}
  {/if}
</section>

<style>
  .dashboard-nav button {
    min-height: 44px;
    border-bottom: 2px solid transparent;
    color: var(--color-stone-600);
    font-size: 0.875rem;
    font-weight: 600;
  }

  .dashboard-nav button:hover,
  .dashboard-nav button[aria-current] {
    color: var(--color-accent);
  }

  .dashboard-nav button[aria-current] {
    border-bottom-color: var(--color-accent);
  }
</style>
