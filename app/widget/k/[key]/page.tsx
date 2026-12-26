import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ChatWidget } from "@/components/invizo/support/chat-widget";
import { getWidgetByKey, originAllowed } from "@/lib/support/widget";
import { publicChatProps } from "@/lib/support/widget-page";

export const metadata = { title: "Support chat", robots: { index: false } };

/** Public embed page. The key picks the website; the Referer must be a listed domain, and the session call checks again. */
export default async function PublicWidgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const widget = await getWidgetByKey((await params).key);
  if (!widget) notFound();
  const referer = (await headers()).get("referer");
  const host = referer ? new URL(referer).origin : null;
  if (!originAllowed(host, widget.allowedDomains))
    return <p style={{ padding: 16, font: "14px system-ui" }}>Chat is not available on this site.</p>;
  const props = await publicChatProps(widget, (await searchParams).lang);
  if (!props) notFound();
  return <ChatWidget {...props} />;
}
