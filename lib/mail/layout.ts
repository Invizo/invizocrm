import { directionOf, type Locale } from "@/lib/i18n/locales";

/** One plain layout for every email: a heading, short paragraphs, at most one button, and who sent it. */

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

export type MailContent = {
  title: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  /** Shown large, for sign-in codes. */
  code?: string;
  /** Ready HTML and text blocks, for example property cards. The caller escapes them. */
  blocks?: { html: string; text: string }[];
  footer: string;
  /** Set for a visitor who reads another language: the caller hands over every word in it. */
  lang?: Locale;
  /** The sentence above the address in full, in that language. */
  noButton?: string;
};

const FONT = "font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif";

export const NO_BUTTON = "If the button does not work, open this address:";

/** The frame around every email. `inner` is finished HTML, the footer is plain text. */
export const mailShell = (inner: string, footer: string, title = "", lang: Locale = "en") => `<!doctype html>
<html lang="${lang}" dir="${directionOf(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px 12px;background:#FAFAFA;${FONT}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border:1px solid #E4E4E7;border-radius:12px"><tr><td style="padding:32px">
${inner}
</td></tr></table>
<p style="max-width:560px;margin:16px auto 0;font-size:13px;line-height:1.5;color:#52525B">${escapeHtml(footer).replace(/\n/g, "<br>")}</p>
</td></tr></table></body></html>`;

export function mailBody(content: MailContent): { html: string; text: string } {
  const paragraph = (text: string) =>
    `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#3F3F46">${escapeHtml(text)}</p>`;
  const html = mailShell(
    `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#18181B">${escapeHtml(content.title)}</h1>
${content.paragraphs.map(paragraph).join("\n")}
${content.code ? `<p style="margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:4px;color:#18181B">${escapeHtml(content.code)}</p>` : ""}
${(content.blocks ?? []).map((block) => block.html).join("\n")}
${
  content.action
    ? `<p style="margin:24px 0 16px"><a href="${escapeHtml(content.action.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#4F46E5;color:#FFFFFF;font-size:16px;font-weight:600;text-decoration:none">${escapeHtml(content.action.label)}</a></p>
<p style="margin:0;font-size:13px;line-height:1.5;color:#52525B">${escapeHtml(content.noButton ?? NO_BUTTON)} <a href="${escapeHtml(content.action.url)}" dir="ltr" style="color:#4338CA;word-break:break-all">${escapeHtml(content.action.url)}</a></p>`
    : ""
}`,
    content.footer,
    content.title,
    content.lang,
  );
  const text = [
    content.title,
    ...content.paragraphs,
    content.code ?? "",
    ...(content.blocks ?? []).map((block) => block.text),
    content.action ? `${content.action.label}: ${content.action.url}` : "",
    content.footer,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { html, text };
}
