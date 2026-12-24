<script lang="ts">
  import { onMount } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import Alert from "../ui/Alert.svelte";
  import EmptyState from "../ui/EmptyState.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import DailyReports from "./DailyReports.svelte";
  import TodayTraffic from "./TodayTraffic.svelte";
  import type { Equipment } from "./equipment.svelte";

  let { organizationId, equipment, can, onupload, onsetup, onopen }: {
    organizationId: string;
    equipment: Equipment;
    can: (permission: string) => boolean;
    onupload: () => void;
    onsetup: () => void;
    onopen: (recordingId: string, results?: boolean) => void;
  } = $props();

  type Person = { id: string; displayName: string };
  type PersonEvent = { id: string; eventType: string; personId: string | null; reviewStatus: string; identityStatus: string | null; videoFileId: string | null };
  type Visit = {
    id: string; status: string; personId: string | null; durationSeconds: number | null;
    exitTimestamp: string | null; entryEventId: string | null; exitEventId: string | null;
  };
  type Video = { id: string; originalName: string | null; cameraId: string; directionCount: { status: string } | null; jobs: { status: string }[] };
  type CoverageCamera = {
    cameraId: string; name: string; gaps: unknown[]; failed: number; unsupported: number; backlog: number; processed: number; lastSuccess: string | null;
  };

  let people = $state<Person[]>([]);
  let events = $state<PersonEvent[]>([]);
  let visits = $state<Visit[]>([]);
  let videos = $state<Video[]>([]);
  let coverage = $state<CoverageCamera[] | null>(null);
  let assignPersonId = $state("");
  let loading = $state(true);
  let error = $state("");

  const processed = $derived(videos.filter((video) => video.directionCount?.status === "completed" || video.jobs.some((job) => job.status === "completed")));
  const attentionVisits = $derived(
    visits.filter((visit) => visit.status === "needs_review" || visit.status === "incomplete" || (visit.status === "open" && visit.exitTimestamp === null)),
  );
  const attentionEvents = $derived(
    events.filter((event) => event.identityStatus === "ambiguous" || event.identityStatus === "pending_review" || event.reviewStatus === "pending_review"),
  );

  async function load() {
    error = "";
    const path = `/api/orgs/${organizationId}`;
    const list = <T,>(permission: string, resource: string, show: (items: T[]) => void) =>
      can(permission) ? call<{ items: T[] }>(`${path}/${resource}`).then((body) => show(body.items)) : null;
    const results = await Promise.allSettled([
      list<Person>("person.view", "people", (items) => { people = items; }),
      list<PersonEvent>("event.view", "events?limit=50", (items) => { events = items; }),
      list<Visit>("visit.view", "visits?limit=50", (items) => { visits = items; }),
      list<Video>("camera.view", "videos?limit=50&order=newest", (items) => { videos = items; }),
      can("analytics.view") ? call<{ cameras: CoverageCamera[] }>(`${path}/analytics/coverage`).then((body) => { coverage = body.cameras; }) : null,
    ]);
    if (results.some((result) => result.status === "rejected")) error = "Could not load all of the dashboard.";
    loading = false;
  }

  onMount(() => { void load(); });

  async function correct(eventId: string) {
    error = "";
    try {
      await call(`/api/orgs/${organizationId}/events/${eventId}/correct`, {
        method: "POST", body: { personId: assignPersonId || null, note: "Corrected from the workspace" },
      });
      await load();
    } catch (reason) {
      error = messageOf(reason);
    }
  }

  const personLabel = (id: string | null) => (id ? people.find((person) => person.id === id)?.displayName ?? "Known person" : "Unknown");
  const cameraLabel = (id: string) => equipment.cameras.find((camera) => camera.id === id)?.name ?? "Camera";

  function videoForVisit(visit: Visit): string | null {
    const event = (id: string | null) => events.find((item) => item.id === id)?.videoFileId;
    return event(visit.entryEventId) ?? event(visit.exitEventId) ?? null;
  }

  function visitLabel(status: string): string {
    if (status === "needs_review") return "Needs review";
    if (status === "incomplete") return "Incomplete";
    if (status === "open") return "Still on site";
    return status;
  }
</script>

