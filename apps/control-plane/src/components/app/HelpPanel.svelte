<script lang="ts">
  import { tick } from "svelte";
  import type { HelpTopic } from "@/lib/help/topics";

  let dialog: HTMLDialogElement;
  let topic = $state<HelpTopic | null>(null);
  let failed = $state(false);

  async function show() {
    failed = false;
    topic = null;
    if (!dialog.open) dialog.showModal();
    try {
      const { helpTopics } = await import("@/lib/help/topics");
      // The innermost mark wins: a view inside the workspace names its own topic.
      const id = [...document.querySelectorAll<HTMLElement>("[data-help]")].at(-1)?.dataset.help;
      topic = Object.entries(helpTopics).find(([key]) => key === id)?.[1] ?? null;
      failed = !topic;
      await tick();
      dialog.querySelector(".help-body")?.scrollTo(0, 0);
    } catch {
      failed = true;
    }
  }
</script>

<!-- Back can change the page behind the panel, so close it. -->
<svelte:window onpopstate={() => dialog.close()} />

<button class="ui-icon-button" type="button" aria-label="Help for this page" title="Help for this page" aria-haspopup="dialog" onclick={show}>
  <svg class="size-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M9.4 9.3a2.7 2.7 0 1 1 3.9 2.4c-.9.5-1.3 1-1.3 1.9M12 16.8h.01" />
  </svg>
</button>

<!-- A click on the dialog itself, not its content, is a click on the backdrop. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog class="ui-slide-over" aria-labelledby="help-title" bind:this={dialog} onclick={(event) => { if (event.target === dialog) dialog.close(); }}>
  <div class="flex h-full flex-col">
    <header class="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
      <h2 id="help-title" class="text-2xl">{topic?.title ?? "Help"}</h2>
      <button class="ui-icon-button" type="button" aria-label="Close help" onclick={() => dialog.close()}>
        <svg class="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </header>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (lets the keyboard scroll the help) -->
    <div class="help-body grid min-h-0 flex-1 content-start gap-6 overflow-y-auto px-5 py-5 text-sm leading-relaxed" tabindex="0" role="region" aria-labelledby="help-title">
      {#if topic}
        <p class="text-base">{topic.purpose}</p>
        {#each topic.sections as section (section.title)}
          <section class="grid gap-2">
            <h3 class="font-semibold">{section.title}</h3>
            {#if section.steps}
              <ol class="grid list-decimal gap-2 pl-5 text-muted">
                {#each section.steps as step (step)}<li>{step}</li>{/each}
              </ol>
            {/if}
            {#if section.items}
              <ul class="grid list-disc gap-2 pl-5 text-muted">
                {#each section.items as item (item.text)}
                  <li>{#if item.term}<strong class="font-semibold text-ink">{item.term}</strong>:{" "}{/if}{item.text}</li>
                {/each}
              </ul>
            {/if}
            {#each section.links ?? [] as link (link.href)}
              <a class="ui-link w-fit" href={link.href} target="_blank" rel="noopener">{link.label} ↗</a>
            {/each}
          </section>
        {/each}
      {:else if failed}
        <p role="alert">Couldn’t load the help. <button class="ui-link" type="button" onclick={show}>Try again</button></p>
      {:else}
        <p role="status">Loading help…</p>
      {/if}
    </div>
    <footer class="border-t border-line px-5 py-3 text-sm">
      <a class="ui-link" href="/help" target="_blank" rel="noopener">Open the help center ↗</a>
    </footer>
  </div>
</dialog>
