import { z } from "zod";
import type { OutField } from "@/lib/listings/outgoing-shape";

export type HomeState = "live" | "waiting" | "incomplete" | "refused" | "removing" | "off" | "not_there";
export type Difference = { kind: "price" | "gone" | "still_public"; ours: string | null; theirs: string | null; at: string };

/** One portal on the page of a property. */
export type PortalOfHome = {
  id: string;
  portal: string;
  state: HomeState;
  missing: OutField[];
  message: string | null;
  answeredAt: string | null;
  url: string | null;
  difference: Difference | null;
  /** The portal still shows the version before. */
  there: boolean;
  off: boolean;
  /** Nothing moves at the moment, and why. */
  held: "test" | "paused" | "sign_in" | "down" | "sending_off" | null;
};

export type PortalProblem = { propertyId: string; name: string } & Pick<
  PortalOfHome,
  "state" | "missing" | "message" | "difference"
>;

export type PortalRow = {
  id: string;
  adapter: string;
  name: string;
  team: { id: string; name: string };
  /** Secrets are left out. */
  details: Record<string, string>;
  sourced: boolean;
  testedAt: string | null;
  paused: boolean;
  ending: boolean;
  error: "sign_in" | "down" | null;
  failingSince: string | null;
  comparedAt: string | null;
  others: number;
  live: number;
  waiting: number;
  problems: PortalProblem[];
};

export type PortalsView = {
  country: string;
  offered: {
    key: string;
    name: string;
    own: boolean;
    details: { name: string; label: string; secret: boolean; hint?: string }[];
  }[];
  /** Portals known by name that have not taken InvizoCRM, those of the agency's country alone. */
  known: { name: string; way: "send" | "collect" }[];
  connections: PortalRow[];
};

const details = z.record(z.string().max(40), z.string().trim().max(500));
export const portalInput = z.object({
  adapter: z.string().max(60),
  teamId: z.string().min(1, "Choose a team.").max(40),
  details,
  sourced: z.boolean(),
});
export const portalChange = z.object({ details, sourced: z.boolean() });
export const portalAct = z.object({ action: z.enum(["test", "pause", "resume", "end"]) });
export const homeOnPortal = z.object({ portalId: z.string().max(40), off: z.boolean() });
