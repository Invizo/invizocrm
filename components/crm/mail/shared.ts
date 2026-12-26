import { useQuery } from "@tanstack/react-query";
import { request } from "@/lib/http/client";
import type { MailboxesView } from "@/lib/mailbox/accounts";

export const MAILBOXES = ["mailboxes"];
export const THREADS = ["mail-threads"];
export const THREAD = ["mail-thread"];
export const DRAFTS = ["mail-drafts"];

export const useMailboxes = () =>
  useQuery({ queryKey: MAILBOXES, queryFn: () => request<MailboxesView>("/api/mailboxes"), refetchInterval: 60_000 });
