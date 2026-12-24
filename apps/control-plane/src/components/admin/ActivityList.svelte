<script lang="ts" module>
  export type Activity = { at: string; action: string; by: string; assumedRole: string | null; organization: string | null };
</script>

<script lang="ts">
  import { roleLabel } from "@/lib/client";

  let { items, showOrganization = false }: { items: Activity[]; showOrganization?: boolean } = $props();
</script>

<ul class="ui-panel divide-y divide-line text-sm">
  {#each items as item, index (index)}
    <li class="flex flex-wrap justify-between gap-x-4 px-4 py-2">
      <span class="min-w-0 break-words">{item.action} · {item.by}{item.assumedRole ? ` as ${roleLabel(item.assumedRole)}` : ""}{showOrganization && item.organization ? ` · ${item.organization}` : ""}</span>
      <time class="text-muted" datetime={item.at}>{new Date(item.at).toLocaleString()}</time>
    </li>
  {:else}
    <li class="px-4 py-3 text-muted">Nothing recorded yet.</li>
  {/each}
</ul>
