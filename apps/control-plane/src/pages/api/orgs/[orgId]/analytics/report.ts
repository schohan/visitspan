import type { APIRoute } from "astro";
import { trafficReport } from "@/lib/modules/premises/report";

export const GET: APIRoute = ({ request, params }) => trafficReport(request, params.orgId ?? "");
