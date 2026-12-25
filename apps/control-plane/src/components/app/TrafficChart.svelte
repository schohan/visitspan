<script lang="ts">
  import type { Words } from "@/lib/modules/premises/wording";
  import { rove } from "../ui/rove";

  type Bucket = { start: string; entries: number; exits: number; missing: boolean };
  let { series, unit, timezone, untimed, words, onselect }: {
    series: Bucket[];
    unit: "hour" | "day";
    timezone: string;
    /** Some of the total has no times, so it is not drawn. */
    untimed: boolean;
    words: Words;
    onselect: (index: number) => void;
  } = $props();

  const uid = $props.id();
  const height = 200;
  const plot = { left: 34, top: 10, bottom: 26 };
  const base = height - plot.bottom;
  let width = $state(640);
  let active = $state<number | null>(null);
  let stop = $state(0);

  // A day in progress keeps the room for its remaining hours.
  const slots = $derived(unit === "hour" ? Math.max(24, series.length) : Math.max(1, series.length));
  const band = $derived((width - plot.left) / slots);
  const gap = $derived(band >= 8 ? 2 : 0);
  const bar = $derived(Math.max(1, Math.min(24, (band * 0.72 - gap) / 2)));
  const highest = $derived(Math.max(1, ...series.flatMap((item) => [item.entries, item.exits])));
  const step = $derived.by(() => {
    const power = 10 ** Math.floor(Math.log10(highest));
    return Math.max(1, [0.5, 1, 2, 5].map((times) => times * power).find((size) => highest / size <= 4) ?? power);
  });
  const top = $derived(Math.ceil(highest / step) * step);
  const ticks = $derived(Array.from({ length: Math.round(top / step) + 1 }, (_, index) => index * step));
  const y = (value: number) => base - (value / top) * (base - plot.top);
  const every = $derived(unit === "hour" ? (band * 3 >= 44 ? 3 : 6) : Math.max(1, Math.ceil(56 / band)));

  const short = $derived(new Intl.DateTimeFormat(undefined, unit === "hour" ? { hour: "numeric", timeZone: timezone } : { month: "short", day: "numeric", timeZone: timezone }));
  const long = $derived(new Intl.DateTimeFormat(undefined, unit === "hour"
    ? { ...(slots > 25 ? { weekday: "short" as const } : {}), hour: "numeric", minute: "2-digit", timeZone: timezone }
    : { weekday: "short", month: "short", day: "numeric", timeZone: timezone }));
  const name = (item: Bucket) => long.format(new Date(item.start));
  const entered = $derived(words.entered.toLowerCase());
  const exited = $derived(words.exited.toLowerCase());
  const describe = (item: Bucket) => `${name(item)}: ${item.entries} ${entered}, ${item.exits} ${exited}${item.missing ? ", some footage missing" : ""}`;

  function column(x: number, value: number): string {
    const tip = y(value);
    const round = Math.min(4, bar / 2, base - tip);
    return `M${x},${base}V${tip + round}Q${x},${tip} ${x + round},${tip}H${x + bar - round}Q${x + bar},${tip} ${x + bar},${tip + round}V${base}Z`;
  }
</script>

