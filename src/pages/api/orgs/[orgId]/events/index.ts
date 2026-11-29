import type { APIRoute } from "astro";
import { listEvents } from "@/lib/modules/premises/events";

export const GET: APIRoute = ({ request, params }) => listEvents(request, params.orgId ?? "");
