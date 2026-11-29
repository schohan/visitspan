import type { APIRoute } from "astro";
import { correctEvent } from "@/lib/modules/premises/events";

export const POST: APIRoute = ({ request, params }) => correctEvent(request, params.orgId ?? "", params.eventId ?? "");
