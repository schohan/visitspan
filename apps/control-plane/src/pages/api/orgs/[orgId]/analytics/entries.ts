import type { APIRoute } from "astro";
import { entryCounts } from "@/lib/modules/premises/analytics";

export const GET: APIRoute = ({ request, params }) => entryCounts(request, params.orgId ?? "");
