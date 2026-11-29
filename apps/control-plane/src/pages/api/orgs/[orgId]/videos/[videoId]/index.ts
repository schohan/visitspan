import type { APIRoute } from "astro";
import { deleteVideo } from "@/lib/modules/premises/videos";

export const DELETE: APIRoute = ({ request, params }) => deleteVideo(request, params.orgId ?? "", params.videoId ?? "");
