import type { View } from "./views";

/** What the navigation shows. The server works it out for the first paint. */
export type Navigation = {
  /** Empty when the person has no organization yet. */
  org: string;
  orgName: string;
  permissions: string[];
  superadmin: boolean;
  /** The role a superadmin is acting with, and where. */
  acting: { org: string; orgName: string; role: string; expiresAt: string } | null;
};

/**
 * The open workspace keeps this current, so the navigation follows it without a page load.
 * Only write to it in the browser: on the server this module is shared by every request.
 */
export const shell = $state<{ place: (Omit<Navigation, "superadmin" | "acting"> & { view: View }) | null; open: ((view: View) => void) | null }>({
  place: null,
  open: null,
});
