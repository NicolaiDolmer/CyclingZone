import AcademyScoutingPrognosis from "../AcademyScoutingPrognosis";
// RiderScoutingTab — Scouting-fanen på rytterprofilen (#1543 Fase 1).
//
// Viser den server-beregnede scouting-rapport (GET /api/riders/:id/scouting-report):
//   • Scout verdict — klart sprog ("Din spejders vurdering" / "Talentspejder-
//     rapport"), confidence-chip og 4 understøttende faktorer. Ingen jargon.
//   • Prognose pr. ryttertype — nuværende rating + ÉT prognosetal pr. type med et
//     mærke på baren (#6110, ejer 23/11: intet bånd; samme regel som den samlede
//     prognose på kortet).
//   • Røverkøb? — markedsværdi vs. modellens forventede værdi; kun sammenligningen
//     og en one-line read, INGEN verdict-label (design-SSOT).
// Rå potentiale/ability_caps findes ALDRIG i klienten (#1162).

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SearchIcon, CheckIcon } from "../../ui";
import { getSession } from "../../../lib/supabase";
import { apiFetch } from "../../../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { statPlateStyle } from "../../../lib/statColor";
import { useScoutCountdown, scoutReadyClock } from "../../../lib/scoutCountdown";
import { SHARED_KEYS, sharedRequestCache } from "../../../lib/sharedRequestCache.js";
import PotentialEstimate, { CertaintyMeter, PotentialLabel, PrognosisValue } from "../PotentialEstimate";
import { isUntrainedPrognosis, isYearPrognosis, potentialViewOf, prognosisLabelKey, prognosisTitleKey, prognosisViewOf } from "../../../lib/potentialEstimateDisplay";
import I18nReadyGate from "../../I18nReadyGate";
import { SkeletonLines } from "../../ui/Skeleton.jsx";
import { SENTENCE_CASE } from "../../ui/sentenceCase.ts"; // #8816

const API = import.meta.env.VITE_API_URL;
// En klar opgave hentes nogle få gange med voksende pause, hvis serveren endnu ikke har
// skrevet den (fx hvis browserens ur går foran). Derefter må en ny sidevisning klare det.
const DUE_RETRY_DELAYS_MS = [15_000, 30_000, 60_000];

// Samme spektrum-orden som Overblik-radarens akser (flade spurtere → klatrere).
const TYPE_ORDER = [
  "sprinter", "puncheur", "brostensrytter", "baroudeur",
  "rouleur", "tt", "gc", "climber",
];

// Ejer 3/12 (#9106): chippen viser sikkerhedsordet (Uncertain/Fair/Confident), samme
// ord som skønnet bruger overalt, i stedet for "Fully/Partly/Barely scouted".
const CERTAINTY_WORD = { high: "sure", medium: "fair", low: "unsure" };

const CONFIDENCE_STYLE = {
  high: "bg-cz-success-bg text-cz-success border-cz-success/30",
  medium: "bg-cz-subtle text-cz-2 border-cz-border",
  low: "bg-cz-warning-bg text-cz-warning border-cz-warning/30",
};

function SectionCard({ children }) {
  return (
    <div className="bg-cz-card border border-cz-border rounded-cz py-[15px] px-[17px]">
      {children}
    </div>
  );
}

function Eyebrow({ children }) {
  return (
    <span className={`font-mono text-3xs font-bold uppercase tracking-[0.12em] text-cz-accent-t ${SENTENCE_CASE}`}>
      {children}
    </span>
  );
}

// Barens fulde længde i rating-point.
//
// #3666: ABSOLUT, ikke en populations-percentil. Det var 0,99 som et bart tal i
// bredde-udtrykket før. Værdien er den samme, men grunden til den skal stå et
// sted: baren viser en MAGNITUDE (og prognose-mærket, som kan ligge højere end
// nogen nuværende rating), så den må ikke skaleres efter hvor bestanden tilfældigvis ligger —
// ellers flytter en rytters bar sig fordi ANDRE ryttere har ændret sig, hvilket
// er præcis den egenskab omlægningen fjernede fra selve ratingen.
//
// Overblik-radaren bruger 0-85 med en IKKE-LINEÆR (sqrt) mapping i stedet
// (#3707, ikke 99, men heller ikke det tidligere lineære 0-40, som klampede
// alsidige toprytteres akser falsk til "maksimal i alt"). Det er ikke en
// modsigelse: radaren sammenligner otte rollers FORM mod hinanden på én
// rytter, hvor et fælles LINEÆRT 0-99-domæne enten ville klemme polygonen
// sammen til en prik for de fleste (spændet mellem en typisk lav akse og
// toppen er en faktor ~28) eller klampe toppen falsk. Baren her
// sammenligner niveau mod prognosen på én lineær akse, og der er kun én værdi pr. rytter, ikke otte samtidig, så
// samme spænd-problem opstår ikke her.
const BAR_SCALE_MAX = 99;
const barPct = (v) => `${(Math.max(0, Math.min(BAR_SCALE_MAX, v)) / BAR_SCALE_MAX) * 100}%`;

