// #8419 · Form: Trup (rytter for rytter) og Loeb (loeb for loeb), ejer 1/1. Samme plan, samme forslag og samme kald i
// begge; kun raekkefoelgen er forskellig. Type, alder, loebsdage, laasedato og hele prisen for en formtop staar i
// rytterens rude, som aabner lige under hans linje.
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import * as ui from "../ui/index.js";
import { statStyle as statStyleBase } from "../../lib/statColor.js";
import { dateToOrdinal as dateToOrdinalBase, formatOrdinalShort as formatOrdinalShortBase, formatRaceDateLabel as formatRaceDateLabelBase, riderFullName as riderFullNameBase } from "../planner/plannerShared.js";
import { locksImmediatelyRaceIds as locksImmediatelyRaceIdsBase } from "../planner/plannerSquadModel.js";
import { peakRaceOptions } from "../planner/peakRaceOptions.ts";
import { YouthPeaksSection as YouthPeaksSectionBase } from "../planner/PlannerSquad.jsx";
import { AlertTriangleIcon, Button, ChevronDownIcon, ChevronRightIcon, Flag, FlagIcon, StarIcon, XIcon } from "./primitives.ts";
import {
  otherRaces,
  ownPeakCount,
  planRaceBlocks,
  planRiders,
  riderChoicesFor,
  riderEntries,
  type PlanEntry,
  type PlanRace,
  type PlanRaceBlock,
  type PlanRider,
} from "./formPlanModel.ts";

type AnyComponent = (props: any) => any;
const LockIcon = ui.LockIcon as AnyComponent;
const PlusIcon = ui.PlusIcon as AnyComponent;
const InfoIcon = ui.InfoIcon as AnyComponent;
const Tooltip = ui.Tooltip as AnyComponent;
const YouthPeaksSection = YouthPeaksSectionBase as AnyComponent;
const statStyle = statStyleBase as (value: unknown, opts: { scale: string }) => Record<string, string>;
const dateToOrdinal = dateToOrdinalBase as (date: unknown) => number | null;
const formatOrdinalShort = formatOrdinalShortBase as (ord: number | null, months: unknown) => string;
const formatRaceDateLabel = formatRaceDateLabelBase as (race: unknown, months: unknown) => string;
const riderFullName = riderFullNameBase as (rider: unknown) => string;
const locksImmediatelyRaceIds = locksImmediatelyRaceIdsBase as (args: { races: unknown[]; todayOrd: number | null }) => Set<string>;

// 44 px at ramme med en finger, ogsaa paa en stor trykskaerm; ellers den taette raekke fra tegningen.
const TAP = "min-h-11 xl:min-h-8 pointer-coarse:min-h-11";
const FOCUS = "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-cz-accent-t";

export interface FormPlanActions {
  onCreatePeak: (riderId: string, raceId: string) => unknown;
  onRetarget: (planId: string, raceId: string) => unknown;
  onRemovePeak: (planId: string) => unknown;
  onAcceptSuggestion: (riderId: string, raceId: string) => unknown;
  onDismissSuggestion: (riderId: string) => unknown;
  /** Eget loeb valgt ved et forslag: svaret siger, at forslagene er regnet om. */
  onPickInstead: (rider: PlanRider, raceId: string) => unknown;
}

interface PlanContext extends FormPlanActions {
  races: PlanRace[];
  raceById: Map<string, PlanRace>;
  locksNow: Set<string>;
  todayOrd: number | null;
  months: unknown;
  paybackDays: number;
  maxPerRider: number;
  busy: boolean;
  disabled: boolean;
  selectedKey: string | null;
  onSelectRider: (riderId: string, key: string) => void;
  drawer: ReactNode;
}

/** En menu uden egen ramme: telefonens og computerens egen vaelger ligger usynligt oven paa teksten. */
function Picker({ label, value = "", options, disabled, onPick, className = "", children }: {
  label: string;
  /** Det valgte, saa menuen aabner paa det (med egnethed) og piletasterne begynder der. */
  value?: string;
  options: Array<{ id: string; label: string }>;
  disabled: boolean;
  onPick: (id: string) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={`relative inline-flex items-center rounded-cz text-cz-3 hover:text-cz-1 ${TAP} ${FOCUS} ${disabled ? "opacity-40" : ""} ${className}`}>
      {children}
      <select
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        value={value}
        disabled={disabled}
        aria-label={label}
        title={label}
        onChange={(e) => { if (e.target.value && e.target.value !== value) onPick(e.target.value); }}
      >
        {!value && <option value="">{label}</option>}
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </span>
  );
}

