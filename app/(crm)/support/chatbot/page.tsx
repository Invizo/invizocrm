import { redirectToSection } from "@/lib/support/manage";

/** The Chatbot entry of the sidebar: the chatbot of the website last worked on. */
export default function Page() {
  return redirectToSection("bot");
}
