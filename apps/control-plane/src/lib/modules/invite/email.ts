import type { ObjectId } from "mongodb";
import { safeErrorMessage } from "@/lib/errors";
import { logError } from "@/lib/log";
import { emailEnabled, mailConfig, sendMail } from "@/lib/mail";
import { consume } from "@/lib/middleware/rate-limit";

/** Anyone can sign up and invite, so an organization can only send so many emails to strangers. */
const PER_DAY = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

export type EmailResult = "sent" | "off" | "limited" | "failed";

/** Emails an invitation's link. Never throws, because the invitation works without the email. */
export async function emailInvite(invite: { organizationId: ObjectId; email: string }, organization: string, acceptPath: string): Promise<EmailResult> {
  if (!emailEnabled()) return "off";
  if (!(await consume(`invite-email:${invite.organizationId.toHexString()}`, PER_DAY, DAY_MS)).ok) return "limited";
  const name = organization.replace(/\s+/g, " ");
  try {
    await sendMail(invite.email, `Join ${name} on Visitspan`, {
      heading: `Join ${name} on Visitspan`,
      body: `${name} invited you to its Visitspan workspace. Accept within 7 days.`,
      action: { label: "Accept invitation", url: mailConfig().origin + acceptPath },
      note: `Sign in or create an account with this email address, ${invite.email}. If you did not expect this, ignore this email.`,
    });
    return "sent";
  } catch (error) {
    logError({ msg: "invitation email not sent", error: safeErrorMessage(error) });
    return "failed";
  }
}
