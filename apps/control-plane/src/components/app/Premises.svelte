<script lang="ts">
  import { tick } from "svelte";
  import type { Snippet } from "svelte";
  import Onboarding from "./Onboarding.svelte";
  import ProcessingDiagnostics from "./ProcessingDiagnostics.svelte";
  import DailyReports from "./DailyReports.svelte";
  import Connections from "./Connections.svelte";
  import Recordings from "./Recordings.svelte";
  import Results from "./Results.svelte";
  import ReportingChat from "./ReportingChat.svelte";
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
    organizationName,
    permissions,
    settings,
    view = $bindable(),
    recordingId = $bindable(),
    onchanged,
    organizationPicker,
    organizationInvite,
    organizationSetup,
  }: {
    organizationId: string;
    organizationName: string;
    permissions: string[];
    settings: Settings | undefined;
    view: "review" | "activity" | "recordings" | "connections" | "reporting" | "setup";
    recordingId: string;
    onchanged: () => Promise<void> | void;
    organizationPicker: Snippet;
    organizationInvite: Snippet;
    organizationSetup: Snippet;
  } = $props();

  const can = (key: string) => permissions.includes(key);

  let error = $state("");
  let notice = $state("");
  let occupancy = $state<Occupancy | null>(null);
  let locations = $state<Location[]>([]);
  const canConnect = $derived(["camera.manage", "camera.view", "apikey.create", "apikey.revoke"].every(can));
  let cameras = $state<Camera[]>([]);
  let camerasLoaded = $state(false);
  let loadingEquipment = $state(true);
  let equipmentError = $state("");
  let hasRecording = $state<boolean | null>(null);
  let categories = $state<Category[]>([]);
  let people = $state<Person[]>([]);
  let events = $state<PersonEvent[]>([]);
  let visits = $state<Visit[]>([]);
  let pipelines = $state<Pipeline[]>([]);
  let videos = $state<VideoSummary[]>([]);
  let showResults = $state(false);
  let uploadRequested = $state(false);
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
    if (can("location.view") || can("camera.view")) tasks.push(loadEquipment());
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
    void reload().catch(() => { error = "Could not load all workspace data."; });
  });

  $effect(() => {
    if (view === "connections" && !canConnect) view = "review";
    if (view === "recordings" && !can("camera.view")) view = "review";
    if (view === "reporting" && !can("analytics.view")) view = "review";
  });

  async function readEquipment<T>(resource: string) {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      const body = await read(`/api/orgs/${organizationId}/${resource}?${query}`) as { items: T[]; nextCursor: string | null } | null;
      if (!body) throw new Error(`Could not load ${resource}.`);
      items.push(...body.items);
      cursor = body.nextCursor;
    } while (cursor);
    return items;
  }

  async function loadEquipment() {
    const tasks: Array<Promise<void>> = [];
    if (can("location.view")) {
      tasks.push(readEquipment<Location>("locations").then((items) => { locations = items; }));
    }
    if (can("camera.view")) {
      tasks.push(readEquipment<Camera>("cameras").then((items) => {
        cameras = items;
        camerasLoaded = true;
      }));
      tasks.push(read(`/api/orgs/${organizationId}/videos?limit=50`).then((body) => {
        const items = (body as { items: VideoSummary[] } | null)?.items;
        if (items) {
          videos = items;
        }
        hasRecording = items ? items.length > 0 : null;
      }).catch(() => { hasRecording = null; }));
    }
    const results = await Promise.allSettled(tasks);
    equipmentError = results.some((result) => result.status === "rejected") ? "Could not load locations and cameras. Try again." : "";
    loadingEquipment = false;
  }

  async function retryEquipment() {
    loadingEquipment = true;
    await loadEquipment();
  }

  async function openSetupRecordings(upload: boolean) {
    uploadRequested = upload;
    view = "recordings";
    await tick();
    window.scrollTo(0, 0);
    if (!upload) document.getElementById("recordings-heading")?.focus();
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

<section class="flex flex-col gap-6 sm:gap-8">
  <div class="flex min-w-0 flex-col gap-x-6 border-b border-line lg:flex-row lg:justify-between">
    <nav class="flex min-w-0 flex-wrap gap-x-4 sm:gap-x-7" aria-label="Workspace">
      <button class="ui-tab" type="button" aria-current={view === "review" ? "page" : undefined} onclick={() => (view = "review")}>Review</button>
      <button class="ui-tab" type="button" aria-current={view === "activity" ? "page" : undefined} onclick={() => (view = "activity")}>Activity</button>
      {#if can("camera.view")}
        <button class="ui-tab" type="button" aria-current={view === "recordings" ? "page" : undefined} onclick={() => (view = "recordings")}>Recordings</button>
      {/if}
      {#if canConnect}
        <button class="ui-tab" type="button" aria-current={view === "connections" ? "page" : undefined} onclick={() => (view = "connections")}>Connections</button>
      {/if}
      {#if can("analytics.view")}
        <button class="ui-tab" type="button" aria-current={view === "reporting" ? "page" : undefined} onclick={() => (view = "reporting")}>Reporting chat</button>
      {/if}
      <button class="ui-tab" type="button" aria-current={view === "setup" ? "page" : undefined} onclick={() => (view = "setup")}>Setup</button>
    </nav>
    <div class="border-t border-line py-2 lg:border-0">
      {@render organizationPicker()}
    </div>
  </div>

  {#if error}
    <p class="text-sm text-accent" role="alert">{error}</p>
  {/if}
  {#if notice}
    <p class="text-sm">{notice}</p>
  {/if}

  {#if canConnect}
    {#key organizationId}
      <Connections {organizationId} {cameras} {locations} visible={view === "connections"}
        onopen={() => view = "connections"} onsetup={() => view = "setup"} onrecordings={() => view = "recordings"} />
    {/key}
  {/if}

  {#if view === "review"}
    <header class="flex flex-wrap items-center justify-between gap-4">
      <h1 class="ui-page-title">Review recording</h1>
      {#if can("camera.view") && can("camera.manage") && cameras.some((camera) => camera.status === "active")}
        <button class="ui-button" type="button" onclick={() => { uploadRequested = true; view = "recordings"; }}>Upload recordings</button>
      {:else if !loadingEquipment && !equipmentError && (can("location.manage") || can("camera.manage")) && !cameras.some((camera) => camera.status === "active")}
        <button class="ui-button ui-button--primary" type="button" onclick={() => (view = "setup")}>Set up recording</button>
      {/if}
    </header>
    <ProcessingDiagnostics {organizationId} bind:recordingId canProcess={can("pipeline.manage")} />
    {#if recordingId && can("event.view")}
      <details id="visit-review" class="ui-panel" bind:open={showResults}>
        <summary class="cursor-pointer px-5 py-4 font-semibold">Visits &amp; identity review</summary>
        {#if showResults}
          <Results {organizationId} videoId={recordingId} {cameras} {people} canCorrect={can("event.correct")} canManageVisits={can("visit.manage")} onchanged={reload} />
        {/if}
      </details>
    {/if}
  {/if}

  {#if view === "reporting" && can("analytics.view")}
    <ReportingChat {organizationId} />
  {/if}

  {#if view === "activity"}
  <h1 class="ui-page-title">Activity</h1>
  {#if can("analytics.view")}
    {#key organizationId}<DailyReports {organizationId} />{/key}
  {/if}
  <h2 class="text-2xl">Today’s activity</h2>
  {#if occupancy}
    <div class="grid gap-3 sm:grid-cols-4">
      <article class="ui-panel p-4">
        <p class="text-sm text-stone-600">On site</p>
        <p class="text-3xl">{occupancy.observed}</p>
        <p class="text-xs text-stone-600">{occupancy.identified} identified</p>
      </article>
      <article class="ui-panel p-4">
        <p class="text-sm text-stone-600">Entries / exits</p>
        <p class="text-3xl">{occupancy.entries} / {occupancy.exits}</p>
      </article>
      <article class="ui-panel p-4">
        <p class="text-sm text-stone-600">Peak</p>
        <p class="text-3xl">{occupancy.peakOccupancy}</p>
      </article>
      <article class="ui-panel p-4">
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
          <li class="flex flex-wrap items-center justify-between gap-2 ui-panel px-4 py-3 text-sm">
            <span>{visitLabel(visit.status)} · {personLabel(visit.personId)}{#if visit.durationSeconds !== null} · {Math.round(visit.durationSeconds / 60)} min{/if}</span>
            {#if videoForVisit(visit)}
              <button class="ui-button" type="button" onclick={() => openResults(videoForVisit(visit) ?? "")}>Review results</button>
            {/if}
          </li>
        {/each}
        {#each attentionEvents as item (item.id)}
          <li class="flex flex-wrap items-center justify-between gap-2 ui-panel px-4 py-3 text-sm">
            <span>{item.eventType} · {personLabel(item.personId)} · identity needs review</span>
            {#if item.videoFileId}
              <button class="ui-button" type="button" onclick={() => openResults(item.videoFileId ?? "")}>Review results</button>
            {:else if can("event.correct")}
              <span class="flex flex-wrap items-center gap-2">
                <select class="ui-field" bind:value={assignPersonId}>
                  <option value="">Unknown</option>
                  {#each people as person (person.id)}
                    <option value={person.id}>{person.displayName}</option>
                  {/each}
                </select>
                <button class="ui-link" type="button" onclick={() => correct(item.id)}>Save identity</button>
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
          <li class="flex flex-wrap items-center justify-between gap-2 ui-panel px-4 py-3 text-sm">
            <span>{video.originalName ?? "Recording"} · {cameraLabel(video.cameraId)}</span>
            <button class="ui-button" type="button" onclick={() => openRecording(video.id)}>Review recording</button>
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
          <li class="ui-panel px-4 py-3 text-sm">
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
      {camerasLoaded}
      {recordingId}
      canUpload={can("camera.manage")}
      canProcess={can("pipeline.manage")}
      canReview={can("event.view")}
      canSetUpCamera={can("location.manage") || can("camera.manage")}
      bind:uploadRequested
      onsetup={() => (view = "setup")}
      onuploaded={() => (hasRecording = true)}
      onchanged={reload}
      onreview={openRecording}
      onopen={openResults}
    />
  {/if}

  {#if view === "setup"}
  <header>
    <h1 id="workspace-setup-heading" class="ui-page-title" tabindex="-1">Hotel setup</h1>
    <p class="mt-1 text-muted">{organizationName}</p>
  </header>
  {@render organizationInvite()}
  <Onboarding {organizationId} {locations} {cameras} {hasRecording}
    canViewLocations={can("location.view")} canViewCameras={can("camera.view")}
    canManageLocations={can("location.manage")} canManageCameras={can("camera.manage")}
    loading={loadingEquipment} loadError={equipmentError} onretry={retryEquipment}
    onlocation={(item) => (locations = [...locations, item])}
    oncamera={(item) => (cameras = [...cameras, item])}
    ontest={testCamera} onconnect={canConnect ? () => view = "connections" : undefined} onrecordings={openSetupRecordings} />
  {@render organizationSetup()}

  {#if can("person.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">People registry</h2>
      <ul class="flex flex-col gap-2">
        {#each people as person (person.id)}
          <li class="ui-panel px-4 py-3 text-sm">
            {person.displayName} · {categories.find((category) => category.id === person.categoryId)?.name ?? "Uncategorized"} · {person.enrollmentStatus}
          </li>
        {:else}
          <li class="text-sm text-stone-600">No people yet.</li>
        {/each}
      </ul>
      {#if can("person.manage")}
        <form class="flex flex-wrap gap-2" onsubmit={addPerson}>
          <input class="ui-field" placeholder="Display name" bind:value={personName} required />
          <select class="ui-field" bind:value={personCategory}>
            {#each categories as category (category.id)}
              <option value={category.id}>{category.name}</option>
            {/each}
          </select>
          <button class="ui-button ui-button--primary" type="submit">Add person</button>
        </form>
      {/if}
    </section>
  {/if}

  {#if can("pipeline.view")}
    <section class="flex flex-col gap-3">
      <h2 class="text-2xl">Pipelines</h2>
      <ul class="flex flex-col gap-2">
        {#each pipelines as pipeline (pipeline.id)}
          <li class="flex items-center justify-between ui-panel px-4 py-3 text-sm">
            <span>{pipeline.name} v{pipeline.version} · {pipeline.status} · {pipeline.versionLabel}</span>
            {#if can("pipeline.manage") && pipeline.status !== "active"}
              <button class="ui-link" type="button" onclick={() => activate(pipeline.id)}>Activate</button>
            {/if}
          </li>
        {:else}
          <li class="text-sm text-stone-600">No pipelines yet.</li>
        {/each}
      </ul>
      {#if can("pipeline.manage")}
        <form class="flex gap-2" onsubmit={addPipeline}>
          <input class="min-w-0 flex-1 ui-field" aria-label="Pipeline name" bind:value={pipelineName} required />
          <button class="ui-button ui-button--primary" type="submit">Add draft</button>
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
          <input class="w-36 ui-field" inputmode="numeric" placeholder="Video days" bind:value={videoDays} />
          <input class="w-36 ui-field" inputmode="numeric" placeholder="Face days" bind:value={faceDays} />
          <input class="w-40 ui-field" inputmode="numeric" placeholder="Embedding days" bind:value={embeddingDays} />
        </div>
        <button class="w-fit ui-button" type="submit">Save settings</button>
      </form>
    </section>
  {/if}
  {/if}
</section>

