import { settings } from "@/lib/settings";
import { footerLegalPages, loadLegal } from "./config";
import type { Cta } from "./types";

/** The full public address of a page, without a slash at the end. */
export function absolute(path: string): string {
  const url = new URL(path, settings.origin);
  return url.origin + (url.pathname.replace(/\/+$/, "") || "/");
}

/** Sign-in, sign-up and recovery ask search engines to leave them out, so they are not here. */
export function sitemap(): string {
  const paths = ["/", "/pricing", "/help", "/contact", ...footerLegalPages(loadLegal()).map((page) => `/${page.slug}`)];
  const urls = paths.map((path) => `  <url><loc>${absolute(path)}</loc></url>\n`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`;
}

export function robots(): string {
  if (settings.environment === "staging") return "User-agent: *\nDisallow: /\n";
  return `User-agent: *\nDisallow: /app\nDisallow: /api\n\nSitemap: ${absolute("/sitemap.xml")}\n`;
}

/** While accounts are by invitation, a button that offers one leads to Contact. */
export function publicCta(cta: Cta): Cta {
  return !settings.signupOpen && /^\/signup(?:[?#]|$)/.test(cta.href) ? { label: "Contact us", href: "/contact" } : cta;
}
