import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { SignInLogSettings } from "@/components/settings/sessions-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Sign-in log" };

export default async function SignInLogSettingsPage() {
  if (!maySettings((await getCrmContext()).access, "signIn")) return <NoAccess />;
  return <SignInLogSettings />;
}
