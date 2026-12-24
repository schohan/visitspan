/** What an email says. The layout, and the plain text copy, are the same for every email. */
export type MailContent = {
  heading: string;
  /** One paragraph. Also the preview an inbox shows beside the subject. */
  body: string;
  action: { label: string; url: string };
  /** Smaller text under the button, such as what to do if the email was not expected. */
  note: string;
};

// Mail apps ignore stylesheets and CSS variables, so these repeat the colors in styles/theme.css.
const INK = "#211d19";
const PAPER = "#f8f6f2";
const PANEL = "#fffefa";
const LINE = "#e7e0d7";
const MUTED = "#645d55";
const ACCENT = "#903518";
const ACCENT_INK = "#fffdfa";
const SERIF = "'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif";
const SANS = "'Avenir Next','Segoe UI',Helvetica,Arial,sans-serif";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: string): string => value.replace(/[&<>"']/g, (character) => ENTITIES[character]!);

export function mailText({ body, action, note }: MailContent): string {
  return `${body}\n\n${action.url}\n\n${note}`;
}

/** Tables and inline styles, because Outlook and Gmail drop most other layout. */
export function mailHtml(to: string, content: MailContent): string {
  const heading = escape(content.heading);
  const body = escape(content.body);
  const label = escape(content.action.label);
  const url = escape(content.action.url);
  const note = escape(content.note);
  const table = `role="presentation" cellpadding="0" cellspacing="0" border="0"`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${heading}</title>
</head>
<body style="margin:0;padding:0;background:${PAPER};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${body}</div>
<table ${table} width="100%" style="background:${PAPER};">
<tr><td align="center" style="padding:40px 16px;">
  <table ${table} width="100%" style="max-width:560px;font-family:${SANS};text-align:left;">
    <tr><td style="padding:0 4px 20px;font-family:${SERIF};font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.5px;color:${INK};">Visitspan</td></tr>
    <tr><td style="background:${PANEL};border:1px solid ${LINE};border-radius:14px;">
      <table ${table} width="100%">
        <tr><td style="padding:36px 32px 32px;">
          <h1 style="margin:0 0 16px;font-family:${SERIF};font-size:26px;line-height:32px;font-weight:600;letter-spacing:-0.5px;color:${INK};">${heading}</h1>
          <p style="margin:0 0 24px;font-size:16px;line-height:25px;color:${INK};">${body}</p>
          <table ${table}>
            <tr><td bgcolor="${ACCENT}" style="border-radius:8px;background:${ACCENT};">
              <a href="${url}" target="_blank" style="display:inline-block;padding:12px 24px;font-family:${SANS};font-size:15px;line-height:20px;font-weight:600;color:${ACCENT_INK};text-decoration:none;">${label}</a>
            </td></tr>
          </table>
          <p style="margin:24px 0 0;font-size:14px;line-height:22px;color:${MUTED};">${note}</p>
        </td></tr>
        <tr><td style="padding:20px 32px 28px;border-top:1px solid ${LINE};font-size:12px;line-height:18px;color:${MUTED};">
          <p style="margin:0 0 6px;">If the button doesn’t work, copy this link into your browser:</p>
          <p style="margin:0;word-break:break-all;"><a href="${url}" target="_blank" style="color:${ACCENT};text-decoration:underline;">${url}</a></p>
        </td></tr>
      </table>
    </td></tr>
    <tr><td style="padding:20px 4px 0;font-size:12px;line-height:18px;color:${MUTED};">Visitspan sent this email to ${escape(to)}.</td></tr>
  </table>
</td></tr>
</table>
</body>
</html>
`;
}
