import type { PublicListing } from "@/lib/properties/public";

const TYPES: Record<string, string> = {
  house: "House",
  villa: "House",
  townhouse: "House",
  apartment: "Apartment",
};

const AVAILABILITY: Record<string, string> = {
  ACTIVE: "InStock",
  UNDER_OFFER: "LimitedAvailability",
};

/** The listing in the words search engines read (schema.org). Built from the public facts only. */
export function structuredData({ facts, photos, agency, live, publishedAt }: PublicListing, url: string, name: string) {
  const { street, area, city, postalCode, position, purpose, type, price, currency } = facts;
  const { bedrooms, bathrooms, interiorSize, lotSize, yearBuilt, features, description } = facts;
  const unitCode = agency.areaUnit === "sqft" ? "FTK" : "MTK";
  const size = (value: number | null) => (value === null ? undefined : { "@type": "QuantitativeValue", value, unitCode });
  const home = {
    "@type": TYPES[type ?? ""] ?? "Place",
    name,
    address: {
      "@type": "PostalAddress",
      streetAddress: street ?? undefined,
      addressLocality: city ?? area ?? undefined,
      postalCode: postalCode ?? undefined,
    },
    geo: position ? { "@type": "GeoCoordinates", ...position } : undefined,
    ...(TYPES[type ?? ""] && {
      numberOfBedrooms: bedrooms ?? undefined,
      numberOfBathroomsTotal: bathrooms ?? undefined,
      floorSize: size(interiorSize),
      yearBuilt: yearBuilt ?? undefined,
    }),
    additionalProperty: lotSize === null ? undefined : { "@type": "PropertyValue", name: "Lot size", value: lotSize, unitCode },
    amenityFeature: features.length
      ? features.map((entry) => ({ "@type": "LocationFeatureSpecification", name: entry, value: true }))
      : undefined,
  };
  return {
    "@context": "https://schema.org",
    "@type": "RealEstateListing",
    url,
    name,
    description: description ?? undefined,
    datePosted: publishedAt.slice(0, 10),
    image: photos.filter((photo) => !photo.floorPlan).map((photo) => photo.urls.large.url),
    mainEntity: home,
    offers: price
      ? {
          "@type": "Offer",
          price,
          priceCurrency: currency,
          availability: `https://schema.org/${live ? (AVAILABILITY[facts.status] ?? "InStock") : "SoldOut"}`,
          businessFunction: `http://purl.org/goodrelations/v1#${purpose === "RENT" ? "LeaseOut" : "Sell"}`,
          offeredBy: { "@type": "RealEstateAgent", name: agency.name },
        }
      : undefined,
  };
}

/** Ready to stand inside a script element, whatever people wrote into the description. */
export const jsonForScript = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");
