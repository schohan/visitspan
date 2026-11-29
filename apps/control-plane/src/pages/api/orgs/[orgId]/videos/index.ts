import type { APIRoute } from "astro";
import { listVideos, uploadVideos } from "@/lib/modules/premises/videos";

export const GET: APIRoute = ({ request, params }) => listVideos(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => uploadVideos(request, params.orgId ?? "");
