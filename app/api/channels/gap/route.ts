import { hideGap } from "@/lib/channels/account";
import { api } from "@/lib/http/api";

export const DELETE = api(({ context }) => hideGap(context));
