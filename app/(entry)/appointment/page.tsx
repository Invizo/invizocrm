import type { Metadata } from "next";
import { Entry } from "@/components/auth/entry";
import { AppointmentCard } from "@/components/crm/calendar/appointment";
import { VisitorFrame } from "@/components/public/visitor-frame";
import { readAppointment, type Appointment } from "@/lib/calendar/appointment";
import { ApiError } from "@/lib/http/errors";
import { isolated, VISITOR_LANGUAGES } from "@/lib/i18n/locales";
import { getT } from "@/lib/i18n/server";
import { pageLanguage } from "@/lib/i18n/visitor-page";
import { eventName } from "@/lib/i18n/visitor-words";

export const metadata: Metadata = { title: "Your appointment", referrer: "no-referrer", robots: { index: false } };

export default async function AppointmentPage({ searchParams }: PageProps<"/appointment">) {
  const query = await searchParams;
  const { token } = query;
  let appointment: Appointment | null = null;
  try {
    if (typeof token === "string") appointment = await readAppointment(token);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
  }
  // Nobody knows whose link a wrong one was, so that page can only follow the browser.
  const languages = appointment?.languages ?? [...VISITOR_LANGUAGES];
  const lang = await pageLanguage(languages, query, appointment?.language);
  const t = await getT("calendar", lang);
  const frame = { lang, path: "/appointment", messages: ["common", "calendar", "visitor"] as const };
  if (!appointment)
    return (
      <VisitorFrame {...frame} languages={[lang]}>
        <Entry title={t("appointmentGoneTitle")} intro={t("appointmentGone")} />
      </VisitorFrame>
    );
  const name = eventName(appointment, await getT("visitor", lang));
  return (
    <VisitorFrame {...frame} languages={languages} query={{ token: token as string }}>
      <Entry title={t("appointmentTitle")} intro={isolated(lang, name)} agency={appointment.agency} wide>
        <AppointmentCard token={token as string} initial={appointment} />
      </Entry>
    </VisitorFrame>
  );
}
