<script lang="ts">
  let { label, type = "submit" }: { label: string; type?: "button" | "submit" } = $props();
</script>

<button
  {type}
  class="ui-button ui-button--primary"
>
  {label}
</button>
