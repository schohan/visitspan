<script lang="ts">
  import { onMount, tick } from "svelte";

  let { organizationId }: { organizationId: string } = $props();
  type Message = { id: number; from: "You" | "VisitSpan"; text: string };
  type LinkStatus = { enabled: boolean; linked?: boolean; command?: string; url?: string; provider?: "meta" | "whap"; phoneNumber?: string };
  const examples = ["How many people entered or exited yesterday?", "How many visits lasted more than 2 hours since yesterday?"];
  let messages = $state<Message[]>([]);
  let text = $state("");
  let error = $state("");
  let pending = $state(false);
  let conversationId = $state("");
  let timezone = $state("");
  let timezoneOptions = $state<string[]>([]);
  let composer: HTMLTextAreaElement;
  let transcript: HTMLDivElement;
  let link = $state<LinkStatus | null>(null);
  let linkBusy = $state(false);
  let linkError = $state("");
  let optIn = $state(false);
  let nextId = 0;
  const url = $derived("/api/orgs/" + organizationId + "/reporting");

  onMount(() => {
    conversationId = crypto.randomUUID();
    const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    timezoneOptions = [...new Set(["UTC", browserTimezone, ...Intl.supportedValuesOf("timeZone")])];
    try {
      const saved = localStorage.getItem("visitspan.reporting.timezone");
      timezone = saved && timezoneOptions.includes(saved) ? saved : browserTimezone;
    } catch {
      timezone = browserTimezone;
    }
    void updateLink();
  });

  function setTimezone(value: string) {
    timezone = value;
    try { localStorage.setItem("visitspan.reporting.timezone", value); } catch { /* Per-tab preference still applies. */ }
  }

  async function send(question: string) {
    const input = question.trim();
    if (!input || pending || !conversationId) return;
    pending = true;
    error = "";
    text = "";
    const id = nextId++;
    messages = [...messages, { id, from: "You", text: input }];
    try {
      const response = await fetch(url + "/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId, timezone, text: input }),
      });
      const reply = await response.json();
      if (!response.ok) throw new Error(response.status >= 500 ? "Reporting is temporarily unavailable." : reply.error);
      messages = [...messages, { id: nextId++, from: "VisitSpan", text: reply.text }];
    } catch (reason) {
      messages = messages.filter((message) => message.id !== id);
      text = input;
      error = reason instanceof Error ? reason.message : "Could not send your question.";
    } finally {
      pending = false;
      await tick();
      if (transcript) transcript.scrollTop = transcript.scrollHeight;
      composer?.focus();
    }
  }

  async function updateLink(method = "GET") {
    if (linkBusy) return;
    linkBusy = true;
    linkError = "";
    try {
      const response = await fetch(url + "/whatsapp", {
        method,
        ...(method === "POST" ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ optIn, timezone }),
        } : {}),
      });
      if (response.status === 204) link = { enabled: true, linked: false, provider: link?.provider };
      else {
        const result = await response.json();
        if (!response.ok) throw new Error(response.status >= 500 ? "WhatsApp linking is temporarily unavailable." : result.error);
        link = result;
      }
    } catch (reason) {
      linkError = reason instanceof Error ? reason.message : "Could not check WhatsApp linking.";
    } finally {
      linkBusy = false;
    }
  }

  function resetConversation() {
    conversationId = crypto.randomUUID();
    messages = [];
    text = "";
    error = "";
    composer?.focus();
  }
</script>

