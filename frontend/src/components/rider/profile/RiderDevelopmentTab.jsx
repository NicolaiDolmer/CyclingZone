// RiderDevelopmentTab — Udvikling-fanen (#2000 stykke 5).
//
// Registreret udvikling fra ÆGTE data: rating pr. ryttertype over tid (evne-
// vektor-snapshots fra GET /api/riders/:id/development, rating via rating-SSOT'en
// riderRating.js), registreret vækst denne sæson og en træningsdrevet
// udviklingslog (training_day_runs via useTrainingHistory — kun egne ryttere,
// fremmede ser en forklaring, spejler designets scouting-skjul).
//
// MÅL-PROJEKTION (#2100, copy opdateret #3746): stiplet projektion mod den
// FLADE rolle-tag (samme tag for alle i rollen, trin 7) + skraveret bånd +
// "til målet"/"alder ved målet" kommer FUZZY fra backend (GET /riders/:id/
// development-projection). Feltnavnene i koden (ceil/ceilingRows/atCeiling
// osv.) er BEVIDST uændrede — endpointet er ikke konverteret til prognose-
// motoren (det bruger stadig buildTypeCeilingBands/projectCeilingBand mod det
// absolutte rolle-tag, ikke det potentiale-drevne trænings-bånd resten af
// scouting-fladen nu viser); kun den spillervendte COPY er skiftet væk fra
// "loft"-sprog, så de to flader ikke modsiger hinanden i ordvalg. Projektionen
// bygger KUN på nu-rating + det maskerede rolle-tag-bånd + den offentlige
// alderskurve → aldrig invertérbar til det server-skjulte potentiale (#1162).
// hidden/capsMissing (rival uden scouting, eller manglende caps) → fald tilbage til den
// rene registrerede kurve. Se backend/lib/developmentProjection.js + developmentReport.js.
//
// Token-only (ingen rå hex — chart-serier bruger den delte token-palette,
// slot-farver chart-1/chart-2 = prototypens blå/violet 1:1); SVG bruger CSS-vars
// + literal Inter Tight-stack (der findes ingen --font-data CSS-var). Dark mode
// via tokens. Bevidst afvigelse fra prototypen: y-akse-tal + gridlinjer er
// tilføjet (prototypen har ingen), fordi kurverne er datadrevne uden fast
// loft-reference — uden skala-tal er ratingniveauet ulæseligt.

import { useTranslation } from "react-i18next";
import {
  dedupeSnapshots, pickChartTypeKeys, typeSeries, seasonSegments,
  seasonDelta, seasonAbilityGains, seasonAbilityFalls, dominantPlan, gainDayCount, ceilingOutlookKey,
} from "../../../lib/developmentReport.js";
import { riderHistoryFromRuns } from "../../../lib/trainingReport.js";
import { HISTORY_DAYS } from "../../../lib/useTrainingHistory.js";
import { chartColor } from "../../../lib/chartPalette.js";
import { formatDate } from "../../../lib/intl.js";
import { SkeletonLines } from "../../ui/Skeleton.jsx";
import ErrorState from "../../ui/ErrorState.jsx";
import Button from "../../ui/Button.jsx";
import PotentialEstimate, { PotentialLabel, PrognosisValue } from "../PotentialEstimate";
import { potentialViewOf, prognosisLabelKey, prognosisViewOf } from "../../../lib/potentialEstimateDisplay";
import { useDevelopmentXpEnabled } from "../../../lib/developmentXpFlag.ts"; // #8476
import { latestReceiptRun, reportRowsByRider, receiptGainDay, abilityReceipt } from "../../../lib/trainingReport.js";
import { ABILITY_CATEGORIES } from "../../../lib/abilities.js";
import { copenhagenDayKey } from "../../../lib/raceCentre.js";
import { dayXpByAbility, riderXpBars, withXpLines } from "../../../lib/xpAbilityLine.ts"; // #8540
import AbilityReceiptRow, { AbilityReceiptHeader } from "../../training/AbilityReceiptRow.jsx";
import { useState } from "react";
import { SENTENCE_CASE } from "../../ui/sentenceCase.ts"; // #8816

