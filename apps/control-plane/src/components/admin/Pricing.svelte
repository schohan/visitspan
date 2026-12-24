<script lang="ts">
  import { onMount } from "svelte";
  import { call, day, messageOf } from "@/lib/client";
  import type { PlansConfig } from "@/lib/site/types";

  type Saved = { pricing: PlansConfig | null; savedAt: string | null };

  // Number boxes hold null while they are empty, so the browser asks for a price before saving.
  type Amounts = Record<string, { monthly: number | null; yearly: number | null }>;
  type Form = Omit<PlansConfig, "plans"> & {
    plans: (Omit<PlansConfig["plans"][number], "price" | "features"> & {
      price: { label: string; unit: string; amounts: Amounts }; features: string; custom: boolean;
    })[];
  };

  const known = Intl.supportedValuesOf("currency");
  const names = new Intl.DisplayNames("en", { type: "currency" });

  let form = $state<Form | null>(null);
  let savedAt = $state<string | null>(null);
  let adding = $state("");
  let busy = $state(false);
  let notice = $state("");
  let error = $state("");

  function show(saved: Saved) {
    savedAt = saved.savedAt;
    form = saved.pricing && {
      ...saved.pricing,
      plans: saved.pricing.plans.map((plan) => ({
        ...plan,
        badge: plan.badge ?? "",
        custom: plan.price.label !== null,
        features: plan.features.join("\n"),
        price: {
          label: plan.price.label ?? "",
          unit: plan.price.unit ?? "per month",
          amounts: Object.fromEntries(saved.pricing!.currencies.map((code) => [code, plan.price.amounts[code] ?? { monthly: null, yearly: null }])),
        },
      })),
    };
    if (!form) error = "The saved prices could not be read.";
  }

  function addCurrency() {
    if (!form || !adding || form.currencies.includes(adding)) return;
    for (const plan of form.plans) plan.price.amounts[adding] = { monthly: null, yearly: null };
    form.currencies.push(adding);
    adding = "";
  }

  function highlight(id: string) {
    for (const plan of form?.plans ?? []) plan.highlighted = plan.id === id;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!form) return;
    busy = true;
    notice = error = "";
    try {
      const body = {
        ...form,
        plans: form.plans.map(({ custom, ...plan }) => ({
          ...plan,
          badge: plan.badge || null,
          features: plan.features.split("\n").map((line) => line.trim()).filter(Boolean),
          price: custom
            ? { label: plan.price.label, unit: null, amounts: {} }
            : { label: null, unit: plan.price.unit || null, amounts: plan.price.amounts },
        })),
      };
      show(await call<Saved>("/api/admin/pricing", { method: "PUT", body }));
      notice = "Pricing saved. The public page shows it now.";
    } catch (reason) {
      error = messageOf(reason);
    } finally {
      busy = false;
    }
  }

  onMount(async () => {
    try {
      show(await call<Saved>("/api/admin/pricing"));
    } catch (reason) {
      error = messageOf(reason);
    }
  });
</script>

<div>
  <h1 class="ui-page-title">Pricing</h1>
  <p class="mt-2 text-muted">
    What visitors see on the <a class="ui-link" href="/pricing" target="_blank" rel="noopener">pricing page</a> and organizations see in Billing.
    {savedAt ? `Last saved ${day(savedAt)}.` : "These are the sample prices. Nothing has been saved yet."}
  </p>
</div>

