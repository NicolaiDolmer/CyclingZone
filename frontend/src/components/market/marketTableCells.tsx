// #9011: fælles celler til markedets to tabeller (Transfers > Marked og
// Auktioner). Begge følger rytterdatabasens TASTE-tabel (#9104/#9112): samme
// rating-plade, samme Potentiale-kontrakt (#8873/#8523, via ScoutablePotentiale)
// og samme evne-celler med forkortelse i overskriften og fuldt navn i tooltip
// (ejer 4/12).
import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { statPlateStyle } from "../../lib/statColor";
import { riderOverallRating } from "../../lib/riderRating";
import { ABILITY_STATS } from "../../lib/abilities";
import ScoutablePotentiale from "../rider/ScoutablePotentiale.jsx";
// TASTE-tabel (#9065/#9168): samme evnebrik som Ryttere, Mit hold og Trup.
import AbilityValue from "../ui/AbilityValue.tsx";
import { WithBestRole as WithBestRoleJs } from "../rider/BestRoleTag.jsx";

// BestRoleTag.jsx er utypet JS (rider defaulter til null); samme greb som squadUi.ts.
const WithBestRole = WithBestRoleJs as unknown as (props: { rider: object; children: ReactNode; variant?: "short" | "full" }) => ReactNode;
import { formatNumber } from "../../lib/intl";

// Rytterrækkerne kommer fra Supabase/API uden fælles type; cellerne læser kun felter.
type Rider = Record<string, any>;
type Scouting = any;

export function RatingPlate({ rider, withRole = false, roleVariant = "short" }: { rider: Rider | null | undefined; withRole?: boolean; roleVariant?: "short" | "full" }) {
  const ovr = rider ? riderOverallRating(rider) : null;
  if (typeof ovr !== "number" || !Number.isFinite(ovr)) return <span className="text-cz-3">—</span>;
  const plate = (
    // Wireframe 02b/02c: kun pladen (bedste rolle står i filteret, ikke i cellen).
    <span
      className="inline-flex min-w-[30px] items-center justify-center rounded-cz px-1.5 py-0.5 font-semibold"
      style={statPlateStyle(ovr)}
    >
      {ovr}
    </span>
  );
  // `withRole`: bedste rolle ved tallet, præcis som rytterdatabasens Rating-
  // kolonne (#5435). Auktioner viste den før #9011, så den bevares der.
  // `roleVariant="full"`: arket har plads til rollens fulde navn (ingen forkortelser).
  return withRole ? <WithBestRole rider={rider ?? {}} variant={roleVariant}>{plate}</WithBestRole> : plate;
}


// afv-17 (ejer 4/12): telefonens auktionsark viser rytterens fem stærkeste
// evner, som det gamle kort gjorde. Forkortelse over tallet, fuldt navn i title.
export function TopAbilities({ rider, count = 5 }: { rider: Rider | null | undefined; count?: number }) {
  const { t: tRider } = useTranslation("rider");
  const top = ABILITY_STATS
    .map(({ key }) => ({ key, value: (rider as Record<string, unknown> | null | undefined)?.[key] }))
    .filter((a): a is { key: string; value: number } => typeof a.value === "number" && Number.isFinite(a.value))
    .sort((a, b) => b.value - a.value)
    .slice(0, count);
  if (top.length === 0) return null;
  return (
    // Ejer 4/12 (afv-09): fulde evnenavne, ingen forkortelser i arket.
    <span className="inline-flex flex-col items-end gap-0.5" data-testid="sheet-top-abilities">
      {top.map(({ key, value }) => (
        <span key={key} className="inline-flex items-center gap-2">
          <span className="font-sans text-xs text-cz-2">{tRider(`racePreview.derived.${key}`)}</span>
          <AbilityValue value={value} />
        </span>
      ))}
    </span>
  );
}

