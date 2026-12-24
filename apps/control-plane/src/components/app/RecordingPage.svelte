<script lang="ts">
  import { onMount } from "svelte";
  import { call } from "@/lib/client";
  import PageHeader from "../ui/PageHeader.svelte";
  import ProcessingDiagnostics from "./ProcessingDiagnostics.svelte";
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

  onMount(() => {
    if (!can("person.view")) return;
    // Without names, the review still works and says "Known person".
    void call<{ items: typeof people }>(`/api/orgs/${organizationId}/people`).then((body) => { people = body.items; }, () => {});
  });
</script>

<div class="contents" data-help="review">
  <PageHeader title="Review recording">
    {#if can("camera.view")}<button class="ui-button" type="button" onclick={onback}>← All recordings</button>{/if}
  </PageHeader>
  <ProcessingDiagnostics {organizationId} bind:recordingId canProcess={can("pipeline.manage")} />
  {#if recordingId && can("event.view")}
    <details id="visit-review" class="ui-panel" bind:open={showResults}>
      <summary class="cursor-pointer px-5 py-4 font-semibold">Visits &amp; identity review</summary>
      {#if showResults}
        <Results {organizationId} videoId={recordingId} {cameras} {people} canCorrect={can("event.correct")} canManageVisits={can("visit.manage")} onchanged={() => {}} />
      {/if}
    </details>
  {/if}
</div>