function PlusLabel({ children }: { children: ReactNode }) {
  return <span className="flex items-center gap-1.5 text-[13px]"><PlusIcon size={13} aria-hidden="true" className="shrink-0" />{children}</span>;
}

function Rating({ value }: { value?: number | null }) {
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-cz font-data text-[12.5px] font-medium tabular-nums" style={statStyle(value, { scale: "rating" })}>
      {value ?? "-"}
    </span>
  );
}

/** Navnet aabner rytterens rude. `sub` staar under navnet, saa navnet selv faar hele bredden paa en telefon. */
function RiderButton({ rider, rowKey, ctx, sub }: { rider: PlanRider; rowKey: string; ctx: PlanContext; sub?: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={ctx.selectedKey === rowKey}
      onClick={() => ctx.onSelectRider(rider.id, rowKey)}
      className={`flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13.5px] font-medium text-cz-1 hover:text-cz-accent-t ${TAP}`}
    >
      {rider.nationality && <Flag code={rider.nationality} className="shrink-0 text-[12px]" />}
      <span className="min-w-0">
        <span data-testid="form-rider-name" className="break-words leading-tight">{riderFullName(rider)}</span>
        {sub}
      </span>
      <ChevronRightIcon size={13} aria-hidden="true" className={`shrink-0 text-cz-3 transition-transform ${ctx.selectedKey === rowKey ? "rotate-90" : ""}`} />
    </button>
  );
}

/**
 * Acceptér og Nulstil: ens i begge visninger. Nulstil gaelder alle rytterens forslag; i Loeb staar de andre under
 * andre loeb, saa dér siger knappen det (`resetCount`).
 */
function SuggestionActions({ rider, entry, ctx, resetCount }: { rider: PlanRider; entry: PlanEntry; ctx: PlanContext; resetCount?: number }) {
  const { t } = useTranslation("planner");
  const raceId = entry.peak.targetRaceId!;
  const values = { name: riderFullName(rider), race: entry.peak.targetRaceName ?? "" };
  return (
    <>
      <button
        type="button"
        className={`min-w-11 shrink-0 text-[12.5px] xl:min-w-0 font-semibold text-cz-accent-t hover:underline disabled:opacity-40 ${TAP}`}
        disabled={ctx.busy || ctx.disabled}
        aria-label={t("formPlan.acceptFor", values)}
        onClick={() => ctx.onAcceptSuggestion(rider.id, raceId)}
      >{t("assistant.accept")}</button>
      <button
        type="button"
        className={`w-min min-w-11 shrink-0 text-[12.5px] leading-tight xl:min-w-0 text-cz-3 hover:text-cz-1 disabled:opacity-40 ${resetCount === undefined ? "xl:w-auto" : "text-start xl:w-24"} ${TAP}`}
        disabled={ctx.busy || ctx.disabled}
        aria-label={t("formPlan.resetFor", values)}
        onClick={() => ctx.onDismissSuggestion(rider.id)}
      >{(resetCount ?? 1) > 1 ? t("formPlan.resetMany", { count: resetCount }) : t("formPlan.reset")}</button>
    </>
  );
}

/** Hvad formtoppen er vaerd. Foer optakten er det et spaend, saa paa en telefon staar det under navnet, ikke ved siden af. */
function PeakWorth({ entry, className }: { entry: PlanEntry; className: string }) {
  const { t } = useTranslation("planner");
  const value = entry.peak.value;
  if (value?.ceiling == null) return null;
  return (
    <span data-testid="form-worth" className={`whitespace-nowrap font-data font-semibold tabular-nums text-cz-accent-t ${className}`}>
      {value.current == null ? t("squad.value.range", { floor: value.floor, ceiling: value.ceiling }) : t("squad.value.current", { current: value.current })}
    </span>
  );
}

/** Fristen for at aendre en formtop: den staar i raekken, ikke kun i ruden. */
function LocksOn({ entry, ctx, className = "" }: { entry: PlanEntry; ctx: PlanContext; className?: string }) {
  const { t } = useTranslation("planner");
  if (entry.kind !== "peak" || entry.peak.locked || !entry.peak.windowStart) return null;
  return <span data-testid="form-locks-on" className={`whitespace-nowrap font-data text-2xs font-normal tabular-nums text-cz-3 ${className}`}>{t("squad.locksOn", { date: formatOrdinalShort(dateToOrdinal(entry.peak.windowStart), ctx.months) })}</span>;
}

