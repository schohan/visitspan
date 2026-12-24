<script lang="ts">
  let { label, hint, path }: { label: string; hint: string; path: string } = $props();
  const id = $props.id();
  const href = $derived(new URL(path, location.origin).href);
</script>

<!-- A link that is shown once. Focusing it selects it, ready to copy. -->
<section class="ui-panel grid gap-2 bg-[var(--ui-surface-subtle)] p-5 sm:p-6">
  <label class="font-semibold" for={id}>{label}</label>
  <p class="text-sm text-muted">{hint}</p>
  <input {id} class="ui-field w-full max-w-2xl" value={href} readonly onfocus={(event) => event.currentTarget.select()} />
</section>
