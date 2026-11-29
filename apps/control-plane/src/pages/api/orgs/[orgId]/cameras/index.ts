import type { APIRoute } from "astro";
import { createCamera, listCameras } from "@/lib/modules/premises/cameras";

export const GET: APIRoute = ({ request, params }) => listCameras(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => createCamera(request, params.orgId ?? "");
