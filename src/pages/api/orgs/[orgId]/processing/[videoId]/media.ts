import type { APIRoute } from "astro";
import { diagnosticMedia } from "@/lib/features/video-processing/diagnostics";

export const GET: APIRoute = ({ request, params }) => diagnosticMedia(request, params.orgId ?? "", params.videoId ?? "");

export const HEAD = GET;
