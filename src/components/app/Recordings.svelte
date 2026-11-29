<script lang="ts">
  import { tick } from "svelte";
  import DirectionCount from "./DirectionCount.svelte";

  type Camera = {
    id: string;
    name: string;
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
    createdAt: string;
    jobs: Job[];
    directionCount: { status: string; entered: number | null; left: number | null; error: string | null; olderVersion: boolean } | null;
    created?: boolean;
  };

  let {
    organizationId,
    cameras,
    canUpload,
    canProcess,
    canReview,
    onchanged,
    onreview,
    onopen,
  }: {
    organizationId: string;
    cameras: Camera[];
    canUpload: boolean;
    canProcess: boolean;
    canReview: boolean;
    onchanged: () => Promise<void> | void;
    onreview: (videoId: string) => void;
    onopen?: (videoId: string) => void;
  } = $props();

  let videos = $state<Video[]>([]);
  let cameraId = $state("");
  let sourceStart = $state(localStamp());
  let error = $state("");
  let notice = $state("");
  let busy = $state("");
  let highlighted = $state("");
  let sawPending = false;
  let loadGeneration = 0;

  const listed = $derived([...videos].reverse());

  $effect(() => {
    if (!cameras.some((item) => item.id === cameraId)) cameraId = cameras[0]?.id ?? "";
  });

  $effect(() => {
    void organizationId;
    void load();
  });

  $effect(() => {
    const pending = videos.some(isPending);
    if (!pending || busy) return;
    const timer = setInterval(() => {
      void load();
    }, 4000);
    return () => clearInterval(timer);
  });

  function localStamp(date = new Date()): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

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
      if (!response?.ok || generation !== loadGeneration) return;
      const page = await response.json();
      items.push(...(page.items ?? []));
      cursor = page.nextCursor ?? "";
    } while (cursor);
    if (generation !== loadGeneration || orgId !== organizationId) return;
    videos = items;
    const pending = videos.some(isPending);
    if (sawPending && !pending) await onchanged();
    sawPending = pending;
  }

  async function request(path: string, method: string, body?: FormData | Record<string, unknown>): Promise<Record<string, unknown> | null> {
    error = "";
    const form = body instanceof FormData;
    const response = await fetch(path, {
      method,
      headers: form || body === undefined ? undefined : { "content-type": "application/json" },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => null);
    if (!response) {
      error = "Could not reach the server. Try again.";
      return null;
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.status === 422) {
      const items = Array.isArray(payload.items) ? payload.items : [];
      const reason = items.find((item) => item && typeof item === "object" && "unsupportedReason" in item) as { unsupportedReason?: string } | undefined;
      notice = reason?.unsupportedReason ?? "That recording cannot be processed";
      return payload;
    }
    if (!response.ok) {
      error = typeof payload.error === "string" ? payload.error : "Request failed";
      return payload;
    }
    return payload;
  }

  async function upload(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement) || !cameraId || busy) return;
    busy = "upload";
    notice = "";
    const data = new FormData(form);
    data.set("cameraId", cameraId);
    if (sourceStart) data.set("sourceStart", new Date(sourceStart).toISOString());
    const payload = await request(`/api/orgs/${organizationId}/videos`, "POST", data);
    busy = "";
    if (!payload || error) return;
    const items = Array.isArray(payload.items) ? (payload.items as Video[]) : [];
    if (!notice) notice = items.some((item) => item.directionCount) ? "People count requested" : uploadNotice(items);
    const input = form.querySelector('input[type="file"]');
    if (input instanceof HTMLInputElement) input.value = "";
    highlighted = items[0]?.id ?? "";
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
    notice = "";
    const payload = await request(`/api/orgs/${organizationId}/videos/${video.id}/process`, "POST", { mode: "direction-count" });
    const updated = payload?.video as Video | undefined;
    if (updated?.id) videos = videos.map((item) => item.id === updated.id ? updated : item);
    busy = "";
  }

  function hasOutcome(video: Video): boolean {
    return video.jobs.some((job) => job.status === "completed");
  }

  function jobLabel(job: Job): string {
    const name =
      job.kind === "normalize" ? "normalize"
      : job.kind === "extract" ? "frames"
      : job.kind === "correlate" ? "visits"
      : job.kind === "review" ? "review"
      : job.kind === "consolidate" || job.segmentIndex < 0 ? "merge"
      : `segment ${job.segmentIndex}`;
    const visits = job.result ? ` · ${job.result.visitCount} visits` : "";
    const problem = job.error ? ` · ${job.error}` : "";
    return `${name} ${job.status}${visits}${problem}`;
  }

  function duration(seconds: number | null): string {
    if (seconds === null) return "unknown length";
    if (seconds < 90) return `${Math.round(seconds)}s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes}m ${Math.round(seconds % 60)}s`;
  }

  function size(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
</script>

<section class="flex flex-col gap-4 rounded-2xl border border-line bg-panel p-4">
  <div class="flex flex-col gap-1">
    <h2 class="text-2xl">Recording library</h2>
    <p class="text-sm text-stone-600">Upload camera footage to estimate how many people entered and left. Use a fixed camera facing the path people walk.</p>
  </div>
  {#if cameras.length === 0}
    {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
    <p class="text-sm text-stone-600">Add a camera before uploading a recording.</p>
  {:else}
    {#if canUpload}
      <form class="flex flex-col gap-2" onsubmit={upload}>
        <label class="flex flex-col gap-1 text-sm">
          Camera
          <select class="rounded-md border border-line px-3 py-2" bind:value={cameraId}>
            {#each cameras as item (item.id)}
              <option value={item.id}>{item.name}</option>
            {/each}
          </select>
        </label>
        <label class="flex flex-col gap-1 text-sm">
          Recording
          <input class="text-sm" name="file" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" multiple required />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          Recording start
          <input class="rounded-md border border-line px-3 py-2" type="datetime-local" bind:value={sourceStart} />
        </label>
        <div class="flex flex-wrap gap-2">
          <button class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink disabled:opacity-60" type="submit" disabled={busy !== ""}>
            {busy === "upload" ? "Uploading…" : "Upload and count"}
          </button>
        </div>
      </form>
    {/if}

    {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
    {#if notice}<p class="text-sm" role="status">{notice}</p>{/if}

    <ul class="flex flex-col gap-2">
      {#each listed as video (video.id)}
        <li id={`recording-${video.id}`} class={`flex flex-col gap-2 rounded-xl border px-4 py-3 text-sm ${video.id === highlighted ? "border-accent bg-stone-50" : "border-line"}`}>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span>
              {video.originalName ?? "Recording"} · {cameraName(video.cameraId)} · {video.status} · {duration(video.durationSeconds)} · {size(video.byteSize)}
              {#if video.codec}· {video.codec}{/if}
            </span>
            <span class="flex flex-wrap gap-2">
              {#if canProcess && video.status === "ready" && (!video.directionCount || video.directionCount.status === "failed" || (video.directionCount.olderVersion && video.directionCount.status === "completed"))}
                <button class="rounded-full border border-line px-4 py-2 text-sm disabled:opacity-60" type="button" disabled={busy !== ""} onclick={() => countPeople(video)}>
                  {video.directionCount?.status === "failed" ? "Retry count" : video.directionCount ? "Update count" : "Count people"}
                </button>
              {/if}
              <button class="rounded-full border border-line px-4 py-2 text-sm" type="button" onclick={() => onreview(video.id)}>Review recording</button>
              {#if canReview && hasOutcome(video)}
                <button class="rounded-full border border-line px-4 py-2 text-sm" type="button" onclick={() => onopen?.(video.id)}>Review visits</button>
              {/if}
            </span>
          </div>
          {#if video.directionCount}
            <DirectionCount count={video.directionCount} />
          {:else if video.status === "ready"}
            <p class="text-stone-600">Door counting has not run for this recording.</p>
          {/if}
          {#if video.unsupportedReason}
            <p class="text-stone-600">{video.unsupportedReason}</p>
          {:else if video.jobs.length > 0}
            <ul class="flex flex-col gap-1 text-stone-600">
              {#each video.jobs as job (job.id)}
                <li>{jobLabel(job)}</li>
              {/each}
            </ul>
          {/if}
        </li>
      {:else}
        <li class="text-sm text-stone-600">No recordings yet.</li>
      {/each}
    </ul>

  {/if}
</section>
