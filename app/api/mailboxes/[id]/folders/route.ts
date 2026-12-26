import { api } from "@/lib/http/api";
import { mailboxFolders } from "@/lib/mailbox/accounts";

export const GET = api<{ id: string }>(({ context, params }) => mailboxFolders(context, params.id));
