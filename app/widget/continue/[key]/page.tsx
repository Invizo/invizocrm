import { notFound } from "next/navigation";
import { ChatWidget } from "@/components/invizo/support/chat-widget";
import { getWidgetByKey } from "@/lib/support/widget";
import { publicChatProps } from "@/lib/support/widget-page";

export const metadata = { title: "Continue this chat", robots: { index: false }, referrer: "no-referrer" as const };

/**
 * Where an emailed "Continue this chat" link lands. It is our own page, so no site has to be listed; the token after
 * the # is the proof, and the session call checks it.
 */
export default async function ContinueChatPage({ params }: { params: Promise<{ key: string }> }) {
  const widget = await getWidgetByKey((await params).key);
  if (!widget) notFound();
  const props = await publicChatProps(widget);
  if (!props) notFound();
  return (
    <main style={{ maxWidth: 560, margin: "0 auto" }}>
      <ChatWidget {...props} emailedLink />
    </main>
  );
}
