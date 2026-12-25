import type { APIRoute } from "astro";
import { getProcessing } from "@/lib/modules/admin/processing";

export const GET: APIRoute = ({ request, params }) => getProcessing(request, params.videoId ?? "");
