/**
 * The workspace views, in the order the navigation shows them. The workspace section is for daily use.
 * The organization section is for the people who run it. `needs` lists every permission a view takes,
 * and `any` lists permissions of which one is enough.
 */
export const views = [
  { id: "activity", label: "Activity", section: "workspace", needs: [], any: [] },
  { id: "recordings", label: "Recordings", section: "workspace", needs: ["camera.view"], any: [] },
  { id: "review", label: "Review", section: "workspace", needs: [], any: [] },
  { id: "reporting", label: "Reporting chat", section: "workspace", needs: ["analytics.view"], any: [] },
  { id: "setup", label: "Setup", section: "organization", needs: [],
    any: ["org.manage", "location.manage", "camera.manage", "person.manage", "pipeline.manage"] },
  { id: "connections", label: "Connections", section: "organization",
    needs: ["camera.manage", "camera.view", "apikey.create", "apikey.revoke"], any: [] },
  { id: "members", label: "Members", section: "organization", needs: [], any: ["member.manage", "member.invite", "team.create"] },
  { id: "billing", label: "Billing", section: "organization", needs: ["billing.manage"], any: [] },
] as const satisfies readonly {
  id: string; label: string; section: "workspace" | "organization"; needs: readonly string[]; any: readonly string[];
}[];

export type View = (typeof views)[number]["id"];

export function viewsFor(permissions: readonly string[]) {
  const has = (key: string) => permissions.includes(key);
  return views.filter((view) => view.needs.every(has) && (view.any.length === 0 || view.any.some(has)));
}

/** The view to open when the address names none, or one this person cannot open. */
export function landingView(permissions: readonly string[]): View {
  return permissions.includes("analytics.view") ? "activity" : "review";
}

/** What an address asks for. A recording with no view is an older link to its review. */
export function readPlace(search: URLSearchParams): { org: string; video: string; view: View | null } {
  const video = (search.get("video") ?? "").toLowerCase();
  const named = views.find((view) => view.id === search.get("view"))?.id;
  return { org: (search.get("org") ?? "").toLowerCase(), video, view: named ?? (video ? "review" : null) };
}

export function placeHref(org: string, view: View): string {
  return `/app?${new URLSearchParams(org ? { org, view } : { view })}`;
}
