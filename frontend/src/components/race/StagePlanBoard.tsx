// #7003 (ejer 25/10, spec 2026-10-25-taktik-roller-design.md §11 punkt 2):
// ETAPEPLAN LANGS RUTEN paa Taktik-fanen. Erstatter intentions- og ordre-
// kolonnerne naar planen er slaaet til for loebet (flaget stage_plan_v1 +
// s5_profiles_v3, serverens `stage_plan_enabled`).
//
// Hver rytter har en kort kaede af opgaver. Desktop: en raekke pr. rytter med
// kaeden og "Aendr"; editoren folder ud under raekken. Mobil: kaeden paa én linje,
// et tryk aabner editoren. Assistentens forslag staar stiplet indtil manageren
// trykker "Brug assistentens plan" (de fleste goer bare det); #7369: med et maerke og
// en kort grund, saa forslaget aldrig ligner et valg. Fanens guldknap
// ("Gem etape N") gemmer planen sammen med resten; denne komponent har ingen
// guldknap.
//
// Efter etapen viser kaeden hvad rytteren faktisk gjorde i hvert led, laest af
// tidslinjens stage_plan_leg-events (samme idé som ordre-opsummeringen, #6299).
//
// Fog of war: kun opgaver, stigningernes navne og km. Ingen tal fra motoren.

import { useEffect, useMemo, useState } from "react";
import { authHeaders, supabase } from "../../lib/supabase";
import { fetchAllRows } from "../../lib/supabasePagination";
import { apiFetch } from "../../lib/apiFetch.ts";
import { fetchPlayerFeatureFlags } from "../../lib/playerFeatureFlags.js"; // #7636
import { riderInFrontOrFieldAt, ridersSplitKm, stagePlanContactFacts, type TimelineEvent as SplitTimelineEvent } from "../../lib/stageSplitTimes.ts"; // #7636, #7706
import SortableTh from "../ui/SortableTh.jsx";
import { taskCostKey, taskCostWord, teamPlanRouteFromProfile } from "./tacticsReady7864.ts";
import CostWord from "./CostWord.tsx";
import { useV6TacticsResultsHidden } from "./v6/v6TacticsSpoiler.ts"; // #8388
import { AlertTriangleIcon, Button, CheckIcon, ChevronRightIcon, InfoIcon, LockIcon, MessageIcon, MinusIcon, PlusIcon, Select, XIcon } from "../ui/index.js";
import {
  clearRiderPlan,
  fallbackOrderKeys,
  isLuxuryHelperRole,
  nextLeg,
  planRole,
  planWithoutJerseyHunt,
  removeLeg,
  rideInWarning,
  setLegTask,
  setLegTrigger,
  setRiderPlan,
  stagePlanFeaturesFromRaw,
  stagePlanOutcomes,
  stagePlanRecap,
  stagePlanSwitchNotes,
  stagePlanSwitchNoteText,
  suggestStagePlan,
  suggestionReasonKey,
  legHuntTask,
  huntEndsWhenCaught7855,
  taskChoiceKey,
  taskChoiceOptions,
  triggerKey,
  triggerOptions,
  validateStagePlanLegs,
  withJerseyHunt7855,
  JERSEY_HUNT_TASKS,
} from "./StagePlanModel.ts";
import { ownRaceLines5574, recapWithOwnRace5574 } from "../tactics/ifCaptainDropped5574.ts"; // #5574
import type { JerseyHuntTask, StagePlanLeg, StagePlanRecapItem, StagePlanRole, StagePlanRoute, StagePlanTask, StagePlanTrigger } from "./StagePlanModel.ts";

type TFn = { (key: string): string; (key: string, opts: Record<string, unknown>): string };
type PlanRider = { rider_id: string; name?: string | null; abandoned?: boolean };
type PlanOrderRider = { rider_id: string; plan?: StagePlanLeg[] | null } & Record<string, unknown>;
type PlanOrder = { riders?: PlanOrderRider[] } & Record<string, unknown>;
type StageProfile = { climbs?: unknown; distance_km?: unknown; profile_type?: unknown } & Record<string, unknown>;
type TimelineEvent = { type?: unknown; km?: unknown; params?: Record<string, unknown> | null };

const API = import.meta.env.VITE_API_URL;

/** Etapens rute til planen: profilens egne felter (samme som serveren laeser). */
function routeForProfile(profile: StageProfile | null | undefined): StagePlanRoute {
  return teamPlanRouteFromProfile(profile);
}

function climbLabel(t: TFn, route: StagePlanRoute, komIndex: number): string {
  const climb = route.climbs.find((c) => c.index === komIndex);
  if (!climb) return "—";
  return climb.name || t("stagePlan.climbFallback", { category: climb.category });
}

function triggerLabel(t: TFn, route: StagePlanRoute, from: StagePlanTrigger | undefined, previousTask: StagePlanTask | undefined): string {
  if (!from) return "";
  if (from.at === "kom") return t("stagePlan.from.kom", { climb: climbLabel(t, route, from.kom_index) });
  if (from.at === "dropped" && previousTask === "breakaway") return t("stagePlan.from.caught");
  return t(`stagePlan.from.${from.at}`);
}

