<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import { call, day, messageOf, plans } from "@/lib/client";

  type Code = {
    id: string; code: string; description: string; percentOff: number; months: number | null; plans: string[];
    maxRedemptions: number; redemptions: number; active: boolean; expiresAt: string | null; status: string;
  };

  const paid = plans.filter((plan) => plan.id !== "free");
  const blank = { code: "", description: "", percentOff: 10, months: "", plans: [] as string[], maxRedemptions: 1, lastDay: "" };

  let items = $state<Code[]>([]);
  let nextCursor = $state<string | null>(null);
  let form = $state({ ...blank });
  let creating = $state(false);
  let loading = $state(true);
  let busy = $state(false);
  let notice = $state("");
  let error = $state("");

  async function load(cursor: string | null = null) {
    loading = true;
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (cursor) params.set("cursor", cursor);
      const page = await call<{ items: Code[]; nextCursor: string | null }>(`/api/admin/discounts?${params}`);
      items = cursor ? [...items, ...page.items] : page.items;
      nextCursor = page.nextCursor;
    } catch (reason) {
      error = messageOf(reason);
    } finally {
      loading = false;
    }
  }

  async function run(work: () => Promise<string>) {
    busy = true;
    notice = error = "";
    try {
      notice = await work();
    } catch (reason) {
      error = messageOf(reason);
    } finally {
      busy = false;
    }
  }

  function create(event: SubmitEvent) {
    event.preventDefault();
    void run(async () => {
      const { discount } = await call<{ discount: Code }>("/api/admin/discounts", { method: "POST", body: {
        code: form.code, description: form.description, percentOff: form.percentOff, plans: form.plans, maxRedemptions: form.maxRedemptions,
        months: form.months === "" ? null : Number(form.months),
        // Through the end of the chosen day, where the superadmin is.
        expiresAt: form.lastDay ? new Date(`${form.lastDay}T23:59:59`).toISOString() : null,
      } });
      items = [discount, ...items];
      form = { ...blank };
      creating = false;
      return `${discount.code} is ready to use.`;
    });
  }

  const change = (item: Code, body: object, done: string) => run(async () => {
    const { discount } = await call<{ discount: Code }>(`/api/admin/discounts/${item.id}`, { method: "PATCH", body });
    items = items.map((row) => row.id === item.id ? discount : row);
    return done;
  });

  function changeUses(item: Code) {
    const answer = prompt(`How many times can ${item.code} be used in total?`, String(item.maxRedemptions));
    if (answer) void change(item, { maxRedemptions: Number(answer) }, `${item.code} can be used ${answer} times in total.`);
  }

  onMount(() => void load());
</script>

<div class="flex flex-wrap items-start justify-between gap-4">
  <div>
    <h1 class="ui-page-title">Discount codes</h1>
    <p class="mt-2 text-muted">Organizations enter a code in Billing. Each organization can use a code once.</p>
  </div>
  {#if !creating}<button class="ui-button ui-button--primary" type="button" onclick={() => { creating = true; notice = error = ""; }}>New code</button>{/if}
</div>

{#if creating}
  <form class="ui-panel grid gap-4 p-5 sm:p-6" onsubmit={create} aria-labelledby="new-code">
    <h2 id="new-code" class="text-2xl">New code</h2>
    <div class="grid items-start gap-4 sm:grid-cols-2">
      <label class="grid gap-1 text-sm font-semibold">Code
        <input class="ui-field uppercase" bind:value={form.code} minlength="3" maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9\-]*" title="Letters, numbers and hyphens" autocomplete="off" required />
      </label>
      <label class="grid gap-1 text-sm font-semibold">Percent off<input class="ui-field" type="number" min="1" max="100" bind:value={form.percentOff} required /></label>
      <label class="grid gap-1 text-sm font-semibold">Number of uses<input class="ui-field" type="number" min="1" max="1000000" bind:value={form.maxRedemptions} required /></label>
      <label class="grid gap-1 text-sm font-semibold">Last day it can be entered<input class="ui-field" type="date" bind:value={form.lastDay} /></label>
      <label class="grid gap-1 text-sm font-semibold">How long the discount lasts
        <select class="ui-field" bind:value={form.months}>
          <option value="">As long as they subscribe</option>
          {#each [1, 3, 6, 12, 24] as months (months)}<option value={String(months)}>{months} {months === 1 ? "month" : "months"}</option>{/each}
        </select>
      </label>
      <fieldset class="grid gap-1 text-sm">
        <legend class="font-semibold">Plans</legend>
        <div class="flex min-h-11 flex-wrap items-center gap-x-4">
          {#each paid as plan (plan.id)}<label class="flex items-center gap-2"><input type="checkbox" value={plan.id} bind:group={form.plans} /> {plan.label}</label>{/each}
        </div>
        <p class="text-muted">Choose none for every paid plan.</p>
      </fieldset>
      <label class="grid gap-1 text-sm font-semibold sm:col-span-2">Note, seen only by superadmins<input class="ui-field" bind:value={form.description} maxlength="200" /></label>
    </div>
    <div class="flex gap-2">
      <button class="ui-button ui-button--primary" type="submit" disabled={busy}>Create code</button>
      <button class="ui-button" type="button" onclick={() => (creating = false)}>Cancel</button>
    </div>
  </form>
{/if}

{#if notice}<p class="text-sm" role="status">{notice}</p>{/if}
{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if items.length > 0}
  <div class="ui-panel overflow-x-auto">
    <table class="w-full min-w-[48rem] text-left text-sm">
      <thead class="border-b border-line text-xs tracking-wide text-muted uppercase">
        <tr><th class="px-4 py-3">Code</th><th class="px-4 py-3">Discount</th><th class="px-4 py-3">Used</th><th class="px-4 py-3">Last day</th><th class="px-4 py-3">Status</th><th class="px-4 py-3">Actions</th></tr>
      </thead>
      <tbody class="divide-y divide-line">
        {#each items as item (item.id)}
          <tr>
            <td class="px-4 py-3"><span class="font-semibold">{item.code}</span>{#if item.description}<span class="block text-muted">{item.description}</span>{/if}</td>
            <td class="px-4 py-3">
              {item.percentOff}% {item.months === null ? "while subscribed" : `for ${item.months} ${item.months === 1 ? "month" : "months"}`}
              <span class="block text-muted">{item.plans.length ? paid.filter((plan) => item.plans.includes(plan.id)).map((plan) => plan.label).join(", ") : "Every paid plan"}</span>
            </td>
            <td class="px-4 py-3">{item.redemptions} of {item.maxRedemptions}</td>
            <td class="px-4 py-3">{day(item.expiresAt) || "None"}</td>
            <td class="px-4 py-3"><Badge label={item.status} alert={item.status !== "active"} /></td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap gap-x-4">
                <button class="ui-link" type="button" disabled={busy} onclick={() => changeUses(item)}>Change uses</button>
                <button class="ui-link" type="button" disabled={busy}
                  onclick={() => change(item, { active: !item.active }, item.active ? `${item.code} is off. Organizations that already entered it keep the discount.` : `${item.code} is on.`)}>{item.active ? "Turn off" : "Turn on"}</button>
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{:else if !loading && !error}
  <p class="text-muted">No codes yet.</p>
{/if}

{#if loading}<p class="text-sm text-muted" role="status">Loading codes…</p>
{:else if nextCursor}<button class="ui-button justify-self-start" type="button" onclick={() => load(nextCursor)}>Show more</button>{/if}
