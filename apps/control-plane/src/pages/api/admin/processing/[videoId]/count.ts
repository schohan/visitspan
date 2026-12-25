import type { APIRoute } from "astro";
import { countAgain } from "@/lib/modules/admin/processing";

export const POST: APIRoute = ({ request, params }) => countAgain(request, params.videoId ?? "");
