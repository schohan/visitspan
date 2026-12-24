<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import { call, messageOf } from "@/lib/client";

  type Item = { id: string; label: string; state: "ok" | "problem" | "off"; detail: string; at: string | null };

  const states = { ok: "Working", problem: "Needs attention", off: "Not in use" };
  const links: Record<string, { href: string; label: string }> = {
    queue: { href: "/app/admin/jobs#status=failed", label: "Failed jobs" },
    worker: { href: "/app/admin/logs#service=worker", label: "Logs" },
    reporting: { href: "/app/admin/logs#service=reporting", label: "Logs" },
  };

  let items = $state<Item[]>([]);
  let checkedAt = $state("");
  let loading = $state(false);
  let error = $state("");
  const problems = $derived(items.filter((item) => item.state === "problem").length);

  async function load() {
    if (loading) return;
    loading = true;
    error = "";
    try {
      ({ items, checkedAt } = await call<{ items: Item[]; checkedAt: string }>("/api/admin/health"));
    } catch (reason) {
      // Old results next to a failed check would look current.
      items = [];
      checkedAt = "";
      error = messageOf(reason);
    } finally {
      loading = false;
    }
  }

  onMount(load);
</script>

<div class="flex flex-wrap items-end justify-between gap-3">
  <div>
    <h1 class="ui-page-title">Health</h1>
    <p class="mt-2 text-muted" role="status">
      {#if checkedAt}{problems === 0 ? "Everything in use is working." : problems === 1 ? "One thing needs attention." : `${problems} things need attention.`} Checked {new Date(checkedAt).toLocaleTimeString()}.
      {:else if loading}Checking…{/if}
    </p>
  </div>
  <button class="ui-button" type="button" disabled={loading} onclick={load}>Check again</button>
</div>

{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if items.length > 0}
  <ul class="ui-panel divide-y divide-line" aria-label="Checks">
    {#each items as item (item.id)}
      <li class="flex items-start justify-between gap-4 px-4 py-3">
        <div class="min-w-0">
          <h2 class="text-base font-semibold">{item.label}</h2>
          <p class="text-sm break-words text-muted">{item.detail}{#if item.at}{" "}<time datetime={item.at}>{new Date(item.at).toLocaleString()}</time>.{/if}
            {#if item.state !== "off" && links[item.id]}{" "}<a class="ui-link" href={links[item.id]!.href}>{links[item.id]!.label}</a>{/if}</p>
        </div>
        <Badge label={states[item.state]} alert={item.state === "problem"} />
      </li>
    {/each}
  </ul>
{/if}