// Potentialets celle. Touch-mål på 44 px for Scout-knappen på telefon, som i
// rytterdatabasen. `compact`: telefonens "78 + lup" i stedet for "Scout igen"; "row" er samme
// celle i den fælles tabels lave rækker på computer.
export function PotentialCell({ rider, scouting, compact = false }: { rider: Rider | null | undefined; scouting: Scouting; compact?: boolean | "row" }) {
  if (!rider) return <span className="text-cz-3">—</span>;
  return (
    // Telefon (#9011): 44 px høj trykflade; Scout-knappen er smal (px-1.5), og
    // den kompakte lup får sin bredde via ::after i stedet for min-w, så
    // tabellen kan holde ··· inden for rammen ved 390 px.
    compact ? (
      // Ejer 4/12 (lave rækker): telefonens stablede celle. Knappen er synligt
      // lav (24 px); trykfladen er stadig 44 px via et usynligt ::after, som den
      // kompakte lup allerede bruger i bredden (MOBILE_TASTE: 44 × 44 trykflade). I "row"
      // er fladen med mus knappen selv: rækken er 33 px, så en højere flade ville ramme naboens Scout.
      <span className={compact === "row"
        ? "contents [&_button]:relative [&_button]:min-h-6 [&_button]:px-1.5 [&_button]:after:absolute [&_button]:after:inset-y-0 [@media(max-width:640px),(pointer:coarse)]:[&_button]:after:-inset-y-2.5 [&_button]:after:content-[''] [@media(min-width:641px)_and_(pointer:fine)]:[&_[data-compact]]:after:inset-x-0 [&_button:not([data-compact])]:after:inset-x-0 [&_button:not([data-potential-value]):not([data-compact])]:min-w-11"
        : "contents [&_button]:relative [&_button]:min-h-6 [&_button]:px-1.5 [&_button]:after:absolute [&_button]:after:-inset-y-2.5 [&_button]:after:content-[''] [&_button:not([data-compact])]:after:inset-x-0 [&_button:not([data-potential-value]):not([data-compact])]:min-w-11"}>
        <ScoutablePotentiale rider={rider} scouting={scouting} showScout compactRescout />
      </span>
    ) : (
      <span className="contents [@media(max-width:640px),(pointer:coarse)]:[&_button]:min-h-11 [@media(max-width:640px)]:[&_button]:px-1.5 [@media(max-width:640px),(pointer:coarse)]:[&_button:not([data-potential-value]):not([data-compact])]:min-w-11">
        <ScoutablePotentiale rider={rider} scouting={scouting} showScout compactRescout={false} />
      </span>
    )
  );
}

// Telefon: rating og potentiale i én kolonne (wireframe 02b/02c punkt 3).
export function RatingPotentialStack({ rider, scouting }: { rider: Rider | null | undefined; scouting: Scouting }) {
  return (
    // Ejer 4/12 bad om side om side "hvis det kan lade sig gøre": målt ved 375
    // og 390 px skubber det Pris og ··· ud af rammen, så de står stablet.
    <span className="inline-flex flex-col items-end gap-0.5">
      <RatingPlate rider={rider} />
      <span className="text-xs text-cz-2">
        <PotentialCell rider={rider} scouting={scouting} compact />
      </span>
    </span>
  );
}

// De 15 evner som DataTable-kolonner (forkortelse i overskriften, fuldt navn i
// tooltip). `visible` er sættet fra useStatsToggle (standard: alle 15).
export function useAbilityColumns<Row = any>(
  visible: Set<string>,
  { sortable = true, read = (row: Row) => (row as any)?.rider as Rider | undefined }: { sortable?: boolean; read?: (row: Row) => Rider | null | undefined } = {},
) {
  const { t: tRider } = useTranslation("rider");
  return ABILITY_STATS.filter((s) => visible.has(s.key)).map(({ key, label }) => ({
    key,
    header: <span title={tRider(`racePreview.derived.${key}`)}>{label}</span>,
    mobileLabel: tRider(`racePreview.derived.${key}`),
    sortKey: sortable ? key : undefined,
    numeric: true,
    tight: "matrix" as const, // TASTE-tabel (#9168): brikkerne 4 px fra hinanden
    desktopOnly: true,
    render: (row: Row) => <AbilityValue value={read(row)?.[key]} />,
  }));
}

// Computerens "Vis evner (15/15)"-ark, samme som rytterdatabasens.
export function abilityColumnsControl({ visible, toggle, showAll, hideAll, tCommon, tRider }: {
  visible: Set<string>;
  toggle: (key: string) => void;
  showAll: () => void;
  hideAll: () => void;
  tCommon: TFunction<"common">;
  tRider: TFunction<"rider">;
}) {
  return {
    label: tCommon("controls.statsToggleHeading"),
    count: visible.size,
    total: ABILITY_STATS.length,
    // Fulde evnenavne i arket; forkortelsen står kun i kolonneoverskriften.
    items: ABILITY_STATS.map(({ key }) => ({ key, label: tRider(`racePreview.derived.${key}`), checked: visible.has(key) })),
    onToggle: toggle,
    footer: visible.size === ABILITY_STATS.length
      ? { label: tCommon("controls.statsToggleHideAll"), checked: false, onToggle: hideAll }
      : { label: tCommon("controls.statsToggleShowAll"), checked: false, onToggle: showAll },
  };
}

// Kort beløb til telefonens smalle kolonner: fuldt tal, uden valuta.
export function amount(value: number | null | undefined): string {
  return value == null ? "—" : formatNumber(value);
}

// Én række i bundarket: label til venstre, værdi til højre (tabulære tal).
export function SheetFact({ label, children }: { label: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <dt className="text-cz-2">{label}</dt>
      <dd className="text-right font-data tabular-nums text-cz-1">{children}</dd>
    </div>
  );
}
