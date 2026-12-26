import type { CrmContext } from "@/lib/access/context";
import { maySettings, type SettingsArea } from "@/lib/access/permissions";
import { forbidden } from "@/lib/http/errors";

export function requireSettings(context: Pick<CrmContext, "access">, area: SettingsArea): void {
  if (!maySettings(context.access, area)) throw forbidden();
}
