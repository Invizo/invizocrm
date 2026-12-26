import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";

const TONES: Record<string, StatusTone> = {
  active: "success",
  approved: "success",
  sent: "success",
  completed: "success",
  delivered: "success",
  setup: "warning",
  pending: "warning",
  queued: "warning",
  scheduled: "info",
  running: "info",
  churned: "danger",
  stopped: "danger",
  failed: "danger",
  cancelled: "danger",
};

/** "past_due" reads "Past due". */
const words = (status: string) => status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");

/** Status word of the copied support screens. */
export function Badge({ status, label }: { status: string; label?: string; size?: "sm" | "md" }) {
  return <StatusPill tone={TONES[status] ?? "neutral"}>{words(label ?? status)}</StatusPill>;
}
