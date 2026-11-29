<script lang="ts">
  type Camera = { id: string; name: string };
  type Person = { id: string; displayName: string };
  type Finding = { id: string; kind: string; reason: string; visitId: string | null; eventId: string | null };
  type ResultEvent = {
    id: string;
    eventType: string;
    personId: string | null;
    sourceTimestamp: string;
    confidence: number;
    reviewStatus: string;
    identityStatus: string | null;
    cameraId: string;
  };
  type ResultVisit = {
    id: string;
    status: string;
    personId: string | null;
    durationSeconds: number | null;
    entryTimestamp: string | null;
    exitTimestamp: string | null;
    entryEventId: string | null;
    exitEventId: string | null;
  };
  type Payload = {
    recording: {
      id: string;
      originalName: string | null;
      cameraId: string;
      pipelineVersion: string | null;
      processingStatus: string;
      rerun: "running" | "failed" | null;
      error: string | null;
    };
    summary: { frames: number; tracks: number; crossings: number; events: number; visits: number; findings: number };
    events: ResultEvent[];
    visits: ResultVisit[];
    findings: Finding[];
  };

  let {
    organizationId,
    videoId,
    cameras,
    people,
    canCorrect,
    canManageVisits,
    onchanged,
  }: {
    organizationId: string;
    videoId: string;
    cameras: Camera[];
    people: Person[];
    canCorrect: boolean;
    canManageVisits: boolean;
    onchanged: () => Promise<void> | void;
  } = $props();

  let payload = $state<Payload | null>(null);
  let error = $state("");
  let notice = $state("");
  let busy = $state("");
  let choices = $state<Record<string, string>>({});
  let requestId = 0;

  const cameraName = (id: string) => cameras.find((camera) => camera.id === id)?.name ?? "Camera";

  $effect(() => {
    void organizationId;
    void videoId;
    choices = {};
    notice = "";
    payload = null;
    if (!videoId) return;
    void load(videoId);
  });

  async function load(id: string) {
    const token = ++requestId;
    error = "";
    const response = await fetch(`/api/orgs/${organizationId}/videos/${encodeURIComponent(id)}/results`).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (token !== requestId) return;
    if (!response?.ok) {
      payload = null;
      error = body?.error ?? "Could not load results";
      return;
    }
    payload = body as Payload;
  }

  function personLabel(id: string | null): string {
    if (!id) return "Unknown";
    return people.find((person) => person.id === id)?.displayName ?? "Known person";
  }

  function choice(id: string, current: string | null): string {
    return choices[id] ?? current ?? "";
  }

  function setChoice(id: string, value: string) {
    choices = { ...choices, [id]: value };
  }

  async function saveEvent(eventId: string) {
    if (busy) return;
    busy = eventId;
    error = "";
    notice = "";
    const response = await fetch(`/api/orgs/${organizationId}/events/${eventId}/correct`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ personId: choice(eventId, null) || null, note: "Confirmed while reviewing the recording" }),
    });
    const body = await response.json().catch(() => ({}));
    busy = "";
    if (!response.ok) {
      error = body.error ?? "Could not save the identity";
      return;
    }
    notice = "Identity saved";
    await load(videoId);
    await onchanged();
  }

  async function saveVisit(visitId: string) {
    if (busy) return;
    busy = visitId;
    error = "";
    notice = "";
    const response = await fetch(`/api/orgs/${organizationId}/visits/${visitId}/correct`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ personId: choice(visitId, null) || null, note: "Confirmed while reviewing the recording" }),
    });
    const body = await response.json().catch(() => ({}));
    busy = "";
    if (!response.ok) {
      error = body.error ?? "Could not save the visit";
      return;
    }
    notice = "Visit saved";
    await load(videoId);
    await onchanged();
  }

  function selectedValue(event: Event): string {
    const target = event.currentTarget;
    return target instanceof HTMLSelectElement ? target.value : "";
  }

  function when(value: string | null): string {
    if (!value) return "Missing";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Missing";
    return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function duration(seconds: number | null): string {
    if (seconds === null) return "Duration unknown";
    if (seconds < 90) return `${Math.round(seconds)} seconds`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 90) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
  }

  function visitLabel(status: string): string {
    if (status === "needs_review") return "Needs review";
    if (status === "incomplete") return "Incomplete";
    if (status === "open") return "Still on site";
    if (status === "closed") return "Closed";
    if (status === "manually_corrected") return "Corrected";
    return status;
  }

  function eventLabel(event: ResultEvent): string {
    const action = event.eventType === "entered" ? "Entered" : "Exited";
    if (event.identityStatus === "pending_review" || event.identityStatus === "ambiguous" || event.reviewStatus === "pending_review") {
      return `${action} · identity needs review`;
    }
    if (event.reviewStatus === "corrected") return `${action} · confirmed`;
    return action;
  }

  function findingLabel(kind: string): string {
    if (kind === "uncertain_match") return "Uncertain match";
    if (kind === "missing_event") return "Missing entrance or exit";
    return kind;
  }

  function percent(value: number): string {
    return `${Math.round(value * 100)}%`;
  }
</script>

