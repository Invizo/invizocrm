import type { Metadata } from "next";
import { Entry } from "@/components/auth/entry";
import { demoPage } from "@/lib/demo/page";

export const metadata: Metadata = { title: "Recorded conversation" };

/** Written down from the scripted chat of this demo. It is an example, not a customer. */
const LINES = [
  ["Visitor", "I am looking for a house with 3 bedrooms to buy under 500,000."],
  ["Chat", "Here is what I found. Would you like to see one of them? Shown: 31 Market Row, Old Town."],
  ["Visitor", "Can I see it?"],
  ["Chat", "These times are free for 31 Market Row. Pick one."],
  ["Visitor", "Tuesday at 10:00 AM"],
  ["Chat", "Which name and email address should I put on the viewing?"],
  ["Visitor", "Maria Santos, maria@example.com"],
  ["Chat", "Please check the home, the time and your details, then confirm."],
  ["Visitor", "Yes"],
  ["Chat", "The viewing is booked. You get an email with a link to move or cancel it."],
] as const;

export default async function Recorded() {
  await demoPage();
  return (
    <Entry
      wide
      title="A recorded conversation"
      intro="This is an example, not live. The answers come from the script of this demo and not from an AI service, and the visitor is invented. The words are shortened."
    >
      <ol className="demo-talk">
        {LINES.map(([from, text]) => (
          <li key={text} data-from={from}>
            <strong>{from}</strong>
            <p>{text}</p>
          </li>
        ))}
      </ol>
      <p>In the CRM this makes a lead with the search, a viewing in the calendar of the agent and the conversation itself.</p>
    </Entry>
  );
}
