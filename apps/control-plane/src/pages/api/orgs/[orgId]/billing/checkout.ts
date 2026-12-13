import type { APIRoute } from "astro";
import { startCheckout } from "@/lib/modules/billing/checkout";

export const POST: APIRoute = ({ request, params }) => startCheckout(request, params.orgId ?? "");
export const GET = POST;
