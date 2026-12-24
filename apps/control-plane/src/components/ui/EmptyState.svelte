<script lang="ts">
  import type { Snippet } from "svelte";

  let { title, text, children }: { title: string; text?: string; /** The next step, as a button or link. */ children?: Snippet } = $props();
</script>

<div class="grid justify-items-start gap-2 rounded-[var(--ui-panel-radius)] border border-dashed border-[var(--ui-control-border)] p-5 sm:p-6">
  <p class="font-semibold">{title}</p>
  {#if text}<p class="max-w-prose text-sm text-muted">{text}</p>{/if}
  {@render children?.()}
</div>
