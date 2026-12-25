import type { APIRoute } from "astro";
import { processingSamples } from "@/lib/modules/admin/processing";

export const GET: APIRoute = ({ request, params }) => processingSamples(request, params.videoId ?? "");
