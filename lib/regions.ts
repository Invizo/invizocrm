import { getCountries, type CountryCode } from "libphonenumber-js/min";

type Choice = { value: string; label: string };
const named = (type: "region" | "currency", codes: readonly string[], withCode = false): Choice[] => {
  const names = new Intl.DisplayNames(["en"], { type });
  return codes
    .map((value) => ({ value, label: withCode ? `${value}, ${names.of(value)}` : (names.of(value) ?? value) }))
    .sort((a, b) => a.label.localeCompare(b.label, "en"));
};

export const countryChoices = (): Choice[] => named("region", getCountries());
export const currencyChoices = (): Choice[] => named("currency", Intl.supportedValuesOf("currency"), true);
export const timeZoneChoices = (): Choice[] =>
  ["UTC", ...Intl.supportedValuesOf("timeZone")].map((value) => ({ value, label: value.replace(/_/g, " ") }));

export const isCountry = (value: string): value is CountryCode => (getCountries() as string[]).includes(value);
export const isCurrency = (value: string): boolean => Intl.supportedValuesOf("currency").includes(value);
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const countriesIn = (text: string) => new Set(text.split(" "));
const SQUARE_FEET = countriesIn("US CA GB IN PK BD AE HK SG MY");
const CURRENCIES: Record<string, string> = {
  USD: "US AS BQ EC FM GU IO MH MP PR PW SV TC TL VG VI ZW",
  EUR: "AD AT AX BE BL CY DE EE ES FI FR GF GP GR HR IE IT LT LU LV MC ME MF MQ MT NL PM PT RE SI SK SM TA VA XK YT",
  GBP: "GB GG IM JE SH AC",
  XOF: "BF BJ CI GW ML NE SN TG",
  XAF: "CF CG CM GA GQ TD",
  XPF: "NC PF WF",
  XCD: "AG AI DM GD KN LC MS VC",
  AUD: "AU CC CX KI NF NR TV",
  NZD: "NZ CK NU TK",
  DKK: "DK FO GL",
  NOK: "NO SJ",
  CHF: "CH LI",
  ILS: "IL PS",
  MAD: "MA EH",
  AED: "AE",
  AFN: "AF",
  ALL: "AL",
  AMD: "AM",
  AOA: "AO",
  ARS: "AR",
  AWG: "AW",
  AZN: "AZ",
  BAM: "BA",
  BBD: "BB",
  BDT: "BD",
  BGN: "BG",
  BHD: "BH",
  BIF: "BI",
  BMD: "BM",
  BND: "BN",
  BOB: "BO",
  BRL: "BR",
  BSD: "BS",
  BTN: "BT",
  BWP: "BW",
  BYN: "BY",
  BZD: "BZ",
  CAD: "CA",
  CDF: "CD",
  CLP: "CL",
  CNY: "CN",
  COP: "CO",
  CRC: "CR",
  CUP: "CU",
  CVE: "CV",
  CZK: "CZ",
  DJF: "DJ",
  DOP: "DO",
  DZD: "DZ",
  EGP: "EG",
  ERN: "ER",
  ETB: "ET",
  FJD: "FJ",
  FKP: "FK",
  GEL: "GE",
  GHS: "GH",
  GIP: "GI",
  GMD: "GM",
  GNF: "GN",
  GTQ: "GT",
  GYD: "GY",
  HKD: "HK",
  HNL: "HN",
  HTG: "HT",
  HUF: "HU",
  IDR: "ID",
  INR: "IN",
  IQD: "IQ",
  IRR: "IR",
  ISK: "IS",
  JMD: "JM",
  JOD: "JO",
  JPY: "JP",
  KES: "KE",
  KGS: "KG",
  KHR: "KH",
  KMF: "KM",
  KPW: "KP",
  KRW: "KR",
  KWD: "KW",
  KYD: "KY",
  KZT: "KZ",
  LAK: "LA",
  LBP: "LB",
  LKR: "LK",
  LRD: "LR",
  LSL: "LS",
  LYD: "LY",
  MDL: "MD",
  MGA: "MG",
  MKD: "MK",
  MMK: "MM",
  MNT: "MN",
  MOP: "MO",
  MRU: "MR",
  MUR: "MU",
  MVR: "MV",
  MWK: "MW",
  MXN: "MX",
  MYR: "MY",
  MZN: "MZ",
  NAD: "NA",
  NGN: "NG",
  NIO: "NI",
  NPR: "NP",
  OMR: "OM",
  PAB: "PA",
  PEN: "PE",
  PGK: "PG",
  PHP: "PH",
  PKR: "PK",
  PLN: "PL",
  PYG: "PY",
  QAR: "QA",
  RON: "RO",
  RSD: "RS",
  RUB: "RU",
  RWF: "RW",
  SAR: "SA",
  SBD: "SB",
  SCR: "SC",
  SDG: "SD",
  SEK: "SE",
  SGD: "SG",
  SLE: "SL",
  SOS: "SO",
  SRD: "SR",
  SSP: "SS",
  STN: "ST",
  SYP: "SY",
  SZL: "SZ",
  THB: "TH",
  TJS: "TJ",
  TMT: "TM",
  TND: "TN",
  TOP: "TO",
  TRY: "TR",
  TTD: "TT",
  TWD: "TW",
  TZS: "TZ",
  UAH: "UA",
  UGX: "UG",
  UYU: "UY",
  UZS: "UZ",
  VES: "VE",
  VND: "VN",
  VUV: "VU",
  WST: "WS",
  YER: "YE",
  ZAR: "ZA",
  ZMW: "ZM",
  XCG: "CW SX",
};
const currencyIn = new Map(
  Object.entries(CURRENCIES).flatMap(([code, list]) => list.split(" ").map((country) => [country, code])),
);
/** From the Unicode data on weeks. Everywhere else a week starts on Monday. */
const SATURDAY_FIRST = countriesIn("AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY");
const SUNDAY_FIRST = countriesIn(
  "AG AS BD BR BS BT BW BZ CA CO DM DO ET GT GU HK HN ID IL IN JM JP KE KH KR LA MH MM MO MT MX MZ NI NP PA PE PH PK PR PT PY SA SG SV TH TT TW US VE VI WS YE ZA ZW",
);
/** The town stands before its postal code. Elsewhere the code comes first, as in "10115 Berlin". */
const TOWN_FIRST = countriesIn(
  "AE AU BB BD BH BM BN BR CA CN CO EG GB GG HK ID IE IM IN IQ JE JM JO KH KR LB LK MM MT MV NG NP NZ OM PK PR QA SA SG TH TT TW US VE VI VN ZA",
);