/** Fjern formtoppen, eller laasen og hvornaar den faldt (#3094). */
function RemovePeak({ rider, entry, ctx }: { rider: PlanRider; entry: PlanEntry; ctx: PlanContext }) {
  const { t } = useTranslation("planner");
  const { peak } = entry;
  if (peak.locked) {
    const why = peak.windowStart
      ? t("squad.lockedTooltip", { date: formatOrdinalShort(dateToOrdinal(peak.windowStart), ctx.months) })
      : t("squad.lockedTooltipGeneric");
    return (
      <span className={`inline-flex shrink-0 items-center gap-1 text-2xs text-cz-3 ${TAP}`} title={why}>
        <LockIcon size={12} aria-hidden="true" />{t("status.locked")}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`flex w-11 shrink-0 items-center justify-center text-cz-3 hover:text-cz-1 disabled:opacity-40 xl:w-6 pointer-coarse:w-11 ${TAP}`}
      disabled={ctx.busy}
      aria-label={t("formPlan.removeFor", { name: riderFullName(rider), race: peak.targetRaceName ?? "" })}
      title={t("squad.remove")}
      onClick={() => ctx.onRemovePeak(peak.id)}
    ><XIcon size={14} aria-hidden="true" /></button>
  );
}

/** Det, der er galt med en formtop. Et forslag viser sit formhul, for det taeller med i "kraever handling". */
function PeakProblems({ entry }: { entry: PlanEntry }) {
  const { t } = useTranslation("planner");
  const problems = [
    ...(entry.kind === "peak" && entry.peak.status === "at_risk" ? [t("status.atRisk")] : []),
    ...(entry.peak.paybackCollisions ?? []).map((c) => t("formPlan.dip", { race: c.raceName || t("squad.payback.unknownRace") })),
  ];
  if (!problems.length) return null;
  return (
    <p className="flex items-start gap-1 pb-2 text-2xs text-cz-danger">
      <AlertTriangleIcon size={13} aria-hidden="true" className="mt-px shrink-0" />
      <span>{problems.join(". ")}</span>
    </p>
  );
}

function LocksNow() {
  const { t } = useTranslation("planner");
  return <span className="block text-2xs text-cz-warning-t">{t("formPlan.locksNow")}</span>;
}

// ── Trup: rytter for rytter ────────────────────────────────────────────────

function RaceLine({ rider, entry, ctx }: { rider: PlanRider; entry: PlanEntry; ctx: PlanContext }) {
  const { t } = useTranslation("planner");
  const { peak } = entry;
  const race = ctx.raceById.get(peak.targetRaceId ?? "");
  const own = entry.kind === "peak";
  const options = useMemo(
    () => (own && peak.locked ? [] : peakRaceOptions({ rider, races: ctx.races, todayOrd: ctx.todayOrd, currentTargetId: peak.targetRaceId, paybackDays: ctx.paybackDays, months: ctx.months, t })),
    [own, peak, rider, ctx.races, ctx.todayOrd, ctx.paybackDays, ctx.months, t],
  );
  return (
    <div data-testid={own ? "form-peak" : "form-suggestion"} data-race={peak.targetRaceId}>
      {/* Er der ikke plads til baade loebet og knapperne, rykker knapperne samlet ned paa naeste linje. */}
      <div className="flex flex-wrap items-center gap-1.5 xl:flex-nowrap xl:gap-3">
        {own ? <FlagIcon size={13} aria-hidden="true" className="shrink-0 text-cz-accent-t" /> : <StarIcon size={13} aria-hidden="true" className="shrink-0 text-cz-accent-t" />}
        <span className="min-w-24 flex-1 break-words text-[13px] xl:min-w-0 leading-snug text-cz-1">
          <span className={`font-data tabular-nums text-cz-2 ${own ? "whitespace-nowrap" : "xl:whitespace-nowrap"}`}>{race ? formatRaceDateLabel(race, ctx.months) : formatOrdinalShort(dateToOrdinal(peak.windowStart), ctx.months)}</span>
          {" · "}{peak.targetRaceName || "-"}
          {!own && ctx.locksNow.has(peak.targetRaceId!) && <LocksNow />}
          {own && <span className="flex flex-wrap items-baseline gap-x-2"><PeakWorth entry={entry} className="text-[12.5px]" /><LocksOn entry={entry} ctx={ctx} /></span>}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5 xl:gap-3">
        {!own && <SuggestionActions rider={rider} entry={entry} ctx={ctx} />}
        {options.some((o) => o.id !== peak.targetRaceId) && (
          <Picker
            // Et valg ved et forslag laegger spillerens eget loeb til; assistenten regner saa sine forslag om.
            label={t(own ? "formPlan.changeRace" : "squad.pickRace", { name: riderFullName(rider) })}
            value={options.some((o) => o.id === peak.targetRaceId) ? peak.targetRaceId! : ""}
            options={options}
            disabled={ctx.busy || ctx.disabled}
            onPick={(raceId) => (own ? ctx.onRetarget(peak.id, raceId) : ctx.onPickInstead(rider, raceId))}
            className="-me-3 w-11 shrink-0 justify-center xl:me-0 xl:w-6 pointer-coarse:w-11"
          ><ChevronDownIcon size={14} aria-hidden="true" /></Picker>
        )}
        {own && <RemovePeak rider={rider} entry={entry} ctx={ctx} />}
        </span>
      </div>
      <PeakProblems entry={entry} />
    </div>
  );
}

