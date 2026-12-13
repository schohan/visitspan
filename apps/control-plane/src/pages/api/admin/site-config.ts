import type { APIRoute } from "astro";
import { getSiteConfigReport } from "@/lib/site/admin";

export const GET: APIRoute = ({ request }) => getSiteConfigReport(request);
