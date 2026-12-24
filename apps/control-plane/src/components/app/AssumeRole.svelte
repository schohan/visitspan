<script lang="ts">
  import { onMount } from "svelte";
  import { assumableRoles, call, messageOf } from "@/lib/client";

  let { organizationId }: { organizationId: string } = $props();

  let name = $state("");
  let role = $state("org_admin");
  let reason = $state("");
  let busy = $state(false);
  let error = $state("");

  onMount(() => {
    call<{ organization: { name: string } }>(`/api/admin/orgs/${organizationId}`)
      .then((detail) => { name = detail.organization.name; }, (cause) => { error = messageOf(cause); });
  });

  async function assume(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = "";
    try {
      await call("/api/admin/role", { method: "POST", body: { organizationId, role, reason } });
      // A full load, so the banner and the navigation follow the new role. The view they asked for may not fit it.
      location.assign(`/app?org=${organizationId}`);
    } catch (cause) {
      error = messageOf(cause);
      busy = false;
    }
  }
</script>

<div class="grid justify-items-start gap-4">
  <a class="ui-link text-sm" href={`/app/admin/tenants/${organizationId}`}>← Tenant details</a>
  <div>
    <h1 class="ui-page-title break-words">Assume a role{name ? ` in ${name}` : ""}</h1>
    <p class="mt-2 max-w-2xl text-muted">You see and can change exactly what that role allows. It ends after one hour, or when you exit. The visit and every change are recorded under your name.</p>
  </div>
  <form class="ui-panel grid w-full max-w-xl gap-4 p-5 sm:p-6" onsubmit={assume} aria-busy={busy}>
    <label class="grid gap-1 text-sm font-semibold">Role
      <select class="ui-field" bind:value={role}>
        {#each assumableRoles as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
      </select>
    </label>
    <label class="grid gap-1 text-sm font-semibold">Reason
      <input class="ui-field" bind:value={reason} minlength="3" maxlength="200" placeholder="For example, a support ticket" required />
    </label>
    {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
    <button class="ui-button ui-button--primary justify-self-start" type="submit" disabled={busy}>{busy ? "Opening…" : "Assume role"}</button>
  </form>
</div>
