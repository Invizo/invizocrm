import {
  allAt,
  CHOICE_FIELDS,
  nodesAt,
  no,
  numberIn,
  perMonth,
  plainNumber,
  plainText,
  sizeIn,
  textAt,
  yes,
  type ChoiceField,
  type FeedField,
  type Format,
  type Home,
  type Mapping,
  type PhotoRef,
  type Raw,
  type RentPeriod,
} from "@/lib/listings/shape";

/**
 * What each format calls things. The readers are written from what the files hold. No description, schema or example
 * file of another party is part of this repository; see docs/listing-feeds.md.
 */

export type Setting = { mapping: Mapping; areaUnit: string; currency: string };
type Words = Record<string, string>;
type Draft = {
  id: string;
  gone?: boolean;
  /** The word of the source for each choice. An empty one is left out. */
  says: Partial<Record<ChoiceField, string>>;
  /** What the words mean when the admin has not decided otherwise. */
  means: Partial<Record<ChoiceField, Words>>;
  values: Partial<Record<FeedField, unknown>>;
  photos: PhotoRef[];
  office?: string;
  updatedAt?: string;
};

const words = (table: Record<string, string>): Words =>
  Object.fromEntries(Object.entries(table).flatMap(([ours, theirs]) => theirs.split("|").map((word) => [word, ours])));
const key = (word: string) =>
  word
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ");

const STATUS: Words = words({
  ACTIVE: "active|current|available|for sale|to let|for rent|open|offen|coming soon|new|aktiv|disponible",
  UNDER_OFFER: "pending|active under contract|under offer|underoffer|under contract|sale agreed|reserved|reserviert|reservado",
  SOLD: "sold|closed|verkauft|vendido",
  RENTED: "rented|let|leased|vermietet|alquilado",
  WITHDRAWN: "withdrawn|expired|canceled|cancelled|hold|incomplete|delete|deleted|offmarket|off market|inactive",
});
const PURPOSE: Words = words({
  SALE: "sale|for sale|sell|buy|kauf|venta|vente",
  RENT: "rent|for rent|to let|let|lease|rental|miete|alquiler|location|residential lease|commercial lease",
});
const TYPE: Words = words({
  house:
    "house|detached|detached house|semi detached|bungalow|cottage|single family residence|single family|duplex|triplex|quadruplex|chalet|country house|farm house|farmhouse|finca|cortijo|haus|casa|maison|cabin|acreage/semi rural|duplex/semi detached|dual occupancy|mobile home|manufactured home",
  apartment:
    "apartment|flat|unit|condo|condominium|studio|penthouse|maisonette|loft|wohnung|apartamento|piso|appartement|appartment|ground floor flat|serviced apartment|co op|stock cooperative",
  townhouse: "townhouse|town house|terraced house|terrace|row house|terraced",
  villa: "villa",
  land: "land|plot|grundstueck|grundstück|terreno|residential land|building plot|unimproved land|acreage",
  office: "office|offices|büro|oficina",
  retail: "retail|shop|local|store",
  industrial: "industrial|industrial/warehouse|warehouse|factory",
  other: "other|garage|parking|farm|agriculture|commercial|business",
});

/** What a word means: the admin's decision first, then what is commonly known. */
export function meaning(field: ChoiceField, word: string, mapping: Mapping, table: Words = {}): string | null {
  const wanted = key(word);
  const own = Object.entries(mapping.values[field] ?? {}).find(([from]) => key(from) === wanted)?.[1];
  const usual = { status: STATUS, purpose: PURPOSE, type: TYPE }[field];
  return own ?? table[wanted] ?? usual[wanted] ?? null;
}

