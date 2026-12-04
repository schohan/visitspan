import type { APIRoute } from "astro";
import { webTurn } from "@/lib/features/reporting-assistant/web";

export const POST: APIRoute = ({ request, params }) => webTurn(request, params.orgId ?? "");
