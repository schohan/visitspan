<script lang="ts">
  let { label, rows = 3 }: { /** Read out in place of the shapes, such as "Loading recordings". */ label: string; rows?: number } = $props();
</script>

<div class="ui-panel grid gap-3 p-5 sm:p-6" role="status">
  <span class="sr-only">{label}…</span>
  {#each { length: rows }, row}
    <span class={["h-4 rounded bg-line motion-safe:animate-pulse", row % 3 === 0 ? "w-2/5" : row % 3 === 1 ? "w-4/5" : "w-3/5"]} aria-hidden="true"></span>
  {/each}
</div>
