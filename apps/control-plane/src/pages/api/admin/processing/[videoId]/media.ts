import type { APIRoute } from "astro";
import { processingMedia } from "@/lib/modules/admin/processing";

export const GET: APIRoute = ({ request, params }) => processingMedia(request, params.videoId ?? "");

export const HEAD = GET;
