import { useTranslation } from "react-i18next";
import { ArrowUpIcon, ArrowDownIcon } from "./icons/index.jsx";

// SortableTh — den ENE kanoniske sorterbare tabel-header for HELE siden.
//
// Baggrund (#1755 → generaliseret): rytter-oversigterne delte allerede én
// header (RiderSortTh), men ikke-rytter-tabeller (træning, manager-profil,
// løbsbibliotek) genopfandt hver deres. Denne komponent er nu domæne-neutral,
// og RiderSortTh re-eksporterer den, så ALLE sorterbare headers — rytter eller
// ej — ser og opfører sig identisk (samme pil-ikon, samme aria-sort, samme
// klik-mål). En ny sorterbar tabel importerer denne og er automatisk i tråd.
//
// Prop-formen er bevaret 1:1 fra RiderSortTh (sortKey/sort/sortDir/onSort/
// className/title), så eksisterende kald-sites + kilde-tekst-testene (#1537)
// matcher fortsat <SortTh sortKey="..."> uændret.

/**
 * Delt retnings-indikator. Bruges af SortableTh, DataTable og Table.Th, så
 * enhver sorterbar kolonne viser samme glyf uanset tabel-primitiv.
 *
 * #9065 (ejer 3/12): kun den AKTIVE sortering viser en pil. Pilene på alle de
 * andre overskrifter fyldte for meget (de kom med #3188 som touch-affordance).
 * En inaktiv kolonne er stadig en knap, og den svage pil kommer frem ved hover
 * og tastaturfokus (`group/sort` på knappen). Pladsen er reserveret, så
 * overskriften ikke hopper når pilen kommer frem; på touch (ingen hover) er
 * pladsen sparet væk. Skærmlæsere får sorterbarheden fra knappens
 * aria-description og retningen fra aria-sort på <th>.
 */
export function SortIndicator({ active, dir, below = false }) {
  const Icon = active && dir !== "desc" ? ArrowUpIcon : ArrowDownIcon;
  const idle = active
    ? ""
    : "opacity-0 transition-opacity duration-150 group-hover/sort:opacity-50 group-focus-visible/sort:opacity-50 [@media(pointer:coarse)]:hidden";
  // Ejer 4/12: i evne-matrixen står overskriften midt over brikken. En pil ved
  // siden af ville skubbe teksten til venstre, så den står under teksten i
  // cellens luft og fylder ingen bredde (`below`, knappen er `relative`).
  const place = below ? "absolute left-1/2 top-full -translate-x-1/2 -translate-y-1" : "ms-0.5 inline-flex align-middle";
  return (
    <span aria-hidden="true" className={`${place} ${idle}`}>
      <Icon size={10} aria-hidden="true" />
    </span>
  );
}

/** aria-sort-værdien for en sorterbar <th>: kun den aktive kolonne får en (sortable-table-mønstret, aldrig "none"). */
export function ariaSortFor(active, dir) {
  if (!active) return undefined;
  return dir === "desc" ? "descending" : "ascending";
}

/** Klasserne på sorteringsknappen inde i <th>: fylder cellen, 24px mål, fokusring. */
export const SORT_BUTTON =
  "group/sort -my-1 block w-full [text-align:inherit] min-h-6 cursor-pointer select-none rounded-cz border-0 bg-transparent py-1 text-inherit [text-transform:inherit] [letter-spacing:inherit] transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-cz-accent-t/60";

// #4989-fund (CodeRabbit): en <th onClick> uden fokuserbart element/tastatur-
// handler kan ikke betjenes af tastatur-brugere. Klikket flyttes derfor til en
// native <button type="button"> INDE i <th> — aria-sort/title/layout-className
// bliver på <th> uændret (så eksisterende hidden/table-cell/padding-klasser
// stadig virker), knappen arver farve/typografi via CSS-inheritance og får kun
// en hairline fokus-ring (ingen skygge, ingen anden visuel ændring).
// `help` er en VALGFRI slot til en forklaring ved siden af overskriften — fx et
// link til Hjaelp for en kolonne hvis navn ikke forklarer sig selv (#4851's
// Score). Den ligger inde i <th> men UDEN FOR <button>: et <a> inde i en
// <button> er ugyldig HTML, og browseren ville saa give to konkurrerende
// aktiveringer paa samme klikflade. Uden `help` er markup'en bit-for-bit den
// samme som foer (button beholder `block w-full`), saa ingen eksisterende
// kolonne aendrer udseende.
/**
 * Prop-typerne for .ts/.tsx-kaldere (#5485's TrainingTodayTable). Uden dem
 * udleder TypeScript `title` som paakraevet og `help` som `null`.
 * @param {{
 *   children: import("react").ReactNode,
 *   sortKey: string,
 *   sort: string | null | undefined,
 *   sortDir: string,
 *   onSort: (key: string) => void,
 *   className?: string,
 *   title?: string,
 *   ariaLabel?: string,
 *   help?: import("react").ReactNode,
 * }} props
 */
export default function SortableTh({ children, sortKey, sort, sortDir, onSort, className = "", title, ariaLabel, help = null }) {
  const { t } = useTranslation("common");
  const active = sort === sortKey;
  const button = (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      aria-description={t("table.sortable")}
      aria-label={ariaLabel}
      className={`${help ? "" : "block w-full "}group/sort bg-transparent border-0 p-0 m-0 text-inherit cursor-pointer select-none transition-colors rounded-sm focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-cz-accent-t/60 ${active ? "text-cz-1" : "text-cz-3 hover:text-cz-2"}`}
    >
      {children}
      <SortIndicator active={active} dir={sortDir} />
    </button>
  );
  return (
    <th
      title={title}
      aria-sort={ariaSortFor(active, sortDir)}
      className={className}
    >
      {help ? (
        // `justify-end` findes ikke her: <th> baerer allerede text-right/left fra
        // thClass, og `inline-flex` arver den justering fra tekst-flowet.
        <span className="inline-flex items-center gap-1 align-middle">
          {button}
          {help}
        </span>
      ) : button}
    </th>
  );
}
