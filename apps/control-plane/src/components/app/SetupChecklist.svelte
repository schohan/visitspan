<script lang="ts">
  import type { Equipment } from "./equipment.svelte";

  let { equipment, can, onsetup, onupload }: {
    equipment: Equipment; can: (permission: string) => boolean; onsetup: () => void; onupload: () => void;
  } = $props();

  const steps = $derived([
    { title: "Add your location", text: "The building or vehicle where you count people, with its time zone and opening hours.", done: equipment.activeLocations.length > 0,
      action: "Add a location", allowed: can("location.manage"), go: onsetup },
    { title: "Add a camera", text: "A fixed camera that sees people on both sides of a doorway.", done: equipment.hasCamera,
      action: "Add a camera", allowed: can("camera.manage"), go: onsetup },
    { title: "Upload a recording", text: "A short clip is enough. Its entries and exits appear here, next to the footage.", done: false,
      action: "Upload a recording", allowed: can("camera.manage"), go: onupload },
  ]);
  const next = $derived(steps.findIndex((step) => !step.done));
</script>

<section class="ui-panel grid gap-5 p-5 sm:p-6" aria-labelledby="checklist-heading">
  <div>
    <h2 id="checklist-heading" class="text-2xl">Get your first count</h2>
    <p class="mt-1 text-muted">Three steps, then this page shows who comes and goes.</p>
  </div>
  <ol class="grid gap-4">
    {#each steps as step, index (step.title)}
      <li class="flex gap-3" aria-current={index === next ? "step" : undefined}>
        <span class={["grid size-7 shrink-0 place-items-center rounded-full border text-sm font-semibold", step.done ? "border-transparent bg-[var(--ui-accent-soft)] text-accent" : index === next ? "border-transparent bg-accent text-accent-ink" : "border-line text-muted"]} aria-hidden="true">{step.done ? "✓" : index + 1}</span>
        <div class="grid justify-items-start gap-1">
          <p class="font-semibold">{step.title}{#if step.done}{" "}<span class="font-normal text-muted">· Done</span>{/if}</p>
          {#if !step.done}<p class="text-sm text-muted">{step.text}</p>{/if}
          {#if index === next}
            {#if step.allowed}<button class="ui-button ui-button--primary mt-2" type="button" onclick={step.go}>{step.action}</button>
            {:else}<p class="text-sm">Ask your administrator to do this step.</p>{/if}
          {/if}
        </div>
      </li>
    {/each}
  </ol>
</section>
