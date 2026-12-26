"use client";

import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmHost } from "@/components/invizo/ui/confirm";
import { ToastProvider } from "@/components/invizo/ui/toast";
import { RequestError } from "@/lib/http/client";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            // A refusal stays a refusal; only lost connections and server faults are tried again.
            retry: (count, error) => count < 2 && (!(error instanceof RequestError) || error.status === 0 || error.status >= 500),
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>
        {children}
        <ConfirmHost />
      </ToastProvider>
    </QueryClientProvider>
  );
}
