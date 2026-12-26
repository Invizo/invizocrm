import { townLine } from "@/lib/regions";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { EnquiryForm } from "@/components/public/enquiry-form";
import { PlaceMap } from "@/components/public/place-map";
import { VisitorFrame } from "@/components/public/visitor-frame";
import { formatMoney, formatNumber } from "@/lib/i18n/format";
import { isolated, type Locale } from "@/lib/i18n/locales";
import { getT } from "@/lib/i18n/server";
import { pageLanguage, type Query } from "@/lib/i18n/visitor-page";
import { readListing, type PublicListing } from "@/lib/properties/public";
import { jsonForScript, structuredData } from "@/lib/properties/structured-data";
import { settings } from "@/lib/settings/env";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Query> };

const read = cache(readListing);

/** Every word on this page comes from the public facts, so a hidden street cannot slip in. */
async function wordsFor({ facts, agency }: PublicListing, locale: Locale) {
  const t = await getT("listing", locale);
  const r = await getT("records", locale);
  const place = [facts.area, facts.city].filter(Boolean).join(", ");
  const type = facts.type ? r(`type_${facts.type}` as "type_house") : t("home");
  const kind = place ? t("in", { type, place }) : type;
  const digits = { maximumFractionDigits: Number(facts.price) % 1 === 0 ? 0 : 2 };
  const price = facts.price && isolated(locale, formatMoney(locale, Number(facts.price), facts.currency, digits));
  const area = (value: number) =>
    t(agency.areaUnit === "sqft" ? "areaFeet" : "areaMetres", { size: formatNumber(locale, value) });
  return {
    name: facts.street ?? kind,
    kind,
    place: [facts.area, townLine(facts, agency.postalCodeFirst)].filter(Boolean).join(", "),
    price: price ? (facts.purpose === "RENT" ? t("perMonth", { price }) : price) : t("priceOnRequest"),
    rows: [
      [r("type"), facts.type && type],
      [r("bedrooms"), facts.bedrooms !== null && formatNumber(locale, facts.bedrooms)],
      [r("bathrooms"), facts.bathrooms !== null && formatNumber(locale, facts.bathrooms)],
      [r("interiorSize"), facts.interiorSize !== null && area(facts.interiorSize)],
      [r("lotSize"), facts.lotSize !== null && area(facts.lotSize)],
      [r("floor"), facts.floor !== null && String(facts.floor)],
      [r("yearBuilt"), facts.yearBuilt !== null && String(facts.yearBuilt)],
      [r("energyRating"), facts.energyRating],
      [r("listingNumber"), facts.listingNumber],
    ].filter((row): row is [string, string] => Boolean(row[1])),
  };
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params;
  const listing = await read(slug);
  if (!listing) return { title: "Not found", robots: { index: false } };
  const { languages } = listing.agency;
  const lang = await pageLanguage(languages, await searchParams);
  const { name, place, price, kind } = await wordsFor(listing, lang);
  const title = [name, listing.facts.street ? place : null, price].filter(Boolean).join(", ");
  const text = listing.facts.description?.replace(/\s+/g, " ").trim() ?? "";
  const description = text.length > 160 ? `${text.slice(0, 157).replace(/\s\S*$/, "")}...` : text || kind;
  const { large } = listing.photos[0]?.urls ?? {};
  const url = `/homes/${slug}`;
  return {
    metadataBase: new URL(settings().APP_URL),
    title: { absolute: `${title} | ${listing.agency.name}` },
    description,
    alternates: {
      canonical: url,
      ...(languages.length > 1 && {
        languages: Object.fromEntries(languages.map((other) => [other, `${url}?lang=${other}`])),
      }),
    },
    // Homes that are gone keep a page for people who saved the address, not for search results.
    robots: { index: listing.live, follow: true },
    openGraph: {
      ...{ type: "website", title, description, url, siteName: listing.agency.name },
      images: large ? [{ url: large.url, width: large.width, height: large.height, alt: name }] : [],
    },
    twitter: { card: large ? "summary_large_image" : "summary" },
  };
}

