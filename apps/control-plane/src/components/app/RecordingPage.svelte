<script lang="ts">
  import { onMount } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import type { PreviewList } from "@/lib/features/video-processing/preview";
  import { wordsFor } from "@/lib/modules/premises/wording";
  import Alert from "../ui/Alert.svelte";
  import EmptyState from "../ui/EmptyState.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import DirectionCount from "./DirectionCount.svelte";
  import FootagePreview from "./FootagePreview.svelte";
  import Results from "./Results.svelte";

  let { organizationId, cameras, can, recordingId = $bindable(), showResults = $bindable(), onback }: {
    organizationId: string;
    cameras: { id: string; name: string }[];
    can: (permission: string) => boolean;
    recordingId: string;
    showResults: boolean;
    onback: () => void;
  } = $props();

  let people = $state<{ id: string; displayName: string }[]>([]);
  /** The recordings of the same day at the same location. */
  let day = $state.raw<PreviewList | null>(null);
  let error = $state("");
  let actionError = $state("");
  let busy = $state(false);
  let refresh = $state(0);

  const recording = $derived(day?.recordings.find((item) => item.id === recordingId));
  const words = $derived(wordsFor(day?.type));
  const counting = $derived(recording?.count === "counting");
  const seesFootage = $derived(can("camera.view"));

  onMount(() => {
    if (!can("person.view")) return;
    // Without names, the review still works and says "Known person".
    void call<{ items: typeof people }>(`/api/orgs/${organizationId}/people`).then((body) => { people = body.items; }, () => {});
  });

  $effect(() => {
    void refresh;
    const id = recordingId;
    if (!id || !seesFootage) return;
    const controller = new AbortController();
    call<PreviewList>(`/api/orgs/${organizationId}/preview?${new URLSearchParams({ videoId: id })}`, { signal: controller.signal })
      .then((body) => { error = ""; day = body; }, (reason) => { if (!controller.signal.aborted) error = messageOf(reason); });
    return () => controller.abort();
  });

  $effect(() => {
    if (!counting) return;
    const timer = setInterval(() => { refresh += 1; }, 4000);
    return () => clearInterval(timer);
  });

  async function countAgain() {
    if (busy || !recording) return;
    busy = true;
    actionError = "";
    try {
      await call(`/api/orgs/${organizationId}/videos/${recording.id}/${recording.count === "done" ? "reprocess" : "process"}`, { method: "POST", body: { mode: "direction-count" } });
      refresh += 1;
    } catch (reason) {
      actionError = messageOf(reason);
    } finally {
      busy = false;
    }
  }
</script>

<div class="contents" data-help="review">
  <PageHeader id="recording-heading" title="Review recording" note={recording?.name ?? undefined}>
    {#if seesFootage}<button class="ui-button" type="button" onclick={onback}>← All recordings</button>{/if}
  </PageHeader>
  {#if error}<Alert>{error} <button class="ui-link" type="button" onclick={() => (refresh += 1)}>Try again</button></Alert>{/if}
  {#if !seesFootage}
    <EmptyState title="Your role does not include footage" text="Ask an administrator of your organization if you need to see recordings." />
  {:else if day && recording}
    <FootagePreview {organizationId} recordings={day.recordings} timezone={day.timezone} {words} bind:recordingId jump={null} />
    <section class="ui-panel flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5" aria-labelledby="count-heading">
      <div class="grid gap-2">
        <h2 id="count-heading" class="text-xl">Count of this recording</h2>
        {#if recording.entries !== null && recording.exits !== null}<DirectionCount entered={recording.entries} exited={recording.exits} {words} />
        {:else}<p class="text-sm text-muted">{counting ? "Counting now." : recording.count === "failed" ? "The count failed." : recording.count === "none" ? "Not counted yet." : "This older count has no totals here."}</p>{/if}
      </div>
      {#if can("pipeline.manage") && !counting}
        <button class="ui-button" type="button" disabled={busy} onclick={countAgain}>{busy ? "Requesting…" : recording.count === "none" ? "Count people" : "Count again"}</button>
      {/if}
      {#if actionError}<p class="w-full text-sm text-accent" role="alert">{actionError}</p>{/if}
    </section>
  {:else if day}
    <EmptyState title="This recording cannot be played" text="It could not be read, or it is still being received. The Recordings page says which." />
  {:else if !error}
    <Skeleton label="Loading the recording" rows={5} />
  {/if}
  {#if recordingId && can("event.view")}
    <details id="visit-review" class="ui-panel" bind:open={showResults}>
      <summary class="cursor-pointer px-5 py-4 font-semibold">Visits &amp; identity review</summary>
      {#if showResults}
        <Results {organizationId} videoId={recordingId} {cameras} {people} canCorrect={can("event.correct")} canManageVisits={can("visit.manage")} onchanged={() => {}} />
      {/if}
    </details>
  {/if}
</div>
