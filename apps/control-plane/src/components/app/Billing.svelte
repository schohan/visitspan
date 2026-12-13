<script lang="ts">
  import { onMount } from "svelte";
  let { organizationId }: { organizationId: string } = $props();
  type Offer = { plan: string; name: string; amount: number; interval: "monthly" | "yearly" };
  type Summary = {
    plan: string; limits: { maxSeats: number; maxTeams: number }; usage: { currentSeats: number };
    status?: string; offers: Offer[]; portal: boolean;
  };
  const path = $derived(`/api/orgs/${organizationId}/billing/checkout`);
  const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  let summary = $state<Summary>();
  let busy = $state(false);
  let error = $state("");
  let returned = $state(false);

  async function load() {
    busy = true;
    error = "";
    try {
      const response = await fetch(path, { cache: "no-store" });
      if (!response.ok) throw new Error();
      summary = await response.json();
    } catch {
      error = "Couldn’t load the current plan. Try refreshing.";
    } finally {
      busy = false;
    }
  }

  async function open(offer?: Offer) {
    busy = true;
    error = "";
    try {
      const response = await fetch(path, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(offer ? { plan: offer.plan, interval: offer.interval } : { portal: true }),
      });
      const data = await response.json();
      if (!response.ok) {
        error = data.error ?? "Unable to open billing.";
        return;
      }
      const url = new URL(data.url);
      if (!["https://checkout.stripe.com", "https://billing.stripe.com"].includes(url.origin)) throw new Error();
      location.assign(url.href);
    } catch {
      error = "Couldn’t connect to Stripe. Please try again.";
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    const url = new URL(location.href);
    returned = url.searchParams.get("billing") === "returned";
    if (returned) {
      url.searchParams.delete("billing");
      history.replaceState(history.state, "", url);
      document.getElementById("billing")?.scrollIntoView();
    }
    void load();
  });
</script>

<section class="ui-panel grid gap-4 p-5" id="billing" aria-labelledby="billing-heading">
  <div class="flex items-center justify-between gap-3">
    <h2 id="billing-heading" class="text-2xl">Billing</h2>
    <button class="ui-link text-sm" disabled={busy} onclick={load}>Refresh</button>
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if summary}
    <div>
      <p class="font-semibold capitalize">{summary.plan === "free" ? "Starter" : summary.plan} {summary.status ? " · " + summary.status.replaceAll("_", " ") : ""}</p>
      <p class="text-sm text-muted">{summary.usage.currentSeats} of {summary.limits.maxSeats} seats used · Up to {summary.limits.maxTeams} teams</p>
    </div>
    {#if returned && summary.plan === "free"}<p role="status">Waiting for subscription confirmation. Refresh to check again.</p>{/if}
    {#if summary.offers.length || summary.portal}
      <p class="text-sm font-semibold text-accent">Stripe test mode · Use test payment details only</p>
      {#each summary.offers as offer}
        <button class="ui-button" disabled={busy} onclick={() => open(offer)}>
          {offer.name} · {money.format(offer.amount / 100)} {offer.interval === "yearly" ? "per year" : "per month"}
        </button>
      {/each}
      {#if summary.portal}<button class="ui-button" disabled={busy} onclick={() => open()}>Manage test billing ↗</button>{/if}
    {:else}
      <p class="text-sm text-muted">Online upgrades are unavailable. No payment is collected here.</p>
    {/if}
  {:else if busy}
    <p role="status">Loading plan…</p>
  {/if}
</section>
