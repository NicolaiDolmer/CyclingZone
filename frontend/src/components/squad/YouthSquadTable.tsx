// #5519: Squad-fanen på U23 team- og Junior team-siden.
//
// HANDOFF 2/9 (docs/design/youth-tiers/HANDOFF.md, komponent-noter): "Squad
// page = TeamPage.jsx reused with `squad` param; DataTable columns as My Team".
// Kolonnerne og deres rækkefølge er derfor My Teams (nation · rytter · rating ·
// type · alder · potentiale · værdi · løn · kontrakt), og overskrifterne
// læses fra team-namespacet, så de to sider aldrig kalder den samme kolonne to
// ting. Rækkehandlingerne (Move up / Move down) hører til trup-flyt-slicen,
// ikke til denne side.
//
// Værdien står i --text-1 og ikke i guld-tekst som på My Team: TASTE fork 3
// forbyder guld-tal.
//
// Mobil (D-047): rating, værdi og løn som My Team (ejer 10/9); #8544: med prognosen
// tændt i stedet rating, potentiale og prognose.
//
// #5631 (spillere i beta-forummet 24/9: "Abilities is also missing and is only
// accessible from the My Team"): samme to kolonne-tilstande som My Team
// (Overview / Abilities, Segmented i tabellens toolbar, #2906 punkt 1), og
// Overview har nu My Teams popularitet og status, så kolonnerne står i samme
// rækkefølge på de tre trup-sider. My Teams Sell / Auction-modal er stadig My
// Teams alene.
//
// #5917 (ejer 4/10: "kan ikke se hvor man sætter U23/junior til salg"): en
// Sælg-rækkehandling, der åbner rytterprofilens salgsformular
// (TransferListButton, ?sell=1). Ingen egen salgsmekanik her. En rytter på
// transferlisten får listed-badgen i status-kolonnen, med samme aktiv-definition
// som My Team (status open/negotiating).
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase } from "../../lib/supabase";
import NationCell from "../rider/NationCell.jsx";
import { useIsMobileViewport } from "../../hooks/useMediaQuery.ts";
import RiderTypeBadge from "../rider/RiderTypeBadge.jsx";
import ScoutablePotentiale from "../rider/ScoutablePotentiale.jsx";
import { PrognosisValue } from "../rider/PotentialEstimate.tsx";
import { prognosisViewOf } from "../../lib/potentialEstimateDisplay.ts";
import { useTypeColumnLabel } from "../../lib/useTypeColumnLabel.ts";
import { useTableSort } from "../../lib/useTableSort.js";
import { riderNameSortKey } from "../../lib/riderColumnSort.js";
import { riderShortName } from "../../lib/riderName.ts";
import { riderOverallRating } from "../../lib/riderRating.js";
import { statPlateStyle } from "../../lib/statColor.js";
import { getRiderMarketValue } from "../../lib/marketValues.js";
import { contractExpiringBadgeKey, getRiderAge, seasonNumberFromReferenceYear } from "../../lib/riderAge.js";
import { scoutSortValue } from "../../lib/scouting.js";
import { formatNumber } from "../../lib/intl.js";
import { useRiderReputation } from "../../lib/useRiderReputation.ts";
import { riderReputationBandKey, riderReputationValue } from "../../lib/riderReputationView.ts";
import { isRiderInjured } from "../../lib/training.js";
import { ABILITY_STATS } from "../../lib/abilities.js";
import { DataTable, RiderBadges, RiderLink, WithBestRole, type DataTableColumn } from "./squadUi.ts";
import { ABILITY_MODE_MOBILE_DEFAULTS, useAbilityColumns } from "./abilityColumns.tsx";
import type { YouthSquadRider } from "./useYouthSquad.ts";

/** #8523: prognosens tal til sortering; skjult/ukendt sidst. */
function prognosisValue(estimate: unknown): number | null {
  const view = prognosisViewOf(estimate);
  return view && !view.hidden ? view.value : null;
}

interface Scouting {
  estimateFor: (riderId: string) => unknown;
  requestEstimates?: (riderIds: string[]) => void;
}

interface Row extends YouthSquadRider {
  _ovr: number | null;
  _age: number | null;
  _value: number;
  _scoutMid: number | null;
  _prognosis: number | null;
}

