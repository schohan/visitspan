import type { APIRoute } from "astro";
import { getPricing, savePricing } from "@/lib/modules/billing/pricing";

export const GET: APIRoute = ({ request }) => getPricing(request);

export const PUT: APIRoute = ({ request }) => savePricing(request);
