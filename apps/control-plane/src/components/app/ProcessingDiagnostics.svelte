<script lang="ts">
  import { onMount } from "svelte";
  import type { DiagnosticFrame, DiagnosticJob, DiagnosticPassage, DiagnosticRecording } from "@/lib/features/video-processing/diagnostics";

  type Page<T> = { items: T[]; nextCursor: string | null };
  type Run = {
    recording: DiagnosticRecording;
    defaultVersion: string | null;
    version: string | null;
    jobs: DiagnosticJob[];
    peakVisible: number | null;
    passageCounts: { unique: number | null; entered: number; exited: number } | null;
    crossings: DiagnosticPassage[];
    moreCrossings: boolean;
  };
  const directions = ["all", "entry", "exit"] as const;
  const directionLabels = { all: "All", entry: "Entries", exit: "Exits" };
  const recordingDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const passageTimeOptions: Intl.DateTimeFormatOptions = {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  };
  const passageTime = new Intl.DateTimeFormat(undefined, passageTimeOptions);
  const trackTime = new Intl.DateTimeFormat(undefined, { ...passageTimeOptions, fractionalSecondDigits: 3 });

  const windowSize = 8;
  const phaseLabels = {
    prepare: "Prepare video",
    detect: "Sample frames and detect people",
    track: "Track movement",
    direction: "Classify door passages",
  } as const;
  const jobLabels: Record<string, string> = {
    normalize: "Normalize video", extract: "Sample frames", video: "Detect and track people",
    consolidate: "Merge tracks and detect crossings", correlate: "Correlate visits", review: "Review findings",
  };
  const jobOrder = Object.keys(jobLabels);

  let { organizationId, recordingId = $bindable(), canProcess }: {
    organizationId: string;
    recordingId: string;
    canProcess: boolean;
  } = $props();

  let recordings = $state<DiagnosticRecording[]>([]);
  let nextRecording = $state<string | null>(null);
  let listing = $state(true);
  let run = $state<Run | null>(null);
  let selectedVersion = $state("");
  let frames = $state<DiagnosticFrame[]>([]);
  let frameJob = $state("");
  let video = $state<HTMLVideoElement>();
  let time = $state(0);
  let listError = $state("");
  let runError = $state("");
  let frameError = $state("");
  let mediaError = $state(false);
  let refresh = $state(0);
  let working = $state(false);
  let actionError = $state("");
  let boxesVisible = $state(true);
  let tracksVisible = $state(true);
  let boundaryVisible = $state(true);
  let direction = $state<(typeof directions)[number]>("all");

  const listApi = $derived(`/api/orgs/${organizationId}/processing`);
  const api = $derived(recordingId ? `${listApi}/${encodeURIComponent(recordingId)}` : "");
  const versions = $derived([...new Set(run?.jobs.map((job) => job.version) ?? [])]);
  const version = $derived(selectedVersion || run?.defaultVersion || "");
  const currentRun = $derived(run && (run.version ?? "") === version ? run : null);
  const passageCounts = $derived(currentRun?.passageCounts);
  const passages = $derived(currentRun?.crossings.filter((item) => direction === "all" || item.direction === direction) ?? []);
  const jobs = $derived((run?.jobs ?? []).filter((job) => job.version === version)
    .sort((a, b) => jobOrder.indexOf(a.kind) - jobOrder.indexOf(b.kind) || a.segment - b.segment));
  const count = $derived(jobs.find((job) => job.kind === "direction-count"));
  const latestCount = $derived(run?.jobs.find((job) => job.kind === "direction-count"));
  const doorCountActive = $derived(latestCount?.status === "queued" || latestCount?.status === "running");
  const canQueueCount = $derived(canProcess && run?.recording.status === "ready" && !working && !doorCountActive);
  const active = $derived(jobs.some((job) => job.status === "queued" || job.status === "running"));
  const visitJobs = $derived(jobs.filter((job) => job.kind === "video"));
  const overlayJob = $derived(count ?? visitJobs.findLast((job) => job.start <= time && time < job.end)
    ?? visitJobs.findLast((job) => job.start <= time) ?? visitJobs[0]);
  const boundary = $derived(overlayJob?.boundary ?? jobs.find((job) => job.boundary)?.boundary);
  const sampleWindow = $derived(Math.floor(time / windowSize) * windowSize);
  const allFrames = $derived(frameJob === overlayJob?.id ? frames : []);
  const currentFrame = $derived(closestFrame(allFrames, time, overlayJob?.samplingFps));
  const tracksByBox = $derived(new Map(currentFrame?.tracks?.map((row) => [row.box, row])));
  const trails = $derived.by(() => {
    if (!currentFrame?.tracks?.length || !tracksVisible) return [];
    const visible = new Map<string, string[]>(currentFrame.tracks.map(({ track }) => [track, []]));
    for (const frame of allFrames) {
      if (frame.time > currentFrame.time || frame.time < currentFrame.time - 2) continue;
      for (const row of frame.tracks ?? []) {
        const box = frame.boxes[row.box];
        if (box) visible.get(row.track)?.push(`${(box.x + box.width / 2) * 1000},${(box.y + box.height / 2) * 1000}`);
      }
    }
    return [...visible].filter(([, points]) => points.length > 1);
  });

  onMount(() => {
    const timer = setInterval(() => { if (active || doorCountActive) refresh += 1; }, 2500);
    return () => clearInterval(timer);
  });

  $effect(() => {
    const controller = new AbortController();
    void loadRecordings(null, controller.signal);
    return () => controller.abort();
  });

  $effect(() => {
    const url = api;
    const chosen = selectedVersion;
    void refresh;
    if (!url) return;
    const controller = new AbortController();
    const versionQuery = chosen ? `?version=${encodeURIComponent(chosen)}` : "";
    void getJson<Run>(url + versionQuery, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      runError = "";
      run = data;
    }).catch((reason: Error) => { if (!controller.signal.aborted) runError = reason.message; });
    return () => controller.abort();
  });

  $effect(() => {
    const id = overlayJob?.id;
    const enabled = overlayJob?.stage;
    const status = overlayJob?.status;
    const attempt = overlayJob?.attempt;
    const url = api;
    const start = sampleWindow;
    if (status === "running") void refresh;
    if (!url || !id || !enabled || !attempt) return;
    const params = new URLSearchParams({ job: id, start: String(start) });
    const controller = new AbortController();
    void getJson<{ frames: DiagnosticFrame[] }>(`${url}/samples?${params}`, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      frameError = "";
      frames = data.frames;
      frameJob = id;
    }).catch((reason: Error) => { if (!controller.signal.aborted) frameError = reason.message; });
    return () => controller.abort();
  });

  $effect(() => {
    const player = video;
    if (!player || typeof player.requestVideoFrameCallback !== "function") return;
    let callbackId = player.requestVideoFrameCallback(update);
    function update(_clock: number, metadata: VideoFrameCallbackMetadata) {
      time = metadata.mediaTime;
      if (player) callbackId = player.requestVideoFrameCallback(update);
    }
    return () => player.cancelVideoFrameCallback(callbackId);
  });

  async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(url, { signal });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Request failed.");
    return body as T;
  }

  async function loadRecordings(cursor: string | null, signal?: AbortSignal) {
    listError = "";
    listing = true;
    const params = new URLSearchParams({ limit: "50" });
    if (cursor) params.set("cursor", cursor);
    try {
      const page = await getJson<Page<DiagnosticRecording>>(`${listApi}?${params}`, signal);
      if (signal?.aborted) return;
      recordings = cursor ? [...recordings, ...page.items] : page.items;
      nextRecording = page.nextCursor;
      if (!recordingId && recordings[0]) selectRecording(recordings[0].id);
    } catch (reason) {
      if (!signal?.aborted) listError = reason instanceof Error ? reason.message : "Could not load recordings.";
    } finally {
      if (!signal?.aborted) listing = false;
    }
  }

  function selectRecording(id: string) {
    recordingId = id;
    selectedVersion = "";
    run = null;
    runError = "";
    actionError = "";
    frameError = "";
    frameJob = "";
    mediaError = false;
    time = 0;
    direction = "all";
  }

  function selectVersion(value: string) {
    selectedVersion = value;
    frameJob = "";
    frameError = "";
    actionError = "";
    direction = "all";
  }

  async function runCount() {
    if (!canQueueCount) return;
    const org = organizationId;
    const id = recordingId;
    actionError = "";
    working = true;
    try {
      const action = latestCount?.status === "completed" ? "reprocess" : "process";
      const response = await fetch(`/api/orgs/${org}/videos/${id}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "direction-count" }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not queue a new count.");
      if (org === organizationId && id === recordingId) {
        selectVersion("");
        refresh += 1;
      }
    } catch (reason) {
      if (org === organizationId && id === recordingId) actionError = reason instanceof Error ? reason.message : "Could not queue a new count.";
    } finally {
      working = false;
    }
  }

  function seek(seconds: number) {
    if (!video || !Number.isFinite(video.duration)) return;
    video.currentTime = Math.max(0, Math.min(seconds, video.duration));
    time = video.currentTime;
  }

  function step(direction: -1 | 1) {
    video?.pause();
    const stride = 1 / (overlayJob?.samplingFps || 5);
    const nearby = direction === 1
      ? allFrames.find((frame) => frame.time > time + 0.01)
      : allFrames.findLast((frame) => frame.time < time - 0.01);
    seek(nearby?.time ?? time + direction * stride);
  }

  function closestFrame(items: DiagnosticFrame[], seconds: number, fps?: number) {
    const tolerance = fps ? Math.max(0.08, 0.8 / fps) : 0;
    let closest: DiagnosticFrame | null = null;
    let distance = tolerance;
    for (const frame of items) {
      const offset = Math.abs(frame.time - seconds);
      if (offset <= distance) {
        distance = offset;
        closest = frame;
      }
    }
    return closest;
  }

  function clock(seconds: number): string {
    const centiseconds = Math.max(0, Math.round(seconds * 100));
    return `${Math.floor(centiseconds / 6000)}:${((centiseconds % 6000) / 100).toFixed(2).padStart(5, "0")}`;
  }

  function phaseStatus(job: DiagnosticJob, phase: string, sequence = Object.keys(phaseLabels)) {
    if (job.status === "completed") return "completed";
    const current = sequence.indexOf(job.stage ?? sequence[0]);
    const target = sequence.indexOf(phase);
    if (target < current) return "completed";
    return target === current && job.status !== "blocked" ? job.status : "waiting";
  }
</script>

<section class="grid items-start gap-5 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]" aria-label="Recording review">
  <div class="min-w-0 overflow-hidden ui-panel">
    <header class="flex flex-wrap items-end justify-between gap-3 px-4 py-3 sm:px-5">
      <label class="grid w-full min-w-0 gap-1.5 text-xs font-semibold text-stone-600 sm:flex-1">
        Recording
        <select id="recording-picker" class="ui-field w-full text-sm" value={recordingId} disabled={!recordings.length && !run} onchange={(event) => selectRecording(event.currentTarget.value)}>
          {#if !recordingId}<option value="" disabled>{listing ? "Loading recordings…" : "No recordings available"}</option>{/if}
          {#if run && !recordings.some((item) => item.id === run?.recording.id)}
            <option value={run.recording.id}>{run.recording.name}</option>
          {/if}
          {#each recordings as recording (recording.id)}
            <option value={recording.id}>{recording.name} · {recordingDate.format(new Date(recording.sourceStart))}</option>
          {/each}
        </select>
      </label>
      {#if versions.length}
        <label class="grid w-full min-w-0 gap-1.5 text-xs font-semibold text-stone-600 sm:w-auto">
          Pipeline run
          <select class="ui-field text-sm sm:max-w-52" value={version} onchange={(event) => selectVersion(event.currentTarget.value)}>
            {#each versions as item (item)}<option value={item}>{item}</option>{/each}
          </select>
        </label>
      {/if}
      {#if nextRecording}
        <button type="button" class="w-full text-left ui-link text-sm" disabled={listing} onclick={() => loadRecordings(nextRecording)}>Load older recordings</button>
      {/if}
      {#if listError}
        <p role="alert" class="w-full text-sm text-accent">{listError}</p>
        {#if !nextRecording}<button type="button" class="ui-link text-sm" onclick={() => loadRecordings(null)}>Try again</button>{/if}
      {/if}
    </header>

    {#if runError}
      <p role="alert" class="border-t border-line p-4 text-sm text-accent">{runError} <button type="button" class="ui-link" onclick={() => (refresh += 1)}>Try again</button></p>
    {/if}
    {#if !run && api && !runError}<p role="status" class="border-t border-line p-4 text-sm text-stone-600">Loading recording…</p>{/if}
    {#if !api && !listing && !listError}
      <div class="border-t border-line p-8">
        <h2 class="text-2xl">No recordings yet</h2>
        <p class="mt-1 text-sm text-stone-600">Upload camera footage to review playback, counts, and passage timestamps here.</p>
      </div>
    {/if}
    {#if run}
      <h2 class="sr-only">{run.recording.name}</h2>
      {#if run.recording.status === "ready"}
        {#key api + String(run.recording.normalized)}
          <div class="relative isolate bg-stone-950">
            <!-- svelte-ignore a11y_media_has_caption -->
            <video
              bind:this={video}
              aria-label="Recording preview"
              class="block w-full"
              controls
              playsinline
              preload="metadata"
              src={`${api}/media?normalized=${run.recording.normalized ? "1" : "0"}`}
              style:aspect-ratio={`auto ${run.recording.width || 16} / ${run.recording.height || 9}`}
              onloadedmetadata={() => { mediaError = false; }}
              ontimeupdate={() => { if (video) time = video.currentTime; }}
              onseeking={() => { if (video) time = video.currentTime; }}
              onerror={() => { mediaError = true; }}
            ></video>
            {#if tracksVisible || boundaryVisible}
              <svg class="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
                {#if boundaryVisible && boundary}
                  {@const line = boundary.line}
                  <line x1={line.x1 * 1000} y1={line.y1 * 1000} x2={line.x2 * 1000} y2={line.y2 * 1000} stroke="#facc15" stroke-width="2" stroke-dasharray="6 4" vector-effect="non-scaling-stroke" />
                {/if}
                {#each trails as [track, points] (track)}
                  <polyline points={points.join(" ")} fill="none" stroke="#67e8f9" stroke-width="2" vector-effect="non-scaling-stroke" />
                {/each}
              </svg>
            {/if}
            {#if boxesVisible && currentFrame}
              <div class="pointer-events-none absolute inset-0" aria-hidden="true">
                {#each currentFrame.boxes as box, index (index)}
                  {@const track = tracksByBox.get(index)}
                  <div
                    class="absolute border-2 shadow-[0_0_0_1px_#0008] {track && tracksVisible ? 'border-cyan-300' : 'border-emerald-300'}"
                    style:left={`${box.x * 100}%`}
                    style:top={`${box.y * 100}%`}
                    style:width={`${box.width * 100}%`}
                    style:height={`${box.height * 100}%`}
                  >
                    <span class="absolute left-0 top-0 whitespace-nowrap rounded-br bg-stone-950/90 px-1 text-[10px] font-semibold text-white">
                      {track && tracksVisible ? track.track : "Person"} · {Math.round(box.confidence * 100)}%
                    </span>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/key}
        {#if mediaError}
          <p role="status" class="px-4 pt-3 text-sm text-accent">{active ? "The source could not play. Playback will retry when media preparation finishes." : "This recording could not play in the browser."}</p>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 text-sm">
          <div class="flex flex-wrap gap-x-3 gap-y-1">
            <label class="flex items-center gap-1.5"><input type="checkbox" bind:checked={boxesVisible} /> Boxes</label>
            <label class="flex items-center gap-1.5"><input type="checkbox" bind:checked={tracksVisible} /> Tracks</label>
            {#if boundary}<label class="flex items-center gap-1.5"><input type="checkbox" bind:checked={boundaryVisible} /> Entry line</label>{/if}
          </div>
          <div class="flex items-center gap-2">
            <button class="ui-button w-11 px-0" onclick={() => step(-1)} aria-label="Previous sample">←</button>
            <span class="text-center tabular-nums">{clock(time)}{#if run.recording.duration} <span class="text-stone-600">/ {clock(run.recording.duration)}</span>{/if}</span>
            <button class="ui-button w-11 px-0" onclick={() => step(1)} aria-label="Next sample">→</button>
          </div>
        </div>
        <div class="space-y-2 p-4 text-sm">
          {#if frameError}
            <p role="alert" class="text-accent">{frameError}</p>
          {:else if currentFrame}
            <p class="font-semibold">Sample at {clock(currentFrame.time)} · {currentFrame.boxes.length} {currentFrame.boxes.length === 1 ? "person detected" : "people detected"}</p>
            {#if currentFrame.boxes.length}
              <ul class="divide-y divide-line">
                {#each currentFrame.boxes as box, index (index)}
                  {@const assignment = tracksByBox.get(index)}
                  <li class="flex flex-wrap justify-between gap-2 py-1.5">
                    <span>{assignment ? `Track ${assignment.track}` : `Detection ${index + 1}`} · {Math.round(box.confidence * 100)}% confidence</span>
                    <span class="text-stone-600">{assignment?.decision ?? (assignment ? "Tracked" : "No track assigned")}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          {:else if overlayJob?.stage}
            <p class="text-stone-600">No processed sample near {clock(time)}.</p>
          {:else}
            <p class="text-stone-600">{active ? "Boxes appear as the worker samples the recording." : "This run has no saved detection samples."}</p>
          {/if}
          {#if latestCount && !count}
            <button type="button" class="ui-link" onclick={() => selectVersion(latestCount?.version ?? "")}>
              View door count
            </button>
          {/if}
        </div>
      {:else}
        <p class="p-4 text-sm text-stone-600">{run.recording.unsupportedReason ?? "This recording is not ready for playback."}</p>
      {/if}
    {/if}
  </div>

  {#if run}
    <div class="min-w-0 space-y-4">
      <section class="ui-panel p-4 sm:p-5" aria-labelledby="count-heading">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 id="count-heading" class="text-xl">People counts</h2>
          {#if canProcess && run.recording.status === "ready"}
            <button type="button" class="ui-button" disabled={!canQueueCount} onclick={runCount}>
              {#if working}Queueing…
              {:else if latestCount?.status === "queued"}Door count queued
              {:else if latestCount?.status === "running"}Counting people…
              {:else if latestCount?.status === "completed"}Rerun door count
              {:else if latestCount?.status === "failed"}Retry door count
              {:else}Run door count{/if}
            </button>
          {/if}
        </div>
        {#if actionError}<p role="alert" class="mt-2 text-sm text-accent">{actionError}</p>{/if}
        <dl class="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line">
          <div class="flex min-w-0 flex-col gap-0.5 bg-paper p-2.5 sm:p-3">
            <dt class="text-xs font-medium text-stone-600">Peak visible</dt>
            <dd class="metric text-accent">{currentRun?.peakVisible ?? "—"}</dd>
          </div>
          <div class="flex min-w-0 flex-col gap-0.5 bg-paper p-2.5 sm:p-3">
            <dt class="text-xs font-medium text-stone-600">People who crossed</dt>
            <dd class="metric">{passageCounts?.unique ?? "—"}</dd>
          </div>
          <div class="flex min-w-0 flex-col gap-0.5 bg-panel p-2.5 sm:p-3">
            <dt class="text-xs font-medium text-stone-600">Entries</dt>
            <dd class="metric">{passageCounts?.entered ?? "—"}</dd>
          </div>
          <div class="flex min-w-0 flex-col gap-0.5 bg-panel p-2.5 sm:p-3">
            <dt class="text-xs font-medium text-stone-600">Exits</dt>
            <dd class="metric">{passageCounts?.exited ?? "—"}</dd>
          </div>
        </dl>
        <p class="mt-2.5 text-xs leading-relaxed text-stone-600">
          {#if currentRun?.peakVisible != null}Peak visible is the most people detected in one frame.{/if}
          {#if passageCounts?.unique != null}
            People who crossed is estimated from anonymous tracks with a recorded entry or exit.
          {:else if passageCounts}
            Estimating how many people crossed requires a complete set of saved passages.
          {:else}
            Counts appear when a run finishes classifying entries and exits.
          {/if}
        </p>
      </section>

      <section class="ui-panel p-4 sm:p-5" aria-labelledby="timeline-heading">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 id="timeline-heading" class="text-xl">Passage timeline</h2>
          {#if currentRun?.crossings.length}
            <div class="flex rounded-lg border border-line p-0.5" role="group" aria-label="Filter by direction">
              {#each directions as item (item)}
                <button type="button" class="timeline-filter" aria-pressed={direction === item} onclick={() => (direction = item)}>{directionLabels[item]}</button>
              {/each}
            </div>
          {/if}
        </div>
        <dl class="mt-3 grid grid-cols-2 gap-3 rounded-lg bg-[var(--ui-surface-subtle)] p-2.5 text-xs">
          <div>
            <dt class="font-medium text-stone-600">Clip start</dt>
            <dd class="mt-0.5 tabular-nums"><time datetime={run.recording.sourceStart}>{passageTime.format(new Date(run.recording.sourceStart))}</time></dd>
          </div>
          <div>
            <dt class="font-medium text-stone-600">Clip end</dt>
            <dd class="mt-0.5 tabular-nums">
              {#if run.recording.sourceEnd}
                <time datetime={run.recording.sourceEnd}>{passageTime.format(new Date(run.recording.sourceEnd))}</time>
              {:else}
                Unavailable
              {/if}
            </dd>
          </div>
        </dl>
        {#if passages.length}
          <div class="mt-2 flex justify-between gap-2 border-b border-line pb-1.5 text-xs font-medium text-stone-600">
            <span>Passage / recorded at</span>
            <span>Clip time</span>
          </div>
          <ul class="max-h-64 divide-y divide-line overflow-auto text-sm">
            {#each passages as passage (passage.id)}
              <li class="flex items-center justify-between gap-2 py-2">
                <div class="min-w-0">
                  <p class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span class="passage-label" data-direction={passage.direction}>{passage.direction === "entry" ? "Entry" : "Exit"}</span>
                    <span class="text-xs text-stone-600">Track {passage.track}</span>
                  </p>
                  <time class="mt-1 block text-xs tabular-nums text-stone-600" datetime={passage.timestamp}>{passageTime.format(new Date(passage.timestamp))}</time>
                  {#if passage.trackTiming}
                    <dl class="mt-1 space-y-0.5 text-xs text-stone-600">
                      <div class="flex flex-wrap gap-x-1.5">
                        <dt class="font-medium">First seen</dt>
                        <dd><time class="tabular-nums" datetime={passage.trackTiming.firstSeen}>{trackTime.format(new Date(passage.trackTiming.firstSeen))}</time></dd>
                      </div>
                      <div class="flex flex-wrap gap-x-1.5">
                        <dt class="font-medium">Last seen</dt>
                        <dd><time class="tabular-nums" datetime={passage.trackTiming.lastSeen}>{trackTime.format(new Date(passage.trackTiming.lastSeen))}</time></dd>
                      </div>
                    </dl>
                  {:else}
                    <p class="mt-1 text-xs text-stone-600">Track timing unavailable</p>
                  {/if}
                </div>
                <button type="button" class="ui-button px-2.5 tabular-nums" onclick={() => seek(passage.time)} disabled={!video || mediaError} aria-label={`Seek to ${passage.direction} at ${clock(passage.time)}`}>{clock(passage.time)}</button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="mt-2 text-sm text-stone-600">
            {#if !currentRun || !passageCounts}
              Passage timestamps appear after counting finishes.
            {:else if currentRun.crossings.length}
              No {directionLabels[direction].toLowerCase()} in the displayed timeline.
            {:else if passageCounts.entered || passageCounts.exited}
              This run has no saved passage timestamps.
            {:else}
              No complete passages were detected.
            {/if}
          </p>
        {/if}
        {#if currentRun?.moreCrossings}<p class="mt-2 text-xs text-stone-600">Showing the first 200 passages. Counts include the full run.</p>{/if}
      </section>

      <section class="ui-panel p-4">
        <h2 class="text-xl">Processing stages</h2>
        {#if count}
          <p class="mt-1 text-xs text-stone-600">YOLOX · {count.samplingFps} samples/sec · anonymous IoU tracks</p>
          <ol class="mt-2 divide-y divide-line text-sm">
            {#each Object.entries(phaseLabels) as [phase, label] (phase)}
              <li class="flex items-center justify-between gap-2 py-2">
                <span>{label}</span><span class="status" data-state={phaseStatus(count, phase)}>{phaseStatus(count, phase)}</span>
              </li>
            {/each}
          </ol>
          {#if count.error}<p role="alert" class="mb-2 break-words text-sm text-accent">{count.error}</p>{/if}
          {#if count.result}
            <p class="border-t border-line pt-3 text-sm">{count.result.frameCount} samples · {count.result.trackCount} {count.result.trackCount === 1 ? "track" : "tracks"}</p>
          {/if}
        {:else if jobs.length}
          <ol class="mt-2 divide-y divide-line text-sm">
            {#each jobs as job (job.id)}
              <li class="space-y-1 py-2">
                <div class="flex items-center justify-between gap-2">
                  <span>{jobLabels[job.kind] ?? job.kind}{job.segment >= 0 && visitJobs.length > 1 ? ` · ${job.segment + 1}` : ""}</span>
                  <span class="status" data-state={job.status}>{job.status}</span>
                </div>
                {#if job.kind === "video"}
                  <p class="text-xs text-stone-600">{job.model ?? "Detector pending"}{job.modelVersion ? ` ${job.modelVersion}` : ""} · {job.tracker ?? "iou"} · {job.samplingFps} samples/sec</p>
                  {#if job.model?.includes("scripted")}
                    <p class="text-xs text-accent">Scripted demo detections</p>
                  {/if}
                  <p class="text-xs text-stone-600">Detection {phaseStatus(job, "detect", ["detect", "track"])} · tracking {phaseStatus(job, "track", ["detect", "track"])}</p>
                {/if}
                {#if job.result}
                  <p class="text-xs text-stone-600">
                    {#if job.kind === "extract"}{job.result.frameCount} samples
                    {:else if job.kind === "video"}{job.result.trackCount} {job.result.trackCount === 1 ? "track" : "tracks"}
                    {:else if job.kind === "consolidate"}{job.result.crossingCount} crossings · {job.result.eventCount} events
                    {:else if job.kind === "correlate"}{job.result.visitCount} visits{/if}
                  </p>
                {/if}
                {#if job.error}<p role="alert" class="break-words text-accent">{job.error}</p>{/if}
              </li>
            {/each}
          </ol>
          <p class="border-t border-line pt-3 text-xs text-stone-600">Track IDs are anonymous and local to each segment.</p>
        {:else}
          <p class="mt-2 text-sm text-stone-600">This recording has not been queued.</p>
        {/if}
        {#if active}
          <p class="mt-2 text-xs text-stone-600" role="status">Refreshing as the worker runs.</p>
        {/if}
      </section>

    </div>
  {/if}
</section>

<style>
  .metric {
    font-family: var(--font-serif);
    font-size: 1.95rem;
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
    overflow-wrap: anywhere;
  }

  .timeline-filter {
    min-height: 32px;
    border-radius: 0.375rem;
    padding-inline: 0.55rem;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--color-stone-600);
  }

  .timeline-filter:hover,
  .timeline-filter[aria-pressed="true"] {
    background: var(--color-paper);
    color: var(--color-accent);
  }

  .passage-label {
    border-radius: 999px;
    background: #dcefe1;
    color: #23553c;
    padding: 0.1rem 0.5rem;
    font-size: 0.75rem;
    font-weight: 600;
  }

  .passage-label[data-direction="exit"] {
    background: #fbe6de;
    color: var(--color-accent);
  }

  .status {
    border-radius: 999px;
    background: #f0ebe4;
    color: #57534e;
    font-size: 0.7rem;
    padding: 0.16rem 0.55rem;
    text-transform: capitalize;
    white-space: nowrap;
  }
  .status[data-state="completed"] { background: #dcefe1; color: #23553c; }
  .status[data-state="running"] { background: #e0eef9; color: #174c79; }
  .status[data-state="failed"] { background: #fbe6de; color: #9a3412; }
  .status[data-state="queued"] { background: #f7edce; color: #7a520a; }
</style>
