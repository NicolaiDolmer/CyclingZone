// #8746: hvilke lande nye ryttere kan komme fra, hvor ofte, og hvad de hedder.
//
// - `iso2` er landet (flag og landenavn); `federation` er cykelforbundets kode. De er to felter,
//   fordi de ikke altid følges ad (Færøerne har eget forbund, Taiwan kører som TPE).
// - `weight` er kun hvor mange ryttere landet får. Land og navn må aldrig røre evner, type eller
//   potentiale (#844), og derfor læser ingen anden kode end navne- og landetrækket denne fil.
// - De 45 lande, der var med i forvejen, beholder vægten fra cyclingNationWeights.js. De nye er små,
//   så de store cykelnationer stadig fylder mest.
// - `namesReviewed` er datoen, hvor navnene blev gennemgået. Et land uden dato bliver aldrig trukket.

import type { NameTradition } from "./nameTradition.ts";
import { REAL_CYCLING_NATION_WEIGHTS } from "../cyclingNationWeights.js";
import * as nordicBaltic from "./names/nordicBaltic.ts";
import * as western from "./names/westernEurope.ts";
import * as southern from "./names/southernEurope.ts";
import * as eastern from "./names/centralEasternEurope.ts";
import * as asia from "./names/asia.ts";
import * as africa from "./names/africa.ts";
import * as americas from "./names/americasOceania.ts";

export interface TraditionShare {
  readonly share: number;
  readonly names: NameTradition;
}

export interface RiderNation {
  readonly iso2: string;
  readonly federation: string;
  readonly weight: number;
  readonly traditions: readonly TraditionShare[];
  readonly namesReviewed: string | null;
}

const EXISTING_WEIGHT: ReadonlyMap<string, number> = new Map(
  (REAL_CYCLING_NATION_WEIGHTS as readonly { value: string; weight: number }[]).map((n) => [n.value, n.weight]),
);

type Names = NameTradition | readonly (readonly [number, NameTradition])[];

function traditionShares(names: Names): readonly TraditionShare[] {
  const list = Array.isArray(names)
    ? (names as readonly (readonly [number, NameTradition])[]).map(([share, tradition]) => ({ share, names: tradition }))
    : [{ share: 1, names: names as NameTradition }];
  return Object.freeze(list.map((entry) => Object.freeze(entry)));
}

/** Et land, spillet allerede laver ryttere fra: vægten hentes ét sted, så de to tabeller ikke kan skride. */
function existing(iso2: string, federation: string, names: Names, namesReviewed: string | null = null): RiderNation {
  const weight = EXISTING_WEIGHT.get(iso2);
  if (weight === undefined) throw new Error(`riderNations: ${iso2} is missing in REAL_CYCLING_NATION_WEIGHTS`);
  return Object.freeze({ iso2, federation, weight, traditions: traditionShares(names), namesReviewed });
}

/** Et nyt land. */
function added(iso2: string, federation: string, weight: number, names: Names, namesReviewed: string | null = null): RiderNation {
  return Object.freeze({ iso2, federation, weight, traditions: traditionShares(names), namesReviewed });
}

