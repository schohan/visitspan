import type { APIRoute } from "astro";
import { updateDiscount } from "@/lib/modules/billing/discounts";

export const PATCH: APIRoute = ({ request, params }) => updateDiscount(request, params.discountId ?? "");