/** #7855 (ejer 16/11): opgavens navn. Udbrudsleddet med jagt er sin egen linje ("Gaa i udbrud + Hent point"). */
function taskLabel(t: TFn, task: StagePlanTask, hunt?: JerseyHuntTask): string {
  return task === "breakaway" && hunt !== undefined ? t(`stagePlan.huntChoice.${hunt}`) : t(`stagePlan.task.${task}`);
}

/**
 * #7855: prisordet. Udbrud med jagt koster som udbruddet (samme ord som linjen "Gaa i udbrud") plus et
 * lille stykke pr. passage, han koerer med om. En jagt-opgave alene koster Haard.
 */
function taskPrice(t: TFn, task: StagePlanTask, hunt?: JerseyHuntTask, showCost = true): string | null {
  if (task === "breakaway" && hunt !== undefined) return t(`stagePlan.huntPrice.${JERSEY_HUNT_TASKS[hunt]}`, { price: t(taskCostKey(task)) });
  if (showCost) return t(taskCostKey(task));
  return JERSEY_HUNT_TASKS[task] ? t("stagePlan.price.hard") : null;
}

function TaskChip({ t, task, hunt, dashed = false, compact = false, showCost = false }: { t: TFn; task: StagePlanTask; hunt?: JerseyHuntTask; dashed?: boolean; compact?: boolean; showCost?: boolean }) {
  const label = taskLabel(t, task, hunt);
  return (
    <span
      className={`inline-flex items-center rounded-cz border px-2 py-0.5 text-2xs font-medium whitespace-nowrap ${
        compact && !showCost ? "min-w-0 truncate" : "min-w-0 max-w-full"
      } ${dashed ? "border-dashed border-cz-border text-cz-3" : "border-cz-border bg-cz-subtle text-cz-1"}`}
    >
      {compact && !showCost ? <span className="truncate">{label}</span> : <span className="min-w-0 whitespace-normal">{label}</span>}
      {/* #7855: udbrudsleddet med jagt siger prisen med ord ("Middel, plus lidt pr. spurt"); ellers prisordet (#7638). */}
      {showCost && (task === "breakaway" && hunt !== undefined
        ? <span className="ms-1 text-cz-2" data-testid="stage-plan-task-cost">{taskPrice(t, task, hunt)}</span>
        : <CostWord t={t} word={taskCostWord(task)} className="ms-1" testId="stage-plan-task-cost" />)}
    </span>
  );
}

/** #7369: maerket der skiller assistentens forslag fra spillerens eget valg. */
function SuggestionBadge({ t }: { t: TFn }) {
  return (
    <span
      data-testid="stage-plan-suggestion-badge"
      className="inline-flex items-center gap-1 rounded-cz border border-dashed border-cz-border px-1.5 py-0.5 text-3xs font-medium text-cz-2 whitespace-nowrap shrink-0"
    >
      <MessageIcon size={11} aria-hidden="true" />
      {t("stagePlan.suggestion")}
    </span>
  );
}

/** Kaeden som chips. `compact` = mobil: én linje, kun opgaverne. */
function PlanChain({ t, legs, route, dashed = false, compact = false, showCost = false }: { t: TFn; legs: StagePlanLeg[]; route: StagePlanRoute; dashed?: boolean; compact?: boolean; showCost?: boolean }) {
  return (
    <span className={`flex items-center gap-1.5 ${compact && !showCost ? "min-w-0 overflow-hidden" : "min-w-0 flex-wrap"}`}>
      {legs.map((leg, i) => (
        <span key={i} className={`inline-flex items-center gap-1.5 ${compact ? "min-w-0" : ""}`}>
          {i > 0 && <ChevronRightIcon size={12} aria-hidden="true" className="shrink-0 text-cz-3" />}
          {i > 0 && !compact && (
            <span className="text-3xs text-cz-3 whitespace-nowrap">{triggerLabel(t, route, leg.from, legs[i - 1].task)}</span>
          )}
          <TaskChip t={t} task={leg.task} hunt={leg.hunt} dashed={dashed} compact={compact} showCost={showCost} />
        </span>
      ))}
    </span>
  );
}

