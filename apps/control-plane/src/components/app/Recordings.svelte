<script lang="ts">
  import { tick } from "svelte";
  import DirectionCount from "./DirectionCount.svelte";

  type Camera = {
    id: string;
    name: string;
    status: string;
  };
  type Job = {
    id: string;
    status: string;
    pipelineVersion: string;
    segmentIndex: number;
    kind?: string;
    result: { visitCount: number; eventCount: number } | null;
    error: string | null;
  };
  type Video = {
    id: string;
    cameraId: string;
    status: string;
    originalName: string | null;
    durationSeconds: number | null;
    codec: string | null;
    byteSize: number;
    unsupportedReason: string | null;
    sourceStart: string;
    jobs: Job[];
    directionCount: { status: string; entered: number | null; left: number | null; error: string | null; olderVersion: boolean } | null;
    created?: boolean;
  };

  let {
    organizationId,
    cameras,
    camerasLoaded,
    recordingId,
    canUpload,
    canProcess,
    canReview,
    canSetUpCamera,
    uploadRequested = $bindable(false),
    onchanged,
    onreview,
    onopen,
    onsetup,
    onuploaded,
  }: {
    organizationId: string;
    cameras: Camera[];
    camerasLoaded: boolean;
    recordingId: string;
    canUpload: boolean;
    canProcess: boolean;
    canReview: boolean;
    canSetUpCamera: boolean;
    uploadRequested: boolean;
    onchanged: () => Promise<void> | void;
    onreview: (videoId: string) => void;
    onopen: (videoId: string) => void;
    onsetup: () => void;
    onuploaded: () => void;
  } = $props();

  let videos = $state<Video[]>([]);
  let loading = $state(true);
  let loadError = $state("");
  let search = $state("");
  let cameraId = $state("");
  let sourceStart = $state("");
  let error = $state("");
  let selectedFiles = $state<FileList>();
  let uploadMaxBytes = $state(0);
  const fileProblem = $derived.by(() => {
    if (!selectedFiles?.length) return "";
    if (selectedFiles.length > 8) return "Choose up to 8 files. Upload the rest in another batch.";
    for (const file of selectedFiles) {
      if (!file.size) return file.name + " is empty. Export the clip again.";
      if (!/\.(mp4|mov)$/i.test(file.name)) return file.name + " needs to be exported as MP4 or MOV.";
    }
    const total = Array.from(selectedFiles).reduce((sum, file) => sum + file.size, 0);
    // The form itself adds a little to the size of the files.
    if (uploadMaxBytes && total > uploadMaxBytes - 65536) return `Choose up to ${Math.floor(uploadMaxBytes / 1024 / 1024)} MB at a time. Upload the rest in another batch or export shorter clips.`;
    return "";
  });
  let uploadError = $state("");
  let notice = $state("");
  let busy = $state("");
  let highlighted = $state("");
  let searchField: HTMLInputElement | undefined = $state();
  let startField: HTMLInputElement | undefined = $state();
  let uploadDialog: HTMLDialogElement | undefined = $state();
  let uploadTrigger: HTMLButtonElement | undefined = $state();
  let sawPending = false;
  let loadGeneration = 0;

  const query = $derived(search.trim().toLowerCase());
  const uploadCameras = $derived(cameras.filter((camera) => camera.status === "active"));
  const listed = $derived([...videos].reverse().filter((video) =>
    (video.originalName ?? "Recording").toLowerCase().includes(query) ||
    cameraName(video.cameraId).toLowerCase().includes(query),
  ));
  const recordedAt = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });

  $effect(() => {
    if (!uploadCameras.some((item) => item.id === cameraId)) cameraId = uploadCameras[0]?.id ?? "";
  });

  $effect(() => {
    void organizationId;
    void load();
  });

  $effect(() => {
    if (!uploadRequested || !uploadDialog) return;
    uploadRequested = false;
    openUpload();
  });

  $effect(() => {
    const pending = videos.some(isPending);
    if (!pending || busy) return;
    // One request is made per 50 recordings, so check a longer list less often.
    const pages = Math.max(1, Math.ceil(videos.length / 50));
    const timer = setInterval(() => {
      void load();
    }, 4000 * pages);
    return () => clearInterval(timer);
  });

  function cameraName(id: string): string {
    return cameras.find((item) => item.id === id)?.name ?? "Camera";
  }

  function isPending(video: Video): boolean {
    return video.directionCount?.status === "queued" || video.directionCount?.status === "running"
      || video.jobs.some((job) => job.status === "queued" || job.status === "running");
  }

  async function load() {
    const generation = ++loadGeneration;
    const orgId = organizationId;
    const items: Video[] = [];
    let cursor = "";
    do {
      const params = new URLSearchParams({ limit: "50" });
      if (cursor) params.set("cursor", cursor);
      const response = await fetch(`/api/orgs/${orgId}/videos?${params}`).catch(() => null);
      const page = response?.ok ? await response.json().catch(() => null) : null;
      if (generation !== loadGeneration || orgId !== organizationId) return;
      if (!page) {
        loading = false;
        loadError = "Couldn’t load recordings.";
        return;
      }
      if (typeof page.uploadMaxBytes === "number") uploadMaxBytes = page.uploadMaxBytes;
      items.push(...(page.items ?? []));
      cursor = page.nextCursor ?? "";
    } while (cursor);
    if (generation !== loadGeneration || orgId !== organizationId) return;
    videos = items;
    loading = false;
    loadError = "";
    const pending = videos.some(isPending);
    if (sawPending && !pending) await onchanged();
    sawPending = pending;
  }

  async function post(path: string, body: FormData | Record<string, unknown>) {
    const form = body instanceof FormData;
    const response = await fetch(path, {
      method: "POST",
      headers: form ? undefined : { "content-type": "application/json" },
      body: form ? body : JSON.stringify(body),
    }).catch(() => null);
    if (!response) return { status: 0, payload: {}, problem: "Couldn’t reach the server. Try again." };
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
    return {
      status: response.status,
      payload,
      problem: response.ok ? "" : typeof payload.error === "string" ? payload.error : "Request failed. Try again.",
    };
  }

  function openUpload() {
    uploadError = "";
    if (!uploadDialog?.open) uploadDialog?.showModal();
  }

  function clearSearch() {
    search = "";
    searchField?.focus();
  }

  async function upload(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement) || !cameraId || busy || fileProblem) return;
    busy = "upload";
    uploadError = "";
    error = "";
    notice = "";
    const data = new FormData(form);
    data.set("cameraId", cameraId);
    if (sourceStart) {
      data.set("sourceStart", new Date(sourceStart).toISOString());
    } else {
      for (const file of data.getAll("file")) {
        if (!(file instanceof File)) continue;
        const modified = new Date(file.lastModified);
        data.append("fileLastModified", Number.isFinite(modified.getTime()) ? modified.toISOString() : "");
      }
    }
    const { status, payload, problem } = await post(`/api/orgs/${organizationId}/videos`, data);
    busy = "";
    const items = Array.isArray(payload.items) ? (payload.items as Video[]) : [];
    if (problem && !(status === 422 && items.length)) {
      if (payload.code === "SOURCE_TIME_REQUIRED") {
        uploadError = "A video has no usable timestamp. Enter the recording start and try again.";
        await tick();
        startField?.focus();
      } else {
        uploadError = problem;
      }
      return;
    }
    const unsupported = items.filter((item) => item.status === "unsupported");
    notice = unsupported.length
      ? `${unsupported.length} ${unsupported.length === 1 ? "recording couldn’t" : "recordings couldn’t"} be processed. See the status below.`
      : items.some((item) => item.directionCount) ? "Recordings saved. People counts will update here." : uploadNotice(items);
    const input = form.querySelector('input[type="file"]');
    if (input instanceof HTMLInputElement) input.value = "";
    selectedFiles = undefined;
    sourceStart = "";
    search = "";
    highlighted = (unsupported[0] ?? items[0])?.id ?? "";
    if (items.length > 0) onuploaded();
    uploadDialog?.close();
    await load();
    await tick();
    if (highlighted) document.getElementById(`recording-${highlighted}`)?.scrollIntoView({ block: "nearest" });
  }

  function uploadNotice(items: Video[]): string {
    const names = items.map((item) => item.originalName ?? "Recording");
    if (names.length === 0) return "Recording saved";
    if (items.every((item) => item.created === false)) {
      return names.length === 1 ? `${names[0]} is already uploaded` : `${names.join(", ")} are already uploaded`;
    }
    return names.length === 1 ? `Saved ${names[0]}` : `Saved ${names.join(", ")}`;
  }

  async function countPeople(video: Video) {
    if (busy) return;
    busy = video.id;
    error = "";
    notice = "";
    const { payload, problem } = await post(`/api/orgs/${organizationId}/videos/${video.id}/process`, { mode: "direction-count" });
    error = problem;
    const updated = payload.video as Video | undefined;
    if (updated?.id) videos = videos.map((item) => item.id === updated.id ? updated : item);
    if (!problem) notice = "People count requested.";
    busy = "";
  }

  async function remove(video: Video) {
    if (busy) return;
    const name = video.originalName ?? "Recording";
    if (!confirm(`Delete ${name}? Its footage, counts and visits are removed for good.`)) return;
    busy = video.id;
    error = "";
    notice = "";
    const response = await fetch(`/api/orgs/${organizationId}/videos/${video.id}`, { method: "DELETE" }).catch(() => null);
    busy = "";
    if (!response?.ok) {
      error = `Couldn’t delete ${name}. Try again.`;
      return;
    }
    notice = `Deleted ${name}.`;
    await load();
    await onchanged();
  }

  function hasOutcome(video: Video): boolean {
    return video.jobs.some((job) => job.status === "completed");
  }

  function recordingStatus(video: Video): { label: string; tone: string } {
    if (video.status === "unsupported") return { label: "Unsupported", tone: "danger" };
    if (video.directionCount?.status === "failed") return { label: "Count failed", tone: "danger" };
    if (video.directionCount?.status === "running") return { label: "Counting", tone: "pending" };
    if (video.directionCount?.status === "queued") return { label: "Count queued", tone: "pending" };
    if (video.status === "incoming" || isPending(video)) return { label: "Processing", tone: "pending" };
    if (video.status === "ready") return { label: "Ready", tone: "ready" };
    return { label: video.status, tone: "neutral" };
  }

  function jobLabel(job: Job): string {
    const name =
      job.kind === "normalize" ? "Prepare video"
      : job.kind === "extract" ? "Extract frames"
      : job.kind === "correlate" ? "Match visits"
      : job.kind === "review" ? "Review"
      : job.kind === "consolidate" || job.segmentIndex < 0 ? "Merge segments"
      : `Segment ${job.segmentIndex + 1}`;
    const visits = job.result ? ` · ${job.result.visitCount} visits` : "";
    const problem = job.error ? ` · ${job.error}` : "";
    return `${name} ${job.status}${visits}${problem}`;
  }

  function duration(seconds: number | null): string {
    if (seconds === null) return "";
    const rounded = Math.round(seconds);
    if (rounded < 60) return `${rounded}s`;
    return `${Math.floor(rounded / 60)}m ${rounded % 60}s`;
  }

  function size(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
</script>

{#snippet videoIcon()}
  <svg class="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
    <path d="m10 9 5 3-5 3Z" />
  </svg>
{/snippet}

<section class="flex min-w-0 flex-col gap-5 sm:gap-6" aria-labelledby="recordings-heading">
  <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
    <div class="space-y-1.5">
      <h1 id="recordings-heading" class="ui-page-title" tabindex="-1">Recordings</h1>
      <p class="text-base text-muted">Review camera footage and estimated entries and exits.</p>
    </div>
    {#if canUpload && uploadCameras.length}
      <button class="ui-button ui-button--primary" type="button" bind:this={uploadTrigger} onclick={openUpload} disabled={busy !== ""}>
        <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 16V4m-4 4 4-4 4 4M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4" />
        </svg>
        Upload recordings
      </button>
    {/if}
  </header>

  {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
  {#if notice}<p class="rounded-lg bg-[var(--ui-accent-soft)] px-4 py-3 text-sm text-ink" role="status">{notice}</p>{/if}

  {#if canUpload && camerasLoaded && !uploadCameras.length}
    <div class="ui-panel flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
      <p class="text-sm text-muted">An active camera is required to upload recordings.</p>
      {#if canSetUpCamera}<button class="ui-link py-2 text-sm" type="button" onclick={onsetup}>Go to setup</button>{/if}
    </div>
  {/if}

  <section class="ui-panel" aria-labelledby="library-heading" aria-busy={loading}>
    <h2 id="library-heading" class="sr-only">Recording library</h2>
    {#if videos.length}
      <header class="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <p class="text-sm font-semibold tabular-nums" role="status">
          {#if query}{listed.length} of {videos.length}{:else}{videos.length}{/if}
          {videos.length === 1 ? "recording" : "recordings"}
        </p>
        <label class="relative block w-full sm:w-64">
          <span class="sr-only">Search by name or camera</span>
          <svg class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="5.5" />
            <path d="m15 15 4 4" />
          </svg>
          <input class="ui-field w-full pl-9 text-sm" type="search" placeholder="Search by name or camera" bind:this={searchField} bind:value={search} />
        </label>
      </header>
    {/if}

    {#if loadError}
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1 border-line px-4 py-3 text-sm sm:px-6" class:border-t={videos.length > 0}>
        <p role="alert">{loadError}</p>
        <button class="ui-link py-2" type="button" onclick={() => load()}>Try again</button>
      </div>
    {/if}

    {#if listed.length}
      <div class="recording-grid recording-columns bg-[var(--ui-surface-subtle)] px-6 py-2.5 text-xs font-semibold text-muted" aria-hidden="true">
        <span>Recording</span>
        <span>Status</span>
        <span>People count</span>
        <span class="text-right">Actions</span>
      </div>
      <ul class="divide-y divide-line" aria-label="Uploaded recordings">
        {#each listed as video (video.id)}
          {@const name = video.originalName ?? "Recording"}
          {@const status = recordingStatus(video)}
          {@const metadata = [cameraName(video.cameraId), duration(video.durationSeconds), size(video.byteSize)].filter(Boolean).join(" · ")}
          <li
            id={`recording-${video.id}`}
            class="recording-grid recording-row px-4 py-4 sm:px-6"
            data-highlighted={video.id === (highlighted || recordingId)}
          >
            <div class="flex min-w-0 items-start gap-3">
              <span class="recording-icon grid size-10 shrink-0 place-items-center rounded-lg bg-[var(--ui-surface-subtle)] text-muted">
                {@render videoIcon()}
              </span>
              <div class="min-w-0">
                <h3 class="text-base leading-tight font-semibold [overflow-wrap:anywhere]">{name}</h3>
                <p class="mt-1 text-sm text-muted">{metadata}</p>
                <time class="block text-sm text-muted" datetime={video.sourceStart}>{recordedAt.format(new Date(video.sourceStart))}</time>
              </div>
            </div>
            <div>
              <span class="recording-status" data-tone={status.tone}>{status.label}</span>
            </div>
            <div class="min-w-0">
              {#if video.directionCount?.status === "completed" && video.directionCount.entered !== null && video.directionCount.left !== null}
                <DirectionCount entered={video.directionCount.entered} exited={video.directionCount.left} />
              {:else}
                <p class="text-sm text-muted">
                  {video.status === "ready" && !video.directionCount ? "Not counted" : "—"}
                </p>
              {/if}
            </div>
            <div class="recording-actions flex flex-wrap items-center gap-x-4 gap-y-2">
              <button class="ui-button" type="button" aria-label={`Review recording ${name}`} onclick={() => onreview(video.id)}>Review recording</button>
              {#if canReview && hasOutcome(video)}
                <button class="ui-link py-2 text-sm" type="button" aria-label={`Review visits for ${name}`} onclick={() => onopen(video.id)}>Review visits</button>
              {/if}
              {#if canProcess && video.status === "ready" && (!video.directionCount || video.directionCount.status === "failed" || (video.directionCount.olderVersion && video.directionCount.status === "completed"))}
                <button class="ui-link py-2 text-sm" type="button" disabled={busy !== ""} onclick={() => countPeople(video)}>
                  {video.directionCount?.status === "failed" ? "Retry count" : video.directionCount ? "Update count" : "Count people"}
                </button>
              {/if}
              {#if canUpload}
                <button class="ui-link py-2 text-sm" type="button" aria-label={`Delete recording ${name}`} disabled={busy !== ""} onclick={() => remove(video)}>Delete</button>
              {/if}
            </div>
            {#if video.unsupportedReason || video.directionCount?.error}
              <p class="recording-details text-sm break-words text-accent">{video.unsupportedReason ?? video.directionCount?.error}</p>
            {/if}
            {#if video.jobs.length || video.codec}
              <details class="recording-details text-sm text-muted">
                <summary class="ui-link w-fit py-1">Processing details<span class="sr-only"> for {name}</span></summary>
                <div class="mt-1 grid gap-2 rounded-lg bg-[var(--ui-surface-subtle)] p-3">
                  {#if video.codec}<p>Codec <span class="font-semibold text-ink">{video.codec}</span></p>{/if}
                  {#if video.jobs.length}
                    <ul class="space-y-1 break-words">
                      {#each video.jobs as job (job.id)}<li>{jobLabel(job)}</li>{/each}
                    </ul>
                  {/if}
                </div>
              </details>
            {/if}
          </li>
        {/each}
      </ul>
    {:else if !loadError}
      <div class="grid justify-items-center gap-2 border-line px-4 py-10 text-center sm:py-14" class:border-t={videos.length > 0}>
        {#if loading}
          <p class="text-sm text-muted" role="status">Loading recordings…</p>
        {:else if query}
          <h3 class="font-semibold">No matching recordings</h3>
          <button class="ui-link py-2 text-sm" type="button" onclick={clearSearch}>Clear search</button>
        {:else}
          <span class="grid size-11 place-items-center rounded-lg bg-[var(--ui-surface-subtle)] text-muted">{@render videoIcon()}</span>
          <h3 class="font-semibold">No recordings yet</h3>
          {#if canUpload && uploadCameras.length}
            <p class="text-sm text-muted">Upload footage to review it and estimate entries and exits.</p>
          {/if}
        {/if}
      </div>
    {/if}
  </section>
</section>

{#if canUpload && uploadCameras.length}
  <dialog
    class="ui-panel upload-dialog"
    aria-labelledby="upload-heading"
    bind:this={uploadDialog}
    oncancel={(event) => { if (busy === "upload") event.preventDefault(); }}
    onclose={() => uploadTrigger?.focus({ preventScroll: true })}
  >
    <form onsubmit={upload} aria-busy={busy === "upload"}>
      <header class="border-b border-line px-5 py-4 sm:px-6 sm:py-5">
        <h2 id="upload-heading" class="text-2xl">Upload recordings</h2>
        <p class="mt-1 text-sm text-muted">Add footage from a fixed camera to estimate entries and exits.</p>
      </header>
      <div class="grid gap-4 px-5 py-5 sm:px-6">
        <label class="grid min-w-0 gap-1.5 text-sm font-semibold">
          Camera
          <select class="ui-field w-full" bind:value={cameraId} disabled={busy === "upload"}>
            {#each uploadCameras as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
          </select>
        </label>
        <div class="grid min-w-0 gap-1.5 text-sm">
          <label for="upload-files" class="font-semibold">Video files</label>
          <input id="upload-files" bind:files={selectedFiles} onchange={() => uploadError = ""} class="ui-field w-full" name="file" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" aria-describedby="file-hint" multiple required disabled={busy === "upload"} />
          <p id="file-hint" class="text-muted">Up to 8 MP4 or MOV files from one camera. <a class="ui-link" href="/help#export" target="_blank" rel="noopener">Export instructions ↗</a></p>
          {#if fileProblem}
            <p role="alert" class="text-accent break-all">{fileProblem}</p>
          {:else if selectedFiles?.length}
            <ul class="grid gap-1 text-muted" aria-label="Selected recordings">
              {#each Array.from(selectedFiles) as file}
                <li class="flex justify-between gap-2"><span class="break-all">{file.name}</span><span class="shrink-0">{(file.size / 1000000).toFixed(1)} MB</span></li>
              {/each}
            </ul>
          {/if}
        </div>
        <div class="grid min-w-0 gap-1.5 text-sm">
          <label for="upload-start" class="font-semibold">Recording start</label>
          <input id="upload-start" class="ui-field w-full" type="datetime-local" bind:this={startField} bind:value={sourceStart} aria-describedby="start-hint" disabled={busy === "upload"} />
          <p id="start-hint" class="text-muted">A manual start applies to every selected file in your browser’s time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}). Leave blank to use each video’s embedded timestamp or, if it’s missing, the file’s last-modified time.</p>
        </div>
        {#if uploadError}<p class="text-sm text-accent" role="alert">{uploadError}</p>{/if}
      </div>
      <footer class="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-4 sm:px-6">
        <button class="ui-button" type="button" onclick={() => uploadDialog?.close()} disabled={busy === "upload"}>Cancel</button>
        <button class="ui-button ui-button--primary" type="submit" disabled={busy !== "" || !!fileProblem}>
          {busy === "upload" ? "Uploading…" : "Upload and count"}
        </button>
      </footer>
    </form>
  </dialog>
{/if}

<style>
  .recording-grid {
    display: grid;
    align-items: center;
    gap: 0.75rem 1.25rem;
  }

  .recording-columns {
    display: none;
    border-block: 1px solid var(--color-line);
  }

  .recording-row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    scroll-margin-block: 1rem;
  }

  .recording-row:first-child {
    border-top: 1px solid var(--color-line);
  }

  .recording-row:last-child {
    border-radius: 0 0 var(--ui-panel-radius) var(--ui-panel-radius);
  }

  .recording-row > :first-child,
  .recording-actions,
  .recording-details {
    grid-column: 1 / -1;
  }

  .recording-row[data-highlighted="true"] {
    background: #fcf7f1;
  }

  .recording-row[data-highlighted="true"] .recording-icon {
    background: var(--ui-accent-soft);
    color: var(--color-accent);
  }

  .recording-status {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    border-radius: 999px;
    background: var(--ui-surface-subtle);
    padding: 0.3rem 0.65rem;
    color: var(--color-muted);
    font-size: 0.8125rem;
    font-weight: 600;
    line-height: 1.25;
  }

  .recording-status::before {
    width: 0.4rem;
    height: 0.4rem;
    flex: none;
    border-radius: 50%;
    background: currentColor;
    content: "";
  }

  .recording-status[data-tone="ready"] {
    background: #e9f2e9;
    color: #305d3e;
  }

  .recording-status[data-tone="pending"] {
    background: #faf0d9;
    color: #73530d;
  }

  .recording-status[data-tone="danger"] {
    background: #f8e8e3;
    color: var(--color-accent);
  }

  .upload-dialog {
    width: min(32rem, calc(100% - 2rem));
    max-height: calc(100dvh - 2rem);
    margin: auto;
    overflow: auto;
  }

  .upload-dialog::backdrop {
    background: rgb(33 29 25 / 52%);
  }

  @media (min-width: 64rem) {
    .recording-grid {
      grid-template-columns: minmax(0, 1fr) minmax(7.5rem, 0.38fr) minmax(7.5rem, 0.46fr) minmax(15rem, 0.72fr);
    }

    .recording-columns {
      display: grid;
    }

    .recording-row:first-child {
      border-top: 0;
    }

    .recording-row > :first-child,
    .recording-actions {
      grid-column: auto;
    }

    .recording-actions {
      justify-content: flex-end;
    }

    .recording-details {
      margin-inline-start: 3.25rem;
    }
  }
</style>
