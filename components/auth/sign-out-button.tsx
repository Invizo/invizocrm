"use client";

import { useToast } from "@/components/invizo/ui/toast";
import { messageOf, request } from "@/lib/http/client";

export function SignOutButton({ label, to }: { label: string; to?: string }) {
  const notify = useToast();
  return (
    <button
      type="button"
      className="shell-btn"
      onClick={() =>
        void request<{ to: string }>("/api/sign-out", { method: "POST" }).then(
          (answer) => window.location.assign(to ?? answer.to),
          (error) => notify(messageOf(error), "error"),
        )
      }
    >
      {label}
    </button>
  );
}
