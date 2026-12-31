// #8298 · Wireframe v6c's ordre-tabel bygget af ren data fra værten (RaceTacticsTab).
// Værten ejer tilstanden og reglerne; her omsættes de til rækker og kontroller, og
// teksterne kommer fra "tactics"-namespacet (hentes først med panelet, #8298).
import { useTranslation } from "react-i18next";
import { useEffect, useMemo, type ReactNode } from "react";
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
import { AttackField7884, AttackMenu7884, type AttackPickerProps } from "./AttackPicker7884.tsx"; // #7884
import WhenPicker7417 from "./WhenPicker7417.tsx"; // #7417
import type { WhenOption } from "./chooseWhen7417.ts"; // #7417
import type { UndoState } from "./UndoControl.tsx"; // #8419
import { FOLLOW_PLAN, OWN_RACE } from "./ifCaptainDropped5574.ts"; // #5574
import type { AttackPlace7884 } from "./longAttack7884Model.ts"; // #8828
import { ATTACK_START } from "./attackFromStart7884.ts"; // #7884
import { ATTACK_OLD, ATTACK_REMOVE, ATTACK_SELF, ATTACK_STAY } from "./stayInBunch7884.ts"; // #7884

type TFn = { (key: string): string; (key: string, opts: Record<string, unknown>): string };

export type BoardToday = TodayLine | { key: "effort"; effort: string } | { key: "roleDefault" } | { key: "abandoned"; text: string };

/** Et sted med motorens kilometer. `repeated`: ruten har flere steder med samme navn. */
export interface WhenSpot { climb: WhenOption["climb"]; km: number; repeated: boolean }

interface WhenField {
  label: RoutePartLabel;
  /** Hvor feltet begynder; kun på det sidste felt. */
  start: WhenSpot | null;
  end: WhenSpot | null;
  /** Det valgte sted i listen. */
  value: string | null;
  places: Array<{ option: WhenOption; error: string | null }>;
}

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
   * Knappen vises kun, når der er flere steder at vælge mellem.
   */
  when?: { local: boolean; skipped: StagePlanTask[]; inFinale: boolean; distanceKm: number; fields: WhenField[] } | null;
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
   * #7884: feltet "Angreb". `value` er et steds nøgle eller ATTACK_START/SELF/STAY/OLD. `start`: rollen må angribe fra start. `self`: rytteren kan finde på at
   * angribe selv på etapen, så han kan bedes om at blive i feltet. `places` er tom, når løbet ikke tager imod steder.
   * `blocked` kan ikke ligge i planens rækkefølge. `old`: angrebet i planen, der ikke ligger ved et sted. Null = intet felt.
   */
  attack?: { value: string; /** En gammel plan angriber både fra start og her. */ later?: string | null; self: boolean; start: { blocked: boolean; error: string | null } | null; places: AttackPlace7884[]; blocked: ReadonlySet<string>; old: BoardToday | null; editable: boolean } | null;
  /** #7884: han skulle blive i feltet, men løbet har ikke reglen. */
  stayOff?: boolean;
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
  /** #7884: et steds nøgle, ATTACK_STAY, eller ATTACK_SELF = intet valg. */
  onAttack?: (id: string, choice: string) => void;
}

const QUICK_STEPS = ["save", "normal", "protect"] as const;
const quickEffortFor = (step: string): QuickEffort => step === "save" ? "easy" : step === "protect" ? "hard" : "normal";

