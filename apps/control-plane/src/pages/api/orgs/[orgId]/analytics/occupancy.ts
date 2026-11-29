import type { APIRoute } from "astro";
import { occupancy } from "@/lib/modules/premises/analytics";

export const GET: APIRoute = ({ request, params }) => occupancy(request, params.orgId ?? "");
