import type { APIRoute } from "astro";
import { processVideo } from "@/lib/modules/premises/videos";

export const POST: APIRoute = ({ request, params }) => processVideo(request, params.orgId ?? "", params.videoId ?? "");
