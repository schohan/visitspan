import { mailHtml, mailText, type MailContent } from "@/lib/mail-template";
import { emailApiProblem, settings } from "@/lib/settings";

export function emailEnabled() {
  return settings.emailEnabled;
}

export function mailConfig() {
  const { resendKey: key, emailFrom: from, emailApiUrl: api, origin } = settings;
  const problem = emailApiProblem(settings.environment, api);
  if (problem) throw new Error(problem);
  if (!emailEnabled() || (!key && settings.emailKeyRequired) || !from || (settings.environment !== "development" && !origin.startsWith("https://"))) {
    throw new Error("Check VISITSPAN_EMAIL_FROM, RESEND_API_KEY and BETTER_AUTH_URL before enabling email.");
  }
  return { api, key, from, origin: new URL(origin).origin };
}

export async function sendMail(to: string, subject: string, content: MailContent, idempotencyKey?: string) {
  const { api, key, from } = mailConfig();
  const response = await fetch(api + "/emails", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      ...(key ? { authorization: "Bearer " + key } : {}),
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify({ from, to: [to], subject, text: mailText(content), html: mailHtml(to, content) }),
  });
  if (!response.ok) throw new Error("Mail provider rejected delivery");
}
