import type { APIRoute } from "astro";
import { dailyReports } from "@/lib/modules/premises/daily";

export const GET: APIRoute = ({ request, params }) => dailyReports(request, params.orgId ?? "");