function EmptySlot({ rider, ctx }: { rider: PlanRider; ctx: PlanContext }) {
  const { t } = useTranslation("planner");
  const options = useMemo(
    () => peakRaceOptions({ rider, races: ctx.races, todayOrd: ctx.todayOrd, paybackDays: ctx.paybackDays, months: ctx.months, t }),
    [rider, ctx.races, ctx.todayOrd, ctx.paybackDays, ctx.months, t],
  );
  if (!options.length) return <span className={`flex items-center text-[13px] text-cz-3 ${TAP}`}>{t("squad.noPeak")}</span>;
  return (
    <Picker label={t("squad.pickRace", { name: riderFullName(rider) })} options={options} disabled={ctx.busy || ctx.disabled} onPick={(raceId) => ctx.onCreatePeak(rider.id, raceId)}>
      <PlusLabel>{t("formPlan.pickRace")}</PlusLabel>
    </Picker>
  );
}

const TH = "px-4 py-2 font-data text-2xs font-semibold text-cz-3";
const TD = "block xl:table-cell xl:px-4 xl:py-1 xl:align-top";

function SquadView({ senior, ctx }: { senior: PlanRider[]; ctx: PlanContext }) {
  const { t } = useTranslation("planner");
  const columns = Math.max(1, ctx.maxPerRider, ...senior.map((r) => riderEntries(r).length));
  return (
    <table className="block w-full border-collapse xl:table" data-sort-exempt="Rangeret efter rating; input-raekker, ikke en sammenlignings-tabel">
      <thead className="hidden xl:table-header-group">
        <tr>
          <th className={`${TH} w-[24%] text-left`}>{t("squad.colRider")}</th>
          <th className={`${TH} w-[6%] text-right`}>{t("squad.colForm")}</th>
          {Array.from({ length: columns }, (_, i) => <th key={i} className={`${TH} text-left`}>{t("formPlan.peakNumber", { n: i + 1 })}</th>)}
        </tr>
      </thead>
      <tbody className="block xl:table-row-group">
        {senior.map((rider) => {
          const entries = riderEntries(rider);
          return [
            <tr key={rider.id} data-testid="form-rider-row" data-rider={rider.id} className="block border-t border-cz-border px-3 py-1 first:border-t-0 lg:grid lg:grid-cols-2 lg:gap-x-4 xl:table-row xl:first:border-t">
              <td className={`${TD} lg:col-span-2`}>
                <div className="flex items-center gap-2.5">
                  <Rating value={rider.rating} />
                  <RiderButton rider={rider} rowKey={rider.id} ctx={ctx} />
                  <span className="shrink-0 whitespace-nowrap font-data text-[13px] tabular-nums text-cz-1 xl:hidden">{t("squad.formInline", { value: rider.form ?? "-" })}</span>
                </div>
              </td>
              <td className="hidden px-4 py-1 text-right align-top font-data text-[13px] leading-8 tabular-nums text-cz-1 xl:table-cell">{rider.form ?? "-"}</td>
              {Array.from({ length: columns }, (_, i) => {
                const entry = entries[i];
                const empty = !entry && i < ctx.maxPerRider;
                return (
                  <td key={i} className={`${TD} ps-[42px] ${entry || empty ? "" : "hidden"}`}>
                    {entry ? <RaceLine rider={rider} entry={entry} ctx={ctx} /> : empty && <EmptySlot rider={rider} ctx={ctx} />}
                  </td>
                );
              })}
            </tr>,
            ctx.selectedKey === rider.id && ctx.drawer && (
              <tr key={`${rider.id}-drawer`} className="block xl:table-row"><td colSpan={columns + 2} className="block px-3 pb-3 xl:table-cell xl:px-4">{ctx.drawer}</td></tr>
            ),
          ];
        })}
      </tbody>
    </table>
  );
}

