import type { APIRoute } from "astro";
import { visitDuration } from "@/lib/modules/premises/analytics";

export const GET: APIRoute = ({ request, params }) => visitDuration(request, params.orgId ?? "");
