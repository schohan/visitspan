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

/** The roles that apply to a whole organization. Team roles also need a team. */
export const roles = [
  { id: "org_admin", label: "Administrator" },
  { id: "location_admin", label: "Location administrator" },
  { id: "reviewer", label: "Reviewer" },
  { id: "analyst", label: "Analyst" },
  { id: "org_member", label: "Member" },
  { id: "viewer", label: "Viewer" },
] as const;

/** Every role, including the ones given inside a team. */
export const allRoles = [
  ...roles,
  { id: "team_admin", label: "Team administrator" },
  { id: "team_member", label: "Team member" },
] as const;

export const roleLabel = (id: string): string => allRoles.find((role) => role.id === id)?.label ?? id.replace(/_/g, " ");

export const day = (value: string | null): string => (value ? new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }) : "");

/** What happened to the email for a new invitation, and what to do with its link. */
export function inviteHint(emailed: string, person: string): string {
  const link = "The link is shown once and works for 7 days.";
  if (emailed === "sent") return `Emailed to ${person}. You can also copy this link and send it yourself. ${link}`;
  return `${emailed === "off" ? "" : "The email could not be sent. "}Copy this link now and send it to ${person}. ${link}`;
}

/** The start of a day where the reader is, `add` days later. */
export function startOfDay(date: string, add = 0): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return new Date(year, month - 1, day + add).toISOString();
}
