import type { Metadata } from "next";
import Link from "next/link";
import { Entry } from "@/components/auth/entry";
import { StartButton } from "@/components/demo/start-button";
import { readContext } from "@/lib/access/context";
import { demoPage } from "@/lib/demo/page";

export const metadata: Metadata = { title: "Demo" };

export default async function DemoStart() {
  await demoPage();
  const started = (await readContext()).state === "ok";
  return (
    <Entry
      wide
      title="Try InvizoCRM"
      intro="You get a workspace of your own with invented homes, people and conversations, and an example agency website beside it. No account is needed."
    >
      <ul className="demo-list">
        <li>Ask for a home in the chat of the website and book a viewing. It appears in the CRM.</li>
        <li>The chat is a script, not an AI service. In your own installation you connect a service of your choice.</li>
        <li>No email or text message leaves this server. Emails are only shown as sent.</li>
        <li>Uploads, exports, connections to other services and accounts for other people are switched off here.</li>
        <li>The workspace is deleted a day after you start it.</li>
      </ul>
      {started ? (
        <p className="ui-actions">
          <Link className="shell-btn" data-variant="primary" href="/demo/side-by-side">
            Continue your demo
          </Link>
          <Link className="shell-btn" href="/today">
            Open only the CRM
          </Link>
        </p>
      ) : (
        <StartButton />
      )}
      <p>
        <Link className="link" href="/demo/recorded">
          Read a recorded conversation
        </Link>
      </p>
    </Entry>
  );
}
