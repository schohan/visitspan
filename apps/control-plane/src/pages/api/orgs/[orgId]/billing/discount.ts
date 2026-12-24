import type { APIRoute } from "astro";
import { redeemDiscount, removeDiscount } from "@/lib/modules/billing/discounts";

export const POST: APIRoute = ({ request, params }) => redeemDiscount(request, params.orgId ?? "");

export const DELETE: APIRoute = ({ request, params }) => removeDiscount(request, params.orgId ?? "");
