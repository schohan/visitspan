<svelte:options css="injected" />

<script lang="ts">
  import type { Cta } from "@/lib/site/types";

  let {
    eyebrow,
    headline,
    subheadline,
    primaryCta,
    secondaryCta,
    highlights,
  }: {
    eyebrow: string;
    headline: string;
    subheadline: string;
    primaryCta: Cta;
    secondaryCta: Cta;
    highlights: string[];
  } = $props();

  // Illustrative only. Shown beside the hero so visitors can picture the report.
  const hours = [
    { label: "8", value: 6 },
    { label: "9", value: 18 },
    { label: "10", value: 31 },
    { label: "11", value: 38 },
    { label: "12", value: 44 },
    { label: "13", value: 41 },
    { label: "14", value: 33 },
    { label: "15", value: 27 },
    { label: "16", value: 19 },
    { label: "17", value: 9 },
  ];
  const peak = Math.max(...hours.map((hour) => hour.value));
</script>

<section class="mx-auto grid max-w-6xl gap-12 px-6 pt-12 pb-20 lg:grid-cols-[1.1fr_0.9fr] lg:items-center lg:pt-20 lg:pb-28">
  <div class="flex flex-col gap-6">
    <p class="text-sm font-semibold tracking-[0.18em] text-accent uppercase">{eyebrow}</p>
    <h1 class="ui-page-title text-5xl text-ink sm:text-6xl">{headline}</h1>
    <p class="max-w-xl text-lg text-stone-700">{subheadline}</p>
    <div class="flex flex-wrap gap-3">
      <a class="ui-button ui-button--primary" href={primaryCta.href}>{primaryCta.label}</a>
      <a class="ui-button" href={secondaryCta.href}>{secondaryCta.label}</a>
    </div>
    {#if highlights.length > 0}
      <ul class="grid gap-2 text-sm text-muted">
        {#each highlights as highlight (highlight)}
          <li class="flex items-start gap-2">
            <span class="mt-[0.45rem] size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true"></span>
            {highlight}
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  <figure class="ui-panel grid gap-5 p-5 sm:p-6" aria-label="Example occupancy report with sample figures">
    <figcaption class="flex items-center justify-between text-xs font-semibold tracking-wide text-muted uppercase">
      <span>Front entrance · Tuesday</span>
      <span class="rounded-full bg-[var(--ui-accent-soft)] px-2 py-0.5 text-accent normal-case">Sample data</span>
    </figcaption>

    <dl class="grid grid-cols-3 gap-3">
      <div class="rounded-lg bg-[var(--ui-surface-subtle)] p-3">
        <dt class="text-xs text-muted">Entries</dt>
        <dd class="font-serif text-3xl text-ink">266</dd>
      </div>
      <div class="rounded-lg bg-[var(--ui-surface-subtle)] p-3">
        <dt class="text-xs text-muted">Exits</dt>
        <dd class="font-serif text-3xl text-ink">258</dd>
      </div>
      <div class="rounded-lg bg-[var(--ui-surface-subtle)] p-3">
        <dt class="text-xs text-muted">Avg. visit</dt>
        <dd class="font-serif text-3xl text-ink">47m</dd>
      </div>
    </dl>

    <div>
      <p class="mb-2 text-xs font-semibold text-muted">People inside, by hour</p>
      <div class="flex h-32 items-end gap-1.5" aria-hidden="true">
        {#each hours as hour (hour.label)}
          <div class="flex h-full flex-1 flex-col justify-end">
            <div
              class="rounded-t-sm"
              class:bg-accent={hour.value === peak}
              class:bg-stone-300={hour.value !== peak}
              style:height="{(hour.value / peak) * 100}%"
            ></div>
          </div>
        {/each}
      </div>
      <div class="mt-1 flex gap-1.5 text-[0.7rem] text-muted" aria-hidden="true">
        {#each hours as hour (hour.label)}
          <span class="flex-1 text-center">{hour.label}</span>
        {/each}
      </div>
    </div>
  </figure>
</section>
