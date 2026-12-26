import { redirectToSection } from "@/lib/support/manage";

/** The Help center entry of the sidebar: the articles of the website last worked on. */
export default function Page() {
  return redirectToSection("help");
}
