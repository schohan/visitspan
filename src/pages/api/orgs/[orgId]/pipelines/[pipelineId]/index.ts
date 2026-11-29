import type { APIRoute } from "astro";
import { getPipeline, updatePipeline } from "@/lib/modules/premises/pipelines";

export const GET: APIRoute = ({ request, params }) => getPipeline(request, params.orgId ?? "", params.pipelineId ?? "");

export const PATCH: APIRoute = ({ request, params }) => updatePipeline(request, params.orgId ?? "", params.pipelineId ?? "");
