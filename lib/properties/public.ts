import { postalCodeFirstIn } from "@/lib/regions";
import type { Property } from "@prisma/client";
import { z } from "zod";
import { systemDb, workspaceTx } from "@/lib/db";
import { listingChatKey } from "@/lib/support/listing-chat";
import { photoUrls, type PhotoUrls } from "@/lib/files/upload";
import type { Actor } from "@/lib/history/record";
import { notFound } from "@/lib/http/errors";
import { creditsOf } from "@/lib/listings/own";
import { VISITOR_LANGUAGES } from "@/lib/i18n/locales";
import { isLive } from "@/lib/properties/rules";
import { addOutsideLead } from "@/lib/records/leads";

/** What anyone may know about a property. The public page, the chatbot and the voice agent all read this and nothing else. */
export type PublicFacts = {
  /** The street, or null when it is hidden. */
  street: string | null;
  area: string | null;
  city: string | null;
  postalCode: string | null;
  position: { latitude: number; longitude: number } | null;
  status: Property["status"];
  purpose: Property["purpose"];
  type: string | null;
  price: string | null;
  currency: string;
  bedrooms: number | null;
  bathrooms: number | null;
  interiorSize: number | null;
  lotSize: number | null;
  floor: number | null;
  yearBuilt: number | null;
  energyRating: string | null;
  features: string[];
  description: string | null;
  listingNumber: string | null;
};

const UNIT_WORDS = /^(flat|apartment|apt|unit|suite|floor|house|home|room|number|no|block|plot|lot)\.?$/i;

/** The address as written, then each part of it without numbers: "Flat 2, 14 Mill Lane" gives also "Mill Lane". */
function streetNames(address: string): string[][] {
  const words = (text: string) => text.split(/[\s,]+/).filter(Boolean);
  const parts = address.split(",").map((part) => words(part).filter((word) => !/\d/.test(word) && !UNIT_WORDS.test(word)));
  return [words(address), ...parts].filter((name) => name.join("").length > 2);
}

/** Takes the street, with or without its house number, out of a text people wrote themselves. */
function withoutStreet<Text extends string | null>(text: Text, address: string): Text {
  if (!text) return text;
  const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = streetNames(address).map((name) => name.map(escaped).join("[\\s,]+"));
  if (!names.length) return text;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const starts = (offset: number) => /(^|[.!?])\s*$/.test(text.slice(0, offset));
  return text.replace(pattern, (_, offset: number) => (starts(offset) ? "This address" : "this address")) as Text;
}

export function publicFacts(property: Property): PublicFacts {
  const hidden = property.hideAddress;
  const { area, city, status, purpose, type, currency, bedrooms, bathrooms, interiorSize, lotSize } = property;
  const { latitude, longitude, floor, yearBuilt, energyRating, features, listingNumber } = property;
  return {
    ...{ area, city, status, purpose, type, currency, bedrooms, bathrooms, interiorSize, lotSize },
    ...{ floor, yearBuilt, energyRating, listingNumber },
    features: hidden ? features.map((feature) => withoutStreet(feature, property.name)) : features,
    street: hidden ? null : property.name,
    postalCode: hidden ? null : property.postalCode,
    // Not even a rough position: a pin near the house would give it away.
    position: !hidden && latitude !== null && longitude !== null ? { latitude, longitude } : null,
    price: property.price ? String(property.price) : null,
    description: hidden ? withoutStreet(property.description, property.name) : property.description,
  };
}

export type PublicListing = {
  slug: string;
  live: boolean;
  facts: PublicFacts;
  photos: { urls: PhotoUrls; description: string | null; floorPlan: boolean }[];
  agent: { name: string; phone: string | null; image: string | null } | null;
  /** `languages`: what its visitors can choose from, its own first. */
  agency: { name: string; areaUnit: string; postalCodeFirst: boolean; languages: string[] };
  publishedAt: string;
  /** Who the listing data comes from, when its source wants that shown. */
  credit: string | null;
  /** The chat this page shows, if the workspace chose one. */
  chatKey: string | null;
};

/** The published property behind an address, across all workspaces. Null when there is none. */
async function findPublished(slug: string) {
  if (!/^[a-z0-9-]{8,90}$/.test(slug)) return null;
  const property = await systemDb().property.findUnique({ where: { publicSlug: slug } });
  // Drafts and archived homes have no page. Sold and withdrawn ones say so, for people who kept the address.
  return property?.publishedAt && !["DRAFT", "ARCHIVED"].includes(property.status) ? property : null;
}

export async function readListing(slug: string): Promise<PublicListing | null> {
  const property = await findPublished(slug);
  if (!property) return null;
  const chatKey = await listingChatKey(property.workspaceId);
  return workspaceTx(property.workspaceId, async (db) => {
    const { name, areaUnit, visitorLanguages, ...place } = await db.workspace.findFirstOrThrow({
      select: { name: true, areaUnit: true, visitorLanguages: true, country: true, postalCodeFirst: true },
    });
    const photos = await db.propertyPhoto.findMany({
      where: { propertyId: property.id, file: { status: "READY" } },
      include: { file: true },
      orderBy: [{ floorPlan: "asc" }, { position: "asc" }],
    });
    const member = property.assignedToId
      ? await db.membership.findFirst({
          where: { userId: property.assignedToId, deactivatedAt: null },
          select: { phone: true, user: { select: { name: true, image: true } } },
        })
      : null;
    const street = property.hideAddress ? property.name : null;
    return {
      slug,
      live: isLive(property.status),
      facts: publicFacts(property),
      photos: photos.map(({ file, description, floorPlan }) => ({
        urls: photoUrls(file)!,
        description: street ? withoutStreet(description, street) : description,
        floorPlan,
      })),
      agent: member && { name: member.user.name, phone: member.phone, image: member.user.image },
      agency: { name, areaUnit, postalCodeFirst: postalCodeFirstIn(place), languages: visitorLanguages },
      publishedAt: property.publishedAt!.toISOString(),
      credit: (await creditsOf(db, [property.id])).get(property.id) ?? null,
      chatKey,
    };
  });
}

export const enquiryInput = z
  .object({
    name: z.string().trim().min(1, "Enter your name.").max(200),
    email: z.string().trim().max(200).default(""),
    phone: z.string().trim().max(40).default(""),
    message: z.string().trim().max(3000).default(""),
    /** The language of the page. */
    language: z.enum(VISITOR_LANGUAGES).optional(),
    /** People never see this field. A filled one came from a machine. */
    website: z.string().max(200).default(""),
  })
  .refine(({ email, phone }) => email || phone, {
    path: ["email"],
    message: "Enter an email address or a phone number, so you can get an answer.",
  });

const VISITOR: Actor = { kind: "VISITOR", id: null, name: "Listing page" };

export async function sendEnquiry(slug: string, input: z.infer<typeof enquiryInput>): Promise<void> {
  const property = await findPublished(slug);
  if (!property || !isLive(property.status)) throw notFound("This property");
  if (input.website) return;
  await workspaceTx(property.workspaceId, async (db) => {
    const workspace = await db.workspace.findFirstOrThrow({ select: { id: true, country: true } });
    const { name, email, phone, message, language } = input;
    const wants = property.purpose === "RENT" ? "RENT" : "BUY";
    const lead = await addOutsideLead(db, workspace, VISITOR, {
      values: { name, email, phone, message, wants, source: "Listing page" },
      propertyId: property.id,
      propertyAgentId: property.assignedToId,
      language,
    });
    const { sendFirstAnswer } = await import("@/lib/intake/answer");
    await sendFirstAnswer(db, property.workspaceId, lead.id);
  });
}