// Modul-konstant: useTableSort re-sorterer ellers på hver render.
const ABILITY_KEYS = (ABILITY_STATS as Array<{ key: string }>).map((s) => s.key);
const ACCESSORS: Record<string, (r: Row) => unknown> = {
  nationality_code: (r) => r.nationality_code,
  name: (r) => riderNameSortKey(r), // #5805: efternavn + fornavn som My Team
  _ovr: (r) => r._ovr,
  primary_type: (r) => r.primary_type,
  age: (r) => r._age,
  _scoutMid: (r) => r._scoutMid,
  _prognosis: (r) => r._prognosis,
  _value: (r) => r._value,
  salary: (r) => r.salary,
  popularity: (r) => (Number.isFinite(r.popularity) ? r.popularity : null),
  reputation: (r) => riderReputationValue(r, true),
  contract_end_season: (r) => r.contract_end_season,
  ...Object.fromEntries(ABILITY_KEYS.map((k) => [k, (r: Row) => Number(r[k]) || 0])),
};
const DESC_FIRST = new Set(["_ovr", "age", "_scoutMid", "_prognosis", "_value", "salary", "popularity", "reputation", "contract_end_season", ...ABILITY_KEYS]);
const SORT_OPTS = { descFirstKeys: DESC_FIRST };
const MOBILE_DEFAULTS = ["rating", "value", "salary"];
// #8544: med prognosen tændt er telefonens tre kolonner Rating, Potentiale og Prognose;
// værdi og løn er ét tryk væk i chip-rækken. Slukket er standarden som før.
const MOBILE_DEFAULTS_POTENTIAL = ["rating", "potential", "prognosis"];

type TableMode = "overview" | "abilities";

/**
 * #5917: rytter-id'er med en aktiv transferliste-annonce. Samme direkte læsning
 * som My Teams loadOwnTransferListings (transfer_listings er offentligt læsbar).
 * En fejl er ikke kritisk: badgen falder bare væk.
 */
function useListedRiderIds(riderIds: string[]): Set<string> {
  const [listed, setListed] = useState<Set<string>>(() => new Set());
  const key = riderIds.join(",");
  useEffect(() => {
    let cancelled = false;
    const ids = key ? key.split(",") : [];
    if (!ids.length) { setListed(new Set()); return; }
    (async () => {
      try {
        const { data, error } = await supabase
          .from("transfer_listings")
          .select("rider_id")
          .in("rider_id", ids)
          .in("status", ["open", "negotiating"]);
        if (cancelled || error) return;
        setListed(new Set(((data ?? []) as Array<{ rider_id: string }>).map((l) => l.rider_id)));
      } catch {
        // ikke kritisk: badgen falder bare væk
      }
    })();
    return () => { cancelled = true; };
  }, [key]);
  return listed;
}

