import { api } from "@/lib/http/api";
import { dropMailDraft } from "@/lib/mail/service";

export const DELETE = api(({ context }) => dropMailDraft(context));
