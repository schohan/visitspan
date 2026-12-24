/** The workspace views, in the order the navigation shows them: daily use first, then administration. */
export const views = [
  { id: "activity", label: "Activity", needs: [] },
  { id: "recordings", label: "Recordings", needs: ["camera.view"] },
  { id: "review", label: "Review", needs: [] },
  { id: "reporting", label: "Reporting chat", needs: ["analytics.view"] },
  { id: "connections", label: "Connections", needs: ["camera.manage", "camera.view", "apikey.create", "apikey.revoke"] },
  { id: "setup", label: "Setup", needs: [] },
] as const satisfies readonly { id: string; label: string; needs: readonly string[] }[];

export type View = (typeof views)[number]["id"];

export function viewsFor(permissions: readonly string[]) {
  return views.filter((view) => view.needs.every((key) => permissions.includes(key)));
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
  return `/app?${new URLSearchParams({ org, view })}`;
}
