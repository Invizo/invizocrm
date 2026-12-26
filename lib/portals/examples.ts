import type { OutHome } from "@/lib/listings/outgoing-write";
import { ask, PortalError, type PortalAdapter, type Shown } from "@/lib/portals/types";

/**
 * Two made-up portals for development and tests. They differ in what a portal can differ in: how an agency signs in,
 * which fields it must send, how they are called and how the portal answers. An installation never offers them.
 */

const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : null);
const base = (address: string | undefined) => (address ?? "").replace(/\/+$/, "");
const entries = (value: unknown) => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);

export const exampleHomes: PortalAdapter = {
  ...{ key: "example-homes", name: "Example Homes", countries: ["US", "CA", "GB", "AU"], accepted: true },
  details: [
    { name: "address", label: "Address of the interface" },
    { name: "branch", label: "Branch number" },
    { name: "key", label: "Key", secret: true },
  ],
  required: () => ["price", "type", "postalCode", "bedrooms", "description", "photos"],
  write: (home: OutHome) => ({
    ...{ headline: [home.type, home.area ?? home.city].filter(Boolean).join(", "), status: home.status, for: home.purpose },
    ...{ price: home.price, currency: home.currency, propertyType: home.type, postcode: home.postalCode, town: home.city },
    ...{ beds: home.bedrooms, baths: home.bathrooms, summary: home.description, bullets: home.features },
    ...{ images: home.photos, plans: home.floorPlans, moreAt: home.page },
  }),
  connect({ address, branch, key }, fetcher) {
    const call = (path: string, init: Parameters<typeof ask>[2] = {}, fine?: number[]) =>
      ask(
        fetcher,
        `${base(address)}/branches/${encodeURIComponent(branch)}/${path}`,
        { ...init, headers: { "x-api-key": key } },
        fine,
      );
    return {
      async send(ref, body) {
        const answer = (await call(`listings/${ref}`, { method: "PUT", json: body })) as { url?: unknown } | null;
        return { url: text(answer?.url) };
      },
      withdraw: async (ref) => void (await call(`listings/${ref}`, { method: "DELETE" }, [404])),
      list: async (): Promise<Shown[]> =>
        entries(((await call("listings")) as { listings?: unknown } | null)?.listings).map((one) => ({
          ...{ ref: String(one.reference), price: text(one.price), url: text(one.url) },
        })),
    };
  },
};

export const examplePlaces: PortalAdapter = {
  ...{ key: "example-places", name: "Example Places", countries: ["PT", "ES", "FR", "DE", "IT"], accepted: true },
  details: [
    { name: "address", label: "Address of the interface" },
    { name: "client", label: "Client name" },
    { name: "secret", label: "Client secret", secret: true },
  ],
  // An energy rating must be shown in advertisements in the European Union, land and parking spaces aside.
  required: (home, country) => [
    ...(["price", "street", "city", "latitude", "photos", "agentPhone"] as const),
    ...(["PT", "ES", "FR", "DE", "IT"].includes(country) && home.type !== "land" ? (["energyRating"] as const) : []),
  ],
  write: (home: OutHome) => ({
    location: { address: home.street, city: home.city, zone: home.area, lat: home.latitude, lng: home.longitude },
    amount: { value: home.price === null ? null : Number(home.price), currency: home.currency },
    ...{ operation: home.purpose === "RENT" ? "rent" : "sell", reserved: home.status === "UNDER_OFFER" },
    ...{ typology: home.type, rooms: home.bedrooms, area: home.interiorSize, areaUnit: home.areaUnit, energy: home.energyRating },
    ...{ text: home.description, media: home.photos.map((url, order) => ({ url, order })) },
    contact: { name: home.agentName, phone: home.agentPhone },
  }),
  connect({ address, client, secret }, fetcher) {
    let token: Promise<string> | null = null;
    const signIn = async () => {
      const answer = (await ask(fetcher, `${base(address)}/token`, {
        ...{ method: "POST", json: { grant: "client", client, secret } },
      })) as { token?: unknown } | null;
      if (typeof answer?.token !== "string") throw new PortalError("sign_in");
      return answer.token;
    };
    const call = async (path: string, init: Parameters<typeof ask>[2] = {}, fine?: number[]) =>
      ask(
        fetcher,
        `${base(address)}${path}`,
        { ...init, headers: { authorization: `Bearer ${await (token ??= signIn())}` } },
        fine,
      );
    return {
      async send(ref, body) {
        const answer = (await call("/adverts", { method: "POST", json: { externalId: ref, ...body } })) as {
          link?: unknown;
        } | null;
        return { url: text(answer?.link) };
      },
      withdraw: async (ref) =>
        void (await call(`/adverts/${ref}/state`, { method: "POST", json: { state: "removed" } }, [404, 410])),
      async list() {
        const found: Shown[] = [];
        for (let page: string | null = "1"; page;) {
          const answer = (await call(`/adverts?page=${encodeURIComponent(page)}`)) as { items?: unknown; next?: unknown } | null;
          for (const one of entries(answer?.items))
            found.push({ ref: String(one.externalId), price: text(one.value), url: text(one.link) });
          page = text(answer?.next);
        }
        return found;
      },
    };
  },
};
