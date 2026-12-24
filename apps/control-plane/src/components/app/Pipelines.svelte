<script lang="ts">
  import { onMount } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import Alert from "../ui/Alert.svelte";

  let { organizationId, canManage }: { organizationId: string; canManage: boolean } = $props();

  type Pipeline = { id: string; name: string; version: number; status: string; versionLabel: string };

  const path = $derived(`/api/orgs/${organizationId}/pipelines`);
  let pipelines = $state<Pipeline[]>([]);
  let name = $state("Gate entry");
  let error = $state("");
  let busy = $state(false);

  const load = async () => { pipelines = (await call<{ items: Pipeline[] }>(path)).items; };

  onMount(() => { load().catch((reason) => { error = messageOf(reason); }); });

  async function change(address: string, body?: unknown) {
    if (busy) return;
    busy = true;
    error = "";
    try {
      await call(address, { method: "POST", body });
      await load();
    } catch (reason) {
      error = messageOf(reason);
    }
    busy = false;
  }

  function addDraft(event: SubmitEvent) {
    event.preventDefault();
    void change(path, {
      name,
      configuration: {
        stages: [
          { id: "detect", module: "person_detection", strategy: "single", provider: "scripted" },
          { id: "track", module: "person_tracking", strategy: "single", dependsOn: ["detect"] },
          { id: "direction", module: "direction_detection", strategy: "single", dependsOn: ["track"] },
          { id: "events", module: "event_generation", strategy: "single", dependsOn: ["direction"] },
        ],
      },
    });
  }
</script>

<section class="grid gap-3" aria-labelledby="pipelines-heading">
  <h2 class="text-2xl" id="pipelines-heading">Pipelines</h2>
  {#if error}<Alert>{error}</Alert>{/if}
  <ul class="grid gap-2">
    {#each pipelines as pipeline (pipeline.id)}
      <li class="ui-panel flex items-center justify-between px-4 py-3 text-sm">
        <span>{pipeline.name} v{pipeline.version} · {pipeline.status} · {pipeline.versionLabel}</span>
        {#if canManage && pipeline.status !== "active"}
          <button class="ui-link" type="button" disabled={busy} onclick={() => change(`${path}/${pipeline.id}/activate`)}>Activate</button>
        {/if}
      </li>
    {:else}
      <li class="text-sm text-muted">No pipelines yet.</li>
    {/each}
  </ul>
  {#if canManage}
    <form class="flex gap-2" onsubmit={addDraft}>
      <input class="ui-field min-w-0 flex-1" aria-label="Pipeline name" bind:value={name} required />
      <button class="ui-button" type="submit" disabled={busy}>Add draft</button>
    </form>
  {/if}
</section>