<figure class="grid gap-3" aria-label={`${words.traffic} by ${unit}`}>
  <div class="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
    <span class="flex items-center gap-2"><span class="size-3 rounded-sm bg-[var(--ui-entry)]"></span>{words.entered} (left)</span>
    <span class="flex items-center gap-2"><span class="size-3 rounded-sm bg-[var(--ui-exit)]"></span>{words.exited} (right)</span>
    {#if series.some((item) => item.missing)}
      <span class="flex items-center gap-2">
        <svg class="size-3" aria-hidden="true"><rect width="100%" height="100%" fill={`url(#${uid}-missing)`} /></svg>Missing footage
      </span>
    {/if}
  </div>
  <!-- The drawing is out of the flow, so its width never holds the page open. -->
  <div class="relative" style:height={`${height}px`} bind:clientWidth={width}>
    <svg {width} {height} class="absolute inset-0" aria-hidden="true">
      <defs>
        <pattern id={`${uid}-missing`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="var(--ui-surface-subtle)" /><rect width="2" height="6" fill="var(--ui-control-border)" opacity="0.7" />
        </pattern>
      </defs>
      {#each series as item, index (item.start)}
        {#if item.missing}<rect x={plot.left + index * band} y={plot.top} width={band} height={base - plot.top} fill={`url(#${uid}-missing)`} />{/if}
      {/each}
      {#each ticks as tick (tick)}
        <line x1={plot.left} x2={width} y1={y(tick)} y2={y(tick)} stroke="var(--color-line)" />
        <text x={plot.left - 8} y={y(tick) + 4} text-anchor="end" class="fill-muted text-xs tabular-nums">{tick.toLocaleString()}</text>
      {/each}
      {#each series as item, index (item.start)}
        {@const x = plot.left + index * band + (band - 2 * bar - gap) / 2}
        {#if item.entries}<path d={column(x, item.entries)} fill="var(--ui-entry)" />{/if}
        {#if item.exits}<path d={column(x + bar + gap, item.exits)} fill="var(--ui-exit)" />{/if}
        {#if index % every === 0}<text x={plot.left + (index + 0.5) * band} y={height - 6} text-anchor={index === 0 && band < 30 ? "start" : "middle"} class="fill-muted text-xs">{short.format(new Date(item.start))}</text>{/if}
      {/each}
    </svg>
    <!-- One button for each column, over the drawing. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="absolute inset-0" onkeydown={rove} onpointerleave={() => (active = null)}>
      {#each series as item, index (item.start)}
        <button
          type="button" data-mark tabindex={index === Math.min(stop, series.length - 1) ? 0 : -1}
          class="absolute rounded hover:bg-ink/5" style:left={`${plot.left + index * band}px`} style:top={`${plot.top}px`} style:width={`${band}px`} style:height={`${base - plot.top}px`}
          aria-label={describe(item)}
          onclick={() => onselect(index)}
          onpointerenter={() => (active = index)}
          onfocus={() => { stop = index; active = index; }} onblur={() => (active = null)}
        ></button>
      {/each}
    </div>
    {#if active !== null && series[active]}
      {@const item = series[active]!}
      <div
        class="pointer-events-none absolute top-0 z-10 w-40 rounded-lg border border-line bg-panel p-2.5 text-sm shadow-md" aria-hidden="true"
        style:left={`${Math.max(0, Math.min(width - 160, active * band + plot.left + (active * band + plot.left > width / 2 ? -168 : band + 8)))}px`}
      >
        <p class="text-xs text-muted">{name(item)}</p>
        <p class="flex items-center gap-2"><span class="h-0.5 w-3 bg-[var(--ui-entry)]"></span><strong>{item.entries}</strong> {entered}</p>
        <p class="flex items-center gap-2"><span class="h-0.5 w-3 bg-[var(--ui-exit)]"></span><strong>{item.exits}</strong> {exited}</p>
        {#if item.missing}<p class="text-xs text-muted">Some footage missing</p>{/if}
      </div>
    {/if}
  </div>
  {#if untimed}<p class="text-sm text-muted">Some older counts have no times, so they are in the totals but not in this chart.</p>{/if}
  <details>
    <summary class="w-fit text-sm font-semibold text-accent">Show as a table</summary>
    <div class="mt-3 max-h-80 overflow-auto">
      <table class="w-full text-left text-sm tabular-nums">
        <thead class="text-muted"><tr class="border-b border-line"><th class="py-2 pr-3 font-semibold">{unit === "hour" ? "Hour" : "Day"}</th><th class="pr-3 font-semibold">{words.entered}</th><th class="pr-3 font-semibold">{words.exited}</th><th class="font-semibold">Footage</th></tr></thead>
        <tbody>
          {#each series as item, index (item.start)}
            <tr class="border-b border-line">
              <th class="pr-3 font-normal"><button class="ui-link" type="button" onclick={() => onselect(index)}>{name(item)}</button></th>
              <td>{item.entries}</td><td>{item.exits}</td><td>{item.missing ? "Some missing" : "Nothing missing"}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </details>
</figure>
