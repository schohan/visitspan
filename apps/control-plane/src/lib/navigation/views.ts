/**
 * The workspace views, in the order the navigation shows them. The workspace section is for daily use.
 * The settings section is for the people who run the organization. `needs` lists every permission a view takes,
 * and `any` lists permissions of which one is enough.
 */
export const views = [
  { id: "dashboard", label: "Dashboard", section: "workspace", needs: [], any: ["analytics.view", "event.view", "visit.view", "camera.view"] },
  // Open to all: a team member can hold a link to a recording without seeing the whole library.
  { id: "recordings", label: "Recordings", section: "workspace", needs: [], any: [] },
  { id: "reports", label: "Reports", section: "workspace", needs: ["analytics.view"], any: [] },
  { id: "locations", label: "Locations and cameras", section: "settings", needs: [], any: ["location.manage", "camera.manage"] },
  { id: "sync", label: "Folder sync", section: "settings",
    needs: ["camera.manage", "camera.view", "apikey.create", "apikey.revoke"], any: [] },
  { id: "members", label: "Members", section: "settings", needs: [], any: ["member.manage", "member.invite", "team.create"] },
  { id: "billing", label: "Billing", section: "settings", needs: ["billing.manage"], any: [] },
  { id: "organization", label: "Organization", section: "settings", needs: [], any: ["org.manage", "person.manage", "pipeline.manage"] },
] as const satisfies readonly {
  id: string; label: string; section: "workspace" | "settings"; needs: readonly string[]; any: readonly string[];
}[];

export type View = (typeof views)[number]["id"];

/** Names from older addresses, which people have in bookmarks and emails. */
const renamed = new Map<string, View>([
  ["activity", "dashboard"], ["review", "recordings"], ["reporting", "reports"], ["setup", "locations"], ["connections", "sync"],
]);

export function viewsFor(permissions: readonly string[]) {
  const has = (key: string) => permissions.includes(key);
  return views.filter((view) => view.needs.every(has) && (view.any.length === 0 || view.any.some(has)));
}

/** The view to open when the address names none, or one this person cannot open. */
export function landingView(permissions: readonly string[]): View {
  return permissions.includes("analytics.view") ? "dashboard" : "recordings";
}

/** What an address asks for. Recordings with a video is the page of that recording. */
export function readPlace(search: URLSearchParams): { org: string; video: string; view: View | null } {
  const video = (search.get("video") ?? "").toLowerCase();
  const name = search.get("view") ?? "";
  const view = views.find((item) => item.id === name)?.id ?? renamed.get(name) ?? (video ? "recordings" : null);
  return { org: (search.get("org") ?? "").toLowerCase(), video: view === "recordings" ? video : "", view };
}

/** What the dashboard keeps in the address. No other page uses them. */
export const dashboardChoices = ["location", "camera", "period"] as const;

export function placeHref(org: string, view: View): string {
  return `/app?${new URLSearchParams(org ? { org, view } : { view })}`;
}
