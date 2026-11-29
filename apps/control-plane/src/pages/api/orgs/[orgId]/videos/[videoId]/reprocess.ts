import type { APIRoute } from "astro";
import { reprocessVideo } from "@/lib/modules/premises/videos";

export const POST: APIRoute = ({ request, params }) => reprocessVideo(request, params.orgId ?? "", params.videoId ?? "");
