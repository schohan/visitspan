<script lang="ts">
  import { untrack } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import type { PreviewDetail, PreviewRecording } from "@/lib/features/video-processing/preview";
  import type { Words } from "@/lib/modules/premises/wording";
  import { rove } from "../ui/rove";

  let { organizationId, recordings, timezone, words, recordingId = $bindable(), jump, ondetails }: {
    organizationId: string;
    /** Never empty. In the order they were recorded. */
    recordings: PreviewRecording[];
    timezone: string;
    words: Words;
    recordingId: string;
    /** Go to the first entry or exit between two moments, or to the first moment. */
    jump: { from: number; until: number } | null;
    /** Opens the page of one recording. Left out on that page. */
    ondetails?: (id: string) => void;
  } = $props();

  /** Outlines are loaded for this many seconds at a time. */
  const span = 8;
  const index = $derived(Math.max(0, recordings.findIndex((item) => item.id === recordingId)));
  const recording = $derived(recordings[index]!);
  const base = $derived(`/api/orgs/${organizationId}/preview/${recording.id}`);
  // Plain values: a refresh brings new objects for the same recording, and must not restart the player.
  const id = $derived(recording.id);
  const count = $derived(recording.count);
  const source = $derived(`${base}/media?copy=${recording.copy}`);
  let detail = $state.raw<(PreviewDetail & { id: string }) | null>(null);
  let video = $state<HTMLVideoElement>();
  let time = $state(0);
  let ready = $state(false);
  let error = $state("");
  let mediaError = $state(false);
  let showPeople = $state(true);
  let stop = $state(0);
  /** Where to start once the player can seek, and whether to play. */
  let wanted: { at: number; play: boolean } | null = null;
  let answered: typeof jump = null;

  const passages = $derived(detail?.id === recording.id ? detail.passages : []);
  const people = $derived.by(() => {
    const frames = detail?.id === recording.id ? detail.frames : [];
    const near = frames.length > 1 ? Math.max(0.08, (frames[1]!.time - frames[0]!.time) * 0.8) : 0.5;
    const closest = frames.reduce<(typeof frames)[number] | null>((best, frame) =>
      (best && Math.abs(best.time - time) <= Math.abs(frame.time - time) ? best : frame), null);
    return closest && Math.abs(closest.time - time) <= near ? closest.people : [];
  });
  const part = $derived(Math.floor(time / span) * span);

  const shortTime = $derived(new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: timezone }));
  const exactTime = $derived(new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: timezone }));
  const clock = (seconds: number) => exactTime.format(new Date(Date.parse(recording.start) + seconds * 1000));
  const word = $derived({ entry: words.entry, exit: words.exit });

  $effect(() => {
    const url = `${base}?start=${part}`;
    const loading = id;
    // A count that finishes brings its entries and exits.
    void count;
    const controller = new AbortController();
    call<PreviewDetail>(url, { signal: controller.signal }).then((body) => {
      error = "";
      detail = { ...body, id: loading };
    }, (reason) => { if (!controller.signal.aborted) error = messageOf(reason); });
    return () => controller.abort();
  });

  // A new source: the player starts again.
  $effect(() => {
    void source;
    untrack(() => { time = 0; ready = false; mediaError = false; stop = 0; });
  });

  $effect(() => {
    if (!jump || jump === answered || detail?.id !== recording.id) return;
    answered = jump;
    const start = Date.parse(recording.start);
    const [from, until] = [(jump.from - start) / 1000, (jump.until - start) / 1000];
    const first = passages.find((item) => item.time >= from && item.time < until);
    go(first ? first.time - 2 : from, true);
  });

  function go(at: number, play: boolean) {
    wanted = { at: Math.max(0, Math.min(at, recording.duration)), play };
    if (ready) settle();
  }

  function settle() {
    ready = true;
    mediaError = false;
    if (!wanted || !video) return;
    video.currentTime = wanted.at;
    time = wanted.at;
    // The browser may refuse to play without a click. The person can still press play.
    if (wanted.play) void video.play().catch(() => {});
    wanted = null;
  }

  function open(position: number, play = false) {
    const next = recordings[position];
    if (!next) return;
    wanted = { at: 0, play };
    recordingId = next.id;
  }
</script>

