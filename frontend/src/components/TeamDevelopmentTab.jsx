import AcademyPrognosisCell from "./rider/AcademyPrognosisCell";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import RiderLink from "./RiderLink";
import { useIsMobileViewport } from "../hooks/useMediaQuery.ts";
import RiderTypeBadge from "./rider/RiderTypeBadge";
import { statPlateStyle } from "../lib/statColor";
import { riderOverallRating } from "../lib/riderRating";
import { useTypeColumnLabel } from "../lib/useTypeColumnLabel.ts";
import { WithBestRole } from "./rider/BestRoleTag.jsx";
import PotentialRoleBox from "./rider/PotentialRoleBox";
import { potentialFromEstimate } from "../lib/potentialDisplay6853";
import { potentialViewOf, prognosisViewOf, prognosisViewValue } from "../lib/potentialEstimateDisplay";
import PotentialEstimate, { PrognosisValue } from "./rider/PotentialEstimate";
import { getRiderAge } from "../lib/riderAge";
import { cycleSortState } from "../lib/riderSort";
import { compareDevRows } from "../lib/teamDevelopmentSort.js";
import { scoutSortValue } from "../lib/scouting.js";
import PotentialBandValue from "./rider/PotentialBandValue";
import { DataTable, EmptyState, BikeIcon } from "./ui";

