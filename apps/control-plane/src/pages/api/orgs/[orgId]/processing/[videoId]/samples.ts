import type { APIRoute } from "astro";
import { diagnosticSamples } from "@/lib/features/video-processing/diagnostics";

export const GET: APIRoute = ({ request, params }) => diagnosticSamples(request, params.orgId ?? "", params.videoId ?? "");
