// #8298 · Wireframe v6c's ordre-tabel bygget af ren data fra værten (RaceTacticsTab).
// Værten ejer tilstanden og reglerne; her omsættes de til rækker og kontroller, og
// teksterne kommer fra "tactics"-namespacet (hentes først med panelet, #8298).
import { useTranslation } from "react-i18next";
import { useEffect, useState, type ReactNode } from "react";
import { useV6TacticsSummary } from "../race/v6/v6TacticsSaved.ts";
import TacticsRiderTable, { type TacticsRiderRow } from "./TacticsRiderTable.tsx";
import { ExtraChip, LevelSegmented, PartPicker, RoleButton } from "./TacticsControls.tsx";
import EffortSegmented from "./EffortSegmented.tsx";
import TacticsPhoneBoard from "./mobile/TacticsPhoneBoard.tsx"; // #8386
import RiderChampionJersey from "../rider/ChampionJersey.tsx";
import RiderTalentMark from "../rider/TalentMark.tsx";
import type { DayLoad, EffortLevel, PartTaskChoice, RoutePartLabel, TodayLine } from "./tacticsV6cModel.ts";
import { QUICK_TASK, type QuickEffort } from "./quickEffort8356.ts";
import { taskChoiceKey, type StagePlanRole, type StagePlanTask, type StagePlanTaskChoice } from "../race/StagePlanModel.ts";
import { taskCostWord, type TaskCostWord } from "../race/tacticsReady7864.ts";
import { LongAttackPanel7884, LongAttackSheet7884, type LongAttackOption7884 } from "./LongAttackPicker7884.tsx"; // #8828
import WhenPicker7417 from "./WhenPicker7417.tsx"; // #7417
import type { WhenOption } from "./chooseWhen7417.ts"; // #7417
import type { UndoState } from "./UndoControl.tsx"; // #8419
import { FOLLOW_PLAN, OWN_RACE } from "./ifCaptainDropped5574.ts"; // #5574
import { valleyWord7884, type AttackPlace7884 } from "./longAttack7884Model.ts"; // #8828

type TFn = { (key: string): string; (key: string, opts: Record<string, unknown>): string };

export type BoardToday = TodayLine | { key: "effort"; effort: string } | { key: "roleDefault" } | { key: "abandoned"; text: string };

export interface BoardRider {
  id: string;
  name: string | null;
  nation: string | null;
  abandoned: boolean;
  /** #8386: rollens værdi til telefonens sortering (spillets rollehierarki). */
  role?: string | null;
  roleLabel: string;
  roleOpen: boolean;
  roleEditable: boolean;
  rolePicker: ReactNode | null;
  rating: number | null;
  form: number | null;
  fatigue: number | null;
  routeMatch: number | null;
  timeLimitMark: ReactNode | null;
  today: readonly BoardToday[];
  level: EffortLevel | null;
  levelEditable: boolean;
  quickEffort?: { role: StagePlanRole; value: QuickEffort | null; errors: Record<string, string | null> };
  /** #8419: hvad et nyt tryk på hans valg gør. Null = intet valg at fjerne. */
  again?: "own" | "team" | "role" | "normal" | null;
  /** Låst etape / udgået: teksten i stedet for vælgeren. */
  levelText: string | null;
  parts: Array<{ choice: StagePlanTaskChoice; options: Array<Pick<PartTaskChoice, "choice" | "error">>; editable: boolean }> | null;
  /**
   * #7417: rytterens egne rutedele, og stederne hvert felt kan slutte ved. Kun med kontakten.
   * `ends[i]` = null: feltet har ingen knap (det sidste felt, en låst etape, eller kun ét sted at vælge).
   */
  when?: { labels: RoutePartLabel[]; ends: Array<{ value: string | null; places: Array<{ option: WhenOption; error: string | null }> } | null> } | null;
  dropped: StagePlanTask | null;
  /** "No plan yet. He rides on his role." (allerede oversat), eller null. */
  noPlanNote: string | null;
  /** #9993: rollen har skiftet hans opgave (allerede oversat). Ses på rækken, også når ordrerne er lukkede. */
  roleNote?: string | null;
  roleStage?: number | null;
  /** #8458: spilleren har selv givet kaptajnen/co-kaptajnen "Kør roligt i mål" (rideInWarning). */
  rideInWarning?: boolean;
  /** #5574: "Hvis kaptajnen er sat". Udeladt/null = intet felt (ikke en hjælper, eller løbet har ikke reglen). */
  ifCaptain?: { own: boolean; editable: boolean; noLeader?: boolean } | null;
  /** #5574: han havde valget, men løbet har ikke reglen. */
  ownRaceOff?: boolean;
  steps: { steps: string[]; value: string; labelFor: (s: string) => string; blocked: (s: string) => string | null; editable: boolean } | null;
  extras: Array<{ key: "tryBreak" | "sprintTrain"; on: boolean; disabled: boolean; reason: string | null }>;
  lock: { on: boolean; disabled: boolean } | null;
  dayLoad: DayLoad | null;
  /** Rytteren har sit eget valg: "Follow team plan" i ordrerne sender ham tilbage. */
  canFollowTeam: boolean;
  /**
   * #8828 (kun naar loebet tager imod stederne): "Angrib paa <sted>". `value` er stedets noegle i planen,
   * `blocked` de steder der ikke kan ligge i rytterens plan (kronologien). Udeladt = intet valg.
   */
  attack?: { value: string | null; places: AttackPlace7884[]; blocked: ReadonlySet<string>; editable: boolean } | null;
}

