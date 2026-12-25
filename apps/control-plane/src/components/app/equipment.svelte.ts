import { call } from "@/lib/client";
import type { publicLocation } from "@/lib/modules/premises/documents";

export type Location = ReturnType<typeof publicLocation>;
export type Camera = {
  id: string;
  name: string;
  role: string;
  status: string;
  locationId: string;
  stream: { source: string; host: string | null; path: string | null; hasCredentials: boolean };
  health: { status: string; detail: string | null };
};

/** The locations and cameras of the open organization. The workspace loads them once and every page shares them. */
export class Equipment {
  locations = $state<Location[]>([]);
  cameras = $state<Camera[]>([]);
  camerasLoaded = $state(false);
  /** Null while unknown. */
  hasRecording = $state<boolean | null>(null);
  loading = $state(true);
  error = $state("");
  readonly activeLocations = $derived(this.locations.filter((item) => item.status === "active"));
  readonly hasCamera = $derived(this.cameras.some((item) => item.status === "active"));
  #path: string;
  #can: (permission: string) => boolean;

  constructor(organizationId: string, can: (permission: string) => boolean) {
    this.#path = `/api/orgs/${organizationId}`;
    this.#can = can;
  }

  async #all<T>(resource: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query: string = new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) }).toString();
      const page: { items: T[]; nextCursor: string | null } = await call(`${this.#path}/${resource}?${query}`);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  async load(): Promise<void> {
    this.loading = true;
    const results = await Promise.allSettled([
      this.#can("location.view") ? this.#all<Location>("locations").then((items) => { this.locations = items; }) : null,
      this.#can("camera.view") ? this.#all<Camera>("cameras").then((items) => { this.cameras = items; this.camerasLoaded = true; }) : null,
      this.#can("camera.view") ? call<{ items: unknown[] }>(`${this.#path}/videos?limit=1`)
        .then((body) => { this.hasRecording = body.items.length > 0; }, () => { this.hasRecording = null; }) : null,
    ]);
    this.error = results.some((result) => result.status === "rejected") ? "Could not load locations and cameras. Try again." : "";
    this.loading = false;
  }
}