// #3979/#3721 (ejer-beslutning 19/8, "Begge, A foerst" superseded samme
// eftermiddag af "bundles med #3798, en stor opdatering") — holdsidens LETTE
// udviklings-tabel. Variant B fra mockuppen: rating (nu) ved siden af
// prognose ("lo-hi", #3746), sortérbar, INGEN pace-kolonne (#3564 er
// ikke bygget endnu — se issuets kommentar 19/8 15:17).
//
// Data genbruges 1:1 fra useScouting() (samme hook som ScoutablePotentiale/
// SquadTab bruger) — ingen nyt endpoint, ingen ny hente-logik. Estimatet
// leverer { now, prog:{lo,hi} } for egne ryttere (isOwn ⇒ maxLevel,
// backend/routes/api.js's POST /api/scouting/estimates). Ryttere uden bånd
// (defensiv gren — mangler primary_type/evne-data, se ScoutablePotentiale.jsx's
// samme fallback) viser rating alene + "no forecast yet" i muted, INGEN
// tankestreg i selve teksten. Ejer 9/11 (#7932): rytteres lofter vises ikke,
// så tabellen har ingen Loft-kolonne.
//
// `riders` = holdets NUVÆRENDE senior+akademi-trup (TeamPage.jsx's
// `currentRiders`, samme array SquadTab/TeamStatsTab allerede får).
export default function TeamDevelopmentTab({ riders, scouting, seasonYear }) {
  const mobile = useIsMobileViewport();
  const { t } = useTranslation("team");
  const { t: tRiders } = useTranslation("riders"); // #8523
  const typeColumnLabel = useTypeColumnLabel(); // #5435
  const navigate = useNavigate();
  const [sort, setSort] = useState("_potentialSort");
  const [sortDir, setSortDir] = useState("desc");

  const riderIds = riders.map((r) => r.id);
  const riderIdsKey = riderIds.join(",");

  // Samme batched request-mønster som ScoutablePotentiale (useScouting.js's
  // requestEstimates dedupliker + batcher selv) — men denne tabel renderer
  // ikke ScoutablePotentiale pr. række (egen lo-hi-visning), så den skal
  // selv bede om estimaterne for hele truppen når fanen mountes.
  useEffect(() => {
    if (riderIds.length > 0) scouting.requestEstimates(riderIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- riderIdsKey er den stabile streng-proxy for riderIds (nyt array-ref hver render); scouting-context'et er stabilt
  }, [riderIdsKey]);

  function handleSort(key) {
    const next = cycleSortState({ sort, dir: sortDir }, key);
    setSort(next.sort);
    setSortDir(next.dir);
  }

  // Dekorerer rækkerne med de sammenlignelige tal (samme princip som SquadTab's
  // _ovr/_scoutMid) — DataTable/sortComparatoren kender ikke selv til estimate-
  // objektets form.
  const decorated = useMemo(() => riders.map((r) => {
    const ovr = riderOverallRating(r);
    const estimate = scouting.estimateFor(r.id);
    // undefined = ikke hentet endnu, null = intet potentiale, hidden = skjult
    // (defensivt her — egne ryttere er altid isOwn/maxLevel server-side).
    const academyPrognosis = estimate?.academyPrognosis;
    const band = academyPrognosis ? academyPrognosis.band : (estimate && !estimate.hidden ? (estimate.prog ?? estimate.ceil) : null);
    const hasBand = Boolean(band && Number.isFinite(band.lo) && Number.isFinite(band.hi));
    const estimateView = potentialViewOf(estimate); // #6110: tal + ord afløser båndet
    return {
      ...r,
      _age: getRiderAge(r.birthdate, seasonYear),
      _ovr: Number.isFinite(ovr) ? ovr : null,
      _academyPrognosis: academyPrognosis,
      _band: hasBand ? band : null,
      _potential: potentialFromEstimate(estimate), // #6853: rolle + typeboks
      _estimateView: estimateView,
      _prognosisView: prognosisViewOf(estimate), // #8523: samlet prognose, kun egne ryttere
      _prognosisValue: prognosisViewValue(prognosisViewOf(estimate)),
      // #9132 (ejer 4/12): Potentiale sorterer som Trup, på det viste tal (båndets midte).
      _potentialSort: scoutSortValue(estimate),
    };
  }), [riders, scouting, seasonYear]);

  const rows = useMemo(() => {
    const result = [...decorated];
    result.sort((a, b) => compareDevRows(a, b, sort, sortDir));
    return result;
  }, [decorated, sort, sortDir]);

  const estimateMode = decorated.some((r) => r._estimateView);
  const prognosisMode = estimateMode && decorated.some((r) => r._prognosisView);
  const projectedHeader = estimateMode
    ? <span title={tRiders("potentialNumber.potentialTitle")}>{t("rider:profile.scouting.potentialLabel")}</span>
    : <span title={t("development.headers.projectedTitle")}>{t("development.headers.projected")}</span>;
  const columns = [
    {
      key: "name",
      header: t("squad.headers.rider"),
      sticky: true,
      sortKey: "firstname",
      render: (r) => (
        <RiderLink id={r.id} stopPropagation className="text-cz-1 hover:text-cz-accent-t transition-colors">
          {r.firstname} {r.lastname}
        </RiderLink>
      ),
    },
    {
      key: "age",
      header: t("squad.headers.age"),
      sortKey: "_age",
      numeric: true,
      compact: true,
      fold: true,
      foldValue: (r) => String(r._age ?? "—"),
      render: (r) => <span className="text-cz-2">{r._age ?? "—"}</span>,
    },
    // Tester-feedback 20/8 (#3798): uden typen skal spilleren gætte hvilken
    // rolle prognosen gælder. Samme kanoniske kolonne som SquadTab
    // (ejer 25/7: typen står ALTID i sin egen kolonne, aldrig i navnecellen).
    {
      key: "type",
      header: typeColumnLabel,
      sortKey: "primary_type",
      compact: true,
      render: (r) => <RiderTypeBadge primaryType={r.primary_type} secondaryType={r.secondary_type} appearance={mobile ? "badge" : "text"} stacked={mobile} wrap={!mobile} className={mobile ? "" : "leading-tight"} />,
    },
    {
      key: "rating",
      header: <span title={t("squad.headers.ratingTitle")}>{t("squad.headers.rating")}</span>,
      sortKey: "_ovr",
      numeric: true,
      compact: true,
      // #5435: bedste rolle nu ved tallet når kontakten er tændt.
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
      key: "projected",
      header: projectedHeader,
      sortKey: "_potentialSort",
      numeric: true,
      compact: true,
      render: (r) => (r._estimateView ? <PotentialEstimate view={r._estimateView} /> : r._academyPrognosis ? <AcademyPrognosisCell prognosis={r._academyPrognosis} /> : r._band ? (
        // #9132 (ejer 4/12): ét tal (midten) som Trup; båndet står i tooltip'en.
        <PotentialBandValue
          lo={r._band.lo}
          hi={r._band.hi}
          after={r._potential?.showRole ? <PotentialRoleBox role={r._potential.role} lo={r._potential.lo} hi={r._potential.hi} /> : null}
        />
      ) : (
        <span className="text-cz-3 text-xs whitespace-nowrap">{t("development.noForecast")}</span>
      )),
    },
    // #8523: den samlede prognose ved siden af skønnet, regnet af serveren ud fra de seneste 30 dages fart.
    ...(prognosisMode ? [{
      key: "prognosis",
      header: <span title={tRiders("potentialNumber.prognosisTitle")}>{tRiders("potentialNumber.prognosis")}</span>,
      sortKey: "_prognosisValue",
      numeric: true,
      compact: true,
      render: (r) => (r._prognosisView ? <PrognosisValue view={r._prognosisView} /> : <span className="text-cz-3">—</span>),
    }] : []),
  ];

  if (riders.length === 0) {
    return (
      <EmptyState
        icon={<BikeIcon size={26} aria-hidden="true" />}
        title={t("squad.emptyState")}
        description={t("squad.emptyStateBody")}
      />
    );
  }

  return (
    <DataTable
      label={t("tabs.development")}
      columns={columns}
      rows={rows}
      rowKey={(r) => r.id}
      /* D-047 (#5102): udvikling handler om nu og forventet. */
      mobileDefaults={["rating", "projected", "type"]}
      dense
      rowProps={(r) => ({ onClick: () => navigate(`/riders/${r.id}`), className: "cursor-pointer" })}
      sort={sort}
      sortDir={sortDir}
      onSort={handleSort}
      count={t("squad.count", { count: rows.length })}
    />
  );
}