<section class="ui-panel overflow-hidden" aria-labelledby="preview-heading">
  <header class="flex flex-wrap items-end justify-between gap-3 px-4 py-3">
    <h2 id="preview-heading" class="sr-only">Footage</h2>
    <label class="grid min-w-0 flex-1 gap-1 text-sm font-semibold">Recording
      <select class="ui-field w-full" value={recording.id} onchange={(event) => open(event.currentTarget.selectedIndex)}>
        {#each recordings as item (item.id)}<option value={item.id}>{shortTime.format(new Date(item.start))} · {item.camera}</option>{/each}
      </select>
    </label>
    <div class="flex gap-2">
      <button class="ui-button w-11 px-0" type="button" aria-label="Previous recording" disabled={index === 0} onclick={() => open(index - 1)}>←</button>
      <button class="ui-button w-11 px-0" type="button" aria-label="Next recording" disabled={index === recordings.length - 1} onclick={() => open(index + 1)}>→</button>
    </div>
  </header>

  <div class="bg-ink">
    <div class="relative mx-auto" style:max-width={`calc(70vh * ${(recording.width || 16) / (recording.height || 9)})`}>
      {#key source}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          bind:this={video} class="block w-full" controls playsinline preload="metadata"
          aria-label={`Recorded footage from ${recording.camera}`}
          src={source}
          style:aspect-ratio={`auto ${recording.width || 16} / ${recording.height || 9}`}
          onloadedmetadata={settle}
          ontimeupdate={() => { if (video) time = video.currentTime; }}
          onseeking={() => { if (video) time = video.currentTime; }}
          onerror={() => { mediaError = true; }}
          onended={() => open(index + 1, true)}
        ></video>
      {/key}
      {#if showPeople}
        <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          {#each people as person, order (order)}
            <div class="absolute rounded border-2 border-white shadow-[0_0_0_1px_#0009]" style:left={`${person.x * 100}%`} style:top={`${person.y * 100}%`} style:width={`${person.width * 100}%`} style:height={`${person.height * 100}%`}>
              {#if person.passage}
                <!-- At the top of the picture there is no room above the outline. -->
                <span class={["absolute left-0 rounded px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap text-white", person.y < 0.15 ? "top-0" : "bottom-full mb-1"]} style:background={`var(--ui-${person.passage})`}>
                  {person.passage === "entry" ? "▲" : "▼"} {word[person.passage]}
                </span>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
      <p class="pointer-events-none absolute top-2 left-2 rounded bg-ink/80 px-2 py-1 text-xs font-semibold text-paper tabular-nums">Recorded {clock(time)}</p>
    </div>
  </div>

  <div class="grid gap-3 px-4 py-3 text-sm">
    {#if mediaError}<p class="text-accent" role="alert">This recording could not play in the browser.</p>{/if}
    {#if error}<p class="text-accent" role="alert">{error}</p>{/if}

    {#if passages.length}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="relative mx-3 h-14" onkeydown={rove}>
        <div class="absolute inset-x-0 top-1/2 h-px bg-[var(--ui-control-border)]"></div>
        <div class="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-ink" style:left={`${Math.min(100, (time / (recording.duration || 1)) * 100)}%`} aria-hidden="true"></div>
        {#each passages as passage, position (position)}
          <button
            type="button" data-mark tabindex={position === Math.min(stop, passages.length - 1) ? 0 : -1}
            class="absolute grid h-7 w-6 -translate-x-1/2 place-items-center rounded hover:bg-ink/5" class:top-0={passage.direction === "entry"} class:bottom-0={passage.direction === "exit"}
            style:left={`${Math.min(100, (passage.time / (recording.duration || 1)) * 100)}%`} style:color={`var(--ui-${passage.direction})`}
            aria-label={`${word[passage.direction]} at ${clock(passage.time)}`} title={`${word[passage.direction]} at ${clock(passage.time)}`}
            onfocus={() => (stop = position)} onclick={() => go(passage.time, false)}
          ><span aria-hidden="true">{passage.direction === "entry" ? "▲" : "▼"}</span></button>
        {/each}
      </div>
    {/if}
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <p class="text-muted" role="status">
        {#if recording.count === "counting"}Counting {words.both}. This page updates by itself.
        {:else if recording.count === "failed"}The count of this recording failed.
        {:else if recording.count === "none"}This recording has not been counted.
        {:else if passages.length}<span class="text-[var(--ui-entry)]" aria-hidden="true">▲</span> {words.entry} <span class="ml-2 text-[var(--ui-exit)]" aria-hidden="true">▼</span> {words.exit}. Select one to see it.
        {:else if recording.entries || recording.exits}This older count saved no times.
        {:else if detail?.id === recording.id}{words.nobody} in this recording.{/if}
      </p>
      <div class="flex flex-wrap items-center gap-x-4">
        <label class="flex min-h-8 items-center gap-2"><input type="checkbox" bind:checked={showPeople} /> Outline people</label>
        {#if ondetails}<button class="ui-link" type="button" onclick={() => ondetails(recording.id)}>Open recording</button>{/if}
      </div>
    </div>
    {#if passages.length}
      <details>
        <summary class="w-fit font-semibold text-accent">List {words.both} ({passages.length})</summary>
        <ul class="mt-2 flex max-h-48 flex-wrap gap-2 overflow-auto p-1">
          {#each passages as passage, position (position)}
            <li><button class="ui-button" type="button" onclick={() => go(passage.time, false)}>{word[passage.direction]} · {clock(passage.time)}</button></li>
          {/each}
        </ul>
      </details>
    {/if}
  </div>
</section>
