import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { SignInSettings } from "@/components/settings/sign-in-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Sign-in rules" };

export default async function SignInSettingsPage() {
  if (!maySettings((await getCrmContext()).access, "signIn")) return <NoAccess />;
  return <SignInSettings />;
}
