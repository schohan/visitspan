import type { APIRoute } from "astro";
import { sitemap } from "@/lib/site/metadata";

export const GET: APIRoute = () => new Response(sitemap(), { headers: { "content-type": "application/xml; charset=utf-8" } });
