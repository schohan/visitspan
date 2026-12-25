<script lang="ts">
  import { call, messageOf } from "@/lib/client";
  import type { DiagnosticFrame, DiagnosticJob, DiagnosticPassage, DiagnosticRecording } from "@/lib/features/video-processing/diagnostics";

  let { recording, jobs, crossings, moreCrossings }: {
    recording: DiagnosticRecording;
    /** The jobs of the run on screen. */
    jobs: DiagnosticJob[];
    crossings: DiagnosticPassage[];
    moreCrossings: boolean;
  } = $props();

  const directions = ["all", "entry", "exit"] as const;
  const directionLabels = { all: "All", entry: "Entries", exit: "Exits" };
  const passageTimeOptions: Intl.DateTimeFormatOptions = {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  };
  const passageTime = new Intl.DateTimeFormat(undefined, passageTimeOptions);
  const trackTime = new Intl.DateTimeFormat(undefined, { ...passageTimeOptions, fractionalSecondDigits: 3 });

  const windowSize = 8;
  let frames = $state<DiagnosticFrame[]>([]);
  let frameJob = $state("");
  let video = $state<HTMLVideoElement>();
  let time = $state(0);
  let frameError = $state("");
  let mediaError = $state(false);
  let boxesVisible = $state(true);
  let tracksVisible = $state(true);
  let boundaryVisible = $state(true);
  let direction = $state<(typeof directions)[number]>("all");

  // Plain values: a refresh brings new objects for the same recording, and must not restart the player.
  const api = $derived(`/api/admin/processing/${recording.id}`);
  const source = $derived(`${api}/media?copy=${recording.normalized ? "1" : "0"}`);
  const passages = $derived(crossings.filter((item) => direction === "all" || item.direction === direction));
  const active = $derived(jobs.some((job) => job.status === "queued" || job.status === "running"));
  const visitJobs = $derived(jobs.filter((job) => job.kind === "video").sort((a, b) => a.segment - b.segment));
  const overlayJob = $derived(jobs.find((job) => job.kind === "direction-count") ?? visitJobs.findLast((job) => job.start <= time && time < job.end)
    ?? visitJobs.findLast((job) => job.start <= time) ?? visitJobs[0]);
  const boundary = $derived(overlayJob?.boundary ?? jobs.find((job) => job.boundary)?.boundary);
  const sampleWindow = $derived(Math.floor(time / windowSize) * windowSize);
  /** Changes when there are other samples to load: another run or try, or a run that goes on. */
  const samplesKey = $derived(overlayJob?.stage && overlayJob.attempt ? [overlayJob.id, overlayJob.attempt, overlayJob.stage, overlayJob.status].join() : "");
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

  $effect(() => {
    const id = samplesKey.split(",")[0];
    const start = sampleWindow;
    const url = api;
    if (!id) return;
    const controller = new AbortController();
    void call<{ frames: DiagnosticFrame[] }>(`${url}/samples?${new URLSearchParams({ job: id, start: String(start) })}`, { signal: controller.signal }).then((data) => {
      if (controller.signal.aborted) return;
      frameError = "";
      frames = data.frames;
      frameJob = id;
    }, (reason) => { if (!controller.signal.aborted) frameError = messageOf(reason); });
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
</script>

<div class="grid items-start gap-5 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
  <div class="ui-panel min-w-0 overflow-hidden">
    {#key source}
      <div class="relative isolate bg-stone-950">
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          bind:this={video}
          aria-label="Recording preview"
          class="block w-full"
          controls
          playsinline
          preload="metadata"
          src={source}
          style:aspect-ratio={`auto ${recording.width || 16} / ${recording.height || 9}`}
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
        <span class="text-center tabular-nums">{clock(time)}{#if recording.duration} <span class="text-muted">/ {clock(recording.duration)}</span>{/if}</span>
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
                <span class="text-muted">{assignment?.decision ?? (assignment ? "Tracked" : "No track assigned")}</span>
              </li>
            {/each}
          </ul>
        {/if}
      {:else if overlayJob?.stage}
        <p class="text-muted">No processed sample near {clock(time)}.</p>
      {:else}
        <p class="text-muted">{active ? "Boxes appear as the worker samples the recording." : "This run has no saved detection samples."}</p>
      {/if}
    </div>
  </div>

  <section class="ui-panel p-4 sm:p-5" aria-labelledby="timeline-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="timeline-heading" class="text-xl">Passages</h2>
      {#if crossings.length}
        <div class="flex rounded-lg border border-line p-0.5" role="group" aria-label="Filter by direction">
          {#each directions as item (item)}
            <button type="button" class="timeline-filter" aria-pressed={direction === item} onclick={() => (direction = item)}>{directionLabels[item]}</button>
          {/each}
        </div>
      {/if}
    </div>
    {#if passages.length}
      <div class="mt-2 flex justify-between gap-2 border-b border-line pb-1.5 text-xs font-medium text-muted">
        <span>Passage / recorded at</span>
        <span>Clip time</span>
      </div>
      <ul class="max-h-64 divide-y divide-line overflow-auto text-sm">
        {#each passages as passage (passage.id)}
          <li class="flex items-center justify-between gap-2 py-2">
            <div class="min-w-0">
              <p class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span class="passage-label" data-direction={passage.direction}>{passage.direction === "entry" ? "Entry" : "Exit"}</span>
                <span class="text-xs text-muted">Track {passage.track}</span>
              </p>
              <time class="mt-1 block text-xs tabular-nums text-muted" datetime={passage.timestamp}>{passageTime.format(new Date(passage.timestamp))}</time>
              {#if passage.trackTiming}
                <dl class="mt-1 space-y-0.5 text-xs text-muted">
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
                <p class="mt-1 text-xs text-muted">Track timing unavailable</p>
              {/if}
            </div>
            <button type="button" class="ui-button px-2.5 tabular-nums" onclick={() => seek(passage.time)} disabled={!video || mediaError} aria-label={`Seek to ${passage.direction} at ${clock(passage.time)}`}>{clock(passage.time)}</button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="mt-2 text-sm text-muted">
        {#if crossings.length}No {directionLabels[direction].toLowerCase()} in this list.
        {:else if active}Passages appear when the run finishes.
        {:else}This run saved no passages.{/if}
      </p>
    {/if}
    {#if moreCrossings}<p class="mt-2 text-xs text-muted">Showing the first 200 passages. Counts include the full run.</p>{/if}
  </section>
</div>

<style>
  .timeline-filter {
    min-height: 32px;
    border-radius: 0.375rem;
    padding-inline: 0.55rem;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--color-muted);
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
</style>
