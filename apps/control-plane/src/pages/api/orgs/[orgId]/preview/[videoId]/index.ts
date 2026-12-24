import type { APIRoute } from "astro";
import { previewRecording } from "@/lib/features/video-processing/preview";

export const GET: APIRoute = ({ request, params }) => previewRecording(request, params.orgId ?? "", params.videoId ?? "");
