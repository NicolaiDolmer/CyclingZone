import RiderLink from "../RiderLink";
import TwoLines from "../ui/TwoLines.tsx";
import RiderTalentMark from "./TalentMark.tsx"; // #7879: efter navnet, før status-mærkerne (TASTE P12)
import RiderChampionJersey from "./ChampionJersey.tsx"; // #7824: mærke-pladsen efter navnet og ikonet, før status (TASTE P12)

// Rytternavn uden flag (nation har nu sin egen kolonne). Eventuelle badges
// (U25, status m.m.) leveres af kaldersiden via children, så de ikke blandes
// ind i nation- eller hold-kolonnen. Bruges som <td>-indhold.
//
// #5124: `wrap` (default false, alle eksisterende kald uændrede) lader navnet
// bryde ved ordgrænser i stedet for at tvinge nowrap-bredden — D-047's
// mobil-standardtilstand (ingen vandret scroll) kræver det, ligesom
// DataTable's renderStickyCell(wrap) og TrainingPage.jsx's roster.
//
// #5383: `name` (valgfri) saetter den viste tekst direkte, saa en kalder kan
// vise den korte form ("A. Pedersen", lib/riderName.ts) uden at cellen skal
// gaette hvordan et navn deles. Udelades den, vises fornavn + efternavn som
// hidtil. Linkets TILGAENGELIGE navn er altid det fulde navn: en forkortelse er
// et pladsvalg paa skaermen, ikke en omdoebning — en skaermlaeser skal stadig
// sige "Ada Pedersen".
//
// #9329 (ejer 17/12): `nameOnly` er telefonens form i den færdige tabel: hele navnet på én
// linje med efternavnet fremhævet, og intet andet i feltet. Det brydes kun mellem ord, når
// der ikke er plads, og forkortes aldrig. Alder, land og rolle er kolonner.
//
// #9329 (ejer 23/12): `twoLines` viser hele navnet, på højst to linjer når pladsen ikke rækker.
/**
 * @param {{ id: any, nameOnly?: boolean, twoLines?: boolean, firstname?: any, lastname?: any, name?: string | null,
 *   stopPropagation?: boolean, className?: string, wrap?: boolean,
 *   children?: import("react").ReactNode }} props
 */
export default function RiderNameCell({
  id,
  firstname,
  lastname,
  name,
  stopPropagation = false,
  className = "text-cz-1 text-sm font-medium hover:text-cz-accent-t transition-colors",
  wrap = false,
  nameOnly = false,
  twoLines = false,
  children,
}) {
  const fullName = `${firstname ?? ""} ${lastname ?? ""}`.trim();
  const shown = name ?? fullName;
  if (nameOnly) {
    return (
      <RiderLink id={id} stopPropagation={stopPropagation} className={className}>
        {firstname} <span className="font-semibold">{lastname}</span>
      </RiderLink>
    );
  }
  return (
    // `in-data-[name-stack]:*` gælder kun inde i DataTables mobil-navnecelle
    // (D-047). #9065 (ejer 3/12) afløser #8278 (rettelse 1): trøje og
    // talentstjerne står TIL HØJRE for navnet på samme linje, også på mobil, ikke
    // på linjen under. Navnet bryder kun mellem ord (ingen ellipsis: `title` kan
    // ikke nås på touch), og mærkerne krymper aldrig. Status-mærker (children)
    // må stadig rykke ned på næste linje. Alle andre steder er cellen uændret.
    <span className={`inline-flex items-center gap-1.5 flex-wrap max-w-full ${wrap ? "min-w-0" : ""} in-data-[name-stack]:flex in-data-[name-stack]:w-full in-data-[name-stack]:gap-y-1`}>
      {/* #5124: KUN `min-w-0` (bryd ved ordgrænser), ikke `wrap-break-word` — sidstnævnte
          tillader browseren at bryde MIDT i et ord, hvilket i en tabel med
          table-layout:auto (og en `max-w-0`-kolonnehint, se TransfersPage.jsx's
          sticky navne-celle) presser bredden helt ned til ét tegn pr. linje
          ("S/a/n/d/e/r"). Uden wrap-break-word er kolonnens minimumsbredde det
          LÆNGSTE ORD i navnet, som table-layout ikke kan presse under — samme
          fix som TrainingPage.jsx's roster (#5124). */}
      {/* #7824: navn og trøje i én gruppe uden linjeskift imellem, så trøjen aldrig
          ryger ned under navnet, når tabellen giver kolonnen sin mindste bredde. */}
      {/* #7879: hover-ikonet står til venstre for navnet (RiderLink), mærker og trøje lige til
          højre på samme linje. Et langt navn forkortes med ellipsis (kun når kolonnen er
          begrænset) i stedet for at skubbe mærkerne ned; mærkerne krymper aldrig. */}
      <span className={`inline-flex items-center gap-1.5 min-w-0 max-w-full in-data-[name-stack]:flex-nowrap`}>
        <RiderLink
          id={id}
          stopPropagation={stopPropagation}
          className={`${className} inline-flex items-center min-w-0 ${twoLines ? "leading-tight" : wrap ? "" : "whitespace-nowrap"}`}
          aria-label={fullName && shown !== fullName ? `${shown} (${fullName})` : undefined}
          title={fullName && shown !== fullName ? fullName : undefined}
        >
          {twoLines ? <TwoLines text={shown} /> : <span className={wrap ? "" : "min-w-0 truncate"}>{shown}</span>}
        </RiderLink>
        <RiderChampionJersey riderId={id} />
        <RiderTalentMark riderId={id} />
      </span>
      {children}
    </span>
  );
}
