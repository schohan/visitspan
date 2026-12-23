import { jsonError } from "@/lib/errors";

const MAX_BODY_BYTES = 1024 * 1024;
// These two routes stream recordings to disk and enforce their own limits.
const UPLOADS = /^\/api\/orgs\/[^/]+\/(videos|connections\/sync)\/?$/;

/** Refuses a body too large to hold in memory, before any handler reads it. */
export function bodyLimitError(request: Request): Response | null {
  if (request.method === "GET" || request.method === "HEAD") return null;
  if (UPLOADS.test(new URL(request.url).pathname)) return null;
  const length = request.headers.get("content-length");
  if (length === null) {
    return request.headers.has("transfer-encoding") ? jsonError(411, "Content-Length is required", "LENGTH_REQUIRED") : null;
  }
  return Number(length) > MAX_BODY_BYTES ? jsonError(413, "Request is too large", "SIZE_LIMIT") : null;
}

export function securityHeaders(https: boolean, hideFromSearch = false): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    // Invitation and reset links carry a token, so never send them to other sites.
    "referrer-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
    ...(hideFromSearch ? { "x-robots-tag": "noindex, nofollow" } : {}),
    ...(https ? { "strict-transport-security": "max-age=31536000" } : {}),
  };
}
