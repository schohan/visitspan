import type { APIRoute } from "astro";
import { createPipeline, listPipelines } from "@/lib/modules/premises/pipelines";

export const GET: APIRoute = ({ request, params }) => listPipelines(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => createPipeline(request, params.orgId ?? "");
