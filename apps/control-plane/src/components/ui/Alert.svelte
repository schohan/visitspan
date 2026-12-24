<script lang="ts">
  import type { Snippet } from "svelte";

  let { tone = "error", children }: { tone?: "error" | "info"; children: Snippet } = $props();
</script>

<div
  class={["flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-4 py-3 text-sm", tone === "error" ? "border border-accent/30 bg-panel text-accent" : "bg-[var(--ui-accent-soft)] text-ink"]}
  role={tone === "error" ? "alert" : "status"}
>
  {@render children()}
</div>
