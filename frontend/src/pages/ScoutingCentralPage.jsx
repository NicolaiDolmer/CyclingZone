// ScoutingCentralPage — Scouting-central (#2244 Fase 3 Slice C): spejder-kort,
// opgavekø (aktive målrettede opgaver + missioner), start-mission-form og
// shortlist-feed (afsluttede missioner). Gated bag scout_system_enabled
// (kill-switch, ikke beta-gate) — useScoutingCentral rapporterer `enabled`
// fra samme flag som /api/scouting/me.
//
// Rytternavne (target-rytter + mission-shortlists) hentes lazily via
// GET /api/riders/:id — /api/scouting/central returnerer kun rider_id-referencer
// (aldrig potentiale), så et separat opslag er nødvendigt for visningsnavn.
// Kendt kontrakt-hul (flagget i Slice C-rapporten): ingen batch-endpoint findes,
// så dette er én GET pr. unikt rytter-id, cached i denne sides levetid.
//
// TONE: al copy i public/locales/{en,da}/scouting.json er plain/factual v1
// (spec-beslutning: verdict-tone-session med ejer FØR ship er stadig åben,
// jf. spec §Åbne detaljer) — review pending, ingen påstået lore/tone endnu.
//
// #2849 bølge 6 (design-audit 2026-07-23, "ScoutingCentral"-rækken): flyttet på
// T1 (max-w-4xl, ingen egen container-padding — Layout leverer den globale
// gutter). Den lokale SectionCard-dublet er slettet til fordel for ui/Section +
// SectionHeader; alle ad hoc font-display-kort-titler ("eget editorial
// sub-brand") er normaliseret til kanonisk SectionHeader. #8069 T08 (ejer 16/11):
// sidens egne Bebas-sidehoved og Bebas-korttitler er afløst af PageHeader og
// kortets 15/600-titel (P4).
import { useState, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams, Link } from "react-router";
import {
  EmptyState, ErrorState, PageLoader, PageHeader, Button, Select,
  Section, SectionStack, SectionHeader, ChevronRightIcon, Tabs, TabList, Tab,
} from "../components/ui";
import RiderLink from "../components/RiderLink";
import ScoutReportsTable from "../components/ScoutReportsTable";
import TargetPoolCard from "../components/scouting/TargetPoolCard";
import ScoutJobsTable from "../components/scouting/ScoutJobsTable";
import MissionSheet from "../components/scouting/MissionSheet";
import ScoutsOverview from "../components/scouting/ScoutsOverview";
import { useScoutingV2Flag } from "../lib/useScoutingV2Flag";
import { useTitlesTabCounts } from "../lib/useTitlesTabCounts.ts"; // #9447
import { stripTabCount } from "../lib/titlesTabCounts.ts";
import { buildScoutReportRows } from "../lib/scoutReportRows";
import { useScouting } from "../lib/useScouting";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear";
import { useScoutingCentral } from "../lib/useScoutingCentral";
import { useRiderNames } from "../lib/useRiderNames";
import { daysUntil, missionCriteriaLabel } from "../lib/scoutingCentralDisplay";
import { useScoutCountdown, scoutReadyClock, missionReadyLabel } from "../lib/scoutCountdown";
import { getCountryName, sortCountryCodesByName } from "../lib/countryUtils";
import { ISO2_TO_IOC } from "../lib/countryCodes";
import { RIDER_TYPE_KEYS } from "../lib/riderTypeKeys";
import { formatDate } from "../lib/intl";
import { SENTENCE_CASE } from "../components/ui/sentenceCase.ts"; // #8725

const COUNTRY_CODES = Object.keys(ISO2_TO_IOC);

