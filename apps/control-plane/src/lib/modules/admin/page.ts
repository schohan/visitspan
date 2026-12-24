import type { AstroGlobal } from "astro";
import { isSuperadminSession } from "@/lib/site/admin";

/** Every platform page starts here: a redirect to sign in, or whether this person may see the page. */
export async function openAdminPage(astro: Pick<AstroGlobal, "locals" | "url" | "redirect" | "response">): Promise<Response | boolean> {
  if (!astro.locals.user) return astro.redirect(`/login?${new URLSearchParams({ next: astro.url.pathname })}`);
  astro.response.headers.set("cache-control", "private, no-store");
  const allowed = await isSuperadminSession(astro.locals.user);
  if (!allowed) astro.response.status = 403;
  return allowed;
}