// ── Loeb: loeb for loeb ────────────────────────────────────────────────────

function useRiderOptions(race: PlanRace | null, senior: PlanRider[], ctx: PlanContext) {
  const { t } = useTranslation("planner");
  return useMemo(
    () => riderChoicesFor({ race, senior, races: ctx.races, maxPerRider: ctx.maxPerRider, paybackDays: ctx.paybackDays, todayOrd: ctx.todayOrd })
      .map(({ rider, fit, warning }) => ({
        id: rider.id,
        label: t(warning === "locksNow" ? "formPlan.riderOptionLocksNow" : warning === "payback" ? "formPlan.riderOptionPayback" : "formPlan.riderOption", { name: riderFullName(rider), fit }),
      })),
    [race, senior, ctx.races, ctx.maxPerRider, ctx.paybackDays, ctx.todayOrd, t],
  );
}

function RaceSection({ title, date, children, testId }: { title: string; date?: string; children: ReactNode; testId: string }) {
  return (
    <section data-testid={testId} className="border-t border-cz-border px-3 py-1.5 first:border-t-0 xl:flex xl:items-start xl:gap-6 xl:px-4">
      <h3 className="flex min-h-8 items-center text-sm font-semibold text-cz-1 xl:w-64 xl:shrink-0">
        <span>{title}{date && <span className="whitespace-nowrap font-data text-[13px] font-normal tabular-nums text-cz-2"> · {date}</span>}</span>
      </h3>
      <div className="min-w-0 flex-1 xl:max-w-[640px]">{children}</div>
    </section>
  );
}

function RaceBlock({ block, senior, ctx }: { block: PlanRaceBlock; senior: PlanRider[]; ctx: PlanContext }) {
  const { t } = useTranslation("planner");
  const options = useRiderOptions(block.race, senior, ctx);
  const locks = ctx.locksNow.has(block.id) && block.rows.some((row) => row.entry.kind === "suggestion");
  const date = block.race ? formatRaceDateLabel(block.race, ctx.months) : formatOrdinalShort(dateToOrdinal(block.rows[0].entry.peak.windowStart), ctx.months);
  return (
    <RaceSection title={block.name} date={date} testId="form-race">
      {/* Gaelder hele loebet, saa det staar én gang over rytterne. */}
      {locks && <LocksNow />}
      {block.rows.map(({ rider, entry }) => {
        const own = entry.kind === "peak";
        const rowKey = `${block.id}:${rider.id}`;
        const form = t("squad.formInline", { value: rider.form ?? "-" });
        return (
          <div key={rider.id} data-testid={own ? "form-peak" : "form-suggestion"} data-rider={rider.id} className="xl:py-0.5">
            {/* Som i Trup: naar hele navnet ikke kan staa ved siden af, rykker knapperne ned. */}
            <div className={`flex items-center gap-1.5 xl:gap-3 ${own ? "" : "flex-wrap xl:flex-nowrap"}`}>
              {own ? <FlagIcon size={13} aria-hidden="true" className="shrink-0 text-cz-accent-t" /> : <StarIcon size={13} aria-hidden="true" className="shrink-0 text-cz-accent-t" />}
              <Rating value={rider.rating} />
              <span className={`flex flex-1 ${own ? "min-w-0" : "min-w-30 xl:min-w-0"}`}><RiderButton rider={rider} rowKey={rowKey} ctx={ctx} sub={<span className="flex flex-wrap gap-x-2 font-data text-2xs font-normal tabular-nums text-cz-3 xl:hidden">{form}{own && <><PeakWorth entry={entry} className="text-2xs" /><LocksOn entry={entry} ctx={ctx} /></>}</span>} /></span>
              <span className="hidden shrink-0 whitespace-nowrap font-data text-[12.5px] tabular-nums text-cz-3 xl:inline">{form}</span>
              {own ? <><PeakWorth entry={entry} className="hidden shrink-0 text-[13px] xl:inline" /><LocksOn entry={entry} ctx={ctx} className="hidden shrink-0 xl:inline" /><RemovePeak rider={rider} entry={entry} ctx={ctx} /></> : <span className="ms-auto flex shrink-0 items-center gap-1.5 xl:gap-3"><SuggestionActions rider={rider} entry={entry} ctx={ctx} resetCount={riderEntries(rider).filter((e) => e.kind === "suggestion").length} /></span>}
            </div>
            <PeakProblems entry={entry} />
            {ctx.selectedKey === rowKey && ctx.drawer && <div className="pb-3">{ctx.drawer}</div>}
          </div>
        );
      })}
      {options.length > 0 && (
        <Picker label={t("formPlan.pickRiderFor", { race: block.name })} options={options} disabled={ctx.busy || ctx.disabled} onPick={(riderId) => ctx.onCreatePeak(riderId, block.id)}>
          <PlusLabel>{t("formPlan.pickRider")}</PlusLabel>
        </Picker>
      )}
    </RaceSection>
  );
}

