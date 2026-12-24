import type { APIRoute } from "astro";
import { previewList } from "@/lib/features/video-processing/preview";

export const GET: APIRoute = ({ request, params }) => previewList(request, params.orgId ?? "");
