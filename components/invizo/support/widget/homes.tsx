import { cardPrice } from "@/lib/properties/card-words";
import type { PropertyCard } from "@/lib/properties/cards";
import styles from "../widget.module.css";
import type { WidgetStrings } from "./shared";

/** The facts of a home in the visitor's own language and number format. */
function factsOf(home: PropertyCard, t: WidgetStrings, lang: string) {
  const number = new Intl.NumberFormat(lang);
  const rooms = (count: number, one: string, many: string) => (count === 1 ? one : many.replace("{n}", number.format(count)));
  return [
    home.bedrooms ? rooms(home.bedrooms, t.homeBed, t.homeBeds) : null,
    home.bathrooms ? rooms(home.bathrooms, t.homeBath, t.homeBaths) : null,
    home.interiorSize ? `${number.format(home.interiorSize)} ${home.areaUnit === "sqft" ? "sq ft" : "m²"}` : null,
  ].filter(Boolean);
}

/** One home. The name is the link, and its target covers the whole card. */
export function HomeCard({ home, t, lang }: { home: PropertyCard; t: WidgetStrings; lang: string }) {
  if (!home.live)
    return (
      <div className={styles.plate} data-gone>
        <span className={styles.homeText}>
          {home.name ? <strong>{home.name}</strong> : null}
          <span>{t.homeGone}</span>
        </span>
      </div>
    );
  return (
    <div className={styles.plate}>
      {home.photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- already sized for this card; the name beside it says what it shows
        <img src={home.photo} alt="" />
      ) : null}
      <span className={styles.homeText}>
        {home.url ? (
          <a href={home.url} target="_blank" rel="noopener noreferrer">
            {home.name}
          </a>
        ) : (
          <strong>{home.name}</strong>
        )}
        {home.place ? <span>{home.place}</span> : null}
        <span className={styles.homeFacts}>{factsOf(home, t, lang).join(", ")}</span>
        <span className={styles.homePrice}>
          {cardPrice(home, lang, t.homeMonth)}
          {home.underOffer ? <em>{t.homeUnderOffer}</em> : null}
        </span>
        {home.credit ? <span className={styles.homeCredit}>{home.credit}</span> : null}
      </span>
    </div>
  );
}

/** The home a conversation is about: the one on the page the visitor is on. */
export function HomeAsked({ home, t, lang }: { home: PropertyCard | null; t: WidgetStrings; lang: string }) {
  if (!home) return null;
  return (
    <section className={styles.asked} aria-label={t.homeAsked}>
      <p>{t.homeAsked}</p>
      <HomeCard home={home} t={t} lang={lang} />
    </section>
  );
}

/** Homes sent with a message. */
export function Homes({ homes, t, lang }: { homes?: PropertyCard[]; t: WidgetStrings; lang: string }) {
  if (!homes?.length) return null;
  return (
    <ul className={styles.homes}>
      {homes.map((home, index) => (
        <li key={home.url ?? index}>
          <HomeCard home={home} t={t} lang={lang} />
        </li>
      ))}
    </ul>
  );
}