<section class="flex flex-col gap-4 border-t border-line p-4 sm:p-5">
  {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
  {#if notice}<p class="text-sm" role="status">{notice}</p>{/if}

  {#if !payload && !error}
    <p class="text-sm text-stone-600" role="status">Loading results…</p>
  {:else if payload}
    <article class="flex flex-col gap-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 class="text-xl">{payload.recording.originalName ?? "Recording"}</h3>
          <p class="text-sm text-stone-600">
            {cameraName(payload.recording.cameraId)}
            {#if payload.recording.pipelineVersion}· {payload.recording.pipelineVersion}{/if}
          </p>
        </div>
      </div>

      {#if payload.recording.rerun === "running"}
        <p class="text-sm text-stone-600">A new run is in progress. These are the last finished results.</p>
      {:else if payload.recording.rerun === "failed"}
        <p class="text-sm text-accent" role="alert">A newer run failed. These are the last finished results.</p>
      {:else if payload.recording.processingStatus === "running"}
        <p class="text-sm text-stone-600">Processing is still running. Visits and people appear here when the run finishes.</p>
      {:else if payload.recording.processingStatus === "failed"}
        <p class="text-sm text-accent" role="alert">{payload.recording.error ?? "Processing failed before it could write results."}</p>
      {:else if payload.recording.processingStatus === "none"}
        <p class="text-sm text-stone-600">This recording has not been processed.</p>
      {/if}

      <div class="grid gap-3 sm:grid-cols-3">
        <p class="rounded-xl border border-line px-3 py-2 text-sm"><span class="block text-stone-600">Crossings</span>{payload.summary.crossings}</p>
        <p class="rounded-xl border border-line px-3 py-2 text-sm"><span class="block text-stone-600">Visits</span>{payload.summary.visits}</p>
        <p class="rounded-xl border border-line px-3 py-2 text-sm"><span class="block text-stone-600">To review</span>{payload.summary.findings}</p>
      </div>
      <p class="text-sm text-stone-600">
        {payload.summary.frames} frames sampled · {payload.summary.tracks} tracks · {payload.summary.events} entrance and exit events.
      </p>

      <div class="flex flex-col gap-2">
        <h3 class="text-lg">Needs a look</h3>
        <ul class="flex flex-col gap-2">
          {#each payload.findings as finding (finding.id)}
            <li class="rounded-xl border border-line px-4 py-3 text-sm">
              <span class="font-semibold">{findingLabel(finding.kind)}</span>
              <span class="text-stone-600"> · {finding.reason}</span>
            </li>
          {:else}
            <li class="text-sm text-stone-600">Nothing in this recording is waiting for review.</li>
          {/each}
        </ul>
      </div>

      <div class="flex flex-col gap-2">
        <h3 class="text-lg">Visits</h3>
        <ul class="flex flex-col gap-2">
          {#each payload.visits as visit (visit.id)}
            <li class="flex flex-col gap-2 rounded-xl border border-line px-4 py-3 text-sm">
              <span>
                {visitLabel(visit.status)} · {personLabel(visit.personId)} · {when(visit.entryTimestamp)} to {when(visit.exitTimestamp)} · {duration(visit.durationSeconds)}
              </span>
              {#if canManageVisits}
                <div class="flex flex-wrap items-center gap-2">
                  <select class="rounded-md border border-line px-3 py-2" value={choice(visit.id, visit.personId)} onchange={(event) => setChoice(visit.id, selectedValue(event))}>
                    <option value="">Unknown</option>
                    {#each people as person (person.id)}
                      <option value={person.id}>{person.displayName}</option>
                    {/each}
                  </select>
                  <button class="rounded-full border border-line px-4 py-2 disabled:opacity-60" type="button" disabled={busy !== ""} onclick={() => saveVisit(visit.id)}>
                    {busy === visit.id ? "Saving…" : "Save visit"}
                  </button>
                </div>
              {/if}
            </li>
          {:else}
            <li class="text-sm text-stone-600">
              {#if payload.recording.processingStatus === "ready"}
                Processing finished. No visits were recorded.
              {:else}
                No visits yet.
              {/if}
            </li>
          {/each}
        </ul>
      </div>

      <div class="flex flex-col gap-2">
        <h3 class="text-lg">People observed</h3>
        <ul class="flex flex-col gap-2">
          {#each payload.events as item (item.id)}
            <li class="flex flex-col gap-2 rounded-xl border border-line px-4 py-3 text-sm">
              <span>
                {eventLabel(item)} · {personLabel(item.personId)} · {when(item.sourceTimestamp)} · {cameraName(item.cameraId)} · {percent(item.confidence)}
              </span>
              {#if canCorrect}
                <div class="flex flex-wrap items-center gap-2">
                  <select class="rounded-md border border-line px-3 py-2" value={choice(item.id, item.personId)} onchange={(event) => setChoice(item.id, selectedValue(event))}>
                    <option value="">Unknown</option>
                    {#each people as person (person.id)}
                      <option value={person.id}>{person.displayName}</option>
                    {/each}
                  </select>
                  <button class="rounded-full border border-line px-4 py-2 disabled:opacity-60" type="button" disabled={busy !== ""} onclick={() => saveEvent(item.id)}>
                    {busy === item.id ? "Saving…" : "Save identity"}
                  </button>
                </div>
              {/if}
            </li>
          {:else}
            <li class="text-sm text-stone-600">No entrance or exit events yet.</li>
          {/each}
        </ul>
      </div>
    </article>
  {/if}
</section>
