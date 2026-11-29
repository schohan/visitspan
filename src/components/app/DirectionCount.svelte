<script lang="ts">
  let { count }: {
    count: { status: string; entered: number | null; left: number | null; error: string | null };
  } = $props();
</script>

{#if count.status === "completed" && count.entered !== null && count.left !== null}
  <dl class="grid grid-cols-2 gap-2" aria-label="Estimated people counts">
    <div class="rounded-lg bg-stone-100 p-3">
      <dt>Entered</dt>
      <dd class="text-2xl font-semibold tabular-nums">{count.entered}</dd>
    </div>
    <div class="rounded-lg bg-stone-100 p-3">
      <dt>Left</dt>
      <dd class="text-2xl font-semibold tabular-nums">{count.left}</dd>
    </div>
  </dl>
{:else if count.status === "failed"}
  <p class="text-accent" role="alert">{count.error ?? "People counting failed."}</p>
{:else if count.status === "running"}
  <p role="status">Counting people…</p>
{:else}
  <p role="status">Waiting for the processing worker…</p>
{/if}
