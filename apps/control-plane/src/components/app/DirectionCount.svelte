<script lang="ts">
  import { wordsFor, type Words } from "@/lib/modules/premises/wording";

  let { entered, exited, words = wordsFor("other") }: { entered: number; exited: number; words?: Words } = $props();
</script>

<dl class="flex flex-wrap gap-x-5 gap-y-2 sm:gap-x-7" aria-label="Estimated people counts">
  <div class="flex flex-col-reverse gap-0.5">
    <dt class="text-xs text-muted">{words.entered}</dt>
    <dd class="text-xl leading-none font-semibold tabular-nums">{entered}</dd>
  </div>
  <div class="flex flex-col-reverse gap-0.5">
    <dt class="text-xs text-muted">{words.exited}</dt>
    <dd class="text-xl leading-none font-semibold tabular-nums">{exited}</dd>
  </div>
</dl>
