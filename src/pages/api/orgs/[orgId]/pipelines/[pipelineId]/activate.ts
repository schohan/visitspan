import type { APIRoute } from "astro";
import { activatePipeline } from "@/lib/modules/premises/pipelines";

export const POST: APIRoute = ({ request, params }) => activatePipeline(request, params.orgId ?? "", params.pipelineId ?? "");
