<script lang="ts">
  let { entered, exited }: { entered: number; exited: number } = $props();
</script>

<dl class="flex flex-wrap gap-x-5 gap-y-2 sm:gap-x-7" aria-label="Estimated people counts">
  <div class="flex flex-col-reverse gap-0.5">
    <dt class="text-xs text-muted">Entered</dt>
    <dd class="text-xl leading-none font-semibold tabular-nums">{entered}</dd>
  </div>
  <div class="flex flex-col-reverse gap-0.5">
    <dt class="text-xs text-muted">Exited</dt>
    <dd class="text-xl leading-none font-semibold tabular-nums">{exited}</dd>
  </div>
</dl>