<PageHeader title="Dashboard">
  {#if can("camera.view") && can("camera.manage") && equipment.hasCamera}
    <button class="ui-button" type="button" onclick={onupload}>Upload recordings</button>
  {:else if !equipment.loading && !equipment.error && (can("location.manage") || can("camera.manage")) && !equipment.hasCamera}
    <button class="ui-button ui-button--primary" type="button" onclick={onsetup}>Set up recording</button>
  {/if}
</PageHeader>

{#if error}<Alert>{error} <button class="ui-link" type="button" onclick={load}>Try again</button></Alert>{/if}

{#if can("analytics.view")}
  <DailyReports {organizationId} />
  {#if equipment.activeLocations.length}<TodayTraffic {organizationId} locations={equipment.activeLocations} />{/if}
{/if}

{#if loading}
  <Skeleton label="Loading recordings and coverage" rows={5} />
{:else}
  {#if can("event.view") || can("visit.view")}
    <section class="flex flex-col gap-3" aria-labelledby="attention-heading">
      <h2 class="text-2xl" id="attention-heading">Needs review</h2>
      <ul class="flex flex-col gap-2">
        {#each attentionVisits as visit (visit.id)}
          {@const video = videoForVisit(visit)}
          <li class="ui-panel flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <span>{visitLabel(visit.status)} · {personLabel(visit.personId)}{#if visit.durationSeconds !== null} · {Math.round(visit.durationSeconds / 60)} min{/if}</span>
            {#if video}<button class="ui-button" type="button" onclick={() => onopen(video, true)}>Review results</button>{/if}
          </li>
        {/each}
        {#each attentionEvents as item (item.id)}
          {@const video = item.videoFileId}
          <li class="ui-panel flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <span>{item.eventType} · {personLabel(item.personId)} · identity needs review</span>
            {#if video}
              <button class="ui-button" type="button" onclick={() => onopen(video, true)}>Review results</button>
            {:else if can("event.correct")}
              <span class="flex flex-wrap items-center gap-2">
                <select class="ui-field" aria-label="Person" bind:value={assignPersonId}>
                  <option value="">Unknown</option>
                  {#each people as person (person.id)}<option value={person.id}>{person.displayName}</option>{/each}
                </select>
                <button class="ui-link" type="button" onclick={() => correct(item.id)}>Save identity</button>
              </span>
            {/if}
          </li>
        {/each}
        {#if attentionVisits.length === 0 && attentionEvents.length === 0}
          <li class="text-sm text-muted">Nothing is waiting for review.</li>
        {/if}
      </ul>
    </section>
  {/if}

  {#if can("camera.view")}
    <section class="flex flex-col gap-3" aria-labelledby="processed-heading">
      <h2 class="text-2xl" id="processed-heading">Processed recordings</h2>
      {#if processed.length}
        <ul class="flex flex-col gap-2">
          {#each processed.slice(0, 5) as video (video.id)}
            <li class="ui-panel flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
              <span>{video.originalName ?? "Recording"} · {cameraLabel(video.cameraId)}</span>
              <button class="ui-button" type="button" onclick={() => onopen(video.id)}>Review recording</button>
            </li>
          {/each}
        </ul>
      {:else}
        <EmptyState title="No processed recordings yet" text="Upload a recording from a camera at a doorway. Its entries and exits are counted, and it appears here." />
      {/if}
    </section>
  {/if}

  {#if coverage}
    <section class="flex flex-col gap-3" aria-labelledby="coverage-heading">
      <h2 class="text-2xl" id="coverage-heading">Recording coverage</h2>
      <ul class="flex flex-col gap-2">
        {#each coverage as camera (camera.cameraId)}
          <li class="ui-panel px-4 py-3 text-sm">
            {camera.name} · processed {camera.processed} · failed {camera.failed} · unsupported {camera.unsupported} · waiting {camera.backlog}
            {#if camera.gaps.length > 0}· {camera.gaps.length} gap{camera.gaps.length === 1 ? "" : "s"}{/if}
            {#if camera.lastSuccess}· last processed {new Date(camera.lastSuccess).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}{/if}
          </li>
        {:else}
          <li class="text-sm text-muted">No cameras yet.</li>
        {/each}
      </ul>
    </section>
  {/if}
{/if}
