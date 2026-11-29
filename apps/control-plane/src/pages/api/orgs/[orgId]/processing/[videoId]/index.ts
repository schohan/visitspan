import type { APIRoute } from "astro";
import { diagnosticRun } from "@/lib/features/video-processing/diagnostics";

export const GET: APIRoute = ({ request, params }) => diagnosticRun(request, params.orgId ?? "", params.videoId ?? "");
