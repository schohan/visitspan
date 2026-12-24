import type { APIRoute } from "astro";
import { listJobs } from "@/lib/modules/admin/jobs";

export const GET: APIRoute = ({ request }) => listJobs(request);
