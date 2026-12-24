<script lang="ts">
  let { label, alert = false }: { label: string; alert?: boolean } = $props();
</script>

<span class={["rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap capitalize", alert ? "bg-[var(--ui-accent-soft)] text-accent" : "bg-stone-100 text-stone-700"]}>{label}</span>
