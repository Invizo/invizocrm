import { conflict, notFound } from "@/lib/http/errors";
import { settings } from "@/lib/settings/env";

export type Position = { latitude: number; longitude: number };

/** Asks the address lookup the installer chose. Answers in the format of Nominatim: [{ "lat": "..", "lon": ".." }] */
export async function findPosition(address: string, base = settings().GEOCODER_URL): Promise<Position> {
  if (!base) throw conflict("no_lookup", "No address lookup is set up. Type the position instead.");
  const url = new URL(base);
  url.searchParams.set("q", address);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  const failed = () => conflict("lookup_failed", "The address lookup did not answer. Type the position instead.");
  const response = await fetch(url, { signal: AbortSignal.timeout(8_000), headers: { "User-Agent": "InvizoCRM" } }).catch(
    () => null,
  );
  if (!response?.ok) throw failed();
  const found: unknown = await response.json().catch(() => null);
  if (!Array.isArray(found)) throw failed();
  const first = found[0] as { lat?: unknown; lon?: unknown } | undefined;
  const latitude = Number(first?.lat ?? NaN);
  const longitude = Number(first?.lon ?? NaN);
  if (!first || !Number.isFinite(latitude) || !Number.isFinite(longitude)) throw notFound("This address");
  return { latitude, longitude };
}
