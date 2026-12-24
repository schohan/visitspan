<script lang="ts">
  let { label, value, prefix = "" }: { label: string; /** Null when unknown. It shows a dash, never 0. */ value: number | string | null; prefix?: string } = $props();
</script>

<!-- Goes inside a <dl>. -->
<div class="min-w-0">
  <dt class="text-sm text-muted">{label}</dt>
  <dd class="text-3xl tabular-nums">{#if value !== null && prefix}<span class="text-base">{prefix}</span>{" "}{/if}{value ?? "—"}</dd>
</div>
