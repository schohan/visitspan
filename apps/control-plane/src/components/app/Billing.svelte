<script lang="ts">
  import Alert from "../ui/Alert.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import { onMount } from "svelte";
  import PricingPlans from "@/marketing/PricingPlans.svelte";
  import { call, messageOf } from "@/lib/client";
  import { discountLength, money, type Discount } from "@/lib/money";
  import type { PlansConfig } from "@/lib/site/types";
  let { organizationId }: { organizationId: string } = $props();
  type Offer = { plan: string; name: string; amount: number; interval: "monthly" | "yearly" };
  type Summary = {
    plan: string; limits: { maxSeats: number; maxTeams: number }; usage: { currentSeats: number };
    status?: string; offers: Offer[]; portal: boolean; subscribed: boolean;
    catalog: PlansConfig | null; discount: Discount | null;
  };
  const path = $derived(`/api/orgs/${organizationId}/billing/checkout`);
  const discountPath = $derived(`/api/orgs/${organizationId}/billing/discount`);
  let summary = $state<Summary>();
  let busy = $state(false);
  let error = $state("");
  let returned = $state(false);
  let code = $state("");
  let codeError = $state("");
  const planName = (id: string) => summary?.catalog?.plans.find((plan) => plan.id === id)?.name ?? id;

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
  async function changeCode(method: "POST" | "DELETE") {
    if (!summary) return;
    busy = true;
    codeError = "";
    try {
      const result = await call<{ discount?: Discount }>(discountPath, { method, body: method === "POST" ? { code } : undefined });
      summary.discount = result.discount ?? null;
      code = "";
    } catch (reason) {
      codeError = messageOf(reason);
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
    }
    void load();
  });
</script>

<PageHeader title="Billing">
  <button class="ui-link text-sm" type="button" disabled={busy} onclick={load}>Refresh</button>
</PageHeader>
{#if error}<Alert>{error}</Alert>{/if}
{#if summary}
  <section class="ui-panel grid gap-3 p-5 sm:p-6" aria-labelledby="current-plan">
    <h2 id="current-plan" class="text-2xl">Current plan</h2>
    <div>
      <p class="font-semibold">{planName(summary.plan)}{summary.status ? ` · ${summary.status.replaceAll("_", " ")}` : ""}</p>
      <p class="text-sm text-muted">{summary.usage.currentSeats} of {summary.limits.maxSeats} seats used · Up to {summary.limits.maxTeams} teams</p>
    </div>
    {#if returned && summary.plan === "free"}<p role="status">Waiting for subscription confirmation. Refresh to check again.</p>{/if}
    {#if summary.offers.length || summary.portal}
      <p class="text-sm font-semibold text-accent">Stripe test mode · Use test payment details only</p>
      {#each summary.offers as offer (offer.plan + offer.interval)}
        <button class="ui-button" type="button" disabled={busy} onclick={() => open(offer)}>
          {offer.name} · {money(offer.amount / 100, "USD")} {offer.interval === "yearly" ? "per year" : "per month"}{summary.discount ? " before discount" : ""}
        </button>
      {/each}
      {#if summary.portal}<button class="ui-button" type="button" disabled={busy} onclick={() => open()}>Manage test billing ↗</button>{/if}
    {:else}
      <p class="text-sm text-muted">Online upgrades are unavailable. No payment is collected here.</p>
    {/if}
  </section>

  {#if summary.discount || !summary.subscribed}
    <section class="ui-panel grid gap-3 p-5 sm:p-6" aria-labelledby="discount-heading">
      <h2 id="discount-heading" class="text-2xl">Discount code</h2>
      {#if summary.discount}
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1" role="status">
          <p>
            <span class="font-semibold">{summary.discount.code}</span> · {summary.discount.percentOff}% off
            {summary.discount.plans.length ? summary.discount.plans.map(planName).join(" and ") : "any paid plan"}
            {discountLength(summary.discount.months)}.
          </p>
          {#if summary.discount.removable}<button class="ui-link text-sm" type="button" disabled={busy} onclick={() => changeCode("DELETE")}>Remove code</button>{/if}
        </div>
        <p class="text-sm text-muted">Saved for your first subscription.</p>
      {:else}
        <form class="flex flex-wrap items-end gap-2" onsubmit={(event) => { event.preventDefault(); void changeCode("POST"); }}>
          <label class="grid gap-1 text-sm font-semibold">Code
            <input class="ui-field uppercase" bind:value={code} maxlength="32" autocomplete="off" spellcheck="false" required />
          </label>
          <button class="ui-button" type="submit" disabled={busy}>Apply code</button>
        </form>
      {/if}
      {#if codeError}<p class="text-sm text-accent" role="alert">{codeError}</p>{/if}
    </section>
  {/if}

  {#if summary.catalog}
    <section class="grid gap-4" aria-labelledby="plans-heading">
      <h2 id="plans-heading" class="text-2xl">Plans</h2>
      <PricingPlans config={summary.catalog} discount={summary.discount} current={summary.plan} />
    </section>
  {/if}
{:else if busy}
  <Skeleton label="Loading plan" />
{/if}