/** Et loeb, ingen har en formtop til endnu: foerst loebet, saa rytteren. */
function OtherRaces({ races, senior, hasBlocks, ctx }: { races: PlanRace[]; senior: PlanRider[]; hasBlocks: boolean; ctx: PlanContext }) {
  const { t } = useTranslation("planner");
  const [raceId, setRaceId] = useState<string | null>(null);
  const race = races.find((r) => r.id === raceId) ?? null;
  const riders = useRiderOptions(race, senior, ctx);
  const label = (r: PlanRace) => `${formatRaceDateLabel(r, ctx.months)} · ${r.name}`;
  return (
    <RaceSection title={t(hasBlocks ? "formPlan.otherRaces" : "tabs.race")} testId="form-other-races">
      <div className="flex flex-wrap items-center gap-x-4">
        <Picker label={t("formPlan.pickRace")} options={races.map((r) => ({ id: r.id, label: label(r) }))} disabled={ctx.busy || ctx.disabled} onPick={setRaceId}>
          {race
            ? <span className="flex items-center gap-1.5 text-[13px] text-cz-1">{label(race)}<ChevronDownIcon size={14} aria-hidden="true" className="shrink-0 text-cz-3" /></span>
            : <PlusLabel>{t("formPlan.pickRaceAndRider")}</PlusLabel>}
        </Picker>
        {race && riders.length > 0 && (
          <span>
            <Picker label={t("formPlan.pickRiderFor", { race: race.name })} options={riders} disabled={ctx.busy || ctx.disabled} onPick={(riderId) => { setRaceId(null); void ctx.onCreatePeak(riderId, race.id); }}>
              <PlusLabel>{t("formPlan.pickRider")}</PlusLabel>
            </Picker>
          </span>
        )}
      </div>
    </RaceSection>
  );
}

function RaceView({ senior, ctx }: { senior: PlanRider[]; ctx: PlanContext }) {
  const blocks = useMemo(() => planRaceBlocks(senior, ctx.races), [senior, ctx.races]);
  const rest = useMemo(
    () => otherRaces({ blocks, senior, races: ctx.races, maxPerRider: ctx.maxPerRider, todayOrd: ctx.todayOrd }),
    [blocks, senior, ctx.races, ctx.maxPerRider, ctx.todayOrd],
  );
  const { t } = useTranslation("planner");
  if (!blocks.length && !rest.length) return <p className="px-4 py-3 text-[13px] text-cz-2">{t("squad.noPeak")}</p>;
  return (
    <div>
      {blocks.map((block) => <RaceBlock key={block.id} block={block} senior={senior} ctx={ctx} />)}
      {rest.length > 0 && <OtherRaces races={rest} senior={senior} hasBlocks={blocks.length > 0} ctx={ctx} />}
    </div>
  );
}

// ── Kortet: status, Acceptér alle og listen ────────────────────────────────

const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase() + text.slice(1);

