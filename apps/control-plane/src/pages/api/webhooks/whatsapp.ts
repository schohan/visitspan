import type { APIRoute } from "astro";
import { whatsappWebhook } from "@/lib/features/reporting-assistant/whatsapp";

export const GET: APIRoute = ({ request }) => whatsappWebhook(request);
export const POST = GET;