const photosFrom = (urls: string[]): PhotoRef[] => urls.map((url) => (/^https?:\/\//i.test(url) ? { url } : { name: url }));
const line = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean);

// ------------------------------------------------------------------------------------------------ RESO

const UNITS: Record<string, string> = {
  ...{ "square feet": "sqft", squarefeet: "sqft", sqft: "sqft", "square foot": "sqft", squarefoot: "sqft" },
  ...{ "square meters": "sqm", squaremeters: "sqm", "square metres": "sqm", sqm: "sqm", m2: "sqm", squaremeter: "sqm" },
  ...{ acres: "acre", acre: "acre", hectares: "hectare", hectare: "hectare", square: "square" },
};
const unitOf = (text: string, usual: string) => UNITS[text.trim().toLowerCase()] ?? usual;

function reso(raw: Raw, { areaUnit }: Setting): Draft {
  const at = (...paths: string[]) => textAt(raw, ...paths);
  const kind = at("PropertyType");
  const lease = /lease|rental/i.test(kind) || Boolean(at("LeaseAmount") && !at("ListPrice"));
  const street = line(at("StreetNumber"), at("StreetDirPrefix"), at("StreetName"), at("StreetSuffix"));
  const unit = at("UnitNumber");
  const media = nodesAt(raw, "Media")
    .filter((one) => /^https?:/i.test(textAt(one, "MediaURL")))
    .filter((one) => !/video|document|tour/i.test(textAt(one, "MediaCategory")) || !textAt(one, "MediaCategory"))
    .sort((a, b) => Number(textAt(a, "Order")) - Number(textAt(b, "Order")));
  const feet = plainNumber(at("LotSizeSquareFeet"));
  const status = at("StandardStatus", "MlsStatus");
  const period = at("LeaseAmountFrequency").toLowerCase();
  const price = plainNumber(at("ListPrice", "LeaseAmount"));
  const every: RentPeriod = /week/.test(period)
    ? "week"
    : /ann|year/.test(period)
      ? "year"
      : /da(y|i)/.test(period)
        ? "day"
        : "month";
  return {
    id: at("ListingKey", "ListingId"),
    gone: at("InternetEntireListingDisplayYN") ? no(at("InternetEntireListingDisplayYN")) : false,
    says: { status, purpose: kind ? (lease ? "lease" : "sale") : "", type: at("PropertySubType") || kind },
    means: {
      status: lease ? { closed: "RENTED" } : {},
      type: { residential: "house", "residential lease": "house", "commercial sale": "other", "commercial lease": "other" },
    },
    values: {
      name:
        at("UnparsedAddress") && !street.length
          ? at("UnparsedAddress").split(",")[0]
          : street.join(" ") + (unit ? `, ${unit}` : ""),
      price: lease ? perMonth(price, every) : price,
      area: at("SubdivisionName", "MLSAreaMinor", "MLSAreaMajor"),
      city: at("City"),
      postalCode: at("PostalCode"),
      bedrooms: plainNumber(at("BedroomsTotal")),
      bathrooms: plainNumber(at("BathroomsTotalInteger", "BathroomsFull")),
      interiorSize: sizeIn(plainNumber(at("LivingArea", "BuildingAreaTotal")), unitOf(at("LivingAreaUnits"), "sqft"), areaUnit),
      lotSize: feet
        ? sizeIn(feet, "sqft", areaUnit)
        : sizeIn(plainNumber(at("LotSizeArea", "LotSizeAcres")), unitOf(at("LotSizeUnits"), "acre"), areaUnit),
      yearBuilt: plainNumber(at("YearBuilt")),
      features: ["InteriorFeatures", "ExteriorFeatures", "ParkingFeatures", "PoolFeatures"]
        .flatMap((field) => allAt(raw, field))
        .flatMap((text) => text.split(",")),
      description: at("PublicRemarks"),
      listingNumber: at("ListingId", "ListingKey"),
      hideAddress: at("InternetAddressDisplayYN") ? no(at("InternetAddressDisplayYN")) : false,
      latitude: at("Latitude"),
      longitude: at("Longitude"),
    },
    photos: media.map((one) => ({
      url: textAt(one, "MediaURL"),
      description: textAt(one, "ShortDescription"),
      floorPlan: /floor ?plan/i.test(textAt(one, "MediaCategory")),
      version: textAt(one, "MediaModificationTimestamp"),
    })),
    office: at("ListOfficeName"),
    updatedAt: at("ModificationTimestamp"),
  };
}

// ------------------------------------------------------------------------------------------------ BLM

const BLM_STATUS: Words = {
  "0": "ACTIVE",
  "1": "UNDER_OFFER",
  "2": "UNDER_OFFER",
  "3": "UNDER_OFFER",
  "4": "UNDER_OFFER",
  "5": "RENTED",
};
const BLM_TYPE: Words = words({
  townhouse: "1|2|22",
  house: "3|4|5|6|12|13|14|15|16|21|23|24|30|43|50|52|104|113|116|118|119|120",
  apartment: "7|8|9|10|11|28|29|44|56|59",
  villa: "27|128|131",
  land: "20|107|110",
  retail: "137",
  other: "45|51",
});
const BLM_PERIOD: Record<string, RentPeriod> = { "0": "week", "1": "month", "2": "quarter", "3": "year", "": "month" };

function blm(raw: Raw): Draft {
  const at = (...paths: string[]) => textAt(raw, ...paths);
  const rent = at("TRANS_TYPE_ID") === "2";
  const period = BLM_PERIOD[at("LET_RENT_FREQUENCY")];
  const price = plainNumber(at("PRICE"));
  const media = (name: string, below: number) =>
    Object.keys(raw)
      .map((column) => [column, column.match(new RegExp(`^${name}_(\\d+)$`))?.[1]] as const)
      .filter(([, number]) => number !== undefined && Number(number) < below)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .flatMap(([column, number]) =>
        photosFrom(allAt(raw, column)).map((ref) => ({ ...ref, description: at(`${name}_TEXT_${number}`) })),
      );
  return {
    id: at("AGENT_REF"),
    gone: at("PUBLISHED_FLAG") === "0",
    says: { status: at("STATUS_ID"), purpose: at("TRANS_TYPE_ID"), type: at("PROP_SUB_ID") },
    means: { status: BLM_STATUS, purpose: { "1": "SALE", "2": "RENT" }, type: BLM_TYPE },
    values: {
      name: line(at("ADDRESS_1"), at("ADDRESS_2")).join(/^\d+\w?$/.test(at("ADDRESS_1")) ? " " : ", "),
      // A period nobody knows would give a wrong price, so the price stays empty then.
      price: !rent ? price : period ? perMonth(price, period) : null,
      area: at("ADDRESS_3", "ADDRESS_4"),
      city: at("TOWN"),
      postalCode: line(at("POSTCODE1"), at("POSTCODE2")).join(" "),
      bedrooms: plainNumber(at("BEDROOMS")),
      bathrooms: plainNumber(at("BATHROOMS")),
      features: Array.from({ length: 10 }, (_, i) => at(`FEATURE${i + 1}`)),
      description: at("DESCRIPTION", "SUMMARY"),
      listingNumber: at("AGENT_REF"),
    },
    // From 60 on, the places hold energy graphs.
    photos: [...media("MEDIA_IMAGE", 60), ...media("MEDIA_FLOOR_PLAN", 100).map((ref) => ({ ...ref, floorPlan: true }))],
    updatedAt: at("UPDATE_DATE"),
  };
}

// ------------------------------------------------------------------------------------------------ OpenImmo

const OPENIMMO_TYPE: Words = words({
  apartment: "wohnung|zimmer",
  house: "haus",
  land: "grundstueck",
  office: "buero praxen",
  retail: "einzelhandel",
  industrial: "hallen lager prod",
  other: "gastgewerbe|land und forstwirtschaft|parken|sonstige|freizeitimmobilie gewerblich|zinshaus renditeobjekt",
  townhouse: "reihenhaus|reihenend|reihenmittel|reiheneck",
  villa: "villa",
});

function openimmo(raw: Raw, { areaUnit }: Setting): Draft {
  const at = (...paths: string[]) => textAt(raw, ...paths);
  const kind = "objektkategorie.vermarktungsart";
  const rent = yes(at(`${kind}.@MIETE_PACHT`)) || yes(at(`${kind}.@MIETE`));
  const [type] = Object.keys((nodesAt(raw, "objektkategorie.objektart")[0] as Raw) ?? {}).filter((name) => /^[a-z]/.test(name));
  const house = at("objektkategorie.objektart.haus.@haustyp").toLowerCase();
  const stand = at("zustand_angaben.verkaufstatus.@stand");
  const photos = nodesAt(raw, "anhaenge.anhang").filter((one) => {
    const group = textAt(one, "@gruppe").toUpperCase();
    return !group || ["TITELBILD", "BILD", "INNENANSICHTEN", "AUSSENANSICHTEN", "GRUNDRISS"].includes(group);
  });
  const isCover = (one: unknown) => textAt(one, "@gruppe").toUpperCase() === "TITELBILD";
  return {
    id: at("verwaltung_techn.openimmo_obid", "verwaltung_techn.objektnr_extern", "verwaltung_techn.objektnr_intern"),
    gone: /delete/i.test(at("verwaltung_techn.aktion.@aktionart")),
    says: {
      status: stand || "offen",
      purpose: rent ? "miete" : yes(at(`${kind}.@KAUF`)) ? "kauf" : "",
      type: type === "haus" && OPENIMMO_TYPE[house] ? house : (type ?? ""),
    },
    means: { status: rent ? { verkauft: "RENTED" } : {}, type: OPENIMMO_TYPE },
    values: {
      name: line(at("geo.strasse"), at("geo.hausnummer")).join(" "),
      price: plainNumber(rent ? at("preise.nettokaltmiete", "preise.kaltmiete", "preise.warmmiete") : at("preise.kaufpreis")),
      currency: at("preise.waehrung.@iso_waehrung").toUpperCase(),
      area: at("geo.regionaler_zusatz"),
      city: at("geo.ort"),
      postalCode: at("geo.plz"),
      bedrooms: plainNumber(at("flaechen.anzahl_schlafzimmer")),
      bathrooms: plainNumber(at("flaechen.anzahl_badezimmer")),
      interiorSize: sizeIn(plainNumber(at("flaechen.wohnflaeche", "flaechen.nutzflaeche")), "sqm", areaUnit),
      lotSize: sizeIn(plainNumber(at("flaechen.grundstuecksflaeche")), "sqm", areaUnit),
      floor: plainNumber(at("geo.etage")),
      yearBuilt: plainNumber(at("zustand_angaben.baujahr")),
      energyRating: at("zustand_angaben.energiepass.wertklasse"),
      description: [
        at("freitexte.objekttitel"),
        at("freitexte.objektbeschreibung"),
        at("freitexte.ausstatt_beschr"),
        at("freitexte.lage"),
      ]
        .filter(Boolean)
        .join("\n\n"),
      listingNumber: at("verwaltung_techn.objektnr_extern", "verwaltung_techn.objektnr_intern"),
      hideAddress: no(at("verwaltung_objekt.objektadresse_freigeben")),
      latitude: at("geo.geokoordinaten.@breitengrad"),
      longitude: at("geo.geokoordinaten.@laengengrad"),
    },
    photos: [...photos.filter(isCover), ...photos.filter((one) => !isCover(one))].flatMap((one) =>
      photosFrom(allAt(one, "daten.pfad")).map((ref) => ({
        ...ref,
        description: textAt(one, "anhangtitel"),
        floorPlan: textAt(one, "@gruppe").toUpperCase() === "GRUNDRISS",
        version: textAt(one, "check"),
      })),
    ),
    office: textAt(raw, "@@office"),
    updatedAt: at("verwaltung_techn.stand_vom"),
  };
}

// ------------------------------------------------------------------------------------------------ REAXML

function reaxml(raw: Raw, { areaUnit }: Setting): Draft {
  const at = (...paths: string[]) => textAt(raw, ...paths);
  const kind = at("@@kind");
  const rent = /rental/i.test(kind) || /lease/i.test(at("commercialListingType.@value"));
  const status = at("@status").toLowerCase();
  const period = at("rent.@period", "commercialRent.@period").toLowerCase();
  const every: RentPeriod = /month/.test(period)
    ? "month"
    : /ann|year/.test(period) || /commercial/i.test(kind)
      ? "year"
      : "week";
  const size = (path: string) => sizeIn(plainNumber(at(path)), unitOf(at(`${path}.@unit`), "sqm"), areaUnit);
  const images = [...nodesAt(raw, "objects.img"), ...nodesAt(raw, "images.img")];
  const ref = (one: unknown, floorPlan: boolean): PhotoRef[] => {
    const [url, name] = [textAt(one, "@url"), textAt(one, "@file")];
    return url || name ? [{ ...(url ? { url } : { name }), floorPlan, version: textAt(one, "@modTime") }] : [];
  };
  // "m" is the main photo, then a, b, c.
  const order = (one: unknown) => (textAt(one, "@id") === "m" ? "" : textAt(one, "@id"));
  return {
    id: at("uniqueID"),
    gone: ["withdrawn", "offmarket", "deleted"].includes(status),
    says: {
      status: status === "current" && yes(at("underOffer.@value")) ? "under offer" : status,
      purpose: rent ? "rent" : "sale",
      type: /^land$|commercialland/i.test(kind)
        ? "land"
        : at("category.@name", "commercialCategory.@name", "ruralCategory.@name") || kind,
    },
    means: { type: { rural: "other", residential: "house", rental: "house", holidayrental: "house" } },
    values: {
      name:
        (at("address.subNumber") ? `${at("address.subNumber")}/` : "") +
        line(at("address.streetNumber"), at("address.street")).join(" "),
      price: rent ? perMonth(plainNumber(at("rent", "commercialRent")), every) : plainNumber(at("price")),
      area: at("address.suburb"),
      city: at("address.city", "address.suburb"),
      postalCode: at("address.postcode"),
      bedrooms: plainNumber(at("features.bedrooms")),
      bathrooms: plainNumber(at("features.bathrooms")),
      interiorSize: size("buildingDetails.area"),
      lotSize: size("landDetails.area"),
      energyRating: at("buildingDetails.energyRating"),
      features: at("features.otherFeatures").split(","),
      description: [at("headline"), at("description")].filter(Boolean).join("\n\n"),
      listingNumber: at("uniqueID"),
      hideAddress: no(at("address.@display")),
      latitude: at("geocode.latitude", "geocode.@latitude"),
      longitude: at("geocode.longitude", "geocode.@longitude"),
    },
    photos: [
      ...images.sort((a, b) => order(a).localeCompare(order(b))).flatMap((one) => ref(one, false)),
      ...nodesAt(raw, "objects.floorplan").flatMap((one) => ref(one, true)),
    ],
    office: at("agentID"),
    updatedAt: at("@modTime"),
  };
}

// ------------------------------------------------------------------------------------------------ Kyero

function kyero(raw: Raw, { areaUnit }: Setting): Draft {
  const at = (...paths: string[]) => textAt(raw, ...paths);
  const every = at("price_freq").toLowerCase();
  const rent = /week|month/.test(every);
  const texts = nodesAt(raw, "desc")[0];
  const languages = texts && typeof texts === "object" ? Object.keys(texts) : [];
  const price = plainNumber(at("price"));
  return {
    id: at("id", "ref"),
    says: { status: "active", purpose: rent ? "rent" : "sale", type: at("type") },
    means: {},
    values: {
      // This format has no street, only a rough place. So the place stands in, and the address counts as hidden.
      name: at("location_detail", "town", "ref"),
      hideAddress: true,
      price: rent ? perMonth(price, /week/.test(every) ? "week" : "month") : price,
      currency: at("currency").toUpperCase(),
      area: at("location_detail"),
      city: at("town"),
      bedrooms: plainNumber(at("beds")),
      bathrooms: plainNumber(at("baths")),
      interiorSize: sizeIn(plainNumber(at("surface_area.built")), "sqm", areaUnit),
      lotSize: sizeIn(plainNumber(at("surface_area.plot")), "sqm", areaUnit),
      energyRating: at("energy_rating.consumption"),
      features: allAt(raw, "features.feature"),
      description: at("desc.en", ...languages.map((language) => `desc.${language}`), "desc"),
      listingNumber: at("ref", "id"),
      latitude: at("location.latitude"),
      longitude: at("location.longitude"),
    },
    photos: nodesAt(raw, "images.image").flatMap((one) => photosFrom([textAt(one, "url")].filter(Boolean))),
    updatedAt: at("date"),
  };
}

// ------------------------------------------------------------------------------------------------ Matched by an admin

function custom(raw: Raw, { mapping, areaUnit }: Setting): Draft {
  const at = (field: keyof Mapping["fields"]) => (mapping.fields[field] ? textAt(raw, mapping.fields[field]!) : "");
  const all = (field: keyof Mapping["fields"]) => (mapping.fields[field] ? allAt(raw, mapping.fields[field]!) : []);
  const size = (field: "interiorSize" | "lotSize") => sizeIn(numberIn(at(field)), mapping.sizeUnit ?? areaUnit, areaUnit);
  const split = (list: string[]) => list.flatMap((text) => text.split(/[|;\n]|,(?!\d)/)).map((text) => text.trim());
  return {
    id: mapping.id ? textAt(raw, mapping.id) : "",
    says: { status: at("status"), purpose: at("purpose"), type: at("type") },
    means: {},
    values: {
      ...{ name: at("name"), currency: at("currency").toUpperCase(), area: at("area"), city: at("city") },
      ...{ postalCode: at("postalCode"), energyRating: at("energyRating"), description: at("description") },
      ...{ listingNumber: at("listingNumber"), latitude: at("latitude"), longitude: at("longitude") },
      price: numberIn(at("price")),
      bedrooms: numberIn(at("bedrooms")),
      bathrooms: numberIn(at("bathrooms")),
      floor: numberIn(at("floor")),
      yearBuilt: plainNumber(at("yearBuilt")),
      interiorSize: size("interiorSize"),
      lotSize: size("lotSize"),
      features: split(all("features")),
      ...(mapping.fields.hideAddress && { hideAddress: yes(at("hideAddress")) }),
    },
    photos: photosFrom(split(all("photos"))),
    office: at("office"),
    updatedAt: at("updatedAt"),
  };
}

// ------------------------------------------------------------------------------------------------ All together

const READERS: Record<Format, (raw: Raw, setting: Setting) => Draft> = { reso, blm, openimmo, reaxml, kyero, custom };
/** The currency of a format that never names one. */
const CURRENCY: Partial<Record<Format, string>> = { blm: "GBP", openimmo: "EUR", reaxml: "AUD", kyero: "EUR", reso: "USD" };
const WHOLE = ["bedrooms", "bathrooms", "floor", "yearBuilt"] as const;

/** One home of a source in our fields. What it says and nobody can place becomes a problem, never a guess. */
export function readHome(format: Format, raw: Raw, setting: Setting): Home {
  const draft = READERS[format](raw, setting);
  const { mapping } = setting;
  const problems: Home["problems"] = [];
  const values: Home["values"] = {};

  for (const [field, value] of Object.entries(draft.values) as [FeedField, unknown][]) {
    if (field === "features") {
      const list = (value as string[]).map((text) => plainText(text).slice(0, 60)).filter(Boolean);
      if (list.length) values.features = [...new Set(list)].slice(0, 30);
    } else if (field === "description") {
      const text = plainText(String(value ?? ""));
      if (text) values.description = text.length > 5000 ? `${text.slice(0, 4999)}…` : text;
    } else if (field === "latitude" || field === "longitude") {
      const number = Number(value);
      // Many systems write 0, 0 for "not known".
      if (value && number) values[field] = Number(number.toFixed(8));
    } else if (typeof value === "string") {
      const text = plainText(value).replace(/\s+/g, " ").slice(0, 200);
      if (text) values[field] = text;
    } else if (value !== null && value !== undefined) values[field] = value;
  }
  for (const field of WHOLE) if (typeof values[field] === "number") values[field] = Math.floor(values[field] as number);
  if (!values.yearBuilt || Number(values.yearBuilt) < 1000 || Number(values.yearBuilt) > 2200) delete values.yearBuilt;
  if (Number(values.floor) < 0) delete values.floor;
  if (!Number(values.price)) delete values.price;
  if ((values.latitude === undefined) !== (values.longitude === undefined)) {
    delete values.latitude;
    delete values.longitude;
  }

  let gone = draft.gone ?? false;
  const currency = mapping.currency ?? (values.currency as string) ?? CURRENCY[format] ?? setting.currency;
  values.currency = /^[A-Z]{3}$/.test(currency) ? currency : setting.currency;

  for (const field of CHOICE_FIELDS) {
    const word = draft.says[field]?.trim() ?? "";
    const found = word ? meaning(field, word, mapping, draft.means[field]) : (mapping.always[field] ?? null);
    if (field === "status" && found === "gone") gone = true;
    else if (found) values[field] = found;
    else if (word) problems.push({ field, code: "unknown_value", value: word.slice(0, 200) });
    else if (field !== "status") problems.push({ field, code: "missing" });
    else values.status = "ACTIVE";
  }
  if (!draft.id) problems.push({ field: "id", code: "missing" });
  if (!values.name) problems.push({ field: "name", code: "missing" });

  return {
    id: draft.id.slice(0, 200),
    gone,
    values,
    photos: draft.photos.slice(0, 60).map((ref) => ({
      ...(ref.url ? { url: ref.url.slice(0, 2000) } : { name: ref.name?.slice(0, 300) }),
      ...(ref.description && { description: plainText(ref.description).slice(0, 300) }),
      ...(ref.floorPlan && { floorPlan: true }),
      ...(ref.version && { version: ref.version.slice(0, 60) }),
    })),
    office: draft.office?.slice(0, 200) || null,
    updatedAt: draft.updatedAt?.slice(0, 60) || null,
    problems,
  };
}
