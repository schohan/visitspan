import type { APIRoute } from "astro";
import { listPipelineExecutions } from "@/lib/modules/premises/pipelines";

export const GET: APIRoute = ({ request, params }) =>
  listPipelineExecutions(request, params.orgId ?? "", params.pipelineId ?? "");