export default async function HomePage({ params, searchParams }: Props) {
  const { slug } = await params;
  const listing = await read(slug);
  if (!listing) notFound();
  const lang = await pageLanguage(listing.agency.languages, await searchParams);
  const t = await getT("listing", lang);
  const { facts, agent, agency, live } = listing;
  const { name, place, price, rows } = await wordsFor(listing, lang);
  const [cover, ...photos] = listing.photos.filter((photo) => !photo.floorPlan);
  const plans = listing.photos.filter((photo) => photo.floorPlan);
  const gone = facts.status === "SOLD" || facts.status === "RENTED" ? t(`gone_${facts.status}`) : t("gone_other");
  const { MAP_STYLE_URL, APP_URL } = settings();
  const pictures = (list: PublicListing["photos"], alt: (index: number) => string) => (
    <ul className="listing-photos">
      {list.map(({ urls, description }, index) => (
        <li key={urls.large.url}>
          <a
            href={urls.large.url}
            target="_blank"
            rel="noreferrer"
            aria-label={t("photoOpen", { name: description || alt(index) })}
          >
            {/* The three sizes were made when the photo was uploaded. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={urls.medium.url}
              srcSet={`${urls.small.url} ${urls.small.width}w, ${urls.medium.url} ${urls.medium.width}w`}
              sizes="(min-width: 1024px) 360px, 50vw"
              alt={description || alt(index)}
              width={urls.medium.width}
              height={urls.medium.height}
              loading="lazy"
            />
          </a>
        </li>
      ))}
    </ul>
  );
  return (
    <VisitorFrame lang={lang} languages={agency.languages} path={`/homes/${slug}`} messages={["common", "listing", "visitor"]}>
      <div className="listing">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonForScript(structuredData(listing, `${APP_URL}/homes/${slug}`, name)) }}
        />
        {listing.chatKey ? <script src="/support-widget.js" data-key={listing.chatKey} data-lang={lang} defer /> : null}
        <header className="listing-agency">{agency.name}</header>
        <main className="listing-grid">
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              className="listing-cover"
              src={cover.urls.large.url}
              srcSet={Object.values(cover.urls)
                .map((size) => `${size.url} ${size.width}w`)
                .join(", ")}
              sizes="(min-width: 1200px) 780px, (min-width: 1024px) 64vw, 100vw"
              alt={cover.description || t("photoAlt", { number: 1, name })}
              width={cover.urls.large.width}
              height={cover.urls.large.height}
              fetchPriority="high"
            />
          ) : null}
          <div className="listing-intro">
            <h1 dir="auto">{name}</h1>
            <p className="listing-place" dir={facts.street ? "auto" : undefined}>
              {facts.street ? place : t("placeHidden")}
            </p>
            <p className="listing-price">
              <strong className="num">{price}</strong>
              <span>{t(facts.purpose === "RENT" ? "forRent" : "forSale")}</span>
              {facts.status === "UNDER_OFFER" ? <span className="listing-mark">{t("underOffer")}</span> : null}
            </p>
          </div>
          <aside className="listing-ask">
            {live ? (
              <>
                <h2>{agent ? t("askAgent", { agent: agent.name }) : t("ask")}</h2>
                {agent?.phone ? (
                  <a className="shell-btn" href={`tel:${agent.phone}`}>
                    {t("call", { phone: isolated(lang, agent.phone) })}
                  </a>
                ) : null}
                <EnquiryForm slug={slug} agency={agency.name} who={agent?.name ?? agency.name} />
              </>
            ) : (
              <>
                <h2>{gone}</h2>
                <p>{t("goneBody", { agency: agency.name })}</p>
              </>
            )}
          </aside>
          <div className="listing-main">
            {rows.length ? (
              <section>
                <h2>{t("facts")}</h2>
                <dl className="listing-facts">
                  {rows.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd className="num">{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}
            {facts.description ? (
              <section>
                <h2>{t("about")}</h2>
                <p className="listing-text" dir="auto">
                  {facts.description}
                </p>
              </section>
            ) : null}
            {facts.features.length ? (
              <section>
                <h2>{t("features")}</h2>
                <ul className="listing-features">
                  {facts.features.map((feature) => (
                    <li key={feature} dir="auto">
                      {feature}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {photos.length ? (
              <section>
                <h2>{t("photos")}</h2>
                {pictures(photos, (index) => t("photoAlt", { number: index + 2, name }))}
              </section>
            ) : null}
            {plans.length ? (
              <section>
                <h2>{t("plans")}</h2>
                {pictures(plans, () => t("planAlt", { name }))}
              </section>
            ) : null}
            {facts.position && MAP_STYLE_URL ? (
              <section>
                <h2>{t("place")}</h2>
                <PlaceMap styleUrl={MAP_STYLE_URL} position={facts.position} name={name} label={price} />
              </section>
            ) : null}
            {listing.credit ? <p className="listing-credit">{listing.credit}</p> : null}
          </div>
        </main>
      </div>
    </VisitorFrame>
  );
}