export default function TacticsBoardV6c({ riders, partLabels, allOrders, followsRole = false, reset = null, question = null, summary, taskLabel, choiceLabel, choiceReason, costLabel, onRole, onLevel, onQuickEffort, normalEffortLabel, onPart, onWhen, onStep, onExtra, onLock, onFollowTeam, onIfCaptain, onAttack }: TacticsBoardV6cProps) {
  const { t, i18n } = useTranslation("tactics") as unknown as { t: TFn; i18n: { language: string } };
  const [distance, kmNumber] = useMemo(() => [
    new Intl.NumberFormat(i18n.language, { style: "unit", unit: "kilometer", unitDisplay: "short", maximumFractionDigits: 2 }),
    new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }),
  ], [i18n.language]);
  const categoryName = (category: string) => category === "HC" ? t("when7417.highest") : t("when7417.category", { category });
  const placeTitle = (place: AttackPlace7884): string => {
    const l = place.label;
    if (l.key === "finale") return t("orders.lastTen");
    const base = l.key === "climb" ? l.name : t("attack7884.unnamed", { category: l.category, km: l.km });
    return l.summit_finish ? t("attack7884.summit", { name: base }) : base;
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
  const lastKm = (km: number, distanceKm: number, starts: boolean) => t(starts ? "when7417.last" : "when7417.toLast", { km: kmNumber.format(distanceKm - km) });
  // Ejer 31/12: stedet og afstanden til mål. "De sidste 10 km" står kun, hvor opgaven skifter dér.
  const whenLabel = ({ label, start, end }: WhenField, distanceKm: number) => {
    const spot = start ?? end;
    if (!spot) return partLabel(label);
    const left = distance.format(distanceKm - spot.km);
    if (!spot.climb) return lastKm(spot.km, distanceKm, !!start);
    const { name, category } = spot.climb;
    if (!name) return t(start ? "when7417.fromUnnamed" : "when7417.toUnnamed", { category, distance: left });
    if (start) return t("when7417.from", { name, distance: left });
    const title = t("orders.toClimb", { name });
    return spot.repeated ? `${title}, ${t("when7417.toGo", { distance: left })}` : title;
  };
  const todayText = (today: BoardToday, places: readonly AttackPlace7884[] = []): string => {
    switch (today.key) {
      case "attackPlace": { const place = places.find((p) => p.key === today.place); return place ? t("attack7884.today", { place: placeTitle(place) }) : t("short.attack"); }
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

  // #7884: feltet "Angreb", ens på telefon og computer.
  const attackPlaceOf = (r: BoardRider): AttackPlace7884 | null => r.attack?.places.find((p) => p.key === r.attack!.value) ?? null;
  const stayToday = (r: BoardRider): string | null => (r.attack?.value === ATTACK_STAY ? t("attack7884.stayToday") : null);
  const attackToday = (r: BoardRider): string | null => {
    const place = attackPlaceOf(r);
    if (place) return place.kind === "finale" ? t("today.attackFinale") : t("attack7884.today", { place: placeTitle(place) });
    return stayToday(r);
  };
  const attackField = (r: BoardRider): AttackPickerProps | null => {
    const a = r.attack;
    if (!a || !onAttack) return null;
    const place = attackPlaceOf(r), stay = a.value === ATTACK_STAY, start = a.value === ATTACK_START;
    const self = t(a.self ? "attack7884.self" : "attack7884.none");
    const placeLabel = (p: AttackPlace7884) => (p.kind === "finale" ? placeTitle(p) : t("attack7884.from", { place: placeTitle(p), km: p.facts.foot_km }));
    // To angreb i en gammel plan: feltet nævner begge, og sætningen om ét forsøg står der ikke.
    const later = a.later ? a.places.find((p) => p.key === a.later) ?? null : null;
    const first = later && place && place.key !== later.key ? place : null; // to steder; ellers er det første fra start
    const both = later ? [first ? placeTitle(first) : t("attack7884.start"), placeTitle(later)].join(" · ") : null;
    const label = later ? [first ? placeLabel(first) : t("attack7884.start"), placeLabel(later)].join(" · ") : place ? placeLabel(place)
      : start ? t("attack7884.start") : stay ? t("attack7884.stay") : a.value === ATTACK_OLD && a.old ? todayText(a.old) : self;
    return {
      label: t("attack7884.label"),
      name: r.name || "—",
      chosen: { key: a.value, also: later ? (first || start ? later.key : ATTACK_START) : null, label, short: both ?? (place ? placeTitle(place) : label), price: place || start || a.value === ATTACK_OLD ? attackPrice : null, note: place && !later ? t("attack7884.rule") : first ? null : start || later ? t("attack7884.startNote") : stay ? `${t("attack7884.stayNote")}.` : null, cleared: a.value === ATTACK_SELF },
      top: [...(a.value === ATTACK_OLD ? [{ key: ATTACK_OLD, label, sub: null }] : []), { key: a.self || a.value === ATTACK_SELF ? ATTACK_SELF : ATTACK_REMOVE, label: self, sub: a.self ? t("attack7884.selfNote") : null }, ...(a.self ? [{ key: ATTACK_STAY, label: t("attack7884.stay"), sub: t("attack7884.stayNote") }] : [])],
      places: [...(a.start ? [{ key: ATTACK_START, label: t("attack7884.start"), sub: t("attack7884.startNote"), category: null, km: t("when7417.km", { km: 0 }), reason: !a.start.blocked ? null : a.start.error ? choiceReason(a.start.error) : t("attack7884.blocked") }] : []), ...a.places.map((p) => ({ key: p.key, label: placeTitle(p), category: p.facts.category ?? null, km: t(p.kind === "finale" ? "when7417.km" : "attack7884.factFoot", { km: p.facts.foot_km }), reason: a.blocked.has(p.key) ? t("attack7884.blocked") : null }))],
      placesLabel: t("attack7884.fromPlace"),
      price: attackPrice,
      rule: later ? null : t("attack7884.rule"),
      removeLabel: t("attack7884.remove", { choice: label }),
      editable: a.editable,
      clearKey: ATTACK_REMOVE,
      onPick: (key) => onAttack(r.id, key),
    };
  };

  const extraFor = (r: BoardRider): ReactNode => (r.extras.length || r.canFollowTeam ? (
    <>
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
    const attack = attackField(r);
    const whenNotes = r.when ? [
      ...r.when.skipped.map((task) => t("when7417.skipped", { task: `"${taskLabel(task)}"` })),
      ...(r.when.inFinale ? [t("when7417.finaleNote")] : []),
      ...(r.when.local ? [t("when7417.local")] : []),
    ] : [];
    const note = r.noPlanNote ?? (r.dropped ? t("orders.ifDropped", { task: taskLabel(r.dropped) }) : null);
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
      today: [...r.today.map((x) => todayText(x, r.attack?.places)), stayToday(r), r.ifCaptain?.own ? t("ifCaptain5574.today") : null].filter(Boolean).join(" · "), // #7884, #5574
      orderNotes: [attackPlaceOf(r)?.kind === "finale" ? null : attackToday(r), // et angreb på de sidste 10 km står i sin kolonne
         r.ifCaptain?.own ? t("ifCaptain5574.today") : null].filter((x) => x !== null),
      effort: level(false),
      effortMobile: level(true),
      effortPhone: r.abandoned ? <span className="text-xs text-cz-2">{r.today.map((x) => todayText(x)).join(" · ")}</span> : level(false, true), // #8386: telefonlisten viser kun Easy, Normal, Hard; opgaveteksten staar i arket
      parts: r.parts?.map((part, index) => {
        const opt = ({ choice, error }: Pick<PartTaskChoice, "choice" | "error">) => ({
          value: taskChoiceKey(choice),
          label: choiceLabel(choice),
          cost: taskCostWord(choice.task),
          reason: error ? choiceReason(error) : null,
          reasonCode: error,
        });
        const field = r.when?.fields[index], distanceKm = r.when?.distanceKm ?? 0;
        const label = field && r.when ? whenLabel(field, r.when.distanceKm) : labels[index] ?? "";
        return {
          label,
          ...(field && r.when && field.places.length > 1 && onWhen ? { heading: (phone: boolean) => (
            <WhenPicker7417
              phone={phone}
              label={label}
              name={r.name || "—"}
              value={field.value}
              places={field.places.map(({ option, error }) => ({
                key: option.key,
                label: option.climb ? option.climb.name || categoryName(option.climb.category) : lastKm(option.km, distanceKm, true),
                category: option.climb?.category ?? null,
                categoryLabel: option.climb ? categoryName(option.climb.category) : null,
                distance: `${t("when7417.km", { km: kmNumber.format(option.km) })} · ${t("when7417.toGo", { distance: distance.format(distanceKm - option.km) })}`,
                note: option.inFinale && option.workKm !== undefined ? t("when7417.inFinale", { tempo: taskLabel("tempo"), leader: taskLabel("shelter_leader"), km: kmNumber.format(option.workKm) }) : null,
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
      attack: attack ? { label: attack.label, price: attack.chosen.price, menu: <AttackMenu7884 {...attack} />, field: <AttackField7884 {...attack} /> } : null,
      extra: extraFor(r),
      note: whenNotes.length ? <>{note && <>{note}<br /></>}{whenNotes.map((text) => <span key={text} className="block">{text}</span>)}</> : note,
      roleNote: r.roleNote ?? null, // #9993
      roleStage: r.roleStage ?? null,
      warning: r.rideInWarning ? t("rideInCaptainWarning") : r.ownRaceOff ? t("ifCaptain5574.off") : r.stayOff ? t("attack7884.stayOff") : r.ifCaptain?.own && r.ifCaptain.noLeader ? t("ifCaptain5574.noLeader") : null, // #8458, #5574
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
      <TacticsPhoneBoard rows={rows.map((row, i) => ({ row, role: riders[i]?.role ?? null }))} partLabels={labels} allOrders={allOrders} reset={reset} question={question} />
    </div>
    <div className="hidden @min-[58.5rem]/tactics:block">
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
    </>
  );
}
