import Link from "next/link";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { getLocale, getT } from "@/lib/i18n/server";

/** For a page the person's role does not include. */
export async function NoAccess() {
  const t = await getT("common");
  return (
    <EmptyState
      title={t("noAccessTitle")}
      body={t("noAccessBody")}
      action={
        <Link className="shell-btn" href="/today">
          {t("goToday")}
        </Link>
      }
    />
  );
}

export async function NotFoundState() {
  const t = await getT("common");
  return (
    <EmptyState
      title={t("notFoundTitle")}
      body={t("notFoundBody")}
      action={
        <Link className="shell-btn" href="/today">
          {t("goToday")}
        </Link>
      }
    />
  );
}

/** A regular user whose roles give nothing yet. Names the people who can change that. */
export async function NoRoleYet({ admins }: { admins: string[] }) {
  const t = await getT("common");
  const names = new Intl.ListFormat(await getLocale(), { type: "disjunction" }).format(admins);
  return <EmptyState title={t("noRoleTitle")} body={t("noRoleBody", { names })} />;
}