export interface TacticsBoardV6cProps {
  riders: BoardRider[];
  partLabels: RoutePartLabel[];
  allOrders: boolean;
  /** #8419: holdet har ingen holdplan på etapen, så rytterne kører efter deres rolle. */
  followsRole?: boolean;
  /** #8419: "sæt alle tilbage" ved telefonens sortering (på computer står den i panelets hoved). */
  reset?: UndoState | null;
  /** Et ubesvaret spørgsmål om kaptajnen, der er flyttet hertil: telefonen åbner rytterens ark. */
  question?: { riderId: string } | null;
  /** #8298 pkt. 28: hvor mange ryttere der kører assistentens plan (hero'ens linje på løbssiden v6). */
  summary: { stage: number; assistant: number } | null;
  /** Opgavens navn (races: stagePlan.task.*). */
  taskLabel: (task: StagePlanTask) => string;
  choiceLabel: (choice: StagePlanTaskChoice) => string;
  choiceReason: (error: string) => string;
  /** Prisordet (races: stagePlanReady.price.*). */
  costLabel: (cost: TaskCostWord) => string;
  onRole: (id: string) => void;
  onLevel: (id: string, level: EffortLevel) => void;
  onQuickEffort: (id: string, effort: QuickEffort) => void;
  normalEffortLabel: string;
  onPart: (id: string, index: number, choiceKey: string) => void;
  /** #7417: felt nummer `index` skal slutte ved stedet `key`. */
  onWhen?: (id: string, index: number, key: string) => void;
  onStep: (id: string, step: string) => void;
  onExtra: (id: string, key: "tryBreak" | "sprintTrain") => void;
  onLock: (id: string) => void;
  onFollowTeam: (id: string) => void;
  /** #5574: true = "Kør dit eget løb", false = "Følg planen". */
  onIfCaptain?: (id: string, own: boolean) => void;
  /** #8828: "Angrib paa" et sted (noeglen), eller null = intet angreb. */
  onAttack?: (id: string, place: string | null) => void;
}

const QUICK_STEPS = ["save", "normal", "protect"] as const;
const quickEffortFor = (step: string): QuickEffort => step === "save" ? "easy" : step === "protect" ? "hard" : "normal";

