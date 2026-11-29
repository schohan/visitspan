import type { APIRoute } from "astro";
import { diagnosticRecordings } from "@/lib/features/video-processing/diagnostics";

export const GET: APIRoute = ({ request, params }) => diagnosticRecordings(request, params.orgId ?? "");