// #6110 (ejer 23/11): ét prognosetal pr. type, intet bånd. Serveren sender `prog`, regnet
// med samme regel som den samlede prognose på kortet. Ældre svar uden feltet (kontakten
// slukket, akademiets sidste trin) har kun båndet; dér vises båndets midte som ét tal.
// #3746: progLo/progHi er båndets navn; ceilLo/ceilHi er en alias for ældre klient-cache.
function typePrognosis(row) {
  if (Number.isFinite(row?.prog)) return row.prog;
  const lo = row?.progLo ?? row?.ceilLo;
  const hi = row?.progHi ?? row?.ceilHi;
  return Number.isFinite(lo) && Number.isFinite(hi) ? Math.round((lo + hi) / 2) : null;
}

// Bar: fyldt til niveauet i dag og ét mærke ved prognosen. #9106: potentiale pr. type
// har et stiplet mærke, så de to tal aldrig ligner hinanden. #9230: `mark` ("top", "year"
// eller "potential") giver skærmlæsere barens betydning, fordi teksten under listen er kort.
// "year" (forbi toppen) siger bare "prognose" (ejer 18/12, #9511).
const BAR_LABEL = { top: "barTop", year: "barPrognosis", potential: "barPotential" };

function PrognosisBar({ now, prog, height, mark }) {
  const { t } = useTranslation("rider");
  const dashed = mark === "potential";
  const label = t(`profile.scouting.${prog == null ? "barNow" : BAR_LABEL[mark]}`, { now, prog });
  return (
    <div className={`relative ${height}`} role="img" aria-label={label}>
      <div className="absolute inset-0 rounded-full bg-cz-subtle overflow-hidden">
        <div className="absolute inset-y-0 left-0 bg-cz-accent rounded-full" style={{ width: barPct(now) }} />
      </div>
      {prog != null && (
        <div
          className={dashed
            ? "absolute -top-[5px] -bottom-[5px] w-0 -translate-x-1/2 border-l-2 border-dashed border-cz-1"
            : "absolute -top-[2px] -bottom-[2px] w-[2px] -translate-x-1/2 rounded-full bg-cz-1"}
          style={{ left: barPct(prog) }}
          data-prognosis-mark
          data-mark-kind={dashed ? "potential" : "prognosis"}
        />
      )}
    </div>
  );
}

// Én ryttertype-række: navn · bar (nu-fyld + prognose-mærke) · nu / prognose-tal.
function TypeRow({ typeKey, now, prog, label, mark }) {
  return (
    <div className="flex items-center gap-3" data-type={typeKey} data-prog={prog ?? undefined}>
      <span className="w-[110px] shrink-0 text-[12px] text-cz-2 truncate">{label}</span>
      <div className="flex-1"><PrognosisBar now={now} prog={prog} height="h-[7px]" mark={mark} /></div>
      {/* Baren siger de samme to tal med ord til skærmlæsere. */}
      <span aria-hidden="true" className="w-[64px] shrink-0 text-right font-mono tabular-nums text-2xs">
        <span className="text-cz-1 font-bold">{now}</span>
        {prog != null && !(mark === "potential" && prog === now) && <span className="text-cz-3"> · {prog}</span>}
      </span>
    </div>
  );
}

// Rytterens EGEN rolle, stort (spec §D4). De øvrige syv er kontekst; denne ene er
// svaret på "hvor god er han, og hvor god kan han blive". Ratingen bruger den
// DELTE statPlateStyle, så tallet her og tallet i heroen er samme plade — de er
// samme tal, og må ikke kunne se forskellige ud.
// #6110: `prog` + progressionLabel, se TypeRow.
// #5435: `extra` = anlæggets anden rolle, vist inde i samme sektion.
function PrimaryTypeRow({ typeKey, now, prog, label, roleLabel, progressionLabel, extra = null, mark }) {
  return (
    <div data-type={typeKey} data-prog={prog ?? undefined} className="border-b border-cz-border pb-3.5 mb-3.5">
      <span className={`font-mono text-3xs font-bold uppercase tracking-[0.12em] text-cz-3 ${SENTENCE_CASE}`}>
        {roleLabel}
      </span>
      <div className="flex items-center gap-3 mt-1.5">
        <span
          className="inline-flex items-center justify-center min-w-[42px] h-[32px] px-2 rounded-cz font-data text-[17px] font-semibold tabular-nums"
          style={statPlateStyle(now)}
        >
          {now}
        </span>
        <span className="text-[15px] font-semibold leading-tight text-cz-1">
          {label}
        </span>
        {prog != null && (
          <span className="ms-auto text-right">
            <span className={`block font-mono text-3xs uppercase tracking-[0.12em] text-cz-3 ${SENTENCE_CASE}`}>
              {progressionLabel}
            </span>
            <span className="block font-mono tabular-nums text-[15px] text-cz-1 mt-0.5">
              {prog}
            </span>
          </span>
        )}
      </div>
      <div className="mt-2.5"><PrognosisBar now={now} prog={prog} height="h-[11px]" mark={mark} /></div>
      {extra}
    </div>
  );
}