const DATA_FONT = '"Inter Tight", "Inter Tight Fallback", system-ui, sans-serif';

// Chart-geometri — spejler handoff-prototypens viewBox/ankre (300×172; solid
// linjer, primærtype fremhævet med tykkere streg + markør ved nu-punktet).
const VB = { w: 300, h: 172, x0: 36, x1: 290, y0: 26, y1: 140 };

const fmtSigned = (n) => (n > 0 ? `+${n}` : `${n}`);

// Projektion aktiv? Kun når backend leverer et bånd (egen rytter, eller scoutet rival
// med caps). hidden/capsMissing → fald tilbage til den rene registrerede kurve (#2100).
function projectionActive(projection) {
  return Boolean(
    projection && !projection.hidden && !projection.capsMissing &&
    Array.isArray(projection.band) && projection.band.length > 1 &&
    projection.ceil && typeof projection.ceil.lo === "number",
  );
}

// ── Chart-kort: rating pr. type over tid + fuzzy loft-projektion (#2100) ────────────
function ChartCard({ snapshots, chartTypes, projection, t }) {
  const seriesByKey = chartTypes.map((tp) => ({ ...tp, points: typeSeries(snapshots, tp.key) }));
  const segments = seasonSegments(snapshots);
  const currentSeason = segments.length > 0 ? segments[segments.length - 1].season : null;
  const hasProj = projectionActive(projection);
  // #8523: med tændt flag tegnes kun den registrerede kurve. Den gamle kurve mod
  // skønnet er væk; prognosen står som ét tal i Vækst-kortet.
  const hasFuture = hasProj;
  const primaryColor = chartTypes[0]?.color ?? "rgb(var(--accent-t))";

  // X: registreret historik (dato-skaleret — index-baseret x ville lyve om hældningen,
  // fordi daily-snapshots kun skrives på gevinst-dage) fylder venstre del; når en
  // projektion findes reserveres højre ~44% til de fremtidige sæsoner.
  const xNow = hasFuture ? VB.x0 + 0.56 * (VB.x1 - VB.x0) : VB.x1;
  const ts = snapshots.map((s) => Date.parse(s.snapshot_date));
  const tMin = Math.min(...ts), tMax = Math.max(...ts);
  const xAt = (i) => (tMax === tMin
    ? (VB.x0 + xNow) / 2
    : VB.x0 + ((ts[i] - tMin) / (tMax - tMin)) * (xNow - VB.x0));
  const H = hasProj ? projection.band.length - 1 : 0; // fremtidige sæsoner (band[0] = nu)
  const xProj = (s) => (H === 0 ? xNow : xNow + (s / H) * (VB.x1 - xNow));

  // Y: lineær rating-skala med luft, klampet til [0,99]. Domænet skal rumme både den
  // registrerede kurve OG projektions-båndet + loft-zonen.
  // #3666: gulvet er 0, ikke 1. På den nye skala er 0 en rating der findes, og en
  // akse der starter i 1 ville skubbe den nederste linje op fra sin egen bund.
  const projVals = hasProj
    ? projection.band.flatMap((p) => [p.lo, p.hi]).concat([projection.ceil.lo, projection.ceil.hi])
    : [];
  const allRatings = seriesByKey.flatMap((s) => s.points.map((p) => p.rating)).concat(projVals);
  const lo = Math.max(0, Math.min(...allRatings) - 4);
  const hi = Math.min(99, Math.max(...allRatings) + 4);
  const span = Math.max(1, hi - lo);
  const yAt = (r) => VB.y1 - ((r - lo) / span) * (VB.y1 - VB.y0);
  const gridVals = [...new Set([lo, Math.round((lo + hi) / 2), hi])];

  const single = snapshots.length === 1;
  const lastIdx = snapshots.length - 1;

  // Projektions-geometri (kun når aktiv): skraveret bånd (lo/hi-areal), stiplet
  // center-linje og loft-zone i højre kant.
  let bandArea = "", centerLine = "", ceilTop = 0, ceilBot = 0;
  if (hasProj) {
    const top = projection.band.map((p) => `${xProj(p.season).toFixed(1)},${yAt(p.hi).toFixed(1)}`);
    const bot = projection.band.map((p) => `${xProj(p.season).toFixed(1)},${yAt(p.lo).toFixed(1)}`).reverse();
    bandArea = [...top, ...bot].join(" ");
    centerLine = projection.band
      .map((p) => `${xProj(p.season).toFixed(1)},${yAt((p.lo + p.hi) / 2).toFixed(1)}`)
      .join(" ");
    ceilTop = yAt(projection.ceil.hi);
    ceilBot = yAt(projection.ceil.lo);
  }

  return (
    <div className="bg-cz-card border border-cz-border rounded-cz py-[15px] px-[17px]">
      <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0 mb-1.5">
        {t("profile.development.chart.title")}
      </h3>
      <svg viewBox={`0 0 ${VB.w} ${VB.h}`} className="block w-full h-auto" aria-hidden="true">
        {gridVals.map((g) => (
          <g key={`g-${g}`}>
            <line x1={VB.x0} y1={yAt(g).toFixed(1)} x2={VB.x1} y2={yAt(g).toFixed(1)} stroke="var(--border)" strokeWidth="1" strokeDasharray="2 3" opacity="0.7" />
            <text x={VB.x0 - 4} y={(yAt(g) + 3).toFixed(1)} fontSize="10" fill="var(--text-3)" fontFamily={DATA_FONT} textAnchor="end">{g}</text>
          </g>
        ))}
        <line x1={VB.x0} y1={VB.y1} x2={VB.x1} y2={VB.y1} stroke="var(--border)" strokeWidth="1" />

        {/* Loft-zone + projektions-bånd (bag serierne). */}
        {hasProj && (
          <g>
            <rect
              x={xNow.toFixed(1)} y={Math.min(ceilTop, ceilBot).toFixed(1)}
              width={(VB.x1 - xNow).toFixed(1)} height={Math.max(1, Math.abs(ceilBot - ceilTop)).toFixed(1)}
              fill={primaryColor} opacity="0.13"
            />
            <text x={(VB.x1 - 1).toFixed(1)} y={(Math.min(ceilTop, ceilBot) - 2).toFixed(1)} fontSize="10" fill={primaryColor} fontFamily={DATA_FONT} textAnchor="end" opacity="0.9">
              {t("profile.development.projection.ceilingLabel")}
            </text>
            <polygon points={bandArea} fill={primaryColor} opacity="0.1" />
            <polyline points={centerLine} fill="none" stroke={primaryColor} strokeWidth="1.6" strokeDasharray="3 2.5" opacity="0.85" />
          </g>
        )}

        {/* "Nu"-skillelinje. */}
        {hasFuture && (
          <g>
            <line x1={xNow.toFixed(1)} y1={VB.y0 - 2} x2={xNow.toFixed(1)} y2={VB.y1} stroke="var(--border)" strokeWidth="1" />
            <text x={(xNow + 2).toFixed(1)} y={(VB.y0 + 4).toFixed(1)} fontSize="10" fill="var(--text-3)" fontFamily={DATA_FONT} textAnchor="start">
              {t("profile.development.projection.now")}
            </text>
          </g>
        )}

        {/* Sæson-grænser (lodret stiplet) + sæson-labels centreret pr. segment. */}
        {segments.map((seg, i) => {
          const cx = (xAt(seg.startIndex) + xAt(seg.endIndex)) / 2;
          const isCurrent = seg.season === currentSeason && i === segments.length - 1;
          const label = seg.season == null
            ? "–"
            : isCurrent
              ? t("profile.development.chart.seasonNow", { n: seg.season })
              : t("profile.development.chart.season", { n: seg.season });
          return (
            <g key={`seg-${seg.season}-${seg.startIndex}`}>
              {i > 0 && (
                <line x1={xAt(seg.startIndex).toFixed(1)} y1={VB.y0 - 2} x2={xAt(seg.startIndex).toFixed(1)} y2={VB.y1} stroke="var(--border)" strokeWidth="1" strokeDasharray="2 3" opacity="0.7" />
              )}
              <text x={cx.toFixed(1)} y="155" fontSize="10" fill={isCurrent ? "var(--text-1)" : "var(--text-3)"} fontFamily={DATA_FONT} textAnchor="middle">{label}</text>
            </g>
          );
        })}

        {/* Serier: øvrige typer først, primærtypen sidst/øverst (tykkere + markør). */}
        {[...seriesByKey].reverse().map((s, ri) => {
          const isPrimary = ri === seriesByKey.length - 1;
          const pts = s.points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.rating).toFixed(1)}`).join(" ");
          return (
            <g key={s.key}>
              {!single && <polyline points={pts} fill="none" stroke={s.color} strokeWidth={isPrimary ? 2.4 : 2} />}
              {(single || isPrimary) && (
                <circle cx={xAt(lastIdx).toFixed(1)} cy={yAt(s.points[lastIdx].rating).toFixed(1)} r="3" fill={s.color} />
              )}
            </g>
          );
        })}

        <text x={(VB.x0 + VB.x1) / 2} y="168" fontSize="10" fill="var(--text-3)" fontFamily={DATA_FONT} textAnchor="middle">
          {t(hasProj ? "profile.development.projection.caption" : "profile.development.chart.caption")}
        </text>
      </svg>
      <div className="flex gap-3.5 flex-wrap mt-2">
        {seriesByKey.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5 text-2xs text-cz-2">
            <span className="w-3.5 h-[3px] rounded-sm" style={{ backgroundColor: s.color }} aria-hidden="true" />
            {s.label}
          </span>
        ))}
        {hasProj && (
          <span className="inline-flex items-center gap-1.5 text-2xs text-cz-2">
            <span className="w-3.5 h-[3px] rounded-sm border-t-2 border-dashed" style={{ borderColor: primaryColor }} aria-hidden="true" />
            {t("profile.development.projection.legend")}
          </span>
        )}
      </div>
    </div>
  );
}

// Formatér et sæson-/alders-interval fra projektions-timingen (#2100). Loftet leveres
// altid som et BÅND (aldrig et eksakt tal) — copy afspejler det.
function rangeText(lo, hi, t, keys) {
  if (lo == null && hi == null) return null;
  if (lo === 0) return t(keys.atCeiling);         // allerede ved loftet
  if (hi == null) return t(keys.open, { lo });    // "~{lo}+"
  if (lo === hi) return t(keys.single, { n: lo });
  return t(keys.range, { lo, hi });
}

// Loft-rækker til Vækst-kortet: "Til loft ~X–Y sæsoner" + "Alder ved loft ~X–Y".
// Returnerer [] når der ingen meningsfuld projektion er (skjult/mangler/efter peak).
function ceilingRows(projection, t) {
  if (!projectionActive(projection)) return [];
  if (!projection.timing) {
    // Ingen ren "til loft"-ETA inden for display-vinduet: enten efter peak (i
    // tilbagegang), reelt tæt på loftet men plateauende, ELLER bare en lang
    // udviklingshorisont (stort gab, uden for de 6 viste sæsoner). Disse tre må
    // ikke få samme tekst — "approaching ceiling" er kun sand i det midterste
    // tilfælde (#2645 Del A: 29-evne/90+-loft blev fejlagtigt vist som "approaching").
    const value = t(`profile.development.projection.${ceilingOutlookKey(projection)}`);
    return [{ label: t("profile.development.projection.outlook"), value, cls: "text-cz-2" }];
  }
  const { seasons, ageAt } = projection.timing;
  const rows = [];
  const toCeiling = rangeText(seasons.lo, seasons.hi, t, {
    atCeiling: "profile.development.projection.atCeiling",
    open: "profile.development.projection.seasonsOpen",
    single: "profile.development.projection.seasonsSingle",
    range: "profile.development.projection.seasonsRange",
  });
  if (toCeiling) rows.push({ label: t("profile.development.projection.toCeiling"), value: toCeiling, cls: "text-cz-1" });
  if (seasons.lo !== 0) {
    const ageText = rangeText(ageAt.lo, ageAt.hi, t, {
      atCeiling: "profile.development.projection.atCeiling",
      open: "profile.development.projection.ageOpen",
      single: "profile.development.projection.ageSingle",
      range: "profile.development.projection.ageRange",
    });
    if (ageText) rows.push({ label: t("profile.development.projection.ageAtCeiling"), value: ageText, cls: "text-cz-1" });
  }
  return rows;
}

// ── Vækst denne sæson ────────────────────────────────────────────────────────────
// #8523: `estimate` er serverens svar uden XP-filteret. Med tændt flag bærer det
// potentialet (tal + ord) og, for egne ryttere, den samlede prognose. Uden flaget
// findes felterne ikke, og kortet er præcis som før.
function GrowthCard({ primaryLabel, growth, totalPoints, trackedSince, projection, estimate, showPoints = true, t }) {
  const estimateView = potentialViewOf(estimate);
  const prognosisView = prognosisViewOf(estimate);
  const rows = [
    {
      label: t("profile.development.growth.typeRating", { type: primaryLabel }),
      value: growth ? t("profile.development.growth.thisSeason", { delta: fmtSigned(growth.delta) }) : "—",
      cls: growth && growth.delta > 0 ? "text-cz-success" : "text-cz-1",
    },
    // #8540: med XP-linjer på siden (AbilityXpCard) står evne-point pr. evne dér.
    ...(showPoints
      ? [{
        label: t("profile.development.growth.abilityPoints"),
        value: fmtSigned(totalPoints),
        cls: totalPoints > 0 ? "text-cz-success" : "text-cz-1",
      }]
      : []),
    {
      label: t("profile.development.growth.trackedSince"),
      value: trackedSince ? formatDate(trackedSince, null, { day: "numeric", month: "short" }) : "—",
      cls: "text-cz-1",
    },
    ...ceilingRows(projection, t),
    // #6110: tal + ord erstatter "til målet"-rækkerne, når serveren sender skønnet.
    ...(estimateView
      ? [{ id: "potential", label: <PotentialLabel />, value: <PotentialEstimate view={estimateView} />, cls: "font-normal" }]
      : []),
    // #8523: den samlede prognose (kun egne ryttere).
    ...(prognosisView
      ? [{ label: t(prognosisLabelKey(prognosisView)), value: <PrognosisValue view={prognosisView} />, cls: "font-normal" }]
      : []),
  ];
  return (
    <div className="bg-cz-card border border-cz-border rounded-cz py-[15px] px-[17px]">
      <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0 mb-[9px]">
        {t("profile.development.growth.title")}
      </h3>
      <div className="flex flex-col gap-[9px]">
        {rows.map((r) => (
          <div key={r.id ?? r.label} className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] text-cz-2">{r.label}</span>
            <span className={`font-mono tabular-nums font-bold text-[13px] ${r.cls}`}>{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── XP pr. evne (#8540) ──────────────────────────────────────────────────────────
// Samme linjer som Træning-fanens kvittering: nu-værdi, point denne sæson og vejen til
// næste point som "x / y XP" på den neutrale XP-bjælke. Rækkerne er AbilityReceiptRow
// og withXpLines, ikke en ny visning. Sæsontallet kommer fra de registrerede snapshots,
// så det er det samme tal som Vækst-kortet.
function AbilityXpCard({ rider, xpBars, seasonGainsByAbility, trainingHistory, historyState, todayRun, t }) {
  const [nowMs] = useState(() => Date.now());
  // #8389: uden dagens kørsel kommer "Seneste" fra historikken. Mens den hentes, eller
  // når den fejlede, er kolonnen ukendt, og en tom kolonne ville ligne "ingen træning".
  const historyNeeded = todayRun == null && historyState !== "ready";
  const receiptRun = latestReceiptRun(todayRun, trainingHistory?.runs);
  const runRow = reportRowsByRider(receiptRun)[rider.id] ?? null;
  const dayRow = runRow?.trained_now ?? runRow;
  const gainDay = receiptGainDay(receiptRun?.tick_date, copenhagenDayKey(nowMs));
  const rows = Object.fromEntries(
    withXpLines(
      abilityReceipt(ABILITY_CATEGORIES.flatMap((c) => c.keys), {
        abilities: rider.abilities,
        seasonGains: seasonGainsByAbility,
        gainDay,
      }),
      xpBars,
      dayXpByAbility(dayRow?.activities ?? runRow?.activities),
    ).map((row) => [row.ability, row]),
  );
  if (historyNeeded) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz py-[15px] px-[17px]" data-testid="development-xp-abilities-card">
        <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0 mb-[11px]">
          {t("profile.development.xp.title")}
        </h3>
        <TrainingHistoryPending state={historyState} onRetry={trainingHistory?.refresh} lines={4} t={t} />
      </div>
    );
  }
  return (
    <div className="bg-cz-card border border-cz-border rounded-cz py-[15px] px-[17px]" data-testid="development-xp-abilities-card">
      <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0 mb-[11px]">
        {t("profile.development.xp.title")}
      </h3>
      {/* Med sæson-kolonnen er en linje bredere end en tredjedel af kortet: to spalter, de
          to korte kategorier stablet i den ene, så ingen "Seneste"-kolonne klippes. */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-[18px] gap-y-[13px] items-start">
        {[ABILITY_CATEGORIES.slice(0, 1), ABILITY_CATEGORIES.slice(1)].map((group) => (
          <div key={group[0].key} className="flex flex-col gap-[13px] min-w-0">
            {group.map((cat) => (
              <div key={cat.key} className="min-w-0">
                <span className={`font-mono text-3xs font-bold uppercase tracking-widest text-cz-3 ${SENTENCE_CASE}`}>
                  {t(`stats.categories.${cat.key}`)}
                </span>
                <div className="mt-[5px]">
                  <AbilityReceiptHeader xp season />
                  {cat.keys.map((key) => (
                    <AbilityReceiptRow key={key} row={rows[key]} season />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Læsning (hairline-kort; venstre-bjælken fjernet, TASTE §3, #8069) ──────────────────────────────────────────────────
function ReadingCard({ viewer, growth, primaryLabel, t }) {
  const rising = Boolean(growth && growth.delta > 0);
  const key = `profile.development.reading.${viewer === "own" ? "own" : "scouting"}.${rising ? "rising" : "flat"}`;
  return (
    <div className="bg-cz-card border border-cz-border rounded-cz py-[15px] px-[17px]">
      <span className={`font-mono text-3xs font-bold uppercase tracking-[0.12em] text-cz-accent-t ${SENTENCE_CASE}`}>
        {t("profile.development.reading.title")}
      </span>
      <p className="mt-[7px] mb-0 text-[12.5px] text-cz-2 leading-[1.55]">
        {t(key, { delta: fmtSigned(growth?.delta ?? 0), type: primaryLabel })}
      </p>
    </div>
  );
}

// ── Træningshistorik undervejs eller fejlet (#8389) ───────────────────────────────
// Rytterprofilen henter først historikken, når fanen åbnes. Indtil svaret er der, vises
// indlæsning for netop de dele, der bygger på den; et fejlet svar er en fejl med
// "Prøv igen". Ingen af dem må ligne et målt "ingen træning".
function TrainingHistoryPending({ state, onRetry, lines = 1, t }) {
  if (state === "error") {
    return (
      <div role="alert" className="flex items-center gap-2 flex-wrap text-2xs text-cz-2">
        <span>{t("profile.development.log.trainingLoadError")}</span>
        {onRetry ? <Button variant="secondary" size="sm" onClick={() => onRetry()}>{t("page.retry")}</Button> : null}
      </div>
    );
  }
  return (
    <div role="status" aria-label={t("profile.training.loading")} className={lines > 1 ? "w-full" : "w-[180px]"}>
      <SkeletonLines lines={lines} />
    </div>
  );
}

// ── Udviklingslog ────────────────────────────────────────────────────────────────
function LogCard({ viewer, entries, historyState, onRetryHistory, t }) {
  const { t: tTraining } = useTranslation("training");
  return (
    <div className="bg-cz-card border border-cz-border rounded-cz py-[15px] px-[17px]">
      <div className="flex items-baseline justify-between gap-2 flex-wrap mb-0.5">
        <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0">
          {t("profile.development.log.title")}
        </h3>
        <span className="text-3xs text-cz-3">{t("profile.development.log.hint")}</span>
      </div>

      {viewer !== "own" ? (
        <p className="text-[12px] text-cz-2 leading-normal pt-2">{t("profile.development.log.scoutingHidden")}</p>
      ) : (
        entries.map((e, i) => (
          <div key={`${e.season}-${i}`} className={`py-[11px] ${i === 0 ? "" : "border-t border-cz-border"}`}>
            <div className="flex items-center gap-[9px] flex-wrap min-w-0">
              <span className="font-bold text-[12.5px] text-cz-1 min-w-[130px]">
                {e.isCurrent
                  ? t("profile.development.log.seasonNow", { n: e.season })
                  : t("season.row", { n: e.season })}
              </span>
              {e.plan && !(e.isCurrent && historyState !== "ready") && (
                <span className="inline-flex items-center font-mono text-3xs font-bold tracking-[0.03em] px-2 py-[2px] rounded-full bg-cz-accent/12 text-cz-accent-t">
                  {t(`profile.training.focus.${e.plan.focus}`)}
                  {e.plan.intensity ? ` · ${t(`training.intensity_${e.plan.intensity}`)}` : ""}
                </span>
              )}
              <span className={`font-mono tabular-nums text-[12px] font-bold ${e.delta > 0 ? "text-cz-success" : "text-cz-3"}`}>
                {t("profile.development.log.delta", { delta: fmtSigned(e.delta) })}
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap mt-[7px]">
              {e.gains.map((g) => (
                <span key={g.ability} className="inline-flex items-center gap-[5px] text-2xs px-2 py-[2px] rounded-full bg-cz-subtle border border-cz-border text-cz-1">
                  {t(`racePreview.derived.${g.ability}`)}
                  <b className="font-mono tabular-nums text-cz-success">+{g.delta}</b>
                </span>
              ))}
              {e.falls.map((f, n) => (
                <span key={`${f.ability}-${n}`} className="inline-flex items-center text-2xs px-2 py-[2px] rounded-full bg-cz-subtle border border-cz-border tabular-nums text-cz-danger">
                  {tTraining("gainJump", { from: f.from, to: f.to, ability: t(`racePreview.derived.${f.ability}`) })}
                </span>
              ))}
              {e.isCurrent && historyState !== "ready" ? (
                <TrainingHistoryPending state={historyState} onRetry={onRetryHistory} t={t} />
              ) : (
                <span className="text-2xs text-cz-3">
                  {e.gainDays > 0
                    ? t("profile.development.log.note", { days: e.gainDays, window: HISTORY_DAYS })
                    : t("profile.development.log.noTraining")}
                </span>
              )}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

export default function RiderDevelopmentTab({ rider, history = [], onRetry, types = [], trainingHistory, viewer = "own", projection: sentProjection = null, training }) {
  const { t } = useTranslation("rider");
  // #8476: under XP er der intet mål at nå. Grafen viser kun registreret rating, og
  // vækstkortet kun rating, point og "Målt siden": ingen mål-zone, stiplet projektion,
  // "til målet", "alder ved målet" eller udsigt. Serveren må gerne sende felterne.
  const developmentXp = useDevelopmentXpEnabled();
  const projection = developmentXp ? null : sentProjection;

  // null = fetch undervejs: vis loader, ikke en misvisende "ingen udvikling"-
  // påstand (samme mønster som Trænings-fanens loading-gate).
  if (history == null) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5" role="status" aria-label={t("profile.development.loading")}>
        <SkeletonLines lines={4} />
      </div>
    );
  }

  if (!Array.isArray(history)) {
    return (
      <ErrorState
        title={t("profile.development.loadError")}
        action={onRetry ? <Button variant="secondary" size="sm" onClick={() => onRetry()}>{t("page.retry")}</Button> : null}
      />
    );
  }

  const snapshots = dedupeSnapshots(history);
  const typeByKey = Object.fromEntries(types.map((tp) => [tp.key, tp]));
  const chartKeys = snapshots.length > 0
    ? pickChartTypeKeys(snapshots[snapshots.length - 1].abilities, rider?.primary_type ?? null, types.map((tp) => tp.key))
    : [];
  if (chartKeys.length === 0) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5">
        <p className="text-cz-3 text-center py-8">{t("profile.development.empty")}</p>
      </div>
    );
  }

  // Primærtypen fremhæves med accent-guld (design); serie 2/3 farves efter
  // chart-SLOT (chart-1 blå / chart-2 violet = prototypens farver 1:1) frem for
  // type-index — type-index-farver kan kollidere med primærliniens guld.
  const chartTypes = chartKeys.map((key, i) => ({
    key,
    label: typeByKey[key]?.label ?? key,
    color: i === 0 ? "rgb(var(--accent-t))" : chartColor(i - 1),
  }));

  const segments = seasonSegments(snapshots);
  const currentSeason = segments[segments.length - 1].season;
  const primaryLabel = chartTypes[0].label;
  const growth = seasonDelta(snapshots, chartKeys[0], currentSeason);
  const { totalPoints, gains: seasonGains } = seasonAbilityGains(snapshots, currentSeason);
  // #8540: kun egne ryttere under XP; fremmede har ingen XP-linjer at vise.
  const xpBars = developmentXp && viewer === "own" ? riderXpBars(training?.xpBar, rider?.id) : null;
  const seasonGainsByAbility = Object.fromEntries(seasonGains.map((g) => [g.ability, g.delta]));

  // Udviklingslog: én række pr. sæson i data, nyeste først. Fokus-chip + note
  // kun for indeværende sæson (trænings-historikken dækker de seneste 30 dage —
  // at mappe den på ældre sæsoner ville gætte).
  const runEntries = viewer === "own" ? riderHistoryFromRuns(trainingHistory?.runs ?? [], rider?.id) : [];
  // #8389: historikken hentes først, når fanen åbnes. "loading"/"error" må ikke læses
  // som nul træningsdage. Fremmede ryttere bruger den ikke og er altid "ready".
  const historyState = viewer !== "own" ? "ready"
    : trainingHistory?.loading ? "loading"
    : trainingHistory?.error ? "error"
    : "ready";
  const logEntries = [...segments].reverse().filter((seg) => seg.season != null).map((seg) => {
    const isCurrent = seg.season === currentSeason;
    return {
      season: seg.season,
      isCurrent,
      delta: seasonDelta(snapshots, chartKeys[0], seg.season)?.delta ?? 0,
      gains: seasonAbilityGains(snapshots, seg.season).gains.slice(0, 3),
      falls: seasonAbilityFalls(snapshots, seg.season), // #8531
      plan: isCurrent ? dominantPlan(runEntries) : null,
      gainDays: isCurrent ? gainDayCount(runEntries) : 0,
    };
  });

  return (
    <div className="flex flex-col gap-[13px]">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-[13px] items-start">
        <ChartCard snapshots={snapshots} chartTypes={chartTypes} projection={projection} t={t} />
        <div className="flex flex-col gap-[13px] min-w-0">
          <GrowthCard
            primaryLabel={primaryLabel}
            growth={growth}
            totalPoints={totalPoints}
            trackedSince={snapshots[0].snapshot_date}
            projection={projection}
            estimate={sentProjection}
            showPoints={xpBars == null}
            t={t}
          />
          <ReadingCard viewer={viewer} growth={growth} primaryLabel={primaryLabel} t={t} />
        </div>
      </div>
      {xpBars && (
        <AbilityXpCard
          rider={rider}
          xpBars={xpBars}
          seasonGainsByAbility={seasonGainsByAbility}
          trainingHistory={trainingHistory}
          historyState={historyState}
          todayRun={training?.todayRun ?? null}
          t={t}
        />
      )}
      <LogCard viewer={viewer} entries={logEntries} historyState={historyState} onRetryHistory={trainingHistory?.refresh} t={t} />
    </div>
  );
}