export default function YouthSquadTable({ riders, scouting, seasonYear, label }: {
  riders: YouthSquadRider[];
  scouting: Scouting;
  seasonYear: number | null;
  label: string;
}) {
  const mobile = useIsMobileViewport();
  const { t } = useTranslation("team");
  const { t: tAcademy } = useTranslation("academy");
  const { t: tRiders } = useTranslation("riders");
  const listedIds = useListedRiderIds(useMemo(() => riders.map((r) => r.id), [riders]));
  const reputationOn = useRiderReputation();
  const typeColumnLabel = useTypeColumnLabel(); // #5435
  const navigate = useNavigate();
  const [tableMode, setTableMode] = useState<TableMode>("overview");
  const abilityColumns = useAbilityColumns<Row>();
  // #6206: EXP-badgen (kontrakt udløber ved næste sæsonskifte) som på My Team.
  // contract_end_season er et sæson-NUMMER, så det udledes af referenceåret.
  const activeSeasonNumber = seasonNumberFromReferenceYear(seasonYear);

  // #8544: estimaterne hentes for hele truppen med det samme. Ellers bad kun
  // potentiale-cellen om dem, og den vises ikke paa telefon, saa prognosen (og
  // dermed telefonens standardkolonner) aldrig blev hentet.
  const riderIdsKey = riders.map((r) => r.id).join(",");
  const requestEstimates = scouting.requestEstimates;
  useEffect(() => {
    if (riderIdsKey && requestEstimates) requestEstimates(riderIdsKey.split(","));
  }, [riderIdsKey, requestEstimates]);

  const decorated = useMemo<Row[]>(() => riders.map((r) => {
    const ovr = riderOverallRating(r);
    return {
      ...r,
      _ovr: Number.isFinite(ovr) ? (ovr as number) : null,
      _age: getRiderAge(r.birthdate, seasonYear) ?? null,
      _value: getRiderMarketValue(r),
      _scoutMid: scoutSortValue(scouting.estimateFor(r.id)) ?? null,
      _prognosis: prognosisValue(scouting.estimateFor(r.id)),
    };
  }), [riders, scouting, seasonYear]);
  // #8523: den samlede prognose får sin egen kolonne efter potentialet, men kun når
  // serveren sender den (tændt flag). Slukket er tabellen præcis som før.
  const prognosisOn = riders.some((r) => prognosisViewOf(scouting.estimateFor(r.id)) != null);

  const { rows, sort, sortDir, handleSort } = useTableSort(decorated, ACCESSORS, SORT_OPTS);

  const overviewColumns: DataTableColumn<Row>[] = [
    {
      key: "nation",
      header: t("squad.headers.nation"),
      sortKey: "nationality_code",
      // Ejer 22/11 (#8554): alder og nation er ikke en del af navnet. Ingen fold ind i
      // navnecellen paa telefon; de er egne kolonner (et tryk vaek i chip-raekken).
      render: (r) => <NationCell code={r.nationality_code} />,
    },
    {
      key: "name",
      header: t("squad.headers.rider"),
      sticky: true,
      sortKey: "name",
      render: (r) => (
        <RiderLink id={r.id} stopPropagation className="text-cz-1 hover:text-cz-accent-t transition-colors">
          {r.firstname} {r.lastname}
        </RiderLink>
      ),
      // #8554 (ejer 22/11): paa telefon kun navnet paa EEN linje, i den korte form ejeren
      // valgte 18/9 (#5350, "E. Vestergaard") som Rytterdatabasen, Mit Hold og traeningen.
      // Tabellen tvinger ombrydning paa telefon (D-047, **:whitespace-normal); navnet holdes derfor
      // paa een linje med `!`-nowrap og en fast maksbredde med ellipsis, saa ingen vandret scroll.
      renderShort: (r) => (
        <span className="block max-w-[10rem] truncate !whitespace-nowrap" title={[r.firstname, r.lastname].filter(Boolean).join(" ")}>
          {/* Fuldt navn som tilgængeligt navn: skærmlæsere (og rækkens navn) får hele navnet. */}
          <RiderLink id={r.id} stopPropagation aria-label={[r.firstname, r.lastname].filter(Boolean).join(" ")}
            className="!whitespace-nowrap text-cz-1 hover:text-cz-accent-t transition-colors">
            {riderShortName(r)}
          </RiderLink>
        </span>
      ),
    },
    {
      key: "rating",
      header: <span title={t("squad.headers.ratingTitle")}>{t("squad.headers.rating")}</span>,
      mobileLabel: t("squad.headers.rating"),
      sortKey: "_ovr",
      numeric: true,
      compact: true,
      tight: true, // #8554: tre tal-kolonner + navn skal kunne staa i 390 px uden klip
      render: (r) => (r._ovr != null ? (
        <WithBestRole rider={r}>
          <span className="inline-flex items-center justify-center min-w-[30px] px-1.5 py-0.5 rounded-cz font-semibold"
            style={statPlateStyle(r._ovr)}>
            {r._ovr}
          </span>
        </WithBestRole>
      ) : <span className="text-cz-3">—</span>),
    },
    {
      key: "type",
      header: typeColumnLabel,
      sortKey: "primary_type",
      compact: true,
      render: (r) => <RiderTypeBadge primaryType={r.primary_type} secondaryType={r.secondary_type} appearance={mobile ? "badge" : "text"} stacked={mobile} wrap={!mobile} className={mobile ? "" : "leading-tight"} />,
    },
    {
      key: "age",
      header: t("squad.headers.age"),
      sortKey: "age",
      numeric: true,
      compact: true,
      render: (r) => <span className="text-cz-2">{r._age ?? "—"}</span>,
    },
    {
      key: "potential",
      header: <span title={prognosisOn ? tRiders("potentialNumber.potentialTitle") : t("squad.headers.potentialTitle")}>{t("squad.headers.potential")}</span>,
      mobileLabel: t("squad.headers.potential"),
      sortKey: "_scoutMid",
      compact: true,
      tight: true, // #8554
      render: (r) => <ScoutablePotentiale rider={r} scouting={scouting} labelAsTitle hideLevel />,
    },
    ...(prognosisOn ? [{
      key: "prognosis",
      header: <span title={tRiders("potentialNumber.prognosisTitle")}>{tRiders("potentialNumber.prognosis")}</span>,
      mobileLabel: tRiders("potentialNumber.prognosis"),
      sortKey: "_prognosis",
      compact: true,
      tight: true, // #8554
      numeric: true,
      render: (r: Row) => {
        const view = prognosisViewOf(scouting.estimateFor(r.id));
        return view ? <PrognosisValue view={view} /> : <span className="text-cz-3">—</span>;
      },
    } satisfies DataTableColumn<Row>] : []),
    {
      key: "value",
      header: t("squad.headers.value"),
      sortKey: "_value",
      numeric: true,
      compact: true,
      render: (r) => <span className="text-cz-1">{formatNumber(r._value)}</span>,
    },
    {
      key: "salary",
      header: t("squad.headers.salary"),
      sortKey: "salary",
      numeric: true,
      compact: true,
      render: (r) => <span className="text-cz-2">{formatNumber(r.salary ?? 0)}</span>,
    },
    // #5631: My Teams synlighedstal og status (#3956 / #1482), samme plads i
    // rækkefølgen. Status viser skade og (#5917) transferlisten: alders-badgen
    // ville stå på hver eneste række af en ungdomstrup, og akademi-badgen
    // hører til My Team.
    {
      key: "popularity",
      header: <span title={t(reputationOn ? "squad.headers.reputationTitle" : "squad.headers.popularityTitle")}>{t(reputationOn ? "squad.headers.reputationLabel" : "squad.headers.popularity")}</span>,
      mobileLabel: t(reputationOn ? "squad.headers.reputationLabel" : "squad.headers.popularity"),
      sortKey: reputationOn ? "reputation" : "popularity",
      numeric: true,
      compact: true,
      render: (r) => (
        <span className="text-cz-2 font-mono text-xs">
          {riderReputationValue(r, reputationOn) == null ? "—" : Math.round(riderReputationValue(r, reputationOn) as number)}
          {reputationOn && riderReputationBandKey(r, true) && <span className="block text-cz-3 text-3xs uppercase">{t(`squad.${riderReputationBandKey(r, true)}`)}</span>}
        </span>
      ),
    },
    {
      key: "badges",
      header: t("squad.headers.badges"),
      compact: true,
      render: (r) => <RiderBadges badges={[
        isRiderInjured(r.injured_until) && "injured",
        contractExpiringBadgeKey(r, activeSeasonNumber),
        listedIds.has(r.id) && "listed",
      ]} />,
    },
    {
      key: "contract",
      header: t("squad.headers.contract"),
      sortKey: "contract_end_season",
      compact: true,
      render: (r) => (
        <span className="text-cz-2 whitespace-nowrap">
          {r.contract_end_season != null ? t("squad.headers.contractUntil", { season: r.contract_end_season }) : "—"}
        </span>
      ),
    },
    // #5917: samme salgsflow som rytterprofilen (TransferListButton). Knappen
    // åbner profilen med formularen fremme; en listet rytter får "Ret salg".
    {
      key: "action",
      header: t("squad.headers.action"),
      compact: true,
      render: (r) => (
        <button type="button" data-testid={`youth-sell-${r.id}`}
          title={tAcademy("youthSell.title")}
          onClick={(e) => { e.stopPropagation(); navigate(`/riders/${r.id}?sell=1`); }}
          className="px-2 sm:px-3 py-1 min-h-[44px] sm:min-h-[30px] bg-cz-subtle text-cz-2 hover:text-cz-1 rounded text-xs transition-all border border-cz-border whitespace-normal sm:whitespace-nowrap">
          {listedIds.has(r.id) ? tAcademy("youthSell.edit") : tAcademy("youthSell.sell")}
        </button>
      ),
    },
  ];

  // Evne-tilstand som på My Team: navn + rating + type + de 15 evner.
  const pick = (key: string) => overviewColumns.filter((c) => c.key === key);
  const columns = tableMode === "abilities"
    ? [...pick("name"), ...pick("rating"), ...pick("type"), ...abilityColumns]
    : overviewColumns;

  return (
    <DataTable
      label={label}
      columns={columns}
      rows={rows}
      rowKey={(r) => r.id}
      mobileDefaults={tableMode === "abilities" ? ABILITY_MODE_MOBILE_DEFAULTS : (prognosisOn ? MOBILE_DEFAULTS_POTENTIAL : MOBILE_DEFAULTS)}
      dense
      rowProps={(r) => ({ onClick: () => navigate(`/riders/${r.id}`), className: "cursor-pointer" })}
      sort={sort}
      sortDir={sortDir}
      onSort={handleSort}
      // #8278 (rettelse 13): DataTable lægger tilstanden i toolbaren på desktop og
      // forrest i chip-rækken på mobil, så den ikke fylder sin egen række.
      viewModes={{
        label: t("squad.mode.ariaLabel"),
        value: tableMode,
        onChange: (next: string) => setTableMode(next as TableMode),
        options: [
          { value: "overview", label: t("squad.mode.overview") },
          { value: "abilities", label: t("squad.mode.abilities") },
        ],
      }}
      count={t("squad.count", { count: rows.length })}
    />
  );
}