export default function FormPlanViews({
  view, riders, races, maxPerRider, months, today, paybackDays, busy, divisionPending,
  summary, suggestionCount, riderCount, info, onAcceptAll, selectedKey, onSelectRider, drawer, ...actions
}: FormPlanActions & {
  view: "squad" | "race";
  riders: PlanRider[];
  races: PlanRace[];
  maxPerRider: number;
  months: unknown;
  today: string | null;
  paybackDays: number;
  busy: boolean;
  divisionPending: boolean;
  summary: { peaksPlanned: number; needsAction: number; daysToNextLeadup: number | null };
  suggestionCount: number;
  riderCount: number;
  /** Saesonen i én linje; staar bag i-ikonet sammen med forklaringerne. */
  info?: string | null;
  onAcceptAll: () => void;
  selectedKey: string | null;
  onSelectRider: (riderId: string, key: string) => void;
  drawer: ReactNode;
}) {
  const { t } = useTranslation(["planner", "races"]);
  const todayOrd = dateToOrdinal(today);
  const { senior, youthWithPeaks } = useMemo(() => planRiders(riders), [riders]);
  const raceById = useMemo(() => new Map((races ?? []).map((race) => [race.id, race])), [races]);
  const locksNow = useMemo(() => locksImmediatelyRaceIds({ races: races ?? [], todayOrd }), [races, todayOrd]);
  const ctx: PlanContext = {
    ...actions, races: races ?? [], raceById, locksNow, todayOrd, months, paybackDays, maxPerRider, busy,
    disabled: divisionPending, selectedKey, onSelectRider, drawer,
  };
  const planned = senior.reduce((n, rider) => n + ownPeakCount(rider), 0);
  const help = (
    <>
      <span className="block">{t("races:matrix.lensHelp.form", { max: maxPerRider })}</span>
      {suggestionCount > 0 && <span className="mt-1.5 block">{t("assistant.cardWhy")}</span>}
      <span className="mt-1.5 block">{t("assistant.cardRule", { max: maxPerRider })}</span>
      <span className="mt-1.5 block">{t("squad.value.unset")}</span>
      {info && <span className="mt-1.5 block">{info}</span>}
    </>
  );
  return (
    <>
      <div data-testid="season-form-list" data-view={view} className="rounded-cz border border-cz-border bg-cz-card">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-cz-border px-3 py-2 xl:px-4">
          <p role="status" className="min-w-0 flex-1 basis-60 text-[13px] text-cz-2" data-testid="form-status">
            {t("squad.count", { count: senior.length })}
            {" · "}
            <span className="font-semibold text-cz-1">{t("statusLine.peaks", { count: planned })}</span>
            {" · "}
            {summary.needsAction > 0
              ? <span className="whitespace-nowrap font-medium text-cz-accent-t"><AlertTriangleIcon size={13} aria-hidden="true" className="me-1 inline-block align-[-2px]" />{t("statusLine.needsAction", { count: summary.needsAction })}</span>
              : lowerFirst(t("statusLine.allClear"))}
            {" · "}
            {lowerFirst(summary.daysToNextLeadup == null ? t("statusLine.noLeadup") : t("statusLine.nextLeadup", { count: summary.daysToNextLeadup }))}
          </p>
          <div className={`flex items-center gap-2 ${suggestionCount > 0 ? "w-full sm:w-auto" : ""}`}>
            {suggestionCount > 0 && (
              <>
                <StarIcon size={13} aria-hidden="true" className="shrink-0 text-cz-accent-t" />
                <span className="min-w-0 flex-1 text-[13px] text-cz-1">{t("formPlan.intro", { peaks: suggestionCount, riders: riderCount })}</span>
                <Button size="sm" className="min-h-11 shrink-0 xl:min-h-0" disabled={busy || divisionPending} onClick={onAcceptAll}>{t("assistant.acceptAll")}</Button>
              </>
            )}
            <Tooltip label={help}>
              <button type="button" aria-label={t("races:matrix.lensHelpAria")} className="inline-flex h-11 w-11 items-center justify-center rounded-cz text-cz-3 hover:text-cz-1 xl:h-8 xl:w-8">
                <InfoIcon size={14} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </div>
        {view === "race" ? <RaceView senior={senior} ctx={ctx} /> : <SquadView senior={senior} ctx={ctx} />}
      </div>
      {youthWithPeaks.length > 0 && (
        <div className="mt-[14px]"><YouthPeaksSection riders={youthWithPeaks} races={races} months={months} busy={busy} onRemovePeak={actions.onRemovePeak} /></div>
      )}
    </>
  );
}
