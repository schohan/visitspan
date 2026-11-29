<script lang="ts">
  let { label, type = "submit" }: { label: string; type?: "button" | "submit" } = $props();
</script>

<button
  {type}
  class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:opacity-90"
>
  {label}
</button>
