<svelte:options css="injected" />

<script lang="ts">
  import type { Plan } from "@/lib/site/types";

  let {
    plans,
    currency,
    placeholder,
    notice,
    yearlyNote,
  }: {
    plans: Plan[];
    currency: string;
    placeholder: boolean;
    notice: string;
    yearlyNote: string;
  } = $props();

  let interval = $state<"monthly" | "yearly">("monthly");

  const money = $derived(
    new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }),
  );

  // Full class names so Tailwind can see them.
  const columns = $derived(
    plans.length >= 4 ? "xl:grid-cols-4" : plans.length === 3 ? "xl:grid-cols-3" : "xl:grid-cols-2",
  );

  // Show the toggle only when some plan has a different yearly price.
  const hasYearly = $derived(plans.some((plan) => plan.price.monthly !== plan.price.yearly));

  function priceText(plan: Plan): string {
    if (plan.price.label) return plan.price.label;
    const amount = interval === "monthly" ? plan.price.monthly : plan.price.yearly;
    if (amount === null) return "Contact us";
    return amount === 0 ? "Free" : money.format(amount);
  }

  function showUnit(plan: Plan): boolean {
    if (plan.price.label || !plan.price.unit) return false;
    const amount = interval === "monthly" ? plan.price.monthly : plan.price.yearly;
    return amount !== null && amount > 0;
  }

  function savings(plan: Plan): string | null {
    const { monthly, yearly } = plan.price;
    if (interval !== "yearly" || monthly === null || yearly === null || yearly >= monthly) return null;
    return `Save ${money.format((monthly - yearly) * 12)} a year`;
  }
</script>

<div class="grid gap-8">
  {#if placeholder && notice}
    <p class="rounded-lg border border-line bg-[var(--ui-accent-soft)] px-4 py-3 text-sm text-ink" role="note">
      {notice}
    </p>
  {/if}

  {#if hasYearly}
    <div class="flex flex-wrap items-center gap-3">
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
      {#if interval === "yearly" && yearlyNote}
        <p class="text-sm text-muted">{yearlyNote}</p>
      {/if}
    </div>
  {/if}

  <ul class="grid gap-5 sm:grid-cols-2 {columns}">
    {#each plans as plan (plan.id)}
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
          <p class="flex items-baseline gap-2">
            <span class="font-serif text-4xl text-ink">{priceText(plan)}</span>
            {#if showUnit(plan)}<span class="text-sm text-muted">{plan.price.unit}</span>{/if}
          </p>
          <p class="min-h-5 text-xs font-semibold text-accent">{savings(plan) ?? ""}</p>
        </div>

        <a class="ui-button {plan.highlighted ? 'ui-button--primary' : ''}" href={plan.cta.href}>{plan.cta.label}</a>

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