<section class="grid gap-4" aria-labelledby="ask-heading">
<div class="flex flex-wrap items-end justify-between gap-3">
  <div>
    <h2 id="ask-heading" class="text-xl">Ask a question</h2>
    <p class="text-sm text-muted">About entries, exits, and how long completed visits lasted.</p>
  </div>
  <label class="grid gap-1 text-sm font-medium text-muted">
    Reporting timezone
    <select class="ui-field max-w-full" value={timezone} onchange={(event) => setTimezone(event.currentTarget.value)} disabled={pending}>
      {#each timezoneOptions as option (option)}
        <option value={option}>{option.replaceAll("_", " ")}</option>
      {/each}
    </select>
  </label>
</div>

<div class={link?.enabled || linkError ? "grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]" : "grid min-w-0 max-w-3xl gap-5"}>
  <section class="ui-panel min-w-0 overflow-hidden" aria-label="Reporting conversation">
    <div class="flex items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
      <h3 class="font-semibold">Conversation</h3>
      {#if messages.length}
        <button class="ui-link text-sm" type="button" disabled={pending} onclick={resetConversation}>New conversation</button>
      {/if}
    </div>
    <div class="grid max-h-[50vh] min-h-52 content-start gap-4 overflow-y-auto p-4 sm:p-5" role="log" aria-label="Messages" bind:this={transcript}>
      {#if messages.length === 0}
        <div class="grid justify-items-start gap-2">
          <p class="text-sm font-medium text-muted">Try a question</p>
          {#each examples as example (example)}
            <button class="ui-button max-w-full justify-start whitespace-normal text-left" type="button" onclick={() => void send(example)} disabled={pending || !conversationId}>{example}</button>
          {/each}
        </div>
      {/if}
      {#each messages as message (message.id)}
        <div class:justify-self-end={message.from === "You"} class="grid max-w-[90%] gap-1">
          <span class="px-1 text-xs font-semibold text-muted">{message.from}</span>
          <p class="rounded-xl bg-[var(--ui-surface-subtle)] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words">{message.text}</p>
        </div>
      {/each}
      {#if pending}<p class="text-sm text-muted" role="status">Preparing a reply…</p>{/if}
    </div>
    <form class="grid gap-2 border-t border-line p-4 sm:p-5" onsubmit={(event) => { event.preventDefault(); void send(text); }}>
      <label class="text-sm font-semibold" for="reporting-question">Your question</label>
      <div class="flex flex-wrap items-end gap-2">
        <textarea id="reporting-question" class="ui-field min-w-0 flex-1 resize-y" rows="2" placeholder="How many people entered on 10 Oct?" maxlength="1000" bind:value={text} bind:this={composer} readonly={pending} required></textarea>
        <button class="ui-button ui-button--primary" type="submit" disabled={pending || !text.trim() || !conversationId}>Send</button>
      </div>
      {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
    </form>
  </section>

  {#if link?.enabled || linkError}
    <section class="ui-panel grid gap-3 p-4 sm:p-5" aria-labelledby="reporting-whatsapp-heading">
      <h3 id="reporting-whatsapp-heading" class="font-semibold">{link?.provider === "whap" ? "WhatsApp simulator (Whap)" : "WhatsApp"}</h3>
      {#if link?.linked}
        <p class="text-sm text-muted">Linked to this workspace.</p>
        <button class="ui-button justify-self-start" type="button" disabled={linkBusy} onclick={() => void updateLink("DELETE")}>Unlink WhatsApp</button>
      {:else if link?.command}
        {#if link.provider === "whap"}
          <p class="text-sm text-muted">Send this one-time message in Whap to {link.phoneNumber}. The code expires in 10 minutes.</p>
        {:else}
          <p class="text-sm text-muted">Send this one-time message from the WhatsApp account you want to link. The code expires in 10 minutes.</p>
        {/if}
        <input class="ui-field min-w-0 w-full" aria-label="One-time WhatsApp link message" value={link.command} readonly onfocus={(event) => event.currentTarget.select()} />
        {#if link.url}
          <a class="ui-button ui-button--primary justify-self-start" href={link.url} target="_blank" rel="noopener noreferrer">Open WhatsApp</a>
        {/if}
        <button class="ui-link justify-self-start text-sm" type="button" disabled={linkBusy} onclick={() => void updateLink()}>Check link status</button>
      {:else if link?.enabled}
        <label class="flex items-start gap-2 text-sm text-muted">
          <input class="mt-1" type="checkbox" bind:checked={optIn} />
          I want to receive VisitSpan reporting replies on WhatsApp.
        </label>
        <button class="ui-button justify-self-start" type="button" disabled={linkBusy || !optIn} onclick={() => void updateLink("POST")}>Get link code</button>
      {/if}
      {#if linkError}
        <p class="text-sm text-accent" role="alert">{linkError}</p>
        <button class="ui-link justify-self-start text-sm" type="button" disabled={linkBusy} onclick={() => void updateLink()}>Check link status</button>
      {/if}
    </section>
  {/if}
</div>
</section>
