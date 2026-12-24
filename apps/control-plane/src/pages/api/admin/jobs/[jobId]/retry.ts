import type { APIRoute } from "astro";
import { retryJob } from "@/lib/modules/admin/jobs";

export const POST: APIRoute = ({ request, params }) => retryJob(request, params.jobId ?? "");
