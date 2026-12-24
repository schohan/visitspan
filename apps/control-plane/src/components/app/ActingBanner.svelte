<script lang="ts">
  import { onMount } from "svelte";
  import { call, messageOf, roleLabel } from "@/lib/client";
  import type { Navigation } from "@/lib/navigation/shell.svelte";

  let { acting }: { acting: NonNullable<Navigation["acting"]> } = $props();

  let until = $state("");
  let busy = $state(false);
  let error = $state("");

  const tenantHref = $derived(`/app/admin/tenants/${acting.org}`);

  onMount(() => {
    const end = new Date(acting.expiresAt);
    // In the browser only: the server does not know this person's time zone.
    until = end.toLocaleTimeString(undefined, { timeStyle: "short" });
    const timer = setTimeout(() => location.assign(tenantHref), Math.max(0, end.getTime() - Date.now()));
    return () => clearTimeout(timer);
  });

  async function exit() {
    busy = true;
    error = "";
    try {
      await call("/api/admin/role", { method: "DELETE" });
      location.assign(tenantHref);
    } catch (reason) {
      error = messageOf(reason);
      busy = false;
    }
  }
</script>

<div class="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-accent px-4 py-2 text-sm text-accent-ink sm:px-6" role="region" aria-label="Assumed role">
  <p class="min-w-0 break-words">Acting as <strong>{roleLabel(acting.role)}</strong> in <strong>{acting.orgName}</strong>{until ? ` until ${until}` : ""}</p>
  <button class="ui-button" type="button" disabled={busy} onclick={exit}>Exit role</button>
  {#if error}<p class="w-full" role="alert">{error}</p>{/if}
</div>
