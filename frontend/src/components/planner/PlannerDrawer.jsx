// Season Planner — kontekst-skuffe (spec §3B): race-fokus + rytter-fokus.
//
// Race-fokus: rute-profil (Option A glyf+linje, folder ud til Option B etape-strip
// på tap — ejer-valg 13/7) + egne ryttere rangeret efter egnethed (klient-side via
// riderSuitability) + rival-neutralisering + egnetheds-tooltip (profil → matchende
// evner). Rytter-fokus: evne-barer + foreslået build/taper-blok pr. peak m.
// "Auto-plan training" (accept-endpoint) + fjern-peak + vælg-mål-løb.
import { useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { riderSuitability } from "../../lib/suitability";
import { statStyle } from "../../lib/statColor";
import { Flag } from "../Flag";
import RiderTypeBadge from "../rider/RiderTypeBadge";
import { useBlockedAction } from "../../lib/useBlockedAction.js";
import {
  Section, StarIcon, ExternalLinkIcon, ChartLineIcon, ChevronUpIcon, ChevronDownIcon,
  XIcon, CheckIcon, ArrowUpIcon, ArrowDownIcon, BlockedNote,
} from "../ui";
import RiderNameCell from "../rider/RiderNameCell.jsx";
import { formatOrdinalShort, formatRaceDateLabel, riderFullName, dateToOrdinal } from "./plannerShared";
// #4212/#4271 "kortet som kontrakt": genbrug PRÆCIS samme værdi-linje som
// Trup-fanen (effekt/dip/vindue/lås) — to formler for samme tal er
// #3071-fejlklassen.
import { PeakValue } from "./PlannerSquad";
import { isPeakTargetOpen, isYouthPlannerRider, riderSeasonLoad } from "./plannerSquadModel";

// Evnens navn, som det staar paa rytterprofilen, i stedet for den engelske noegle.
const abilityName = (t, key) => t(`rider:racePreview.derived.${key}`, { defaultValue: key.replace(/_/g, " ") });

// #3012: egen komponent — useBlockedAction er et hook og kan ikke kaldes
// betinget inde i .map()/en renderet-gren uden at bryde rules-of-hooks. Hver
// rytterrække får sin egen instans, så knappen har sin egen reasonId/pulseKey.
function PeakButton({ maxed, maxPerRider, busy, onCreatePeak, t }) {
  const block = useBlockedAction(maxed ? t("drawer.race.maxedReached", { max: maxPerRider }) : null);
  return (
    <div className="flex flex-col items-end gap-0.5">
      <button
        className="text-3xs border border-cz-border rounded-cz px-2 py-1 hover:bg-cz-subtle disabled:opacity-40"
        disabled={busy}
        {...block.blockedProps}
        onClick={block.guard(onCreatePeak)}
      >{t("drawer.race.setPeak")}</button>
      {block.blocked && (
        <BlockedNote id={block.reasonId} pulseKey={block.pulseKey} className="text-3xs max-w-[110px] text-end">
          {block.reason}
        </BlockedNote>
      )}
    </div>
  );
}

function StageMini({ terrain, summit }) {
  const ink = "var(--text-1)", gold = "rgb(var(--accent-t))";
  let body;
  if (terrain === "mountain") body = <path d="M0 26 L34 6 L66 20 L100 2 L100 28 L0 28 Z" fill={ink} opacity="0.72" />;
  else if (terrain === "hilly") body = <path d="M0 26 L20 14 L40 22 L60 12 L80 20 L100 14 L100 28 L0 28 Z" fill={ink} opacity="0.55" />;
  else if (terrain === "itt" || terrain === "ttt") body = <g><circle cx="50" cy="14" r="8" fill="none" stroke={ink} strokeWidth="2.2" /><line x1="50" y1="14" x2="58" y2="7" stroke={ink} strokeWidth="2.2" /></g>;
  else body = <rect x="0" y="21" width="100" height="6" fill={ink} opacity="0.42" />;
  return (
    <svg viewBox="0 0 100 28" width="100%" height="26" preserveAspectRatio="none" style={{ display: "block", margin: "2px 0" }} aria-hidden="true">
      {body}
      {summit && terrain !== "itt" && terrain !== "ttt" && <circle cx="100" cy={terrain === "mountain" ? 2 : 14} r="3.2" fill={gold} />}
    </svg>
  );
}

function RaceDrawer({ race, riders: allRiders, maxPerRider, today, onCreatePeak, busy, divisionPending }) {
  const { t } = useTranslation(["planner", "rider"]);
  const months = t("months", { returnObjects: true });
  const [showProfiles, setShowProfiles] = useState(false);
  const summary = race.profileSummary || { stages: race.stages ?? 1, summitFinishes: 0 };

  // #5992: kun seniortruppen rangeres. Peak-mål er seniorkalenderens løb, og
  // et startet eller kørt løb kan ikke længere vælges som mål.
  const riders = (allRiders || []).filter((rd) => !isYouthPlannerRider(rd));
  const raceOpen = isPeakTargetOpen(race, dateToOrdinal(today));
  const ranked = riders
    .map((rd) => ({ rider: rd, ...riderSuitability(rd.abilities, race.demandVector) }))
    .sort((a, b) => b.score - a.score);
  const demands = ranked[0]?.contributions?.slice(0, 3) || [];

  // #2455: skeln mellem en ÆGTE peak og et endnu-uaccepteret assistent-forslag
  // her, så "Sæt peak" forbliver klikbart (= accept) for et forslag i stedet
  // for at falde tavst til den statiske "allerede topper her"-tekst.
  const peakingSet = new Set();
  const suggestingSet = new Set();
  for (const rd of riders) for (const p of rd.peaks || []) {
    if (p.targetRaceId !== race.id) continue;
    if (p.isSuggestion) suggestingSet.add(rd.id); else peakingSet.add(rd.id);
  }

  return (
    <div>
      <div className="flex justify-between items-start border-b border-cz-border pb-2 mb-3 gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <svg width="30" height="18" viewBox="0 0 30 18" aria-hidden="true" className="mt-0.5 shrink-0"><path d="M0 17 L7 5 L12 12 L18 2 L24 10 L30 6 L30 17 Z" fill="var(--text-1)" opacity="0.82" /></svg>
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-cz-1 truncate">{race.name}</div>
            {/* #2568: dato var slet ikke i skuffe-headeren — "hvornår køres løbet"
                skal stå direkte hos navnet, ikke kun som en chip på tidslinjen. */}
            <div className="text-2xs text-cz-2 mt-0.5">
              <span className="text-cz-1">{formatRaceDateLabel(race, months)}</span>
              {" · "}{t("drawer.race.summary", { stages: summary.stages, summits: summary.summitFinishes })}
              {race.terrain ? ` · ${t(`terrain.${race.terrain}`)}` : ""}
            </div>
            <Link
              to={`/races/${race.id}`}
              className="inline-flex items-center gap-1 text-2xs text-cz-accent-t hover:underline mt-1"
            >
              {t("drawer.race.viewPage")}<ExternalLinkIcon size={13} aria-hidden="true" />
            </Link>
          </div>
        </div>
        <div className="text-right text-3xs text-cz-2 shrink-0">
          {t("drawer.race.rivalThreat")}<br />
          <span className="font-mono text-[14px] text-cz-1">{t("drawer.race.rivalCount", { count: race.rivalPeakCount || 0 })}</span>
        </div>
      </div>

      {demands.length > 0 && (
        <div className="text-3xs text-cz-3 mb-2">
          <span>{t("drawer.race.demands")}:</span>{" "}
          {demands.map((d, i) => <span key={d.ability}>{i > 0 ? " · " : ""}{abilityName(t, d.ability)}</span>)}
        </div>
      )}

      {race.stageProfiles?.length > 1 && (
        <>
          <button
            className="flex items-center gap-1.5 border border-cz-border rounded-cz px-2.5 py-1.5 text-2xs text-cz-1 hover:bg-cz-subtle mb-2"
            aria-expanded={showProfiles} onClick={() => setShowProfiles((v) => !v)}
          >
            <ChartLineIcon size={15} className="text-cz-accent-t" aria-hidden="true" />
            {showProfiles ? t("drawer.race.hideProfiles") : t("drawer.race.viewProfiles")}
            {showProfiles ? <ChevronUpIcon size={15} aria-hidden="true" /> : <ChevronDownIcon size={15} aria-hidden="true" />}
          </button>
          {showProfiles && (
            <div className="grid gap-1.5 mb-3" style={{ gridTemplateColumns: `repeat(${Math.min(6, race.stageProfiles.length)}, minmax(0, 1fr))` }}>
              {race.stageProfiles.slice(0, 12).map((s) => (
                <Link
                  key={s.stage}
                  to={`/races/${race.id}?stage=${s.stage}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t("drawer.race.openStage", { stage: s.stage })}
                  aria-label={t("drawer.race.openStage", { stage: s.stage })}
                  className={`group relative block rounded-cz p-1.5 text-center cursor-pointer hover:border-cz-accent-t ${s.summit ? "bg-cz-subtle border border-cz-accent-t" : "bg-cz-body border border-cz-border"}`}
                >
                  <ExternalLinkIcon size={10} aria-hidden="true" className="absolute top-1 right-1 text-cz-3 opacity-0 group-hover:opacity-100" />
                  <div className="font-mono text-3xs text-cz-3">S{s.stage}</div>
                  <StageMini terrain={s.terrain} summit={s.summit} />
                  <div className={`text-3xs ${s.summit ? "text-cz-accent-t" : "text-cz-2"}`}>{t(`terrain.${s.terrain}`)}</div>
                </Link>
              ))}
            </div>
          )}
        </>
      )}

      <div className="text-3xs text-cz-3 mb-1.5">{t("drawer.race.rankedTitle")}</div>
      <div className="flex flex-col gap-1.5">
        {ranked.map(({ rider, score, contributions }) => {
          const peaking = peakingSet.has(rider.id);
          const suggestingHere = suggestingSet.has(rider.id);
          // #2455: kun ÆGTE peaks tæller mod maks — et uaccepteret forslag må
          // ikke blokere manageren fra at acceptere (=oprette) det via denne knap.
          const realPeakCount = (rider.peaks || []).filter((p) => !p.isSuggestion).length;
          const maxed = realPeakCount >= maxPerRider;
          const top = contributions.slice(0, 2).map((c) => `${abilityName(t, c.ability)} ${c.value}`).join(" · ");
          return (
            <div key={rider.id} className="flex items-center gap-2.5">
              <span className="w-6 shrink-0 flex items-center justify-center">
                {rider.nationality ? <Flag code={rider.nationality} className="text-[12px]" /> : <span className="font-mono text-3xs text-cz-2">—</span>}
              </span>
              <span className="text-[12px] text-cz-1 w-28 break-words leading-tight sm:w-40" title={top}>{riderFullName(rider)}</span>
              <span className="flex-1 h-2 bg-cz-subtle rounded-cz-pill overflow-hidden" title={top}>
                <span className="block h-full rounded-cz-pill" style={{ width: `${score}%`, background: score > 70 ? "var(--text-1)" : score > 45 ? "var(--text-2)" : "var(--text-3)" }} />
              </span>
              <span className="font-mono text-[12px] text-cz-1 w-6 text-right">{score}</span>
              {peaking ? (
                <span className="text-3xs text-cz-accent-t w-[74px] text-right inline-flex items-center justify-end gap-0.5"><CheckIcon size={10} aria-hidden="true" /> {t("drawer.race.alreadyPeaking")}</span>
              ) : !raceOpen ? (
                <span className="text-3xs text-cz-3 w-[74px] text-right">{t("drawer.race.started")}</span>
              ) : divisionPending ? (
                // #3018: serveren afviser peaks mod en sæson hvor divisionen ikke
                // er afgjort (division_not_settled). Vis grunden frem for en knap
                // der garanteret fejler — egnetheds-rangeringen ovenfor er stadig
                // ægte information at orientere sig i.
                <span className="text-3xs text-cz-3 w-[74px] text-right">{t("drawer.race.peaksLocked")}</span>
              ) : (
                <div className="flex flex-col items-end gap-0.5 w-[110px]">
                  {suggestingHere && (
                    <span className="inline-flex items-center gap-0.5 text-3xs text-cz-3">
                      <StarIcon size={9} aria-hidden="true" />{t("drawer.race.suggestedHere")}
                    </span>
                  )}
                  <PeakButton
                    maxed={maxed}
                    maxPerRider={maxPerRider}
                    busy={busy}
                    onCreatePeak={() => onCreatePeak(rider.id, race.id)}
                    t={t}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AbilityBars({ abilities, stacked = false }) {
  const { t } = useTranslation(["planner", "rider"]);
  const entries = Object.entries(abilities || {}).map(([k, v]) => ({ k, v: Number(v) || 0 })).sort((a, b) => b.v - a.v).slice(0, 6);
  return (
    <div className={`grid gap-x-4 gap-y-1.5 ${stacked ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-2"}`}>
      {entries.map(({ k, v }) => (
        <div key={k} className="flex items-center gap-2">
          <span className="w-24 text-2xs leading-tight text-cz-2 sm:w-28">{abilityName(t, k)}</span>
          <span className="flex-1 h-1.5 bg-cz-subtle rounded-cz-pill overflow-hidden"><span className="block h-full rounded-cz-pill" style={{ width: `${v}%`, background: "var(--text-1)" }} /></span>
          <span className="font-mono text-2xs text-cz-1 w-6 text-right">{v}</span>
        </div>
      ))}
    </div>
  );
}

function RiderDrawer({ rider, load, races, maxPerRider, months, today, paybackDays, onCreatePeak, onRemovePeak, onAccept, onAcceptSuggestion, onDismissSuggestion, busy }) {
  const { t } = useTranslation(["planner", "rider"]);
  // #5321: samme server-beregnede rating som resten af appen — se MasterCanvas
  // for hvorfor den aldrig regnes lokalt af `rider.abilities`.
  const ovr = rider.rating;
  // #2455: kun ÆGTE peaks tæller mod maks — uaccepterede forslag fylder ikke
  // "pick a target race"-dropdownen op (den ville ellers ALDRIG vises for en
  // rytter assistenten allerede har foreslået to peaks til).
  const canAddPeak = (rider.peaks || []).filter((p) => !p.isSuggestion).length < maxPerRider;
  const todayOrd = dateToOrdinal(today);
  // #5992: kun løb der ikke er startet (samme regel som Squad-fanens dropdown).
  const targetable = (races || []).filter((r) => r.isMine && isPeakTargetOpen(r, todayOrd)
    && !(rider.peaks || []).some((p) => p.targetRaceId === r.id))
    .sort((a, b) => (dateToOrdinal(a.date) || 0) - (dateToOrdinal(b.date) || 0));

  return (
    <div>
      <div className="flex justify-between items-center border-b border-cz-border pb-2 mb-3 pe-8">
        <div>
          <div className="text-[15px] font-semibold text-cz-1">
            {load ? <RiderNameCell id={rider.id} name={riderFullName(rider)} wrap className="inline-flex items-center hover:text-cz-accent-t pointer-coarse:min-h-11" /> : riderFullName(rider)}
          </div>
          <div className="flex items-center gap-2 mt-1.5">
            {rider.primaryType && <RiderTypeBadge primaryType={rider.primaryType} secondaryType={rider.secondaryType} size="sm" />}
            {rider.nationality && <Flag code={rider.nationality} className="text-[14px]" />}
          </div>
          {/* #8419: Form paa planlaegningssiden har alder og loebsdage her i stedet for i listen. */}
          {load && (
            <div className="mt-1 font-data text-2xs tabular-nums text-cz-2" title={load.raceDays > 0 ? t("squad.loadTitle", { races: load.races, days: load.raceDays }) : undefined}>
              {[
                rider.age != null ? t("squad.age", { age: rider.age }) : null,
                load.raceDays > 0 ? t("squad.load", { days: load.raceDays }) : null,
              ].filter(Boolean).join(" · ")}
            </div>
          )}
        </div>
        {/* #2447: OVR-badge farvet efter statStyle (samme SSOT som auktioner/rytter-
            profil) i stedet for plain cz-1-tekst uden nogen farve-signal. */}
        <div className="text-right flex flex-col items-end gap-1">
          <span className="inline-flex items-center justify-center min-w-[34px] font-mono font-bold text-[16px] px-1.5 py-0.5 rounded-cz" style={statStyle(ovr, { scale: "rating" })}>{ovr ?? "—"}</span>
          <div className="text-3xs text-cz-3 font-mono">{t("ovr.label")}</div>
        </div>
      </div>

      <div className="text-3xs text-cz-3 mb-1.5">{t("drawer.rider.abilities")}</div>
      <AbilityBars abilities={rider.abilities} stacked={!!load} />

      <div className="mt-4 flex flex-col gap-3">
        {(rider.peaks || []).length === 0 && <div className="text-2xs text-cz-2">{t("drawer.rider.noPeak")}{load && ` ${t("squad.value.unset")}`}</div>}
        {(rider.peaks || []).map((p) => {
          // #3088/#4212: assistenten kan anbefale INTET (yderligere) peak —
          // en rent informativ, stiplet ghost-anbefaling uden mål-løb. "Behold
          // én peak" genbruger PRÆCIS samme dismiss-mekanisme (sæson-scoped,
          // peak_suggestions_dismissed_season_id) som "Nulstil til blank" nedenfor.
          if (p.isNoPeakSuggestion) {
            return (
              <div key={p.id} className="rounded-cz border border-dashed border-cz-accent-t p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-cz-1">
                  <StarIcon size={12} className="shrink-0 text-cz-accent-t" aria-hidden="true" />
                  {t("assistant.noPeakTitle")}
                </div>
                <div className="mb-2 text-3xs text-cz-3">{t("assistant.reasonNoPeak")}</div>
                <button
                  className="text-3xs border border-cz-border rounded-cz px-2.5 py-1.5 pointer-coarse:min-h-11 hover:bg-cz-subtle disabled:opacity-40"
                  disabled={busy}
                  onClick={() => onDismissSuggestion(rider.id)}
                >{t("assistant.keepOnePeak")}</button>
              </div>
            );
          }
          const block = p.suggestedTrainingBlock;
          const focus = block?.recommendedFocus;
          const target = load ? (races || []).find((r) => r.id === p.targetRaceId) : null;
          // #2455: et FORSLAG er hverken låst, redigerbart via accept-training
          // (ingen ægte plan-id endnu), eller fjernbart med den normale "Remove
          // peak" — det accepteres (→ opretter en ægte plan, samme knap-mønster
          // som RaceDrawer's "Sæt peak") eller nulstilles (helt program, ikke
          // ét peak ad gangen — matcher issue-krav "nulstille til blank").
          return (
            <div key={p.id} className={`border rounded-cz p-3 ${p.isSuggestion ? "border-dashed border-cz-accent-t" : "border-cz-border"}`}>
              <div className="flex justify-between items-center mb-1.5 gap-2">
                <div className={`text-[12.5px] text-cz-1 font-medium flex items-center gap-1.5 min-w-0 ${load ? "flex-wrap" : ""}`}>
                  <span className={load ? "min-w-0 break-words" : "truncate"}>{t("drawer.rider.peakFor", { race: p.targetRaceName || "—" })}</span>
                  {p.isSuggestion && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-cz-pill border border-cz-accent-t px-1.5 py-0.5 text-3xs font-normal text-cz-accent-t">
                      <StarIcon size={9} aria-hidden="true" />{t("assistant.badge")}
                    </span>
                  )}
                </div>
                {p.isSuggestion ? (
                  <button className="shrink-0 text-3xs text-cz-2 pointer-coarse:min-h-11 pointer-coarse:px-2 hover:text-cz-1 disabled:opacity-40" disabled={busy} onClick={() => onDismissSuggestion(rider.id)}>
                    {t("assistant.reset")}
                  </button>
                ) : (
                  // #3094: samme "hvorfor + hvornår" som Trup-fanen — en disabled
                  // knap uden forklaring var selve klagen (jonasnielsen_05591 4/8:
                  // "kan ikke fjerne hans ene peak").
                  <button
                    className="inline-flex shrink-0 items-center gap-1 text-3xs text-cz-2 hover:text-cz-1 disabled:opacity-40 pointer-coarse:min-h-11"
                    disabled={busy || p.locked}
                    title={p.locked ? t("squad.lockedTooltip", { date: formatOrdinalShort(dateToOrdinal(p.windowStart), months) }) : undefined}
                    onClick={() => onRemovePeak(p.id)}
                  >
                    <XIcon size={13} aria-hidden="true" /> {t("drawer.rider.removePeak")}
                  </button>
                )}
              </div>
              {target && <div className="mb-1 font-data text-2xs tabular-nums text-cz-2">{t("formPlan.fit", { fit: riderSuitability(rider.abilities, target.demandVector).score })}</div>}
              {p.isSuggestion ? (
                <div className="text-3xs text-cz-2 mb-2">
                  {t("drawer.rider.windowLabel", { start: formatOrdinalShort(dateToOrdinal(p.windowStart), months), end: formatOrdinalShort(dateToOrdinal(p.windowEnd), months) })}
                </div>
              ) : (
                // #4212/#4271 "kortet som kontrakt": effekt (+X form i vinduet),
                // dip efter vinduet, vindue + låsedato — SAMME komponent og
                // SAMME tal som Trup-fanen, aldrig en anden formel for samme ting.
                <div className="mb-2">
                  <PeakValue peak={p} paybackDays={paybackDays} months={months} />
                </div>
              )}
              {p.isSuggestion && (
                <div className="text-3xs text-cz-3 mb-2">
                  {t(p.suggestionReason === "registered" ? "assistant.reasonRegistered" : "assistant.reasonSuitability")}
                </div>
              )}
              {focus && <div className="text-3xs text-cz-3 mb-2">{t("drawer.rider.focus", { focus: t(`focus.${focus}`, focus) })}</div>}
              {p.isSuggestion ? (
                <button className="inline-flex items-center gap-1 text-3xs border border-cz-accent-t text-cz-accent-t rounded-cz px-2.5 py-1.5 pointer-coarse:min-h-11 hover:bg-cz-subtle disabled:opacity-40" disabled={busy} onClick={() => onAcceptSuggestion(rider.id, p.targetRaceId)}>
                  <CheckIcon size={12} aria-hidden="true" /> {t("assistant.accept")}
                </button>
              ) : block && (
                <div className="flex gap-2 flex-wrap">
                  <button className="text-3xs border border-cz-border rounded-cz px-2.5 py-1.5 pointer-coarse:min-h-11 hover:bg-cz-subtle disabled:opacity-40" disabled={busy} onClick={() => onAccept(p.id, "build", rider)}>
                    <ArrowUpIcon size={12} aria-hidden="true" /> {t("drawer.rider.build")} · {t("drawer.rider.autoPlan")}
                  </button>
                  <button className="text-3xs border border-cz-border rounded-cz px-2.5 py-1.5 pointer-coarse:min-h-11 hover:bg-cz-subtle disabled:opacity-40" disabled={busy} onClick={() => onAccept(p.id, "taper", rider)}>
                    <ArrowDownIcon size={12} aria-hidden="true" /> {t("drawer.rider.taper")} · {t("drawer.rider.autoPlan")}
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {canAddPeak && targetable.length > 0 && (
          <label className="flex flex-col gap-1 mt-1">
            <span className="text-3xs text-cz-3">{t("drawer.rider.pickRace")}</span>
            <select
              className="bg-cz-card border border-cz-border rounded-cz px-2 py-1.5 text-[12px] text-cz-1 pointer-coarse:min-h-11"
              value="" disabled={busy}
              onChange={(e) => { if (e.target.value) onCreatePeak(rider.id, e.target.value); }}
            >
              <option value="">—</option>
              {targetable.map((r) => (
                <option key={r.id} value={r.id}>{formatOrdinalShort(dateToOrdinal(r.date), months)} · {r.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}

export default function PlannerDrawer({ mode, race, rider, riders, races, maxPerRider, months, today, paybackDays, onClose, onCreatePeak, onRemovePeak, onAccept, onAcceptSuggestion, onDismissSuggestion, busy, divisionPending, showLoad = false }) {
  const { t } = useTranslation(["planner", "rider"]);
  const Frame = showLoad ? "div" : Section;
  return (
    // Under sin egen raekke i listen (showLoad) staar ruden uden egen ramme, saa der ikke er kort inde i et kort.
    <Frame className={showLoad ? "relative border-t border-cz-border pt-3" : "relative"}>
      <button className={`absolute right-3 text-cz-2 hover:text-cz-1 pointer-coarse:-m-3 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center ${showLoad ? "top-3 xl:right-0" : "top-3"}`} aria-label={t("drawer.close")} onClick={onClose}>
        <XIcon size={18} aria-hidden="true" />
      </button>
      {mode === "race" && race && <RaceDrawer race={race} riders={riders} maxPerRider={maxPerRider} today={today} onCreatePeak={onCreatePeak} busy={busy} divisionPending={divisionPending} />}
      {mode === "rider" && rider && (
        <RiderDrawer
          rider={rider} load={showLoad ? riderSeasonLoad({ rider, races }) : null} races={races} maxPerRider={maxPerRider} months={months} today={today} paybackDays={paybackDays}
          onCreatePeak={onCreatePeak} onRemovePeak={onRemovePeak} onAccept={onAccept}
          onAcceptSuggestion={onAcceptSuggestion} onDismissSuggestion={onDismissSuggestion}
          busy={busy}
        />
      )}
    </Frame>
  );
}
