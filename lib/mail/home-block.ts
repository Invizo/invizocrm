import { escapeHtml } from "@/lib/mail/layout";

/** One home in an email: its picture, where it is, the price and a link to its page. */
export function homeBlock(home: { photo?: string | null; place: string; price: string; url: string | null }) {
  const place = home.url
    ? `<a href="${escapeHtml(home.url)}" style="color:#4338CA">${escapeHtml(home.place)}</a>`
    : escapeHtml(home.place);
  const picture = home.photo
    ? `<img src="${escapeHtml(home.photo)}" alt="" width="496" style="width:100%;height:auto;border-radius:8px;display:block">`
    : "";
  return {
    text: [home.place, home.price, home.url].filter(Boolean).join("\n"),
    html: `<div style="margin:0 0 20px">${picture}<p style="margin:10px 0 2px;font-size:16px;font-weight:600">${place}</p><p style="margin:0;font-size:16px;color:#3F3F46">${escapeHtml(home.price)}</p></div>`,
  };
}