// #9106 (ejer 3/12, retning B): `basis` = "potential" (andres og frie ryttere, og egne uden
// træningsgrundlag) eller "prognosis" (egne ryttere med grundlag, som før).
// #9230 (ejer 17/12): `year` = rytteren er forbi toppen, og alle typer viser niveauet næste sæson,
// ligesom det store tal.
function RolePrognosis({ types, primaryKey, secondaryKey, basis = "prognosis", year = false, untrained = false, fallback = null, children = /** @type {import("react").ReactNode} */ (null) }) {
  const { t } = useTranslation("rider");
  const { t: tTypes } = useTranslation("riderTypes");
  const orderedTypes = TYPE_ORDER
    .map((key) => types?.find((x) => x.key === key))
    .filter(Boolean);
  // #3666 spec §D4: rytterens egen rolle løftes ud og vises stort; resten er
  // kontekst. `primaryKey` kommer fra serveren (rytterens archetype_draw), ikke
  // fra "hvilken rolle scorer højest" — en rytter må ikke skifte identitet fordi
  // et estimat bevægede sig. Mangler den (ældre payload), falder kortet tilbage
  // til den flade liste af otte, som før.
  const primaryRow = primaryKey ? orderedTypes.find((r) => r.key === primaryKey) : null;
  if (!orderedTypes.length) return null;

  // #5435 (D-049, spec §2): listen deles i anlæggets to roller ("His natural
  // roles") og de seks andre, og loft-tallene er ude (ejer 21/9). Den
  // naturlige sekundærrolle er rytterens persisterede
  // secondary_type — samme kilde som badget, så de to aldrig er uenige.
  const naturalSecondaryRow = primaryRow && secondaryKey && secondaryKey !== primaryRow.key
    ? orderedTypes.find((r) => r.key === secondaryKey) ?? null
    : null;
  const secondaryRows = primaryRow
    ? orderedTypes.filter((r) => r.key !== primaryRow.key && r.key !== naturalSecondaryRow?.key)
    : orderedTypes;
  const potential = basis === "potential";
  const mark = potential ? "potential" : year ? "year" : "top";
  const trainedSubtitle = untrained ? "typesSubtitleNormal" : "typesSubtitleNoLoft";
  const copy = potential
    ? { title: "typesTitlePotential", subtitle: "typesSubtitlePotential", primary: "primaryPotentialLabel", legend: "typesLegendPotential" }
    : { title: "typesTitle", subtitle: trainedSubtitle, primary: "primaryProgressionLabel", legend: year ? "typesLegendPastPeak" : "typesLegendNoLoft" };
  return (
    <SectionCard>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 mb-3" data-testid="scouting-types-head" data-types-basis={basis} data-types-horizon={year ? "year" : "top"}>
        <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0">
          {t(`profile.scouting.${copy.title}`)}
        </h3>
        <span className="text-3xs text-cz-3">
          {t(`profile.scouting.${copy.subtitle}`)}
        </span>
      </div>
      {fallback === "noTrainingBasis" && (
        <p className="text-cz-2 text-[12.5px] leading-[1.55] mt-0 mb-3" data-testid="scouting-types-no-basis">
          {t("profile.scouting.typesNoTrainingBasis")}
        </p>
      )}
      {primaryRow && (
        <PrimaryTypeRow
          typeKey={primaryRow.key}
          now={primaryRow.now}
          prog={typePrognosis(primaryRow)}
          label={tTypes(`types.${primaryRow.key}`)}
          roleLabel={t("profile.scouting.naturalRolesLabel")}
          extra={naturalSecondaryRow && (
            <div className="mt-3" data-testid="scouting-natural-secondary">
              <TypeRow typeKey={naturalSecondaryRow.key} now={naturalSecondaryRow.now}
                prog={typePrognosis(naturalSecondaryRow)} mark={mark}
                label={tTypes(`types.${naturalSecondaryRow.key}`)} />
            </div>
          )}
          progressionLabel={t(`profile.scouting.${copy.primary}`)}
          mark={mark}
        />
      )}
      {primaryRow && secondaryRows.length > 0 && (
        <span className={`block font-mono text-3xs font-bold uppercase tracking-[0.12em] text-cz-3 mb-2 ${SENTENCE_CASE}`}>
          {t("profile.scouting.otherRolesNaturalLabel")}
        </span>
      )}
      <div className="space-y-2">
        {secondaryRows.map((row) => (
          <TypeRow key={row.key} typeKey={row.key} now={row.now}
            prog={typePrognosis(row)} mark={mark}
            label={tTypes(`types.${row.key}`)} />
        ))}
      </div>
      <p className="text-cz-3 text-3xs mt-3 mb-0">
        {t(`profile.scouting.${copy.legend}`)}
      </p>
      {children}
    </SectionCard>
  );
}

