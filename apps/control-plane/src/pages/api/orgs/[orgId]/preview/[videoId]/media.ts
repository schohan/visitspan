import type { APIRoute } from "astro";
import { previewMedia } from "@/lib/features/video-processing/preview";

export const GET: APIRoute = ({ request, params }) => previewMedia(request, params.orgId ?? "", params.videoId ?? "");

export const HEAD = GET;
