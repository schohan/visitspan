<script lang="ts">
  import { shell, type Navigation } from "@/lib/navigation/shell.svelte";
  import { placeHref, viewsFor, type View } from "@/lib/navigation/views";

  let { initial, view, path }: { initial: Navigation; /** The workspace view this page opens on, if it is the workspace. */ view: View | null; path: string } = $props();

  type Item = { id: string; label: string; href: string; current: boolean; view?: View };

  // 24 by 24 outlines.
  const icons: Record<string, string> = {
    start: "M12 5v14M5 12h14",
    dashboard: "M5 20v-7M12 20V5M19 20V10M3 20h18",
    recordings: "M3 7h12v10H3zM15 11l6-3v8l-6-3",
    reports: "M4 5h16v14H4zM4 10h16M10 10v9",
    locations: "M12 21s7-6 7-11.5a7 7 0 10-14 0C5 15 12 21 12 21zM12 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5z",
    organization: "M5 21V4h14v17M3 21h18M9 8h1M14 8h1M9 12h1M14 12h1M10 21v-4h4v4",
    sync: "M4 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2zM12 16v-5M9.5 13l2.5-2.5 2.5 2.5",
    members: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.3a3.5 3.5 0 010 6.4M18 14.2a6.5 6.5 0 013.5 5.8",
    billing: "M3 6h18v12H3zM3 10h18M7 15h3",
    tenants: "M3 21h18M5 21V8l7-4v17M12 9h7v12M8 10h1M8 14h1M15 13h1M15 17h1",
    users: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 20.5a8 8 0 0116 0",
    audit: "M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7",
    logs: "M3 5h18v14H3zM7 9.5l2.5 2.5L7 14.5M12 15h5",
    jobs: "M4 5h16v14H4zM10 9l5 3-5 3z",
    processing: "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M10 8.5l5 3.5-5 3.5z",
    health: "M3 12h4l3-7 4 14 3-7h4",
    pricing: "M3 12V4h8l10 10-8 8zM7.5 8.5h.01",
    discounts: "M6 18L18 6M8 9.5a2 2 0 100-4 2 2 0 000 4zM16 18.5a2 2 0 100-4 2 2 0 000 4z",
    plans: "M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z",
  };

  const platform = [
    { id: "tenants", label: "Tenants" },
    { id: "users", label: "Users" },
    { id: "audit", label: "Audit" },
    { id: "logs", label: "Logs" },
    { id: "jobs", label: "Jobs" },
    { id: "processing", label: "Video processing" },
    { id: "health", label: "Health" },
    { id: "pricing", label: "Pricing" },
    { id: "discounts", label: "Discount codes" },
    { id: "plans", label: "Public site" },
  ];

  const place = $derived(shell.place ?? { ...initial, view });
  const known = $derived(place.org !== "");
  const allowed = $derived(viewsFor(place.permissions));

  function section(name: "workspace" | "settings"): Item[] {
    return allowed.filter((item) => item.section === name).map((item) => ({
      id: item.id, label: item.label, href: placeHref(place.org, item.id), current: place.view === item.id, view: item.id,
    }));
  }

  const sections = $derived([
    { id: "workspace", label: "Workspace", items: known ? section("workspace")
      // A superadmin works from the platform pages until they assume a role.
      : initial.superadmin ? [] : [{ id: "start", label: "Get started", href: "/app", current: path === "/app" }] },
    { id: "settings", label: "Settings", items: known ? section("settings") : [] },
    { id: "platform", label: "Platform", items: initial.superadmin ? platform.map((page): Item => {
      const href = `/app/admin/${page.id}`;
      return { id: page.id, label: page.label, href, current: path === href || path.startsWith(`${href}/`) };
    }).toSpliced(1, 0, { id: "start", label: "New tenant", href: "/app/admin/tenants?new=1", current: false }) : [] },
  ].filter((item) => item.items.length > 0));

  function follow(event: MouseEvent, item: Item) {
    // Leave a new tab or window to the browser.
    if (!item.view || !shell.open || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    shell.open(item.view);
  }
</script>

<nav class="grid grid-cols-1 gap-5 p-3" aria-label="Main">
  {#if place.orgName}<p class="app-nav-label px-3 pt-1 font-serif text-lg" title={place.orgName}>{place.orgName}</p>{/if}
  {#each sections as group (group.id)}
    <div class="grid grid-cols-1 gap-0.5" role="group" aria-labelledby={`nav-${group.id}`}>
      <p id={`nav-${group.id}`} class="app-nav-heading px-3 pb-1 text-xs font-semibold tracking-wide text-muted uppercase"><span class="app-nav-label block">{group.label}</span></p>
      {#each group.items as item (item.id)}
        <a class="ui-nav-link" href={item.href} aria-current={item.current ? "page" : undefined} onclick={(event) => follow(event, item)}>
          <svg class="size-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d={icons[item.id]} />
          </svg>
          <span class="app-nav-label">{item.label}</span>
        </a>
      {/each}
    </div>
  {/each}
</nav>
