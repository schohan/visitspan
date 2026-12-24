<script lang="ts">
  import { onMount } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import Alert from "../ui/Alert.svelte";

  let { organizationId, canManage }: { organizationId: string; canManage: boolean } = $props();

  type Category = { id: string; name: string };
  type Person = { id: string; displayName: string; categoryId: string | null; enrollmentStatus: string };

  const path = $derived(`/api/orgs/${organizationId}`);
  let categories = $state<Category[]>([]);
  let people = $state<Person[]>([]);
  let name = $state("");
  let categoryId = $state("");
  let error = $state("");
  let busy = $state(false);

  const loadPeople = async () => { people = (await call<{ items: Person[] }>(`${path}/people`)).items; };

  onMount(() => {
    Promise.all([
      loadPeople(),
      call<{ items: Category[] }>(`${path}/categories`).then((body) => {
        categories = body.items;
        categoryId ||= categories[0]?.id ?? "";
      }),
    ]).catch((reason) => { error = messageOf(reason); });
  });

  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = "";
    try {
      await call(`${path}/people`, { method: "POST", body: { displayName: name, categoryId: categoryId || null } });
      name = "";
      await loadPeople();
    } catch (reason) {
      error = messageOf(reason);
    }
    busy = false;
  }
</script>

<section class="grid gap-3" aria-labelledby="people-heading">
  <h2 class="text-2xl" id="people-heading">People registry</h2>
  {#if error}<Alert>{error}</Alert>{/if}
  <ul class="grid gap-2">
    {#each people as person (person.id)}
      <li class="ui-panel px-4 py-3 text-sm">
        {person.displayName} · {categories.find((category) => category.id === person.categoryId)?.name ?? "Uncategorized"} · {person.enrollmentStatus}
      </li>
    {:else}
      <li class="text-sm text-muted">No people yet.</li>
    {/each}
  </ul>
  {#if canManage}
    <form class="flex flex-wrap items-end gap-2" onsubmit={add}>
      <label class="grid gap-1 text-sm font-semibold">Display name<input class="ui-field" bind:value={name} required /></label>
      <label class="grid gap-1 text-sm font-semibold">Category
        <select class="ui-field" bind:value={categoryId}>
          {#each categories as category (category.id)}<option value={category.id}>{category.name}</option>{/each}
        </select>
      </label>
      <button class="ui-button" type="submit" disabled={busy}>Add person</button>
    </form>
  {/if}
</section>
