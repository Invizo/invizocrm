import type { Metadata } from "next";
import Link from "next/link";
import { Entry } from "@/components/auth/entry";
import { DemoActions } from "@/components/demo/demo-actions";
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
      intro="See both sides of an estate agency: its website, where a buyer asks for a home, and the CRM, where the agent works. No account is needed."
    >
      <ol className="demo-steps">
        <li>
          <strong>Ask for a home</strong>
          <span>Write in the chat of the website, for example “a house with 3 bedrooms to buy”.</span>
        </li>
        <li>
          <strong>Book a viewing</strong>
          <span>Pick one of the times the chat offers. You can invent a name and an email address.</span>
        </li>
        <li>
          <strong>Find it in the CRM</strong>
          <span>The new lead, the conversation and the viewing are there.</span>
        </li>
      </ol>
      {started ? (
        <DemoActions started>
          {({ page, name, primary }) => (
            <Link className="shell-btn" data-variant={primary ? "primary" : undefined} href={page}>
              {name}
            </Link>
          )}
        </DemoActions>
      ) : (
        <StartButton />
      )}
      <section className="demo-know" aria-labelledby="know">
        <h2 id="know">Good to know</h2>
        <ul>
          <li>The homes and people are invented. Your copy is deleted 24 hours after you start it.</li>
          <li>The chat gives prepared answers. In your own installation you connect an AI service of your choice.</li>
          <li>No email or text message is sent. Uploads, exports and connections to other services are switched off.</li>
        </ul>
        <Link className="link" href="/demo/recorded">
          Read an example conversation
        </Link>
      </section>
    </Entry>
  );
}
