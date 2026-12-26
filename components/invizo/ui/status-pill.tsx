export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

/** A status word. The color repeats the word and never stands alone. */
export function StatusPill({ tone = "neutral", children }: { tone?: StatusTone; children: React.ReactNode }) {
  return (
    <span className="ui-status" data-tone={tone}>
      {children}
    </span>
  );
}
