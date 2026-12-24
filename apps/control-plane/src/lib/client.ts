/** Calls an API route and returns its body, or throws the message to show. */
export async function call<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch(path, {
    method: options.method ?? "GET",
    signal: options.signal,
    ...(options.body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(options.body) }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "Could not complete the request. Try again.");
  return body as T;
}

export const messageOf = (reason: unknown): string => (reason instanceof Error ? reason.message : "Something went wrong. Try again.");

export const plans = [
  { id: "free", label: "Free" },
  { id: "team", label: "Team" },
  { id: "platform", label: "Platform" },
  { id: "enterprise", label: "Enterprise" },
] as const;

/** The roles that apply to a whole organization. Team roles are given inside the workspace. */
export const roles = [
  { id: "org_admin", label: "Administrator" },
  { id: "location_admin", label: "Location administrator" },
  { id: "reviewer", label: "Reviewer" },
  { id: "analyst", label: "Analyst" },
  { id: "org_member", label: "Member" },
  { id: "viewer", label: "Viewer" },
] as const;

/** Every role a superadmin can act with, including the ones given inside a team. */
export const assumableRoles = [
  ...roles,
  { id: "team_admin", label: "Team administrator" },
  { id: "team_member", label: "Team member" },
] as const;

export const roleLabel = (id: string): string => assumableRoles.find((role) => role.id === id)?.label ?? id.replace(/_/g, " ");

export const day = (value: string | null): string => (value ? new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }) : "");