{#if form}
  <form class="grid gap-8" onsubmit={save} aria-busy={busy}>
    <section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="currencies">
      <h2 id="currencies" class="text-2xl">Currencies</h2>
      <ul class="flex flex-wrap gap-2">
        {#each form.currencies as code, index (code)}
          <li class="flex items-center gap-3 rounded-lg border border-line px-3 text-sm">
            <span><span class="font-semibold">{code}</span> {names.of(code)}{index === 0 ? " · shown first" : ""}</span>
            {#if index > 0}
              <button class="ui-link" type="button" aria-label={`Show ${code} first`} onclick={() => { form!.currencies = [code, ...form!.currencies.filter((item) => item !== code)]; }}>Show first</button>
            {/if}
            {#if form.currencies.length > 1}
              <button class="ui-link" type="button" aria-label={`Remove ${code}`} onclick={() => { form!.currencies = form!.currencies.filter((item) => item !== code); }}>Remove</button>
            {/if}
          </li>
        {/each}
      </ul>
      <div class="flex flex-wrap items-end gap-2">
        <label class="grid min-w-0 gap-1 text-sm font-semibold">Add a currency
          <select class="ui-field max-w-72" bind:value={adding}>
            <option value="">Choose</option>
            {#each known.filter((code) => !form!.currencies.includes(code)) as code (code)}<option value={code}>{code} {names.of(code)}</option>{/each}
          </select>
        </label>
        <button class="ui-button" type="button" disabled={!adding} onclick={addCurrency}>Add</button>
      </div>
      <p class="text-sm text-muted">Set each price yourself. Nothing is converted between currencies.</p>
    </section>

    {#each form.plans as plan (plan.id)}
      <section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby={`plan-${plan.id}`} data-plan={plan.id}>
        <div>
          <h2 id={`plan-${plan.id}`} class="text-2xl">{plan.name || plan.id}</h2>
          <p class="text-sm text-muted">{plan.limits.seats} seats and {plan.limits.teams} teams, set by the plan.</p>
        </div>
        <div class="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <label class="flex items-center gap-2"><input type="checkbox" bind:checked={plan.visible} /> Show this plan</label>
          <label class="flex items-center gap-2"><input type="radio" name="highlighted" checked={plan.highlighted} onchange={() => highlight(plan.id)} /> Highlight this plan</label>
          <label class="flex items-center gap-2"><input type="checkbox" bind:checked={plan.custom} /> Show text instead of a price</label>
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <label class="grid gap-1 text-sm font-semibold">Name<input class="ui-field" bind:value={plan.name} maxlength="40" required /></label>
          <label class="grid gap-1 text-sm font-semibold">Badge<input class="ui-field" bind:value={plan.badge} maxlength="40" placeholder="None" /></label>
          <label class="grid gap-1 text-sm font-semibold sm:col-span-2">Short description<input class="ui-field" bind:value={plan.tagline} maxlength="160" required /></label>
        </div>
        {#if plan.custom}
          <label class="grid max-w-xs gap-1 text-sm font-semibold">Text<input class="ui-field" bind:value={plan.price.label} maxlength="40" placeholder="Custom" required /></label>
        {:else}
          <table class="w-full max-w-xl text-left text-sm">
            <thead class="text-xs tracking-wide text-muted uppercase">
              <tr><th class="py-2 pr-3" scope="col">Currency</th><th class="py-2 pr-3" scope="col">Monthly</th><th class="py-2" scope="col">Per month, billed yearly</th></tr>
            </thead>
            <tbody>
              {#each form.currencies as code (code)}
                {@const amount = plan.price.amounts[code]}
                {#if amount}
                  <tr>
                    <th class="py-1 pr-3" scope="row">{code}</th>
                    <td class="py-1 pr-3"><input class="ui-field w-full" type="number" min="0" max="1000000" step="0.01" aria-label={`${plan.name} monthly price in ${code}`} bind:value={amount.monthly} required /></td>
                    <td class="py-1"><input class="ui-field w-full" type="number" min="0" max="1000000" step="0.01" aria-label={`${plan.name} yearly price in ${code}`} bind:value={amount.yearly} required /></td>
                  </tr>
                {/if}
              {/each}
            </tbody>
          </table>
        {/if}
        <label class="grid gap-1 text-sm font-semibold">Features, one on each line
          <textarea class="ui-field" rows="5" bind:value={plan.features} required></textarea>
        </label>
      </section>
    {/each}

    <section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="pricing-notes">
      <h2 id="pricing-notes" class="text-2xl">Notes</h2>
      <label class="flex items-center gap-2 text-sm"><input type="checkbox" bind:checked={form.placeholder} /> These are sample prices. Show the notice below.</label>
      {#if form.placeholder}
        <label class="grid gap-1 text-sm font-semibold">Notice<input class="ui-field" bind:value={form.notice} required /></label>
      {/if}
      <label class="grid gap-1 text-sm font-semibold">Note for yearly prices<input class="ui-field" bind:value={form.yearlyNote} required /></label>
    </section>

    <div class="grid justify-items-start gap-2">
      <button class="ui-button ui-button--primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save pricing"}</button>
      {#if notice}<p class="text-sm" role="status">{notice}</p>{/if}
      {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
    </div>
  </form>
{:else if error}
  <p class="text-sm text-accent" role="alert">{error}</p>
{:else}
  <p class="text-sm text-muted" role="status">Loading prices…</p>
{/if}
