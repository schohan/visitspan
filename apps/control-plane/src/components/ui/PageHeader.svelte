<script lang="ts">
  import type { Snippet } from "svelte";

  let { title, note, id, children }: { title: string; note?: string; /** Set it to move focus to the title. */ id?: string; /** Buttons for the whole page. */ children?: Snippet } = $props();
</script>

<header class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
  <div class="min-w-0">
    <h1 {id} class="ui-page-title break-words" tabindex={id ? -1 : undefined}>{title}</h1>
    {#if note}<p class="mt-1 text-muted">{note}</p>{/if}
  </div>
  {#if children}<div class="flex flex-wrap items-center gap-3">{@render children()}</div>{/if}
</header>