// #3671 — hvad køber det næste scout-niveau? Tre tilstande, og ingen af dem må
// være tavse: der findes en gevinst, gevinsten er for lille til at kunne ses, og
// der er ikke flere niveauer at købe. Halvbredden vises som ± point, fordi det er
// den enhed båndet ovenfor står i — spilleren skal kunne holde de to sammen.
function PrecisionNote({ precision, t, lang }) {
  // Decimalskilletegnet skal følge sproget — "±4.3" er engelsk og stod som en
  // fejl midt i en dansk sætning. i18next interpolerer tallet råt, så det
  // formateres her.
  const round1 = (n) => (Math.round(n * 10) / 10).toLocaleString(lang || "en");
  const half = round1(precision.halfWidth);

  if (precision.nextHalfWidth == null) {
    return (
      <p className="text-cz-3 text-3xs mt-1.5 mb-0" data-precision="max">
        {t("profile.scouting.precisionAtMax", { half })}
      </p>
    );
  }
  if (precision.nextLevelIsUseless) {
    return (
      <p className="text-cz-warning text-3xs mt-1.5 mb-0" data-precision="useless">
        {t("profile.scouting.precisionUseless", { half })}
      </p>
    );
  }
  return (
    <p className="text-cz-3 text-3xs mt-1.5 mb-0" data-precision="gain">
      {t("profile.scouting.precisionNext", { half, next: round1(precision.nextHalfWidth) })}
    </p>
  );
}

// Teksterne her vises kun på profilen og ligger derfor i det lazy scouting-namespace.
function EstimateCopyGate({ children }) {
  return (
    <I18nReadyGate ns="scouting" fallback={<SectionCard><SkeletonLines lines={4} /></SectionCard>}>
      {children}
    </I18nReadyGate>
  );
}

// Egen komponent, så teksten først slås op, når gaten har hentet namespacet.
function LearningCard({ view, t }) {
  return (
    <SectionCard>
      <div data-testid="scouting-estimate-learning">
        <PotentialEstimate view={view} size="report" />
        <p className="text-cz-3 text-3xs mt-2 mb-0">{t("scouting:potentialEstimate.learningBody")}</p>
      </div>
    </SectionCard>
  );
}

// #6110 Udvikling 2.0 (spec §3.6): skønnet er hele kortet. Stort tal + ord, måleren,
// hvad skønnet bygger på, og en sekundær scout igen-knap. Intet interval pr. type.
function EstimateCard({ view, report, canLookAgain, scoutAction, learnOwn = false, t }) {
  const scoutMeta = report.scout;
  const looks = report.looks ?? report.level ?? 0;
  // Egne ryttere har ingen "Bygger på"-række: skønnet kan komme fra spejderens kig eller fra
  // holdets træning, og svaret siger ikke hvilken.
  const builtOn = report.own
    ? null
    : scoutMeta?.isDefault === false
      ? t("scouting:potentialEstimate.builtOnNamed", { count: looks, name: scoutMeta.name, tier: scoutMeta.tier })
      : t("scouting:potentialEstimate.builtOnDefault", { count: looks, overall: scoutMeta?.overall ?? "—" });
  // #8523: egne ryttere får den samlede prognose under skønnet (samme kilde som Udvikling).
  const prognosisView = prognosisViewOf(report);
  return (
    <SectionCard>
      <div data-testid="scouting-estimate-card">
        <div className={`mb-2 font-mono text-3xs font-bold uppercase tracking-[0.12em] text-cz-3 ${SENTENCE_CASE}`}>
          <PotentialLabel />
        </div>
        <PotentialEstimate view={view} size="report" />
        <div className="mt-3.5"><CertaintyMeter certainty={view.certainty} /></div>
        <dl className="m-0 mt-3">
          {prognosisView && (
            <div className="flex items-baseline justify-between gap-4 border-t border-cz-border py-2.5" data-testid="scouting-prognosis-row">
              <dt className="text-[12.5px] text-cz-2" title={t(prognosisTitleKey(prognosisView))}>{t(prognosisLabelKey(prognosisView))}</dt>
              <dd className="m-0 text-right text-[12.5px] text-cz-1"><PrognosisValue view={prognosisView} /></dd>
            </div>
          )}
          {builtOn && (
            <div className="flex items-baseline justify-between gap-4 border-t border-cz-border py-2.5" data-testid="scouting-built-on-row">
              <dt className="text-[12.5px] text-cz-2">{t("scouting:potentialEstimate.builtOnLabel")}</dt>
              <dd className="m-0 text-right text-[12.5px] text-cz-1 tabular-nums">{builtOn}</dd>
            </div>
          )}
          {canLookAgain && (
            <div className="flex items-baseline justify-between gap-4 border-t border-cz-border py-2.5">
              <dt className="text-[12.5px] text-cz-2">{t("scouting:potentialEstimate.nextLookLabel")}</dt>
              <dd className="m-0 text-right text-[12.5px] text-cz-1">{t("scouting:potentialEstimate.nextLookValue")}</dd>
            </div>
          )}
        </dl>
        {/* Uden række er der heller ingen typeliste: sig hvorfor, også på telefon uden tooltip (#9230). */}
        {prognosisView?.hidden && prognosisView.reason === "pending" && (
          <p className="text-cz-2 text-[12.5px] mt-1 mb-0" data-testid="scouting-prognosis-pending">{t(prognosisTitleKey(prognosisView))}</p>
        )}
        {canLookAgain && <div className="mt-1.5">{scoutAction}</div>}
        {/* #8024 (wireframe tilstand 3+4, ejer 7/12): egne ryttere scoutes ikke; viden vokser med træningen. */}
        {learnOwn && report.own && (
          <p className="text-cz-2 text-[12px] mt-2.5 mb-0" data-testid="scouting-learn-own">{t("scouting:potentialEstimate.learnOwnRiders")}</p>
        )}
      </div>
    </SectionCard>
  );
}

