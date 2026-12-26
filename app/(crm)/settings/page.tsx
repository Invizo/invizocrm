import { redirect } from "next/navigation";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export default async function SettingsPage() {
  const { access } = await getCrmContext();
  redirect(maySettings(access, "workspace") ? "/settings/workspace" : "/settings/account");
}
