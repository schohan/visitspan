import type { APIRoute } from "astro";
import { videoResults } from "@/lib/modules/premises/results";

export const GET: APIRoute = ({ request, params }) => videoResults(request, params.orgId ?? "", params.videoId ?? "");