function recapLine(t: TFn, route: StagePlanRoute, legs: StagePlanLeg[], items: StagePlanRecapItem[], i: number): string {
  const item = items[i];
  // #7706: "han blev sat foer" kun naar han blev sat; ellers (ikke med i udbruddet, to skift paa samme sted) ikke naaet.
  if (item.status === "skipped") return t(items.find((it) => (it.endLeg ?? -1) > i)?.endReason === "dropped" ? "stagePlan.recap.skipped" : "stagePlan.recap.notReached");
  if (item.status === "not_reached") return t("stagePlan.recap.notReached");
  const km = item.endKm == null ? null : Math.round(item.endKm);
  // #7368: leddet staar med sit eget skift-punkt (som spilleren satte det) og slutter ved
  // det led der faktisk afloeste det, ikke altid det naeste i kaeden.
  const start = i > 0 ? triggerLabel(t, route, legs[i].from, legs[i - 1].task) : "";
  const endFrom = item.endLeg == null ? undefined : legs[item.endLeg]?.from;
  // #7636: et skift filmen ikke viser (fromHidden / ingen slutgrund) staar ikke i teksten.
  const shownStart = item.fromHidden ? "" : start;
  if (item.endReason == null) return shownStart;
  const end = item.endReason === "kom"
    ? t("stagePlan.recap.kom", { climb: endFrom?.at === "kom" ? climbLabel(t, route, endFrom.kom_index) : "—" })
    : t(`stagePlan.recap.${item.endReason}`, { km });
  return shownStart ? `${shownStart}, ${end}` : end;
}

const OUTCOME_MARK = {
  done: { Icon: CheckIcon, tone: "text-cz-success" },
  failed: { Icon: XIcon, tone: "text-cz-warning" },
  not_reached: { Icon: MinusIcon, tone: "text-cz-3" },
  info: { Icon: InfoIcon, tone: "text-cz-3" },
  none: { Icon: null, tone: "" },
} as const;

