import type { APIRoute } from "astro";
import { stripeWebhook } from "@/lib/modules/billing/checkout";

export const POST: APIRoute = ({ request }) => stripeWebhook(request);