function ScoutCard({ scout, scouts, perStaff, capacity, t }) {
  const isDefault = scout?.isDefault !== false;
  // #3854: med kapacitet pr. spejder vises hver hyret spejder med sit eget loft.
  const hired = perStaff ? (scouts ?? []).filter((s) => s.isDefault === false) : [];
  if (hired.length > 0) {
    return (
      <Section>
        <SectionHeader title={t(hired.length > 1 ? "scoutCard.eyebrowMany" : "scoutCard.eyebrow")} />
        <ul className="list-none p-0 m-0 space-y-2">
          {hired.map((s) => (
            <li key={s.id} className="flex items-baseline justify-between gap-3 border-t border-cz-border pt-2 first:border-0 first:pt-0">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0 truncate">{s.name}</h3>
                <p className="text-cz-2 text-[12.5px] mt-1 mb-0">
                  {t("scoutCard.ratingLabel")}: <span className="font-mono text-cz-1">{s.overall}</span>
                </p>
              </div>
              <span className="text-cz-2 text-2xs tabular-nums whitespace-nowrap">
                {t("scoutCard.scoutLoad", { active: s.activeCount ?? 0, capacity: s.capacity ?? 1 })}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-cz-3 text-2xs mt-3 pt-2.5 border-t border-cz-border mb-0">
          {t("scoutCard.capacityLabel", { capacity })}
        </p>
        <p className="text-cz-3 text-3xs mt-1 mb-0">{t("scoutCard.capacityHintPerStaff")}</p>
      </Section>
    );
  }
  return (
    <Section>
      <SectionHeader title={t("scoutCard.eyebrow")} />
      {isDefault ? (
        <>
          <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0">
            {t("scoutCard.defaultTitle")}
          </h3>
          <p className="text-cz-2 text-[12.5px] leading-[1.55] mt-2 mb-0 max-w-prose">
            {t("scoutCard.defaultBody", { overall: scout?.overall ?? 40 })}
          </p>
          {/* #9119 fund 5: vejen fra standardspejderen til ansættelse. Åbner
              ansættelsesdialogen i Klub direkte (KlubPage ?staff=scouting). */}
          <Link
            to="/klub?staff=scouting"
            className="inline-block text-[12.5px] text-cz-accent-t underline underline-offset-2 mt-2"
          >
            {t("scoutCard.hireLink")}
          </Link>
        </>
      ) : (
        <>
          <h3 className="text-[15px] font-semibold leading-tight text-cz-1 m-0">
            {scout.name}
          </h3>
          <p className="text-cz-2 text-[12.5px] mt-1 mb-0">
            {t("scoutCard.ratingLabel")}: <span className="font-mono text-cz-1">{scout.overall}</span>
          </p>
        </>
      )}
      <p className="text-cz-3 text-2xs mt-3 pt-2.5 border-t border-cz-border mb-0">
        {t("scoutCard.capacityLabel", { capacity })}
      </p>
      {/* #2580: forebygger "byggede niveau 1, forventede 2 missioner"-forvirringen —
          kapacitet 2 kræver spejderens overall≥80, ikke blot en købt facilitets-tier. */}
      {capacity < 2 && (
        <p className="text-cz-3 text-3xs mt-1 mb-0">{t("scoutCard.capacityHintLocked")}</p>
      )}
    </Section>
  );
}

// Én række i opgavekøen. Egen komponent fordi målrettede opgaver nu tæller ned
// (#3548) og useScoutCountdown derfor skal kaldes pr. række — en hook kan ikke
// kaldes inde i en .map()-callback.
function ActiveJobRow({ assignment: a, riderNames, scoutName, onCancel, cancellingId, jobConfig, t, tTypes }) {
  // #3548/#3997: serveren leverer ready_at på BÅDE målrettede opgaver
  // (created_at + etaMinutes) og missioner (created_at + mission.days×24t) —
  // FØR modnede missioner via den dags-granulære ready_on-kolonne + den
  // natlige 22-sweep, hvilket gjorde en "1-dags" mission til reelt 23-46 timer
  // efter afsendelse (ejer-fund #3997). Target tæller ned i minutter
  // (useScoutCountdown); mission viser et forventet klokkeslæt (i dag/i
  // morgen/en dato — missionReadyLabel, scoutCountdown.js).
  const countdown = useScoutCountdown(a.kind === "target" ? (a.ready_at ?? null) : null);
  const missionLabel = a.kind === "mission" ? missionReadyLabel(a.ready_at) : null;
  const readyClock = a.ready_at ? scoutReadyClock(a.ready_at) : null;

  const label = a.kind === "target"
    ? (riderNames[a.rider_id] ?? t("queue.loadingRider"))
    : missionCriteriaLabel(a.mission_criteria, {
        translateScope: (s) => t(`mission.scope.${s}`),
        translateCountry: (code) => getCountryName(code),
        translateType: (key) => tTypes(`types.${key}`),
      });

  // #2644: målrettede undersøgelser svarer på ~30 min uanset niveau.
  // #3997: missioner viser nu et forventet klokkeslæt frem for et dags-antal
  // — daysUntil/ready_on-grenen er en ren defensiv fallback for en (efter
  // #3997 utænkelig) række uden ready_at.
  let reportLabel;
  if (a.kind === "target") {
    if (!countdown) {
      reportLabel = t("queue.targetReportIn", { minutes: jobConfig?.targetEtaMinutes ?? 30 });
    } else if (countdown.state === "due") {
      reportLabel = t("queue.reportDue");
    } else {
      reportLabel = t("queue.targetReportCountdown", { minutes: countdown.minutes });
    }
  } else if (!missionLabel) {
    reportLabel = daysUntil(a.ready_on) > 0
      ? t("queue.reportIn", { days: daysUntil(a.ready_on) })
      : t("queue.reportDue");
  } else if (missionLabel.state === "due") {
    reportLabel = t("queue.reportDue");
  } else if (missionLabel.state === "today") {
    reportLabel = t("queue.reportToday", { time: missionLabel.time });
  } else if (missionLabel.state === "tomorrow") {
    reportLabel = t("queue.reportTomorrow", { time: missionLabel.time });
  } else {
    reportLabel = t("queue.reportOn", { date: formatDate(missionLabel.date), time: missionLabel.time });
  }

  return (
    <li className="flex items-center justify-between gap-3 flex-wrap border-t border-cz-border pt-2.5 first:border-0 first:pt-0">
      <div>
        <span className={`text-3xs font-mono uppercase tracking-widest text-cz-3 ${SENTENCE_CASE}`}>
          {t(a.kind === "target" ? "queue.kindTarget" : "queue.kindMission")}
        </span>
        {/* #3046: målrettede opgaver kender rytterens id — link til profilen
            i stedet for statisk tekst. Missioner har intet enkelt rytter-id
            (kriteriet er et scope), så de forbliver ren tekst. */}
        <p className="text-cz-1 text-[13px] m-0 mt-0.5">
          {a.kind === "target" ? (
            <RiderLink id={a.rider_id} className="hover:text-cz-accent-t transition-colors">
              {label}
            </RiderLink>
          ) : label}
        </p>
        <p
          className="text-cz-2 text-2xs m-0 mt-0.5 tabular-nums"
          title={readyClock ? t("queue.readyAtTitle", { time: readyClock }) : undefined}
        >
          {reportLabel}
        </p>
        {/* #3854 (#9119 fund 10): hvilken spejder kører opgaven. */}
        {scoutName && (
          <p className="text-cz-3 text-2xs m-0 mt-0.5">{t("queue.byScout", { name: scoutName })}</p>
        )}
      </div>
      <Button
        variant="ghost" size="sm"
        loading={cancellingId === a.id}
        onClick={() => onCancel(a.id)}
      >
        {t("queue.cancel")}
      </Button>
    </li>
  );
}

function ActiveQueue({ active, riderNames, scoutNameFor, onCancel, cancellingId, jobConfig, t, tTypes }) {
  if (active.length === 0) {
    return (
      <Section>
        <SectionHeader title={t("queue.title")} />
        <p className="text-cz-3 text-[12.5px] m-0">{t("queue.empty")}</p>
      </Section>
    );
  }
  return (
    <Section>
      <SectionHeader title={t("queue.title")} />
      <ul className="list-none p-0 m-0 space-y-2.5">
        {active.map((a) => (
          <ActiveJobRow
            key={a.id}
            assignment={a}
            riderNames={riderNames}
            scoutName={scoutNameFor ? scoutNameFor(a) : null}
            onCancel={onCancel}
            cancellingId={cancellingId}
            jobConfig={jobConfig}
            t={t}
            tTypes={tTypes}
          />
        ))}
      </ul>
    </Section>
  );
}

function MissionForm({ onSubmit, busy, jobConfig, atCapacity, freeAt, t, tTypes }) {
  const { i18n } = useTranslation();
  const countryLocale = i18n.language;
  // Discord 3/12: landene stod i den interne tabels rækkefølge (Andorra først).
  // Nu alfabetisk efter det viste navn på spillerens sprog.
  const countryCodes = useMemo(() => sortCountryCodesByName(COUNTRY_CODES, countryLocale), [countryLocale]);
  const [scope, setScope] = useState("u23");
  const [country, setCountry] = useState(() => countryCodes[0] ?? "dk");
  // #3657: ryttertype-targeting — genbruger riders.primary_type (samme
  // klassificering som RiderFilters/RiderScoutingTab), ingen nyt datafelt.
  const [riderType, setRiderType] = useState(RIDER_TYPE_KEYS[0]);
  const [targetPool, setTargetPool] = useState("free_agents");
  const [result, setResult] = useState(null);

  const needsCountry = scope === "country" || scope === "nm";
  const needsType = scope === "type";

  const handleSubmit = async (e) => {
    e.preventDefault();
    setResult(null);
    const criteria = needsCountry
      ? { scope, value: country, targetPool }
      : needsType
        ? { scope, value: riderType, targetPool }
        : { scope, targetPool };
    const r = await onSubmit(criteria);
    setResult(r);
  };

  return (
    <Section>
      <SectionHeader title={t("mission.form.title")} />
      <p className="text-cz-2 text-2xs mt-1 mb-2.5">{t("mission.form.subtitle")}</p>

      {/* #2644 del 2: targeting-valg — kontraktfrie (default/anbefalet) vs.
          ryttere på andre managers hold. */}
      <div
        role="radiogroup"
        aria-label={t("mission.form.targetPoolLabel")}
        className="flex gap-2.5 flex-wrap mb-1"
      >
        <TargetPoolCard
          id="target-pool-free-agents" name="targetPool" recommendedLabel={t("mission.form.recommended")}
          title={t("mission.form.pool.freeAgents.title")}
          subtitle={t("mission.form.pool.freeAgents.subtitle")}
          recommended
          selected={targetPool === "free_agents"}
          onSelect={() => setTargetPool("free_agents")}
        />
        <TargetPoolCard
          id="target-pool-other-teams" name="targetPool"
          title={t("mission.form.pool.otherTeams.title")}
          subtitle={t("mission.form.pool.otherTeams.subtitle")}
          selected={targetPool === "other_teams"}
          onSelect={() => setTargetPool("other_teams")}
        />
      </div>
      <p className="text-cz-3 text-2xs mt-1.5 mb-3">{t("mission.form.existenceGuarantee")}</p>
      <form onSubmit={handleSubmit} className="flex items-end gap-3 flex-wrap">
        <div>
          <label className={`block text-cz-3 text-3xs uppercase tracking-wider mb-1 ${SENTENCE_CASE}`}>{t("mission.form.scopeLabel")}</label>
          <Select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="u23">{t("mission.scope.u23")}</option>
            <option value="country">{t("mission.scope.country")}</option>
            <option value="nm">{t("mission.scope.nm")}</option>
            <option value="type">{t("mission.scope.type")}</option>
          </Select>
        </div>
        {needsCountry && (
          <div>
            <label className={`block text-cz-3 text-3xs uppercase tracking-wider mb-1 ${SENTENCE_CASE}`}>{t("mission.form.countryLabel")}</label>
            <Select value={country} onChange={(e) => setCountry(e.target.value)}>
              {countryCodes.map((code) => (
                <option key={code} value={code}>{getCountryName(code, countryLocale)}</option>
              ))}
            </Select>
          </div>
        )}
        {needsType && (
          <div>
            <label className={`block text-cz-3 text-3xs uppercase tracking-wider mb-1 ${SENTENCE_CASE}`}>{t("mission.form.typeLabel")}</label>
            <Select value={riderType} onChange={(e) => setRiderType(e.target.value)}>
              {RIDER_TYPE_KEYS.map((key) => (
                <option key={key} value={key}>{tTypes(`types.${key}`)}</option>
              ))}
            </Select>
          </div>
        )}
        <Button type="submit" variant="primary" size="sm" loading={busy} disabled={atCapacity}>
          {t("mission.form.submit")}
        </Button>
      </form>
      {/* #9119 fund 4: før kunne spilleren klikke og først bagefter få
          kapacitets-fejlen. Nu er knappen grå, og teksten siger hvornår. */}
      {atCapacity && (
        <p className="text-cz-2 text-2xs mt-2 mb-0 tabular-nums" role="status">
          {busyLabel(freeAt, t)}
        </p>
      )}
      {/* Varighed/pris fra jobConfig (SSOT: backend scoutEngine.SCOUT_JOB_CONFIG); fallbacks dækker kun før første fetch. */}
      <p className="text-cz-3 text-3xs mt-2.5 mb-0">
        {/* #3652: fallback rettet 14→1 (var stale siden #2458's 14→2-rebalance i
            juli, aldrig opdateret dengang — reelt kun synlig i vinduet før
            første /scouting/me-fetch). SSOT er stadig jobConfig fra serveren. */}
        {/* #3997: hours (ikke "dage") — den nye sandhed er "N timer efter afsendelse". */}
        {t("mission.form.costNote", { hours: (jobConfig?.missionDays ?? 1) * 24, cost: jobConfig?.missionCost ?? 6000 })}
      </p>
      {result && !result.ok && (
        <p className="text-cz-warning text-[12px] mt-2 mb-0">
          {t(`error.${result.error}`, { defaultValue: t("error.failed") })}
        </p>
      )}
    </Section>
  );
}

// #3854: spejderens navn på en aktiv opgave. Opgaver uden kendt spejder (fra før
// kapacitet pr. spejder, eller en fyret spejder) ligger hos den stærkeste, som
// serveren også regner dem.
/** @param {Array<{ id?: string, name?: string, isDefault?: boolean }> | null | undefined} scouts */
function scoutNameResolver(scouts, t) {
  const list = scouts ?? [];
  const byId = new Map(list.filter((s) => s.isDefault === false).map((s) => [s.id, s.name]));
  const fallback = list[0]?.isDefault === false ? list[0].name : t("scoutCard.defaultTitle");
  /** @param {{ staff_id?: string | null }} a */
  return (a) => byId.get(a?.staff_id ?? "") ?? fallback;
}

// Hvornår er spejderen ledig igen? Tidligste ready_at blandt de aktive opgaver,
// vist som "i dag/i morgen kl." (samme dagslogik som missionReadyLabel).
/** @param {Array<{ ready_at?: string | null }> | null | undefined} active @returns {string | null} */
function earliestActiveReadyAt(active) {
  let bestMs = Infinity;
  for (const a of active ?? []) {
    const ms = a?.ready_at ? Date.parse(a.ready_at) : NaN;
    if (Number.isFinite(ms) && ms < bestMs) bestMs = ms;
  }
  return Number.isFinite(bestMs) ? new Date(bestMs).toISOString() : null;
}

function busyLabel(freeAt, t) {
  const label = missionReadyLabel(freeAt);
  if (!label) return t("mission.form.busy");
  if (label.state === "due") return t("mission.form.busyDue");
  if (label.state === "today") return t("mission.form.busyToday", { time: label.time });
  if (label.state === "tomorrow") return t("mission.form.busyTomorrow", { time: label.time });
  return t("mission.form.busyOn", { date: formatDate(label.date), time: label.time });
}

// #9119 (ejer 6/12): "Der mangler faner", "en tabel med alle
// talentspejderrapporterne" og "Missioner og rapporter af enkelte ryttere skal
// ende i samme visning". Opgaver-fanen har spejdere, kø og ny mission;
// Rapporter-fanen har ÉN tabel (ScoutReportsTable) i stedet for de to gamle
// lister (missions-shortlists som flydende tekst + holdets enkelt-rapporter).
// URL'en er fane-tilstanden (/scouting?tab=reports), samme mønster som KlubPage.
// #9119: siden UDEN kontakten scouting_v2_9119 er uaendret fra foer (ejer 7/12:
// "bag den slukkede kontakt"). ShortlistFeed og TeamScoutHistory bruges kun der.
function ShortlistFeed({ completed, riderNames, t, tTypes }) {
  // #6551: en fuldført mission med tom liste skjules ikke længere. Enten fandt
  // spejderen ingen (hiddenCount 0), eller også er alle fund skjult siden
  // (fx et åbent akademi-tilbud eller en handel i gang); begge får én kort linje.
  // Tomme missioner har deres egen lille kvote, så de aldrig skubber en
  // shortlist med ryttere ud af top-10 (rækkefølgen bevares).
  const allMissions = completed.filter((c) => c.kind === "mission" && Array.isArray(c.result?.shortlist));
  const keep = new Set([
    ...allMissions.filter((m) => m.result.shortlist.length > 0).slice(0, 10),
    ...allMissions.filter((m) => m.result.shortlist.length === 0).slice(0, 3),
  ]);
  const missions = allMissions.filter((m) => keep.has(m));
  if (missions.length === 0) {
    return (
      <Section>
        <SectionHeader title={t("shortlist.title")} />
        <p className="text-cz-3 text-[12.5px] m-0">{t("shortlist.empty")}</p>
      </Section>
    );
  }
  return (
    <Section>
      <SectionHeader title={t("shortlist.title")} />
      {/* #3652 (spillerønske 11/8): HELE shortlisten får nu et gratis niveau-1-
          rapport, ikke kun topfundet (backend/lib/scoutSweep.js) — sagt højt her
          så listen ikke aflæses som "kun navne, ingen data". */}
      <p className="text-cz-3 text-2xs mt-1 mb-2.5">{t("shortlist.allReportedNote")}</p>
      <ul className="list-none p-0 m-0 space-y-3">
        {missions.map((m) => (
          <li key={m.id} className="border-t border-cz-border pt-2.5 first:border-0 first:pt-0">
            <p className={`text-cz-3 text-2xs font-mono uppercase tracking-[0.08em] m-0 ${SENTENCE_CASE}`}>
              {missionCriteriaLabel(m.mission_criteria, {
                translateScope: (s) => t(`mission.scope.${s}`),
                translateCountry: (code) => getCountryName(code),
                translateType: (key) => tTypes(`types.${key}`),
              })}
            </p>
            {m.result.shortlist.length === 0 && (
              <p className="text-cz-3 text-[12.5px] mt-1.5 mb-0">
                {m.hiddenCount > 0 ? t("shortlist.allHidden") : t("shortlist.noMatches")}
              </p>
            )}
            {m.result.shortlist.length > 0 && (
            <ul className="list-none p-0 m-0 mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
              {m.result.shortlist.map((riderId) => {
                // #2644 beslutning 4: rytterens NUVÆRENDE status (kontraktfri /
                // holdnavn) — serveren har allerede fjernet skjulte/usøgbare
                // ryttere (scoutReportVisibility.js), så alt her er reelt synligt.
                const status = m.riderStatus?.[riderId];
                const statusLabel = status?.status === "team"
                  ? status.teamName
                  : status?.status === "free_agent"
                    ? t("shortlist.statusFreeAgent")
                    : null;
                return (
                  <li key={riderId} className="text-cz-1 text-[13px]">
                    <RiderLink id={riderId} className="hover:text-cz-accent-t transition-colors">
                      {riderNames[riderId] ?? t("queue.loadingRider")}
                    </RiderLink>
                    {statusLabel && (
                      <span className="ms-1.5 text-2xs text-cz-3">· {statusLabel}</span>
                    )}
                    {riderId === m.result.top_rider_id && (
                      <span className={`ms-1.5 text-3xs font-mono uppercase tracking-[0.08em] text-cz-accent-t ${SENTENCE_CASE}`}>
                        {t("shortlist.topFind")}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

// #2721 — samlet liste over ryttere HOLDET har scoutet, uafhængigt af hvilken
// scout der gjorde det (ejer-løfte 4/8, Discord: "so you can see all riders
// scouted by your team in there as well"). Historik pr. scout findes allerede
// (#3203, StaffScoutHistoryTab); dette er den holds-brede pendant.
//
// #3369 fødte denne sektion, men fyldte den fra `completed` — samme kilde som
// ShortlistFeed, delt 20-cap PÅ TVÆRS af mission- og target-fuldførelser
// (loadCompletedAssignments). Audit 2026-08-15 flyttede #2721 tilbage til
// claude:todo, fordi det gap stadig består: en aktiv spiller kan skubbe egne
// ældre undersøgelser ud af top-20 med et par missioner, og historikken har
// præcis samme "kan ikke finde rytteren igen"-symptom issuet blev åbnet for.
// `teamHistory` (loadTeamScoutHistory, backend) er en EGEN target-only
// forespørgsel med 50-loft, afkoblet fra mission-completions — samme mønster
// pr.-scout-historikken (#3203) allerede bruger.
function TeamScoutHistory({ teamHistory, riderNames, t }) {
  // #9119: backenden sender nu op til 200 (Rapporter-tabellen); siden uden
  // kontakten viser fortsat de 50 nyeste som foer.
  const investigations = teamHistory.slice(0, 50);
  if (investigations.length === 0) {
    return (
      <Section>
        <SectionHeader title={t("teamHistory.title")} />
        <p className="text-cz-3 text-[12.5px] m-0">{t("teamHistory.empty")}</p>
      </Section>
    );
  }
  return (
    <Section>
      <SectionHeader title={t("teamHistory.title")} />
      <p className="text-cz-3 text-2xs mb-3">{t("teamHistory.subtitle")}</p>
      <ul className="list-none p-0 m-0 space-y-2">
        {investigations.map((row) => (
          <li key={row.id} className="flex items-center justify-between gap-3 border-t border-cz-border pt-2 first:border-0 first:pt-0">
            <span className="text-cz-1 text-[13px] min-w-0 truncate">
              {row.rider_id ? (
                <RiderLink id={row.rider_id} tab="scouting" className="hover:text-cz-accent-t transition-colors">
                  {riderNames[row.rider_id] ?? t("queue.loadingRider")}
                </RiderLink>
              ) : (
                <span className="text-cz-3">{t("teamHistory.riderUnavailable")}</span>
              )}
            </span>
            <span className="text-cz-3 text-2xs font-mono tabular-nums flex-none whitespace-nowrap">
              {t("teamHistory.levelValue", { level: row.target_level })}
              {" · "}
              {formatDate(row.completed_at, null, { day: "2-digit", month: "2-digit", year: "2-digit" })}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const VALID_TABS = ["jobs", "reports"];

export default function ScoutingCentralPage() {
  const { t } = useTranslation("scouting");
  // #3657: ryttertype-navne (samme namespace som RiderFilters/RiderScoutingTab)
  // til mission-scope "type" — både i formens dropdown og i queue/shortlist-labels.
  const { t: tTypes } = useTranslation("riderTypes");
  const titlesTabCounts = useTitlesTabCounts();
  const navigate = useNavigate();
  const central = useScoutingCentral();
  const [cancellingId, setCancellingId] = useState(null);
  // #9119 v2 bag kontakten scouting_v2_9119 (slukket = siden som foer).
  const v2 = useScoutingV2Flag();
  const [sheetOpen, setSheetOpen] = useState(false);

  const scouting = useScouting();
  const seasonYear = useActiveSeasonYear();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab = VALID_TABS.includes(tabParam ?? "") ? tabParam : "jobs";
  const changeTab = useCallback((next) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (next === "jobs") params.delete("tab");
      else params.set("tab", next);
      return params;
    }, { replace: true });
  }, [setSearchParams]);

  // Navne skal kun slås op for aktive enkelt-rytter-opgaver; Rapporter-tabellen
  // henter selv sine ryttere.
  const targetRiderIds = [...central.active, ...(central.queue ?? [])].filter((a) => a.kind === "target" && a.rider_id).map((a) => a.rider_id);
  // Uden kontakten viser siden som foer missionernes fund og holdets historik ved navn.
  const legacyRiderIds = v2 ? [] : [
    ...central.completed.filter((c) => c.kind === "mission").flatMap((c) => c.result?.shortlist ?? []),
    ...(central.teamHistory ?? []).map((c) => c.rider_id).filter(Boolean),
  ];
  const riderNames = useRiderNames([...new Set([...targetRiderIds, ...legacyRiderIds])]);
  const serverReportCount = useMemo(
    () => buildScoutReportRows({ completed: central.completed, teamHistory: central.teamHistory }).length,
    [central.completed, central.teamHistory],
  );
  // Tabellen melder det synlige antal (uden ryttere, der er stoppet siden), så
  // fanens tal altid er det samme som tabellens.
  const [visibleReportCount, setVisibleReportCount] = useState(/** @type {number | null} */ (null));
  const reportCount = visibleReportCount ?? serverReportCount;
  const missionLabel = useCallback((criteria) => missionCriteriaLabel(criteria, {
    translateScope: (s) => t(`mission.scope.${s}`),
    translateCountry: (code) => getCountryName(code),
    translateType: (key) => tTypes(`types.${key}`),
  }), [t, tTypes]);

  const handleCancel = useCallback(async (id) => {
    setCancellingId(id);
    await central.cancelAssignment(id);
    setCancellingId(null);
  }, [central]);

  if (central.loading) return <PageLoader />;

  // #2849 bølge 6 (audit-fund "manglende fejltilstand"): en fejlet
  // /api/scouting/central-hentning efterlod tidligere siden i en tavs
  // tom-tilstand (scout=null, ingen kø, ingen shortlist) — umuligt at skelne
  // fra "du har ikke startet noget endnu". Canonical ErrorState + retry (via
  // hookens refresh) i stedet.
  if (central.error) {
    return (
      <div className="max-w-4xl mx-auto">
        <ErrorState
          title={t("error.load.title")}
          description={t("error.load.description")}
          action={<Button size="sm" variant="secondary" onClick={central.refresh}>{t("error.load.retry")}</Button>}
        />
      </div>
    );
  }

  if (!central.enabled) {
    return (
      <div className="max-w-4xl mx-auto">
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
      </div>
    );
  }

  const atCapacity = central.perStaff && central.scouts?.length
    ? central.scouts.every((s) => (s.activeCount ?? 0) >= (s.capacity ?? 1))
    : central.active.length >= (central.capacity ?? 1);

  if (v2) {
    const queued = central.queue?.length ?? 0;
    const jobCfg = /** @type {{ missionCost?: number, missionDays?: number } | null | undefined} */ (central.jobConfig);
    const missionCost = jobCfg?.missionCost ?? 6000;
    const missionHours = (jobCfg?.missionDays ?? 1) * 24;
    const queueRows = central.queueEnabled ? (central.queue ?? []) : [];
    const hasJobs = central.active.length > 0 || queueRows.length > 0;
    // T2 (op til 1600 px): fanerne har tabeller (PAGE_TEMPLATES regel 2, ejer 12/11, #8070).
    return (
      <div className="max-w-[1600px] mx-auto">
        <PageHeader
          title={t("page.title")}
          subtitle={t("v2.subtitle")}
          actions={(
            <Button variant="primary" size="sm" onClick={() => setSheetOpen(true)}>{t("v2.startMission")}</Button>
          )}
        />
        <Tabs value={tab} onChange={changeTab} className="mb-3">
          <TabList label={t("tabs.label")}>
            <Tab value="jobs">{t("tabs.jobs")}</Tab>
            <Tab value="reports">
              {titlesTabCounts ? stripTabCount(t("tabs.reports", { count: reportCount })) : t("tabs.reports", { count: reportCount })}
            </Tab>
          </TabList>
        </Tabs>
        {/* Tabellen er altid monteret (skjult på Jobs), så fanens tal er det synlige antal fra start. */}
        <div hidden={tab !== "reports"}>
          <ScoutReportsTable
            completed={central.completed}
            teamHistory={central.teamHistory ?? []}
            scouting={scouting}
            seasonYear={seasonYear}
            missionLabel={missionLabel}
            onVisibleCount={setVisibleReportCount}
            onGoToJobs={() => setSheetOpen(true)}
            framedFilters
          />
        </div>
        {tab !== "reports" && (
          <div data-testid="scouting-jobs">
            {/* #9447: ingen løse rækker mellem faner og indhold (PAGE_TEMPLATES L27, TASTE P9). Uden opgaver
                vises den kanoniske EmptyState med én handling (PAGE_TEMPLATES L95, TASTE P6), på samme måde
                som Rapporter-fanen; tabellen har ingen værktøjslinje, så intet går tabt ved skiftet. */}
            {hasJobs ? (
              <ScoutJobsTable
                active={central.active}
                queue={queueRows}
                riderNames={riderNames}
                missionLabel={missionLabel}
                scoutNameFor={scoutNameResolver(central.scouts, t)}
                jobConfig={central.jobConfig}
                freeAt={earliestActiveReadyAt(central.active)}
                cancellingId={cancellingId}
                onCancel={handleCancel}
                onStartMission={() => setSheetOpen(true)}
                // Fejler fjernelsen (fx er opgaven netop startet), hentes koeen igen, saa listen viser det, der er sandt.
                onRemove={(id) => { void central.removeQueued(id).then((r) => { if (!r.ok) void central.refresh(); }); }}
              />
            ) : (
              <EmptyState
                title={t("v2.jobs.emptyTitle")}
                description={t("v2.jobs.emptyBody", { cost: missionCost, hours: missionHours })}
                action={<Button size="sm" variant="secondary" onClick={() => setSheetOpen(true)}>{t("v2.startMission")}</Button>}
              />
            )}
            {/* #9447: spejdernes status og kapacitet er tal og status og står under indholdet, hvor
                tællelinjen hører til (TASTE P21), ikke mellem faner og tabel. */}
            <div className="mt-2">
              <ScoutsOverview
                scout={central.scout}
                scouts={central.scouts}
                perStaff={Boolean(central.perStaff)}
                capacity={central.capacity ?? 1}
                running={central.active.length}
                queued={queued}
                queueEnabled={Boolean(central.queueEnabled)}
                queueMax={central.queueMax ?? 5}
              />
            </div>
            {central.queueEnabled && (
              <p className="text-cz-3 text-2xs mt-2 mb-0">{t("v2.jobs.note", { max: central.queueMax })}</p>
            )}
          </div>
        )}
        <MissionSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          onSubmit={central.startMission}
          busy={central.busy}
          atCapacity={atCapacity}
          queueEnabled={central.queueEnabled}
          queueLength={queued}
          queueMax={central.queueMax}
          freeAt={earliestActiveReadyAt(central.active)}
          missionCost={missionCost}
          missionHours={missionHours}
        />
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        actions={central.scout?.id ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate(`/staff/${central.scout.id}`)}
          >
            {t("scoutCard.viewProfile")}
            <ChevronRightIcon size={13} aria-hidden="true" />
          </Button>
        ) : null}
      />

      <SectionStack>
        <ScoutCard scout={central.scout} scouts={central.scouts} perStaff={central.perStaff} capacity={central.capacity} t={t} />
        <ActiveQueue active={central.active} riderNames={riderNames} scoutNameFor={central.perStaff ? scoutNameResolver(central.scouts, t) : null} onCancel={handleCancel} cancellingId={cancellingId} jobConfig={central.jobConfig} t={t} tTypes={tTypes} />
        <MissionForm
          onSubmit={central.startMission}
          busy={central.busy}
          jobConfig={central.jobConfig}
          atCapacity={atCapacity}
          freeAt={earliestActiveReadyAt(central.active)}
          t={t}
          tTypes={tTypes}
        />
        <ShortlistFeed completed={central.completed} riderNames={riderNames} t={t} tTypes={tTypes} />
        <TeamScoutHistory teamHistory={central.teamHistory ?? []} riderNames={riderNames} t={t} />
      </SectionStack>
    </div>
  );
}
