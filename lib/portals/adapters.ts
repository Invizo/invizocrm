import { exampleHomes, examplePlaces } from "@/lib/portals/examples";
import type { PortalAdapter } from "@/lib/portals/types";
import { isProduction } from "@/lib/settings/env";

/** Real portals join here, each with its own file, once the portal has taken InvizoCRM as software. None has yet. */
const REAL: PortalAdapter[] = [];

export const portalAdapters = (): PortalAdapter[] => (isProduction ? REAL : [...REAL, exampleHomes, examplePlaces]);

export const adapterOf = (key: string): PortalAdapter | null => portalAdapters().find((one) => one.key === key) ?? null;

/**
 * Portals agencies ask for. `send` portals take each change over an interface that needs their approval of the software;
 * `collect` portals fetch a file, which the outgoing feed gives them today. The list says nothing about an agreement.
 */
export const KNOWN_PORTALS: { name: string; countries: string[]; way: "send" | "collect" }[] = [
  { name: "Rightmove", countries: ["GB"], way: "send" },
  { name: "Zoopla", countries: ["GB"], way: "send" },
  { name: "Bayut", countries: ["AE"], way: "collect" },
  { name: "dubizzle", countries: ["AE"], way: "collect" },
  { name: "Property Finder", countries: ["AE"], way: "collect" },
  { name: "Kyero", countries: ["ES", "PT", "FR", "IT"], way: "collect" },
];