export const usualAreaUnit = (country: string): "sqft" | "sqm" => (SQUARE_FEET.has(country) ? "sqft" : "sqm");

/** What agencies in a country normally write with. Setup starts from it, and an admin can change each part. */
export const usualIn = (country: string) => ({
  currency: currencyIn.get(country) ?? "USD",
  areaUnit: usualAreaUnit(country),
  /** 1 for Monday to 7 for Sunday. */
  weekStart: SATURDAY_FIRST.has(country) ? 6 : SUNDAY_FIRST.has(country) ? 7 : 1,
  postalCodeFirst: !TOWN_FIRST.has(country),
});

/** The agency's own choice, else what is usual in its country. */
export const weekStartOf = (workspace: { country: string; weekStart: number | null }): number =>
  workspace.weekStart ?? usualIn(workspace.country).weekStart;
export const postalCodeFirstIn = (workspace: { country: string; postalCodeFirst: boolean | null }): boolean =>
  workspace.postalCodeFirst ?? usualIn(workspace.country).postalCodeFirst;

/** "10115 Berlin" or "Riverton 10001". */
export const townLine = (home: { city: string | null; postalCode: string | null }, codeFirst: boolean): string =>
  (codeFirst ? [home.postalCode, home.city] : [home.city, home.postalCode]).filter(Boolean).join(" ");
