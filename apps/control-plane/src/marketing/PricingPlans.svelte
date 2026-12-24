<svelte:options css="injected" />

<script lang="ts">
  import { untrack } from "svelte";
  import { money, type Discount } from "@/lib/money";
  import type { Plan, PlansConfig } from "@/lib/site/types";

  let {
    config,
    discount = null,
    current,
  }: {
    config: PlansConfig;
    discount?: Discount | null;
    /** The plan an organization has. Set inside the app, where the cards have no sign-up buttons. */
    current?: string;
  } = $props();

  const plans = $derived(config.plans);
  let interval = $state<"monthly" | "yearly">("monthly");
  let currency = $state(untrack(() => config.currencies[0] ?? "USD"));

  // Full class names so Tailwind can see them.
  const columns = $derived(
    plans.length >= 4 ? "xl:grid-cols-4" : plans.length === 3 ? "xl:grid-cols-3" : "xl:grid-cols-2",
  );

  const amounts = (plan: Plan) => (plan.price.label ? undefined : plan.price.amounts[currency]);

  // Show the toggle only when some plan has a different yearly price.
  const hasYearly = $derived(plans.some((plan) => amounts(plan)?.monthly !== amounts(plan)?.yearly));

  function price(plan: Plan): { text: string; before: string | null; unit: string | null } {
    const amount = amounts(plan)?.[interval];
    if (amount === undefined) return { text: plan.price.label ?? "Contact us", before: null, unit: null };
    if (amount === 0) return { text: "Free", before: null, unit: null };
    const applies = discount && (discount.plans.length === 0 || discount.plans.includes(plan.id));
    if (!applies) return { text: money(amount, currency), before: null, unit: plan.price.unit };
    return { text: money((amount * (100 - discount.percentOff)) / 100, currency), before: money(amount, currency), unit: plan.price.unit };
  }

  function savings(plan: Plan): string | null {
    const amount = amounts(plan);
    if (interval !== "yearly" || !amount || amount.yearly >= amount.monthly) return null;
    return `Save ${money((amount.monthly - amount.yearly) * 12, currency)} a year`;
  }
</script>

<div class="grid gap-8">
  {#if config.placeholder && config.notice}
    <p class="rounded-lg border border-line bg-[var(--ui-accent-soft)] px-4 py-3 text-sm text-ink" role="note">
      {config.notice}
    </p>
  {/if}

  <div class="flex flex-wrap items-center gap-3">
    {#if hasYearly}
      <div class="inline-flex rounded-lg border border-[var(--ui-control-border)] bg-panel p-1" role="group" aria-label="Billing interval">
        <button
          type="button"
          class="rounded-md px-4 py-1.5 text-sm font-semibold {interval === 'monthly' ? 'bg-accent text-accent-ink' : 'text-muted hover:text-ink'}"
          aria-pressed={interval === "monthly"}
          onclick={() => (interval = "monthly")}
        >
          Monthly
        </button>
        <button
          type="button"
          class="rounded-md px-4 py-1.5 text-sm font-semibold {interval === 'yearly' ? 'bg-accent text-accent-ink' : 'text-muted hover:text-ink'}"
          aria-pressed={interval === "yearly"}
          onclick={() => (interval = "yearly")}
        >
          Yearly
        </button>
      </div>
    {/if}
    {#if config.currencies.length > 1}
      <label class="flex items-center gap-2 text-sm font-semibold text-muted">
        Currency
        <select class="ui-field" bind:value={currency}>
          {#each config.currencies as code (code)}<option value={code}>{code}</option>{/each}
        </select>
      </label>
    {/if}
    {#if interval === "yearly" && config.yearlyNote}
      <p class="text-sm text-muted">{config.yearlyNote}</p>
    {/if}
  </div>

  <ul class="grid gap-5 sm:grid-cols-2 {columns}">
    {#each plans as plan (plan.id)}
      {@const shown = price(plan)}
      <li
        class="ui-panel relative flex flex-col gap-5 p-6 {plan.highlighted ? 'border-accent shadow-md ring-1 ring-accent' : ''}"
        data-plan={plan.id}
      >
        {#if plan.badge}
          <span class="absolute -top-3 left-6 rounded-full bg-accent px-3 py-0.5 text-xs font-semibold text-accent-ink">
            {plan.badge}
          </span>
        {/if}

        <div class="grid gap-1">
          <h3 class="font-serif text-2xl text-ink">{plan.name}</h3>
          <p class="min-h-10 text-sm text-muted">{plan.tagline}</p>
        </div>

        <div class="grid gap-1">
          <p class="flex flex-wrap items-baseline gap-x-2">
            {#if shown.before}<s class="text-lg text-muted"><span class="sr-only">Usual price </span>{shown.before}</s>{/if}
            <span class="font-serif text-4xl text-ink">{shown.text}</span>
            {#if shown.unit}<span class="text-sm text-muted">{shown.unit}</span>{/if}
          </p>
          <p class="min-h-5 text-xs font-semibold text-accent">{savings(plan) ?? ""}</p>
        </div>

        {#if current === undefined}
          <a class="ui-button {plan.highlighted ? 'ui-button--primary' : ''}" href={plan.cta.href}>{plan.cta.label}</a>
        {:else}
          <p class="min-h-5 text-sm font-semibold">{current === plan.id ? "Your current plan" : ""}</p>
        {/if}

        <ul class="grid gap-2 border-t border-line pt-5 text-sm text-stone-700">
          {#each plan.features as feature (feature)}
            <li class="flex items-start gap-2">
              <svg class="mt-0.5 size-4 shrink-0 text-accent" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              {feature}
            </li>
          {/each}
        </ul>
      </li>
    {/each}
  </ul>
</div>
