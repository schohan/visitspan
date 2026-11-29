import type { APIRoute } from "astro";
import { getEvent } from "@/lib/modules/premises/events";

export const GET: APIRoute = ({ request, params }) => getEvent(request, params.orgId ?? "", params.eventId ?? "");
