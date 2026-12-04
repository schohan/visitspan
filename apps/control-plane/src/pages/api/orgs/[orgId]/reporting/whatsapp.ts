import type { APIRoute } from "astro";
import { manageLink } from "@/lib/features/reporting-assistant/whatsapp-link";

export const GET: APIRoute = ({ request, params }) => manageLink(request, params.orgId ?? "");
export const POST = GET;
export const DELETE = GET;
