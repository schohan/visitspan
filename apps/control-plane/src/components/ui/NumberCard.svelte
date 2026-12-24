<script lang="ts">
  let { label, value, prefix = "", note = "" }: {
    label: string;
    /** Null when unknown. It shows a dash, never 0. */
    value: number | string | null;
    prefix?: string;
    /** A comparison, or why the number is unknown. */
    note?: string;
  } = $props();
</script>

<!-- Goes inside a <dl>. -->
<div class="ui-panel min-w-0 p-4">
  <dt class="text-sm text-muted">{label}</dt>
  <dd>
    <span class="block text-2xl font-semibold sm:text-3xl">{#if value !== null && prefix}<span class="text-base">{prefix}</span>{" "}{/if}{value ?? "—"}</span>
    {#if note}<span class="mt-1 block text-xs leading-snug text-muted">{note}</span>{/if}
  </dd>
</div>
