import type { APIContext, MiddlewareNext } from "astro";
import { defineMiddleware } from "astro:middleware";
import { getAuth } from "@/lib/auth";
import { bootOnce } from "@/lib/boot";
import { jsonError, safeErrorMessage } from "@/lib/errors";
import { keepLogs, logError, logInfo, tagLog, withLogContext } from "@/lib/log";
import { bodyLimitError, securityHeaders } from "@/lib/middleware/http";
import { settings } from "@/lib/settings";

if (!settings.isTest) keepLogs("web");

export const onRequest = defineMiddleware((context, next) => {
  const incoming = context.request.headers.get("x-request-id")?.trim();
  const requestId = incoming && incoming.length <= 200 ? incoming : crypto.randomUUID();
  context.locals.requestId = requestId;
  // Every line written while handling this request carries its ID.
  return withLogContext({ requestId }, () => handle(context, next, requestId));
});

async function handle(context: APIContext, next: MiddlewareNext, requestId: string): Promise<Response> {
  const started = Date.now();
  const path = context.url.pathname;
  const isHealthCheck = path === "/api/health" || path === "/api/ready";
  // These repeat, and would bury the lines someone is looking for. Only a failure is worth one.
  const isQuiet = isHealthCheck || path === "/api/admin/logs";

  const finish = (response: Response): Response => {
    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);
    for (const [name, value] of Object.entries(securityHeaders(settings.origin.startsWith("https://"), settings.environment === "staging"))) headers.set(name, value);
    if (!isQuiet || !response.ok) logInfo({
      method: context.request.method,
      path: path.startsWith("/api/auth/reset-password/") ? "/api/auth/reset-password" : path,
      status: response.status,
      ms: Date.now() - started,
    });
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };

  const tooLarge = bodyLimitError(context.request);
  if (tooLarge) return finish(tooLarge);

  // These two must answer when the database does not.
  if (isHealthCheck) return finish(await next());

  if (path.startsWith("/api") || path.startsWith("/app")) {
    try {
      await bootOnce();
    } catch (error) {
      logError({ code: "BOOT_FAILED", msg: safeErrorMessage(error) });
      if (path.startsWith("/api")) return finish(jsonError(503, "Visitspan is not ready", "BOOT_FAILED"));
    }
  }

  try {
    const auth = await getAuth();
    const session = await auth.api.getSession({ headers: context.request.headers });
    context.locals.user = session?.user ?? null;
    context.locals.session = session?.session ?? null;
    if (session) tagLog({ accountId: session.user.id });
  } catch {
    context.locals.user = null;
    context.locals.session = null;
  }

  try {
    return finish(await next());
  } catch (error) {
    logError({ method: context.request.method, path, msg: safeErrorMessage(error) });
    throw error;
  }
}
