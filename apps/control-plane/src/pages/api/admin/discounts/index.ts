import type { APIRoute } from "astro";
import { createDiscount, listDiscounts } from "@/lib/modules/billing/discounts";

export const GET: APIRoute = ({ request }) => listDiscounts(request);

export const POST: APIRoute = ({ request }) => createDiscount(request);