// #9230: lige efter skiftet findes det store tal, men typerne er ikke regnet endnu. Serveren
// siger `typesPending`, kun når listen er på vej; ellers vises ingenting.
function TypesPending({ t }) {
  return (
    <SectionCard>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2" data-testid="scouting-types-pending">
        <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0">
          {t("profile.scouting.typesTitle")}
        </h3>
        <span className="text-cz-2 text-[12.5px]">{t("profile.scouting.typesPending")}</span>
      </div>
    </SectionCard>
  );
}

// #6110: skønnet er kortet, og prognosen pr. ryttertype står under det igen, for egne og
// scoutede ryttere: ét tal pr. type med samme regel som den samlede prognose. Serveren
// sender kun listen, når der er noget at vise; uscoutede, skjulte og AI-holdets ryttere har ingen.
export function EstimateReport({ view, report, rider, canLookAgain, scoutAction, learnOwn = false, t, lang }) {
  const prognosis = prognosisViewOf(report);
  const untrained = isUntrainedPrognosis(prognosis);
  const hasTypes = report.types?.length > 0;
  const typesPending = report.own && !hasTypes && report.typesPending === true;
  return (
    <div className="space-y-3">
      <EstimateCard view={view} report={report} canLookAgain={canLookAgain} scoutAction={scoutAction} learnOwn={learnOwn} t={t} />
      {typesPending && <TypesPending t={t} />}
      {hasTypes && (
        <RolePrognosis types={report.types} primaryKey={report.primaryKey} secondaryKey={rider?.secondary_type}
          basis={report.typesBasis ?? "prognosis"} year={isYearPrognosis(prognosis)} untrained={untrained} fallback={report.typesFallback ?? null}>
          {untrained && report.typesBasis !== "potential" && (
            <p className="text-cz-3 text-3xs mt-1.5 mb-0" data-testid="scouting-types-untrained-note">{t("profile.scouting.typesPaceNoteNormal")}</p>
          )}
          {report.precision && <PrecisionNote precision={report.precision} t={t} lang={lang} />}
        </RolePrognosis>
      )}
    </div>
  );
}