export default function TacticsBoardV6c({ riders, partLabels, allOrders, followsRole = false, reset = null, question = null, summary, taskLabel, choiceLabel, choiceReason, costLabel, onRole, onLevel, onQuickEffort, normalEffortLabel, onPart, onWhen, onStep, onExtra, onLock, onFollowTeam, onIfCaptain, onAttack }: TacticsBoardV6cProps) {
  const { t } = useTranslation("tactics") as unknown as { t: TFn };
  // #8828: hvilken rytters "Angrib paa"-valg der er aabent, og paa hvilken flade (panel paa computer, ark paa telefon).
  const [attackOpen, setAttackOpen] = useState<{ id: string; surface: "desktop" | "phone" } | null>(null);
  const placeTitle = (place: AttackPlace7884): string => {
    const l = place.label;
    if (l.key === "finale") return t("attack7884.finale");
    const base = l.key === "climb" ? l.name : t("attack7884.unnamed", { category: l.category, km: l.km });
    return l.summit_finish ? t("attack7884.summit", { name: base }) : base;
  };
  const placeFacts = (place: AttackPlace7884): string => {
    const f = place.facts;
    if (place.kind === "finale") return t("attack7884.factFinale", { km: f.foot_km });
    const parts: string[] = [];
    if (f.category) parts.push(f.category === "HC" ? "HC" : t("attack7884.factCategory", { category: f.category }));
    parts.push(t("attack7884.factFoot", { km: f.foot_km }));
    if (f.climbs_after > 0) parts.push(t(f.climbs_after === 1 ? "attack7884.factClimbAfter" : "attack7884.factClimbsAfter", { count: f.climbs_after }));
    if (f.summit_finish) parts.push(t("attack7884.factSummit"));
    const valley = valleyWord7884(f);
    if (valley) parts.push(t(valley === "longValley" ? "attack7884.factLongValley" : "attack7884.factValley"));
    return parts.join(" · ");
  };
  const attackPrice = costLabel(taskCostWord("attack"));
  const report = useV6TacticsSummary();
  const summaryStage = summary?.stage ?? null;
  const summaryCount = summary?.assistant ?? null;
  useEffect(() => {
    report?.(summaryStage == null || summaryCount == null ? null : { stage: summaryStage, assistant: summaryCount });
  }, [report, summaryStage, summaryCount]);
  useEffect(() => () => report?.(null), [report]);
  const partLabel = (label: RoutePartLabel) => {
    if (label.key === "toClimb") return t("orders.toClimb", { name: label.name });
    if (label.key === "toClimbUnnamed") return t("orders.toClimbUnnamed", { category: label.category, km: label.km }); // #8828
    return t(`orders.${label.key}`);
  };
  const labels = partLabels.map(partLabel);
  const todayText = (today: BoardToday): string => {
    switch (today.key) {
      case "abandoned": return today.text;
      case "effort": return t(`today.effort.${today.effort}`);
      case "attack": return t("today.attack", { climb: today.climb });
      case "attackUnspecified": return t("short.attack");
      case "breakaway": return today.hunt ? choiceLabel({ task: "breakaway", hunt: today.hunt }) : t("today.breakaway");
      case "huntKom": return taskLabel("hunt_kom");
      case "shelterLeader": return today.leader ? t("today.shelterLeader", { leader: today.leader }) : t("today.shelterLeaderNone");
      default: return t(`today.${today.key}`);
    }
  };

  // #8828: "Angrib paa <sted>" (wireframet): chippen med prisordet aabner valget; uden sted staar "Intet angreb".
  const attackPlaceOf = (r: BoardRider): AttackPlace7884 | null => (r.attack?.value ? r.attack.places.find((p) => p.key === r.attack!.value) ?? null : null);
  const attackChip = (r: BoardRider, surface: "desktop" | "phone"): ReactNode => {
    if (!r.attack || !onAttack) return null;
    const place = attackPlaceOf(r);
    return (
      <span className="inline-flex items-center gap-1.5" key={`attack-${surface}`}>
        <button
          type="button"
          data-testid="long-attack-chip"
          aria-haspopup="dialog"
          aria-expanded={attackOpen?.id === r.id && attackOpen.surface === surface}
          disabled={!r.attack.editable}
          onClick={() => setAttackOpen(attackOpen?.id === r.id && attackOpen.surface === surface ? null : { id: r.id, surface })}
          className={`inline-flex h-7 items-center whitespace-nowrap rounded-cz border px-2 text-xs transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 [@media(max-width:640px),(pointer:coarse)]:h-11 ${
            place ? "border-cz-border-strong bg-cz-card font-medium text-cz-1 hover:bg-cz-subtle" : "border-cz-border bg-cz-card text-cz-3 hover:bg-cz-subtle"
          }`}
        >
          {place ? t("attack7884.chip", { place: placeTitle(place) }) : t("attack7884.none")}
        </button>
        {place && <span className="whitespace-nowrap text-xs font-semibold text-cz-danger">{attackPrice}</span>}
      </span>
    );
  };
  const openRider = attackOpen ? riders.find((r) => r.id === attackOpen.id && r.attack) ?? null : null;
  const pickerProps = openRider && openRider.attack && onAttack ? {
    title: t("attack7884.title"),
    subtitle: t("attack7884.subtitle", { name: openRider.name || "—", role: openRider.roleLabel }),
    options: openRider.attack.places.map((p): LongAttackOption7884 => ({ key: p.key, title: placeTitle(p), facts: placeFacts(p), blocked: openRider.attack!.blocked.has(p.key) ? t("attack7884.blocked") : null })),
    value: openRider.attack.value,
    noneLabel: t("attack7884.none"),
    price: attackPrice,
    rule: "",
    chooseLabel: (title: string) => (title ? t("attack7884.choose", { place: title }) : t("attack7884.chooseNone")),
    removeLabel: t("attack7884.remove"),
    closeLabel: t("attack7884.close"),
    disabled: !openRider.attack.editable,
    onPick: (key: string | null) => onAttack(openRider.id, key),
    onClose: () => setAttackOpen(null),
  } : null;

  const extraFor = (r: BoardRider, surface: "desktop" | "phone"): ReactNode => (r.extras.length || r.canFollowTeam || r.attack ? (
    <>
      {attackChip(r, surface)}
      {r.canFollowTeam && (
        <button type="button" onClick={() => onFollowTeam(r.id)} className="inline-flex h-7 items-center whitespace-nowrap rounded-cz border border-cz-border bg-cz-card px-2 text-xs font-medium text-cz-1 hover:bg-cz-subtle [@media(max-width:640px),(pointer:coarse)]:h-11">
          {t(followsRole ? "orders.followRole" : "orders.followTeam")}
        </button>
      )}
      {r.extras.map((x) => (
        <ExtraChip key={x.key} label={t(`orders.${x.key}`)} on={x.on} disabled={x.disabled} reason={x.reason} onToggle={() => onExtra(r.id, x.key)} />
      ))}
    </>
  ) : null);
  const phoneExtra = (_desktop: ReactNode, r: BoardRider): ReactNode => extraFor(r, "phone");

  const rows: TacticsRiderRow[] = riders.map((r) => {
    const quick = r.quickEffort;
    const level = (fill: boolean, compact = false) => (r.levelText != null
      ? <span className="text-xs text-cz-2">{r.levelText}</span>
      : quick ? (
        <EffortSegmented
          label={t("level.aria", { name: r.name || "—" })}
          steps={QUICK_STEPS}
          value={QUICK_STEPS.find(step => quickEffortFor(step) === quick.value) ?? null}
          labelFor={(step) => step === "normal" ? normalEffortLabel : t("level." + quickEffortFor(step))}
          describeFor={compact ? undefined : (step) => taskLabel(QUICK_TASK[quick.role][quickEffortFor(step)])}
          blockedReason={(step) => {
            const error = quick.errors[quickEffortFor(step)];
            if (!error) return null;
            if (error === "stage_plan_train_after_breakaway") return t("orders.trainAfterBreak");
            if (error === "stage_plan_terminal_not_last") return t("orders.quickNoOpeningTask");
            if (error === "stage_plan_task_not_for_role") return t("orders.notForRole");
            return t("orders.quickInvalidPlan");
          }}
          disabled={!r.levelEditable}
          onPick={(step) => onQuickEffort(r.id, quickEffortFor(step))}
          fill={fill}
          again={r.again ? t(`undo.again.${r.again}`) : null}
        />
      ) : (
        <LevelSegmented
          label={t("level.aria", { name: r.name || "—" })}
          value={r.level}
          labelFor={(l) => t(`level.${l}`)}
          disabled={!r.levelEditable}
          onPick={(l) => onLevel(r.id, l)}
          fill={fill}
          again={r.again ? t(`undo.again.${r.again}`) : null}
        />
      ));
    return {
      id: r.id,
      name: r.name,
      nation: r.nation,
      marks: <><RiderChampionJersey riderId={r.id} /><RiderTalentMark riderId={r.id} /></>,
      abandoned: r.abandoned,
      roleLabel: r.roleLabel,
      roleButton: <RoleButton label={r.roleLabel} open={r.roleOpen} disabled={!r.roleEditable} ariaLabel={r.roleLabel} onClick={() => onRole(r.id)} />,
      rolePicker: r.rolePicker,
      rating: r.rating,
      form: r.form,
      fatigue: r.fatigue,
      routeMatch: r.routeMatch,
      timeLimitMark: r.timeLimitMark,
      today: [...r.today.map(todayText), ...(attackPlaceOf(r) ? [t("attack7884.today", { place: placeTitle(attackPlaceOf(r)!) })] : []), ...(r.ifCaptain?.own ? [t("ifCaptain5574.today")] : [])].join(" · "), // #8828, #5574
      ownRace: r.ifCaptain?.own ? t("ifCaptain5574.today") : null,
      effort: level(false),
      effortMobile: level(true),
      effortPhone: r.abandoned ? <span className="text-xs text-cz-2">{r.today.map(todayText).join(" · ")}</span> : level(false, true), // #8386: telefonlisten viser kun Easy, Normal, Hard; opgaveteksten staar i arket
      parts: r.parts?.map((part, index) => {
        const opt = ({ choice, error }: Pick<PartTaskChoice, "choice" | "error">) => ({
          value: taskChoiceKey(choice),
          label: choiceLabel(choice),
          cost: taskCostWord(choice.task),
          reason: error ? choiceReason(error) : null,
          reasonCode: error,
        });
        const own = r.when?.labels[index], label = own ? partLabel(own) : labels[index] ?? "", end = r.when?.ends[index] ?? null;
        return {
          label,
          ...(end && onWhen ? { heading: (
            <WhenPicker7417
              label={label}
              name={r.name || "—"}
              value={end.value}
              places={end.places.map(({ option, error }) => ({
                key: option.key,
                label: option.climb ? option.climb.name || t("when7417.category", { category: option.climb.category }) : t("orders.lastTen"),
                category: option.climb?.category ?? null,
                km: Math.round(option.km),
                reason: error ? choiceReason(error) : null,
              }))}
              onPick={(key) => onWhen(r.id, index, key)}
            />
          ) } : {}),
          short: part.choice.hunt ? choiceLabel(part.choice) : t(`short.${part.choice.task}`),
          cost: taskCostWord(part.choice.task),
          control: (
            <PartPicker
              value={opt({ choice: part.choice, error: null })}
              options={part.options.map(opt)}
              costLabel={costLabel}
              ariaLabel={`${label}: ${r.name || "—"}`}
              disabled={!part.editable}
              onPick={(choiceKey) => onPart(r.id, index, choiceKey)}
            />
          ),
        };
      }) ?? null,
      // #5574: samme vælger som rutedelene. "Følg planen" har ingen egen pris; eget løb koster det samme som at køre for resultatet.
      ifCaptain: r.ifCaptain ? {
        label: t("ifCaptain5574.label"),
        control: (
          <PartPicker
            value={r.ifCaptain.own ? { value: OWN_RACE, label: t("ifCaptain5574.own"), cost: taskCostWord("ride_for_result") } : { value: FOLLOW_PLAN, label: t("ifCaptain5574.follow"), cost: null }}
            options={r.ifCaptain.editable ? [{ value: FOLLOW_PLAN, label: t("ifCaptain5574.follow"), cost: null }, { value: OWN_RACE, label: t("ifCaptain5574.own"), cost: taskCostWord("ride_for_result") }] : []}
            costLabel={costLabel}
            ariaLabel={`${t("ifCaptain5574.label")}: ${r.name || "—"}`}
            disabled={!r.ifCaptain.editable}
            onPick={(choice) => onIfCaptain?.(r.id, choice === OWN_RACE)}
          />
        ),
      } : null,
      extra: extraFor(r, "desktop"),
      note: r.noPlanNote ?? (r.dropped ? t("orders.ifDropped", { task: taskLabel(r.dropped) }) : null),
      roleNote: r.roleNote ?? null, // #9993
      roleStage: r.roleStage ?? null,
      warning: r.rideInWarning ? t("rideInCaptainWarning") : r.ownRaceOff ? t("ifCaptain5574.off") : r.ifCaptain?.own && r.ifCaptain.noLeader ? t("ifCaptain5574.noLeader") : null, // #8458, #5574
      steps: r.steps ? (
        <EffortSegmented
          label={`${t("orders.steps")}: ${r.name || "—"}`}
          steps={r.steps.steps}
          value={r.steps.value}
          labelFor={r.steps.labelFor}
          blockedReason={r.steps.blocked}
          disabled={!r.steps.editable}
          onPick={(step) => onStep(r.id, step)}
        />
      ) : null,
      lock: r.lock ? {
        on: r.lock.on,
        disabled: r.lock.disabled,
        label: t(r.lock.on ? "lock.on" : "lock.off", { name: r.name || "—" }),
        title: t("lock.title"),
        onToggle: () => onLock(r.id),
      } : null,
      dayLoad: r.dayLoad,
    };
  });

  // #8386: under panelets telefon-grænse står udgave B (TacticsPhoneBoard) i stedet for tabellen.
  return (
    <>
    <div className="@min-[58.5rem]/tactics:hidden">
      <TacticsPhoneBoard rows={rows.map((row, i) => ({ row: riders[i]?.attack ? { ...row, extra: phoneExtra(row.extra, riders[i]) } : row, role: riders[i]?.role ?? null }))} partLabels={labels} allOrders={allOrders} reset={reset} question={question} />
      {pickerProps && attackOpen?.surface === "phone" && <LongAttackSheet7884 key={openRider!.id} {...pickerProps} rule={t("attack7884.ruleShort")} />}
    </div>
    <div className={`hidden @min-[58.5rem]/tactics:block ${pickerProps && attackOpen?.surface === "desktop" ? "@min-[80rem]/tactics:grid @min-[80rem]/tactics:grid-cols-[minmax(0,1fr)_26.25rem] @min-[80rem]/tactics:items-start @min-[80rem]/tactics:gap-4" : ""}`}>
    <div className="min-w-0">
    <TacticsRiderTable
      rows={rows}
      allOrders={allOrders}
      partLabels={labels}
      columns={{
        rider: t("col.rider"), role: t("col.role"), rating: t("col.rating"), form: t("col.form"), routeMatch: t("col.routeMatch"),
        fatigueNow: t("col.fatigueNow"), today: t("col.today"), effort: t("col.effort"), orders: t("col.orders"), lock: t("col.lock"), dayLoad: t("col.dayLoad"),
      }}
      words={{
        orders: (name) => t("orders.buttonAria", { name }),
        ordersButton: t("orders.button"),
        extra: t("orders.extra"),
        steps: t("orders.steps"),
        dayLoad: (load) => t(`dayLoad.${load}`),
        numbers: (row) => t("mobile.numbers", { rating: row.rating ?? "—", form: row.form ?? "—", match: row.routeMatch ?? "—", fatigue: row.fatigue ?? "—" }),
      }}
    />
    </div>
    {pickerProps && attackOpen?.surface === "desktop" && (
      <div className="mt-4 @min-[80rem]/tactics:mt-0"><LongAttackPanel7884 key={openRider!.id} {...pickerProps} rule={t("attack7884.rule")} /></div>
    )}
    </div>
    </>
  );
}