export const RIDER_NATIONS: readonly RiderNation[] = Object.freeze([
  // Norden og Baltikum
  existing("DK", "DEN", nordicBaltic.DANISH),
  existing("NO", "NOR", nordicBaltic.NORWEGIAN),
  existing("SE", "SWE", nordicBaltic.SWEDISH),
  existing("FI", "FIN", [[0.92, nordicBaltic.FINNISH], [0.08, nordicBaltic.SWEDISH]]),
  added("IS", "ISL", 1, nordicBaltic.ICELANDIC),
  added("FO", "FRO", 3, nordicBaltic.FAROESE),
  existing("EE", "EST", nordicBaltic.ESTONIAN),
  existing("LV", "LAT", nordicBaltic.LATVIAN),
  existing("LT", "LTU", nordicBaltic.LITHUANIAN),

  // Vesteuropa
  existing("FR", "FRA", western.FRENCH),
  existing("BE", "BEL", [[0.78, western.FLEMISH], [0.22, western.WALLOON]]),
  existing("NL", "NED", western.DUTCH),
  existing("LU", "LUX", western.LUXEMBOURGISH),
  existing("DE", "GER", western.GERMAN),
  existing("AT", "AUT", western.AUSTRIAN),
  existing("CH", "SUI", [[0.66, western.SWISS_GERMAN], [0.24, western.SWISS_FRENCH], [0.1, western.SWISS_ITALIAN]]),
  added("LI", "LIE", 0.7, western.LIECHTENSTEIN),
  existing("GB", "GBR", [[0.8, western.ENGLISH], [0.11, western.SCOTTISH], [0.09, western.WELSH]]),
  existing("IE", "IRL", western.IRISH),

  // Sydeuropa
  existing("IT", "ITA", southern.ITALIAN),
  existing("ES", "ESP", [[0.66, southern.CASTILIAN], [0.18, southern.BASQUE], [0.16, southern.CATALAN]]),
  existing("PT", "POR", southern.PORTUGUESE),
  added("GR", "GRE", 3, southern.GREEK),
  added("CY", "CYP", 1, southern.CYPRIOT),
  added("MT", "MLT", 0.7, southern.MALTESE),

  // Central- og Østeuropa
  existing("CZ", "CZE", eastern.CZECH),
  existing("SK", "SVK", eastern.SLOVAK),
  existing("SI", "SLO", eastern.SLOVENIAN),
  existing("HR", "CRO", eastern.CROATIAN),
  added("RS", "SRB", 2, eastern.SERBIAN),
  added("BA", "BIH", 1, [[0.5, eastern.BOSNIAK], [0.3, eastern.SERBIAN], [0.2, eastern.CROATIAN]]),
  added("ME", "MNE", 0.7, eastern.MONTENEGRIN),
  added("MK", "MKD", 0.7, [[0.75, eastern.MACEDONIAN], [0.25, eastern.ALBANIAN]]),
  added("AL", "ALB", 0.7, eastern.ALBANIAN),
  added("BG", "BUL", 2, eastern.BULGARIAN),
  added("RO", "ROU", 4, eastern.ROMANIAN),
  added("MD", "MDA", 1, eastern.MOLDOVAN),
  added("HU", "HUN", 5, eastern.HUNGARIAN),
  existing("PL", "POL", eastern.POLISH),
  existing("UA", "UKR", eastern.UKRAINIAN),

  // Asien og Mellemøsten
  added("GE", "GEO", 0.7, asia.GEORGIAN),
  added("AM", "ARM", 0.7, asia.ARMENIAN),
  existing("KZ", "KAZ", [[0.65, asia.KAZAKH], [0.35, asia.KAZAKH_RUSSIAN]]),
  added("UZ", "UZB", 2, asia.UZBEK),
  added("MN", "MGL", 1, asia.MONGOLIAN),
  added("TR", "TUR", 3, asia.TURKISH),
  added("IL", "ISR", 4, asia.ISRAELI),
  added("IR", "IRI", 1, asia.IRANIAN),
  added("AE", "UAE", 1.5, asia.EMIRATI),
  existing("JP", "JPN", asia.JAPANESE),
  existing("KR", "KOR", asia.KOREAN),
  existing("CN", "CHN", asia.CHINESE),
  added("TW", "TPE", 1, asia.TAIWANESE),
  added("HK", "HKG", 1, asia.HONG_KONG),
  added("TH", "THA", 1.5, asia.THAI),
  added("MY", "MAS", 2, asia.MALAY),
  added("ID", "INA", 1.5, asia.INDONESIAN),
  added("PH", "PHI", 1, asia.FILIPINO),
  added("IN", "IND", 1, asia.INDIAN),

  // Afrika
  existing("DZ", "ALG", africa.ALGERIAN),
  existing("MA", "MAR", africa.MOROCCAN),
  added("TN", "TUN", 1, africa.TUNISIAN),
  added("EG", "EGY", 1, africa.EGYPTIAN),
  existing("ER", "ERI", africa.ERITREAN),
  added("ET", "ETH", 3, africa.ETHIOPIAN),
  existing("RW", "RWA", africa.RWANDAN),
  added("UG", "UGA", 1, africa.UGANDAN),
  added("KE", "KEN", 1, africa.KENYAN),
  existing("ZA", "RSA", [[0.5, africa.AFRIKAANS], [0.3, africa.SOUTH_AFRICAN_ENGLISH], [0.2, africa.NGUNI_SOTHO]]),
  added("NA", "NAM", 1.5, [[0.35, africa.NAMIBIAN_GERMAN], [0.3, africa.AFRIKAANS], [0.35, africa.OVAMBO]]),
  added("BF", "BUR", 1.5, africa.BURKINABE),
  added("CI", "CIV", 1, [[0.6, africa.IVORIAN], [0.4, africa.AKAN_IVORIAN]]),
  added("CM", "CMR", 1, africa.CAMEROONIAN),
  added("SN", "SEN", 0.7, africa.SENEGALESE),
  added("BJ", "BEN", 0.7, africa.BENINESE),
  added("AO", "ANG", 1, africa.ANGOLAN),

  // Amerika
  existing("US", "USA", americas.AMERICAN),
  existing("CA", "CAN", [[0.6, americas.CANADIAN_ENGLISH], [0.4, americas.QUEBECOIS]]),
  existing("MX", "MEX", americas.MEXICAN),
  existing("CO", "COL", americas.COLOMBIAN),
  existing("EC", "ECU", americas.ECUADORIAN),
  existing("VE", "VEN", americas.VENEZUELAN),
  existing("AR", "ARG", americas.ARGENTINE),
  existing("CL", "CHI", americas.CHILEAN),
  existing("BR", "BRA", americas.BRAZILIAN),
  added("PE", "PER", 1.5, americas.PERUVIAN),
  added("BO", "BOL", 1.5, americas.BOLIVIAN),
  added("UY", "URU", 2.5, americas.URUGUAYAN),
  added("CR", "CRC", 3, americas.COSTA_RICAN),
  added("GT", "GUA", 2.5, americas.GUATEMALAN),
  added("PA", "PAN", 3, americas.PANAMANIAN),
  added("DO", "DOM", 1.5, americas.DOMINICAN),
  added("CU", "CUB", 1.5, americas.CUBAN),

  // Oceanien
  existing("AU", "AUS", americas.AUSTRALIAN),
  existing("NZ", "NZL", [[0.88, americas.NEW_ZEALAND], [0.12, americas.MAORI]]),
]);

/** De lande, nye ryttere må komme fra: kun dem, hvor navnene er gennemgået. */
export function drawableNations(): readonly RiderNation[] {
  return RIDER_NATIONS.filter((nation) => nation.namesReviewed !== null);
}
