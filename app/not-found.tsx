import type { Metadata } from "next";
import Link from "next/link";
import { Entry } from "@/components/auth/entry";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Not found" };

export default async function NotFound() {
  const t = await getT("common");
  return (
    <Entry title={t("notFoundTitle")} intro={t("notFoundBody")}>
      <Link href="/" className="shell-btn" data-variant="primary">
        {t("goToday")}
      </Link>
    </Entry>
  );
}