export default function RiderScoutingTab({ rider, scouting }) {
  // #8024: "scouting" indlæses her, så linjen om egne ryttere aldrig står som nøgle.
  const { t, i18n } = useTranslation(["rider", "scouting"]);
  const [report, setReport] = useState(/** @type {any} */ (null));   // null = loader, ellers payload
  const [failed, setFailed] = useState(false);
  // #2465: scout() returnerer eksplicit {ok, error} — handlingen koster CZ$, så en
  // fejl (fuld kapacitet, ikke nok CZ$, netværk) skal vises, ikke forsvinde stille.
  const [scoutError, setScoutError] = useState(null);

  const riderId = rider?.id;
  const {
    maxLevel, scout, scoutingId, slots, levels,
    scoutSystemEnabled, jobCapacity, jobActiveCount, jobConfig, pendingFor, ownRidersLearnOnly = false,
    refresh, reloadEstimate, adoptReport,
  } = scouting;
  // Scout-niveauet kan også stige via hero'ens scout-knap (useScouting er delt
  // side-state) — genindlæs rapporten når niveauet ændrer sig, uanset hvor der
  // blev scoutet fra.
  const hookLevel = levels?.[riderId] ?? 0;
  // #2244: mens job-modellen er 'on' er der ingen slots — en aktiv målrettet
  // opgave på DENNE rytter blokerer knappen ("Spejderen arbejder"), uanset
  // holdets samlede kapacitet (det håndteres af knap-disable nedenfor).
  const pending = scoutSystemEnabled ? pendingFor?.(riderId) : undefined;
  // #3548: nedtælling mod serverens ready_at (created_at + etaMinutes) i stedet
  // for det konstante ETA-tal, så ventetiden faktisk falder mens man kigger.
  const pendingCountdown = useScoutCountdown(pending?.readyAt ?? null);
  const pendingReadyClock = scoutReadyClock(pending?.readyAt);
  // #5852: optaget spejder (job-model) er ikke "ingen slots" — vis hvornår han er ledig.
  const nextFreeCountdown = useScoutCountdown(scouting.nextFreeAt ?? null);

  // Kun det nyeste kald må skrive: et ældre svar kan bære tallene fra før kigget.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (!riderId) return;
    const seq = ++loadSeq.current;
    try {
      const { data } = await getSession();
      const token = data?.session?.access_token;
      if (!token) { setFailed(true); return; }
      const res = await apiFetch(`${API}/api/riders/${riderId}/scouting-report`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (seq !== loadSeq.current) return;
      // dækker også limited/unauthorized/networkError — alle ender i setFailed(true)
      if (!res.ok) throw new Error("report_failed");
      setReport(res.data ?? null);
      setFailed(false);
      // #9511: profilhovedet viser samme prognose som rapporten, ikke et ældre tal.
      if (res.data) adoptReport?.(riderId, res.data);
    } catch {
      if (seq === loadSeq.current) setFailed(true);
    }
  }, [riderId, adoptReport]);

  useEffect(() => { setReport(null); load(); }, [load]);
  useEffect(() => { if (hookLevel > 0) load(); }, [hookLevel, load]);

  // #9568: på øverste niveau ændrer et nyt kig intet niveau. Serveren skriver kigget, når
  // holdets tilstand hentes efter klar-tidspunktet. Det svar kan selv bære tallene fra før
  // kigget, så når opgaven er væk, hentes tilstand, skøn og rapport igen.
  const jobDue = Boolean(pending) && pendingCountdown?.state === "due";
  useEffect(() => {
    if (!jobDue) return undefined;
    let timer;
    let stopped = false;
    const fetchState = async (attempt) => {
      sharedRequestCache.invalidate(SHARED_KEYS.scoutingMe);
      await refresh?.();
      if (!stopped && attempt < DUE_RETRY_DELAYS_MS.length) {
        timer = setTimeout(() => fetchState(attempt + 1), DUE_RETRY_DELAYS_MS[attempt]);
      }
    };
    fetchState(0);
    return () => { stopped = true; clearTimeout(timer); };
  }, [jobDue, refresh]);

  const hasPending = Boolean(pending);
  const hadPending = useRef(false);
  useEffect(() => {
    if (hadPending.current && !hasPending) {
      sharedRequestCache.invalidate(SHARED_KEYS.scoutingMe);
      refresh?.();
      reloadEstimate?.(riderId);
      load();
    }
    hadPending.current = hasPending;
  }, [hasPending, load, refresh, reloadEstimate, riderId]);

  const estimateView = potentialViewOf(report);
  const level = report?.level ?? report?.looks ?? 0;
  const remaining = scoutSystemEnabled ? Math.max(0, jobCapacity - jobActiveCount) : (slots?.remaining ?? 0);
  const busy = scoutingId === riderId;
  // #3671: relative gulv (scoutEngine.scoutHalfWidth) betyder at næste niveau
  // ALTID køber noget for enhver spejder-rating (målt: 0 af 180 kombinationer
  // under MIN_USEFUL_GAIN). Dæmpningen her er derfor et SIKKERHEDSNET, ikke en
  // normaltilstand — den fanger regressionen hvis nogen ændrer en konstant i
  // scoutEngine/scoutingReport igen uden at måle konsekvensen. `precision`
  // mangler for uscoutede mål (report.hidden) og for capsMissing-payloads —
  // begge tilfælde falder sikkert tilbage til "ikke dæmpet".
  const nextLevelUseless = report?.precision?.nextLevelIsUseless === true;
  // #8878: samme regel som ScoutablePotentiale. Over øverste niveau åbner kun serverens svar.
  const lookOpen = level < maxLevel || (scoutSystemEnabled && report?.rescoutable === true);
  const canScout = remaining > 0 && lookOpen && !busy && !pending && !nextLevelUseless;

  const handleScout = async () => {
    if (!canScout) return;
    setScoutError(null);
    const r = await scout(riderId);
    if (r?.ok) {
      // Job-model: niveauet ændrer sig først når opgaven modner (dagens sweep) —
      // genindlæs IKKE rapporten her (intet nyt at vise endnu). Legacy-model:
      // slot-brug ændrer niveauet med det samme → genindlæs.
      if (!scoutSystemEnabled) load();
    } else {
      setScoutError(r?.error || "failed");
    }
  };

  // #2244: job-model-knappen viser opgavens pris fra jobConfig i GET /scouting/me
  // (SSOT: backend scoutEngine.SCOUT_JOB_CONFIG.target); fallbacks dækker kun
  // vinduet før første fetch.
  // TONE: "Send scout"/"Send spejder"-copy er plain/factual v1 — ejer-tone-session
  // for scouting-job-copy er stadig åben (spec §Åbne detaljer); review pending.
  // #2644 (ejer-beslutning 18/7): ~30 min svartid, uanset niveau — afløser den
  // gamle dags-baserede varighed (se scoutEngine.js for den fulde forbeholdelse).
  const TARGET_JOB_MINUTES = jobConfig?.targetEtaMinutes ?? 30;
  const TARGET_JOB_COST = jobConfig?.targetCostPerLevel ?? 1000;

  // #3548: tæl ned mod serverens ready_at når det findes; ellers den gamle flade
  // ETA-copy (ældre payload uden feltet).
  const pendingJobLabel = !pendingCountdown
    ? t("scouting.pendingJob", { minutes: TARGET_JOB_MINUTES })
    : pendingCountdown.state === "due"
      ? t("scouting.pendingJobDue")
      : t("scouting.pendingJobCountdown", { minutes: pendingCountdown.minutes });

  const scoutButton = (labelKey) => {
    if (pending) {
      return (
        <span
          className="inline-flex items-center gap-1.5 text-[12px] px-3 py-1.5 rounded-cz border border-cz-border text-cz-2 whitespace-nowrap tabular-nums"
          title={pendingReadyClock ? t("scouting.pendingReadyAtTitle", { time: pendingReadyClock }) : undefined}
        >
          <SearchIcon size={13} aria-hidden="true" className="shrink-0" />
          {pendingJobLabel}
        </span>
      );
    }
    // Ejer 3/12 (#9106): "Scout again" kun når den kan bruges; Scout ved uscoutet står altid.
    if (labelKey === "scouting.rescout" && !canScout && !busy) return null;
    return (
      <button
        type="button"
        onClick={handleScout}
        disabled={!canScout}
        title={
          remaining <= 0
            ? (scoutSystemEnabled
              ? (nextFreeCountdown?.state === "counting"
                ? t("scouting.scoutBusy", { minutes: nextFreeCountdown.minutes })
                : t("scouting.scoutBusyNow"))
              : t("scouting.noSlots"))
            : nextLevelUseless
              ? t("scouting.levelUseless")
              : t("scouting.scoutTitle")
        }
        className="inline-flex items-center gap-1.5 text-[12px] px-3 py-1.5 rounded-cz border border-cz-border text-cz-1 hover:bg-cz-subtle disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
      >
        <SearchIcon size={13} aria-hidden="true" className="shrink-0" />
        {busy
          ? t("scouting.scouting")
          : scoutSystemEnabled
            ? t("scouting.sendScoutJob", { minutes: TARGET_JOB_MINUTES, cost: TARGET_JOB_COST })
            : t(labelKey)}
      </button>
    );
  };

  // #9568: fejler en genhentning i baggrunden, bliver den viste rapport stående.
  if (failed && !report) {
    return (
      <SectionCard>
        <p className="text-cz-2 text-[12.5px] m-0">{t("profile.scouting.loadFailed")}</p>
      </SectionCard>
    );
  }
  if (!report) {
    return (
      <SectionCard>
        <p className="text-cz-3 text-[12.5px] m-0">{t("profile.scouting.loading")}</p>
      </SectionCard>
    );
  }

  const scoutErrorLine = scoutError && (
    <p role="alert" className="mt-2 text-2xs text-cz-danger">
      {t([`profile.scouting.scoutErrors.${scoutError}`, "profile.scouting.scoutFailed"])}
    </p>
  );

  if (estimateView && !estimateView.hidden) {
    return (
      <EstimateCopyGate>
        <EstimateReport
          view={estimateView}
          report={report}
          rider={rider}
          canLookAgain={!report.own && lookOpen}
          learnOwn={ownRidersLearnOnly}
          scoutAction={<>{scoutButton("scouting.rescout")}{scoutErrorLine}</>}
          t={t}
          lang={i18n.language}
        />
      </EstimateCopyGate>
    );
  }

  if (estimateView?.hidden && estimateView.reason === "learning") {
    return (
      <EstimateCopyGate>
        <LearningCard view={estimateView} t={t} />
      </EstimateCopyGate>
    );
  }

  if (!estimateView && report.academyPrognosis) {
    if (report.academyPrognosis.stage === "final" && report.types?.length) {
      return <RolePrognosis types={report.types} primaryKey={report.primaryKey} secondaryKey={rider?.secondary_type} />;
    }
    return <SectionCard><AcademyScoutingPrognosis prognosis={report.academyPrognosis} /></SectionCard>;
  }

  // #8523: AI-holdenes ryttere kan ikke scoutes. "?" og forklaringen, ingen knap.
  if (estimateView?.hidden && estimateView.reason === "aiTeam") {
    return (
      <SectionCard>
        <Eyebrow>{t("profile.scouting.eyebrowOther")}</Eyebrow>
        <div className="mt-2"><PotentialEstimate view={estimateView} size="report" /></div>
        <p className="text-cz-2 text-[12.5px] leading-[1.55] mt-2 mb-0 max-w-prose" data-testid="scouting-ai-team">
          {t("riders:potentialNumber.aiTeamTitle")}
        </p>
      </SectionCard>
    );
  }

  // FØR: uscoutet, ikke-egen rytter — intet potentiale, kun invitationen.
  // Ejer 12/11 (#7932): Scout-knappen er budskabet; ingen overskrift "Ikke scoutet".
  if (report.hidden || estimateView?.hidden) {
    return (
      <SectionCard>
        <Eyebrow>{t("profile.scouting.eyebrowOther")}</Eyebrow>
        <p className="text-cz-2 text-[12.5px] leading-[1.55] mt-2 mb-3 max-w-prose">
          {t("profile.scouting.notScoutedBody")}
        </p>
        {scoutButton("scouting.scout")}
        {scoutError && (
          <p role="alert" className="mt-2 text-2xs text-cz-danger">
            {t([`profile.scouting.scoutErrors.${scoutError}`, "profile.scouting.scoutFailed"])}
          </p>
        )}
      </SectionCard>
    );
  }

  const { verdict, types, own, scout: scoutMeta, precision, primaryKey } = report;
  // Ukendt/manglende scout-provenance (fx ældre klient-cache) degraderer sikkert
  // til "default"-linjen frem for at interpolere undefined navn/tier.
  const isDefaultScout = scoutMeta?.isDefault !== false;

  return (
    <div className="space-y-3">
      {/* EFTER: verdict-kortet — spejderens vurdering i klart sprog. */}
      <SectionCard>
        <div data-testid="scouting-verdict-card">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <Eyebrow>{t(own ? "profile.scouting.eyebrowOwn" : "profile.scouting.eyebrowOther")}</Eyebrow>
            {/* #3334: rapportens kilde — hvilken af HOLDETS EGNE scouts der pt.
                driver præcisionen. Altid synlig (ikke kun hover) så et scout-
                skift ikke er en overraskelse næste gang rapporten åbnes. Ingen
                ny potentiale-lækage (#2798): beskriver kun viewer-holdets eget
                personale, aldrig noget om målets skjulte evner. */}
            <p className="text-cz-3 text-3xs font-mono mt-1 mb-0">
              {isDefaultScout
                ? t("profile.scouting.provenanceDefault", { overall: scoutMeta?.overall ?? "—" })
                : t("profile.scouting.provenanceNamed", { name: scoutMeta?.name, tier: scoutMeta?.tier })}
            </p>
            <div className="flex items-center gap-2.5 mt-2 flex-wrap">
              <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0">
                {verdict ? t(`profile.scouting.headline_${verdict.headlineKey}`) : t("profile.scouting.capsMissingTitle")}
              </h3>
              {verdict && (
                // #3667: chippen måler hvor FULDT scoutet rytteren er (buildVerdict:
                // `own || level >= maxLevel`), ikke hvor præcist estimatet er — det
                // sidste afhænger alene af spejderens rating. Den hed "Høj tillid" og
                // stod dermed og modsagde recalcNote nedenfor, som siger at båndet
                // afspejler spejderens præcision. Titlen siger nu forskellen højt.
                <span
                  title={t(`profile.scouting.confidenceTitle_${verdict.confidence}`)}
                  className={`text-3xs font-mono font-bold uppercase tracking-[0.08em] px-2 py-0.5 rounded-cz border ${CONFIDENCE_STYLE[verdict.confidence] ?? CONFIDENCE_STYLE.medium} ${SENTENCE_CASE}`}
                >
                  {t(`potentialEstimate.certainty.${CERTAINTY_WORD[verdict.confidence] ?? "fair"}`)}
                </span>
              )}
            </div>
          </div>
          {/* #9106 (ejer 3/12, #6110/#8523): kortet vises kun uden et skøn, og potentialet
              står aldrig som interval eller som niveau "x/y". Uden skøn intet potentialetal. */}
        </div>
        {verdict && (
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 mt-3.5 pt-3 border-t border-cz-border list-none p-0 m-0">
            {verdict.factorKeys.map((k) => (
              <li key={k} className="flex items-start gap-2 text-[12px] text-cz-2">
                <CheckIcon size={14} aria-hidden="true" className="text-cz-success mt-px shrink-0" />
                {t(`profile.scouting.factor_${k}`)}
              </li>
            ))}
          </ul>
        )}
        {/* #3667: dommen er bygget på båndets MIDTPUNKT, som er bevidst forskudt pr.
            manager (scoutingReport.CEIL_BIAS_FACTOR) — den er altså en vurdering, ikke
            en kendsgerning. Målt 13/8 mod 300 prod-ryttere × 120 simulerede managere:
            4,7 % af rytterne får forskellig dom afhængigt af hvem der kigger. Lille,
            men ikke nul, og intet på kortet sagde det før. */}
        {verdict && (
          <p className="text-cz-3 text-3xs mt-2.5 mb-0 max-w-prose">
            {t("profile.scouting.verdictIsRead")}
          </p>
        )}
        {/* #9106: hint og knap følger samme regel, så teksten aldrig står uden knap. */}
        {own && ownRidersLearnOnly && (
          <p className="mt-3.5 pt-3 border-t border-cz-border text-cz-2 text-[12px] m-0" data-testid="scouting-learn-own">
            {t("scouting:potentialEstimate.learnOwnRiders")}
          </p>
        )}
        {!own && lookOpen && (canScout || busy || pending) && (
          <div className="mt-3.5 pt-3 border-t border-cz-border flex items-center gap-3 flex-wrap">
            <p className="text-cz-3 text-[12px] m-0">{t("profile.scouting.rescoutHint")}</p>
            {scoutButton("scouting.rescout")}
            {scoutError && (
              <p role="alert" className="text-2xs text-cz-danger w-full m-0">
                {t([`profile.scouting.scoutErrors.${scoutError}`, "profile.scouting.scoutFailed"])}
              </p>
            )}
          </div>
        )}
        </div>
      </SectionCard>

      <RolePrognosis types={types} primaryKey={primaryKey} secondaryKey={rider?.secondary_type}>
        <p className="text-cz-3 text-3xs mt-1.5 mb-0">{t("profile.scouting.recalcNote")}</p>
        {precision && <PrecisionNote precision={precision} t={t} lang={i18n.language} />}
      </RolePrognosis>

      {report.capsMissing && (
        <SectionCard>
          <p className="text-cz-2 text-[12.5px] m-0">{t("profile.scouting.capsMissingBody")}</p>
        </SectionCard>
      )}
    </div>
  );
}