/** Efter etapen: hvad rytteren faktisk gjorde i hvert led. */
function PlanRecap({ t, legs, route, events, riderId, rank = null, leader = null, crossCheck = false, ownFromKm = null }: { ownFromKm?: number | null; t: TFn; legs: StagePlanLeg[]; route: StagePlanRoute; events: TimelineEvent[]; riderId: string; rank?: number | null; leader?: PlanRider | null; crossCheck?: boolean }) {
  // #7636 (kontakten stage_plan_dropped_front_7635): krydstjek mod rytterens gruppe i filmen.
  const items = recapWithOwnRace5574(stagePlanRecap(legs, events, riderId, crossCheck ? { inFrontOrFieldAt: (km) => riderInFrontOrFieldAt(events as SplitTimelineEvent[], riderId, km) } : {}), ownFromKm);
  // #7706: markeringen er udfaldet, ikke om leddet blev koert. Uden gruppe-gab svarer filmen ikke.
  const film = events as SplitTimelineEvent[];
  const withLeader = leader?.name
    ? { name: leader.name, splitKm: (fromKm: number, toKm: number) => ridersSplitKm(film, riderId, leader.rider_id, fromKm, toKm) }
    : null;
  const outcomes = stagePlanOutcomes(items, events, riderId, { ...stagePlanContactFacts(film, riderId), rank, leader: withLeader });
  return (
    <ul className="space-y-1">
      {items.map((item, i) => {
        const { mark, word } = outcomes[i];
        const { Icon, tone } = OUTCOME_MARK[mark];
        const line = recapLine(t, route, legs, items, i);
        return (
          <li key={i} data-outcome={mark} className="flex items-start gap-2 text-xs">
            <span className={`w-3.5 shrink-0 pt-0.5 ${tone}`}>
              {Icon && <Icon size={12} aria-hidden="true" />}
            </span>
            <span className={mark === "not_reached" ? "text-cz-3" : "text-cz-1"}>
              <span className="font-medium">{taskLabel(t, item.task, legs[i]?.task === item.task ? legs[i].hunt : undefined)}</span>
              {line ? <>{", "}<span className="tabular-nums">{line}</span></> : null}
              {/* Ordet er med, saa markeringen aldrig kun er en farve. Uden bevis staar der intet (#7706). */}
              {word && <span className="ms-1.5 text-3xs text-cz-3 tabular-nums whitespace-nowrap">{t(word.key, word.params ?? {})}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Editoren for én rytter: ét trin pr. linje, kun gyldige valg. */
function PlanEditor({ t, riderName, legs, role, route, suggestion, showsSuggestion = false, reasonKey = null, disabled, onChange, onClear, showCost = false }: {
  t: TFn; riderName?: string | null; legs: StagePlanLeg[]; role: StagePlanRole; route: StagePlanRoute;
  suggestion: StagePlanLeg[] | null; showsSuggestion?: boolean; reasonKey?: string | null; disabled: boolean; onChange: (legs: StagePlanLeg[]) => void; onClear: () => void; showCost?: boolean;
}) {
  const addable = nextLeg(legs, role, route);
  return (
    <div className="rounded-cz border border-cz-border bg-cz-card overflow-hidden">
      <div className="flex items-baseline justify-between gap-3 px-3.5 py-2 border-b border-cz-border">
        <span className="text-xs font-semibold text-cz-1">{t("stagePlan.editTitle", { name: riderName || "—" })}</span>
        <span className="text-3xs text-cz-3 whitespace-nowrap">{t("stagePlan.effortNote")}</span>
      </div>
      {/* #7369: uden gemt plan staar forslaget i felterne; sig det, saa det ikke ligner et valg. */}
      {showsSuggestion && (
        <div className="px-3.5 py-2 border-b border-cz-border flex flex-wrap items-center gap-x-2 gap-y-1">
          <SuggestionBadge t={t} />
          {reasonKey && <span className="text-3xs text-cz-2">{t(reasonKey)}</span>}
        </div>
      )}
      <ol>
        {legs.map((leg, i) => {
          const choices = taskChoiceOptions(legs, i, role, route); // #7855: udbrud med jagt er egne linjer
          const triggers = i > 0 ? triggerOptions(legs, i, role, route) : [];
          return (
            <li key={i} className="px-3.5 py-2 border-b border-cz-border flex flex-wrap items-end gap-2">
              <span className="text-3xs uppercase tracking-wider text-cz-3 w-full sm:w-14 sm:pb-2">
                {t("stagePlan.stepLabel", { number: i + 1 })}
              </span>
              {i > 0 && (
                <label className="flex-1 min-w-[9rem] sm:flex-none sm:w-48">
                  <span className="sr-only">{t("stagePlan.switchLabel")}</span>
                  <Select
                    size="sm"
                    disabled={disabled}
                    value={triggerKey(leg.from)}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                      const from = triggers.find((f) => triggerKey(f) === e.target.value);
                      if (from) onChange(setLegTrigger(legs, i, from, role, route));
                    }}
                  >
                    {triggers.map((from) => (
                      <option key={triggerKey(from)} value={triggerKey(from)}>
                        {triggerLabel(t, route, from, legs[i - 1].task)}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              {/* #7855 (kun med kontakten): bredden foelger den laengste linje ("Gaa i udbrud + Hent bjergpoint" med prisen), mindst som foer. Slukket: som foer. */}
              <label className={`flex-1 min-w-[9rem] sm:flex-none ${route.jersey_hunt_7855 === true ? "sm:w-auto sm:min-w-56 sm:max-w-full" : "sm:w-56"}`}>
                <span className="sr-only">{t("stagePlan.taskLabel")}</span>
                <Select
                  size="sm"
                  disabled={disabled}
                  value={taskChoiceKey(leg)}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                    const choice = choices.find((c) => taskChoiceKey(c) === e.target.value);
                    if (choice) onChange(setLegTask(legs, i, choice.task, role, route, choice.hunt));
                  }}
                >
                  {choices.map((choice) => {
                    const label = taskLabel(t, choice.task, choice.hunt);
                    const price = taskPrice(t, choice.task, choice.hunt, showCost);
                    return (
                      <option key={taskChoiceKey(choice)} value={taskChoiceKey(choice)}>{price ? t("stagePlan.huntOption", { task: label, price }) : label}</option>
                    );
                  })}
                </Select>
              </label>
              {i > 0 && (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t("stagePlan.removeStepAria", { number: i + 1, name: riderName || "—" })}
                  onClick={() => onChange(removeLeg(legs, i, role, route))}
                  className="p-1.5 text-cz-3 hover:text-cz-1 disabled:opacity-50"
                >
                  <XIcon size={14} aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      <div className="px-3.5 py-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {addable && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange([...legs, addable])}
            className="inline-flex items-center gap-1 text-xs font-medium text-cz-accent-t hover:underline disabled:opacity-50"
          >
            <PlusIcon size={12} aria-hidden="true" />
            {t("stagePlan.addStep")}
          </button>
        )}
        {suggestion && JSON.stringify(suggestion) !== JSON.stringify(legs) && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(suggestion)}
            className="text-xs font-medium text-cz-accent-t hover:underline disabled:opacity-50"
          >
            {t("stagePlan.useSuggestion")}
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={onClear}
          className="text-xs font-medium text-cz-2 hover:text-cz-1 hover:underline disabled:opacity-50"
        >
          {t("stagePlan.clearPlan")}
        </button>
      </div>
      {/* #7855: troejejagten forklaret med ord, kun naar en jagt er i kaeden (ogsaa paa udbrudsleddet). */}
      {(["hunt_points", "hunt_kom"] as const).filter((h) => legs.some((l) => legHuntTask(l) === h)).map((h) => (
        <p key={h} className="px-3.5 py-2 border-t border-cz-border text-3xs text-cz-2">{t(h === "hunt_kom" ? "stagePlan.huntNoteKom" : "stagePlan.huntNote")}</p>
      ))}
      {huntEndsWhenCaught7855(legs) && <p className="px-3.5 py-2 border-t border-cz-border text-3xs text-cz-2" data-testid="stage-plan-hunt-ends">{t("stagePlan.huntNoteEnds")}</p>}
      <p className="px-3.5 py-2 border-t border-cz-border text-3xs text-cz-3">{t("stagePlan.rulesNote")}</p>
    </div>
  );
}

/** Tidslinjen for en koert etape (kun til opsummeringen). null = henter/ikke klar. */
const NO_RANKS: ReadonlyMap<string, number> = new Map();

/** #7706: holdets placeringer paa etapen. Et enkeltdagsloeb gemmer sin maalraekkefoelge som gc. Fejl = ingen placeringer. */
async function fetchStageRanks(raceId: string, stageNumber: number, isOneDay: boolean, riderIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
  const rows = (await fetchAllRows(() => supabase.from("race_results").select("rider_id, rank")
    .eq("race_id", raceId).eq("stage_number", stageNumber).eq("result_type", isOneDay ? "gc" : "stage").in("rider_id", [...riderIds]).order("id"))) as Array<{ rider_id: string | null; rank: number | null }>;
  return new Map(rows.flatMap((r): Array<[string, number]> => (r.rider_id && typeof r.rank === "number" ? [[r.rider_id, r.rank]] : [])));
}

function useStageTimeline(raceId: string, stageNumber: number, enabled: boolean, isOneDay: boolean, riderIds: readonly string[]): { events: TimelineEvent[] | null; ranks: ReadonlyMap<string, number> } {
  const [state, setState] = useState<{ key: string | null; events: TimelineEvent[] | null; ranks: ReadonlyMap<string, number> }>({ key: null, events: null, ranks: NO_RANKS });
  const riderKey = [...riderIds].sort().join(",");
  const key = enabled ? `${raceId}:${stageNumber}` : null;
  useEffect(() => {
    if (!key) return undefined;
    let active = true;
    (async () => {
      const headers = await authHeaders({ json: false });
      if (!headers) return;
      const [res, ranks] = await Promise.all([
        apiFetch(`${API}/api/races/${raceId}/timeline?stage=${stageNumber}`, { headers }) as unknown as Promise<{ ok: boolean; data?: { events?: unknown } | null }>, // catch-ok: ikke-ok = ingen opsummering
        fetchStageRanks(raceId, stageNumber, isOneDay, riderKey ? riderKey.split(",") : []).catch(() => NO_RANKS), // catch-ok: uden placering vises intet
      ]);
      if (active) setState({ key, events: res.ok && Array.isArray(res.data?.events) ? (res.data?.events as TimelineEvent[]) : [], ranks });
    })().catch(() => { if (active) setState({ key, events: [], ranks: NO_RANKS }); });
    return () => { active = false; };
  }, [key, raceId, stageNumber, isOneDay, riderKey]);
  return state.key === key ? state : { events: null, ranks: NO_RANKS };
}

/** Motorens raekkefoelge for holdets leder (stagePlanEngine teamLeaderId). */
const LEADER_ROLES = ["captain", "co_captain", "sprint_captain"];

export default function StagePlanBoard({
  t,
  raceId,
  activeStage,
  isOneDay,
  riders,
  roleFor,
  order,
  onChangeOrder,
  profile,
  stageLocked,
  stageCompleted,
  saving,
  teamHasSprintCaptain,
  captainBunchSprint9895 = false,
  jerseyHunt7855 = false,
  renderRoleCell,
  rolePickerFor,
  onEditorOpen,
  roleDefaultFor,
  effortFor,
  routeMatch,
  ready7864 = false,
}: {
  t: TFn;
  raceId: string;
  activeStage: number;
  isOneDay: boolean;
  riders: PlanRider[];
  roleFor: (rider: PlanRider) => unknown;
  order: PlanOrder;
  onChangeOrder: (transform: (order: PlanOrder) => PlanOrder) => void;
  profile?: StageProfile | null;
  stageLocked: boolean;
  stageCompleted: boolean;
  saving: boolean;
  teamHasSprintCaptain: boolean;
  /** #9895: løbet kører med reglen for kaptajnen i massespurten. */
  captainBunchSprint9895?: boolean;
  /** #7855: troejejagtens opgaver kan vaelges i dette loeb (serverens jersey_hunt_7855). */
  jerseyHunt7855?: boolean;
  renderRoleCell: (rider: PlanRider, options?: { mobile?: boolean }) => React.ReactNode;
  rolePickerFor?: (rider: PlanRider) => React.ReactNode;
  onEditorOpen?: () => void;
  roleDefaultFor?: (riderId: string) => Record<string, unknown> | null;
  /** Dagens indsats (intentionen) for en rytter uden plan. */
  effortFor?: (rider: PlanRider) => unknown;
  /** #7334: rute-match for den aabne etape (samme tal og sortering som den gamle tabel). */
  routeMatch?: {
    label: string;
    title: string;
    mobileLabel: string;
    sortDir: "asc" | "desc" | null;
    onSort: () => void;
    renderCell: (rider: PlanRider, opts?: { numberOnly?: boolean }) => React.ReactNode;
    renderMark?: (rider: PlanRider) => React.ReactNode;
  };
  ready7864?: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const route = useMemo(() => withJerseyHunt7855(routeForProfile(profile), jerseyHunt7855 === true), [profile, jerseyHunt7855]); // #7855
  const features = useMemo(() => stagePlanFeaturesFromRaw(profile), [profile]); // #7383
  // #8388: spoiler-skjoldet skjuler etapen = forløbet hentes ikke, og cellen viser kun planen.
  const resultsHidden = useV6TacticsResultsHidden();
  const { events, ranks } = useStageTimeline(raceId, activeStage, stageCompleted && !resultsHidden, isOneDay, riders.map((r) => r.rider_id));
  // #7636: kontakten laeses fra GET /api/feature-flags (binaer; fejl = slukket = som foer).
  const [crossCheck7636, setCrossCheck7636] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => { if (alive) setCrossCheck7636(flags?.stage_plan_dropped_front_7635 === true); });
    return () => { alive = false; };
  }, []);
  const planByRider = new Map<string, StagePlanLeg[] | null>((order?.riders ?? []).map((r): [string, StagePlanLeg[] | null] => [r.rider_id, Array.isArray(r.plan) && r.plan.length ? r.plan : null]));
  const timeTrial = route.profile_type === "itt" || route.profile_type === "itt_hilly" || route.profile_type === "ttt";

  // #5982: luksushjaelperens forslag er hans standardplan (den motoren koerer uden en gemt plan).
  const suggestionFor = (rider: PlanRider) => suggestStagePlan({ role: planRole(roleFor(rider)), route, teamHasSprintCaptain, luxuryHelper: isLuxuryHelperRole(roleFor(rider)), captainBunchSprint: captainBunchSprint9895 });
  const editable = (rider: PlanRider) => !stageLocked && !rider.abandoned && !timeTrial;
  const missing = riders.filter((r) => editable(r) && !planByRider.get(r.rider_id));

  function setPlan(riderId: string, plan: StagePlanLeg[] | null) {
    onChangeOrder((o) => setRiderPlan(o, riderId, plan));
  }
  function applyAssistant() {
    onChangeOrder((o) => missing.reduce((acc, r) => {
      const legs = suggestionFor(r);
      return legs ? setRiderPlan(acc, r.rider_id, legs) : acc;
    }, o));
  }
  function toggle(riderId: string) {
    setOpenId((cur) => (cur === riderId ? null : riderId));
    onEditorOpen?.();
  }

  const planColumn = isOneDay ? t("stagePlan.colPlanRaceDay") : t("stagePlan.colPlan", { number: activeStage });
  // Uden plan: "efter sin rolle" kun naar det er sandt; ellers de valg han faktisk koerer paa.
  const orderRiderById = new Map((order?.riders ?? []).map((r) => [r.rider_id, r]));
  const ownOrderKeys = (rider: PlanRider) => fallbackOrderKeys(effortFor?.(rider), orderRiderById.get(rider.rider_id), roleDefaultFor?.(rider.rider_id));
  const hasOwnOrders = (rider: PlanRider) => ownOrderKeys(rider).length > 0;
  function noPlanText(rider: PlanRider, locked: boolean) {
    // #5982: uden gemt plan koerer motoren luksushjaelperens forslag (hans standardplan).
    if (isLuxuryHelperRole(roleFor(rider))) return t(locked ? "stagePlan.luxuryHelperPlanLocked" : "stagePlan.luxuryHelperPlan");
    const keys = ownOrderKeys(rider);
    if (!keys.length) return t(locked ? "stagePlan.noPlanLocked" : "stagePlan.noPlan");
    return t(locked ? "stagePlan.noPlanOrdersLocked" : "stagePlan.noPlanOrders", { orders: keys.map((k) => t(k)).join(", ") });
  }

  // #7706: rytteren holdarbejdet gjaldt, saa opsummeringen kan sige hvem han sad med.
  function teamLeaderFor(rider: PlanRider) {
    const others = riders.filter((r) => r.rider_id !== rider.rider_id && !r.abandoned);
    for (const role of LEADER_ROLES) {
      const hit = others.find((r) => roleFor(r) === role);
      if (hit) return hit;
    }
    return null;
  }

  // #5574: hvad der skete med ordren "Hvis kaptajnen er sat". Uden hændelsen (reglen er slukket) står der intet.
  const nameOfRider = (id: string) => riders.find((r) => r.rider_id === id)?.name ?? null;
  const ownRaceOf = (rider: PlanRider) => ownRaceLines5574(stageCompleted ? events : null, rider.rider_id, nameOfRider, Boolean(planByRider.get(rider.rider_id)));
  const ownRaceNote = (rider: PlanRider) => ownRaceOf(rider).lines.map((line, i) => <p key={i} data-own-race className="mt-1 text-xs text-cz-2 tabular-nums">{t(line.key, line.params)}</p>);

  function renderPlanCell(rider: PlanRider, { compact = false }: { compact?: boolean } = {}) {
    const legs = planByRider.get(rider.rider_id);
    const role = planRole(roleFor(rider));
    if (timeTrial) return <span className="text-xs text-cz-3">{t("stagePlan.timeTrial")}</span>;
    if (legs && stageCompleted) {
      if (events === null) return <PlanChain t={t} legs={legs} route={route} compact={compact} showCost={ready7864} />;
      if (!events.length) {
        return (
          <>
            <PlanChain t={t} legs={legs} route={route} compact={compact} showCost={ready7864} />
            <p className="mt-1 text-3xs text-cz-3">{t("stagePlan.recap.pending")}</p>
          </>
        );
      }
      // #7855: motoren koerte planen uden jagt; opsummeringen viser den plan han faktisk koerte.
      const ranWithoutHunt = events.some((e) => e.type === "stage_plan_hunt_fallback" && e.params?.rider_id === rider.rider_id);
      return (
        <>
          <PlanRecap t={t} legs={ranWithoutHunt ? planWithoutJerseyHunt(legs) : legs} route={route} events={events} riderId={rider.rider_id} rank={ranks.get(rider.rider_id) ?? null} leader={teamLeaderFor(rider)} crossCheck={crossCheck7636} ownFromKm={ownRaceOf(rider).ownFromKm} />
          {ownRaceNote(rider)}
          {ranWithoutHunt && <p className="mt-1 text-3xs text-cz-3">{t("stagePlan.huntOffNote")}</p>}
        </>
      );
    }
    if (legs) {
      const fits = validateStagePlanLegs(legs, role, route) === null;
      return (
        <>
          <PlanChain t={t} legs={legs} route={route} compact={compact} showCost={ready7864} />
          {orderRiderById.get(rider.rider_id)?.hunt_off === true && <p className="mt-1 text-3xs text-cz-warning">{t("stagePlan.huntOffNote")}</p>}
          {!fits && <p className="mt-1 text-3xs text-cz-warning">{t("stagePlan.noFit")}</p>}
          {/* #8458: én linje, ingen blokering; kun spillerens egen plan, ikke "når han er sat". */}
          {!stageLocked && rideInWarning(legs, roleFor(rider)) && (
            <p data-tactics-warning className="mt-1 flex items-start gap-1.5 text-xs text-cz-2">
              <AlertTriangleIcon size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{t("stagePlan.rideInCaptainWarning")}</span>
            </p>
          )}
          {fits && stagePlanSwitchNotes(legs, route, features).map((note) => stagePlanSwitchNoteText(note)).map(({ key, params }) => (
            <p key={`${key}:${Object.values(params).join(":")}`} className="mt-1 text-3xs text-cz-warning">{t(key, params)}</p>
          ))}
        </>
      );
    }
    if (stageLocked) {
      return (
        <>
          <span className="inline-flex items-center gap-1 text-3xs text-cz-3">
            <LockIcon size={11} aria-hidden="true" />
            {noPlanText(rider, stageCompleted)}
          </span>
          {ownRaceNote(rider)}
        </>
      );
    }
    const suggestion = suggestionFor(rider);
    // #7369: forslaget har sit eget maerke og en kort grund, saa det ikke ligner et valg.
    const reasonKey = suggestionReasonKey(suggestion, role, isLuxuryHelperRole(roleFor(rider)));
    return (
      <>
        {suggestion && (
          // Mobil: maerket paa sin egen linje, saa kaeden beholder hele bredden.
          <span className={compact ? "flex min-w-0 flex-col items-start gap-1" : "flex flex-wrap items-center gap-1.5"}>
            <SuggestionBadge t={t} />
            <span className={compact ? "flex w-full min-w-0" : "contents"}>
              <PlanChain t={t} legs={suggestion} route={route} dashed compact={compact} showCost={ready7864} />
            </span>
          </span>
        )}
        {suggestion && reasonKey && <p className="mt-1 text-3xs text-cz-2">{t(reasonKey)}</p>}
        {/* Mobil: kun naar han koerer paa egne valg (ellers fylder forslaget linjen). */}
        {(!compact || hasOwnOrders(rider) || isLuxuryHelperRole(roleFor(rider))) && <p className="mt-1 text-3xs text-cz-3">{noPlanText(rider, false)}</p>}
      </>
    );
  }

  function renderEditor(rider: PlanRider) {
    const role = planRole(roleFor(rider));
    const suggestion = suggestionFor(rider);
    const saved = planByRider.get(rider.rider_id);
    const legs = saved ?? suggestion ?? [];
    if (!legs.length) return null;
    return (
      <PlanEditor
        t={t}
        riderName={rider.name}
        legs={legs}
        role={role}
        route={route}
        suggestion={suggestion}
        showsSuggestion={!saved}
        reasonKey={suggestionReasonKey(suggestion, role, isLuxuryHelperRole(roleFor(rider)))}
        disabled={saving}
        showCost={ready7864}
        onChange={(next) => setPlan(rider.rider_id, next)}
        onClear={() => { onChangeOrder((o) => clearRiderPlan(o, rider.rider_id, roleDefaultFor?.(rider.rider_id))); setOpenId(null); }}
      />
    );
  }

  return (
    <div data-testid="stage-plan-board">
      <div className="px-4 py-2.5 border-b border-cz-border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-3xs uppercase tracking-wide text-cz-3">{t("stagePlan.title")}</p>
          <p className="text-xs text-cz-2 mt-0.5 leading-snug">{t("stagePlan.help")}</p>
        </div>
        {missing.length > 0 && (
          <Button variant="secondary" size="sm" disabled={saving} onClick={applyAssistant} className="self-start sm:self-auto shrink-0">
            {t("stagePlan.useAssistant")}
          </Button>
        )}
      </div>

      {/* Desktop: tabel. Under sm: én linje pr. rytter (ingen vandret scroll, #1834). */}
      <div className="hidden sm:block">
        <table {...(routeMatch ? { "data-sortable": true } : { "data-sort-exempt": "Etapeplan: rytterne i taktik-fanens raekkefoelge (sorteres dér)" })} className="w-full text-sm">
          <thead>
            <tr className="border-b border-cz-border">
              <th className="px-4 py-2 text-left font-medium text-xs uppercase tracking-wide text-cz-3">{t("intention.colRider")}</th>
              <th className="px-4 py-2 text-left font-medium text-xs uppercase tracking-wide text-cz-3">{t("intention.colRole")}</th>
              {routeMatch && (
                <SortableTh
                  sortKey="routeMatch"
                  sort={routeMatch.sortDir ? "routeMatch" : null}
                  sortDir={routeMatch.sortDir ?? "asc"}
                  onSort={routeMatch.onSort}
                  title={routeMatch.title}
                  className="px-4 py-2 text-left font-medium text-xs uppercase tracking-wide whitespace-nowrap"
                >
                  {routeMatch.label}
                </SortableTh>
              )}
              <th className="px-4 py-2 text-left font-medium text-xs uppercase tracking-wide text-cz-3">{planColumn}</th>
            </tr>
          </thead>
          <tbody>
            {riders.map((rider) => {
              const rolePicker = rolePickerFor?.(rider) ?? null;
              const open = openId === rider.rider_id && editable(rider) && !rolePicker;
              const has = Boolean(planByRider.get(rider.rider_id));
              return [
                <tr key={rider.rider_id} className={`border-b border-cz-border ${open || rolePicker ? "" : "last:border-0"}`}>
                  <td className="px-4 py-2.5 align-top text-cz-1 font-medium">{rider.name || "—"}</td>
                  <td className="px-4 py-2.5 align-top">{renderRoleCell(rider)}</td>
                  {routeMatch && <td className="px-4 py-2.5 align-top">{routeMatch.renderCell(rider)}</td>}
                  <td className="px-4 py-2.5 align-top">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">{renderPlanCell(rider)}</div>
                      {editable(rider) && (
                        <button
                          type="button"
                          disabled={saving}
                          aria-expanded={open}
                          onClick={() => toggle(rider.rider_id)}
                          className="text-xs font-medium text-cz-accent-t hover:underline disabled:opacity-50 whitespace-nowrap"
                        >
                          {open ? t("stagePlan.close") : t(has ? "stagePlan.change" : "stagePlan.setPlan")}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>,
                open || rolePicker ? (
                  <tr key={`${rider.rider_id}-edit`} className="border-b border-cz-border last:border-0 bg-cz-subtle">
                    <td colSpan={routeMatch ? 4 : 3} className="px-4 pb-3.5 pt-0">{rolePicker ?? renderEditor(rider)}</td>
                  </tr>
                ) : null,
              ];
            })}
          </tbody>
        </table>
      </div>

      <ul className="sm:hidden divide-y divide-cz-border">
        {riders.map((rider) => {
          const rolePicker = rolePickerFor?.(rider) ?? null;
          const open = openId === rider.rider_id && editable(rider) && !rolePicker;
          return (
            <li key={rider.rider_id} className="px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-cz-1 font-medium text-sm min-w-0 truncate">{rider.name || "—"}</span>
                {routeMatch && (
                  <span className="flex items-baseline gap-1.5 whitespace-nowrap shrink-0">
                    <span className="text-3xs uppercase tracking-wider text-cz-3">{routeMatch.mobileLabel}</span>
                    {routeMatch.renderCell(rider, { numberOnly: true })}
                  </span>
                )}
              </div>
              <div className="mt-0.5">{renderRoleCell(rider, { mobile: true })}</div>
              {routeMatch?.renderMark?.(rider)}
              {editable(rider) && !stageCompleted ? (
                <button
                  type="button"
                  disabled={saving}
                  aria-expanded={open}
                  aria-label={t("stagePlan.editTitle", { name: rider.name || "—" })}
                  onClick={() => toggle(rider.rider_id)}
                  className="mt-2 w-full flex items-center justify-between gap-2 text-left disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1">{renderPlanCell(rider, { compact: true })}</span>
                  <span className="text-3xs text-cz-accent-t whitespace-nowrap shrink-0">
                    {open ? t("stagePlan.close") : t("stagePlan.tapToEdit")}
                  </span>
                </button>
              ) : (
                <div className="mt-2">{renderPlanCell(rider, { compact: !stageCompleted })}</div>
              )}
              {rolePicker && <div className="mt-2.5">{rolePicker}</div>}
              {open && <div className="mt-2.5">{renderEditor(rider)}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
