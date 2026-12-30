// #8419 · Fortryd i Taktik (ejer 28/12, tegning 1e): reglerne bag "tryk igen", "sæt alle tilbage" og Kassér.
//
// Ren: ingen React, intet netværk. Værten (RaceTacticsTab) ejer kladden og spørger her.
//
// Et tryk på Let, Normal eller Hård skriver hele rytterens plan om. Derfor huskes hans række fra før
// trykket, så et nyt tryk kan hente den igen, så længe der ikke er gemt. Reglerne:
// - Huskes fra det første tryk og på tværs af skift mellem de tre valg.
// - Har rytteren skiftet rolle imens, hentes hans egne ordrer kun, når den nye rolle må køre dem.
// - Ellers følger han holdets plan; uden holdplan kører han efter sin rolle.
// - Et tryk igen må aldrig slette egne ordrer: uden hukommelse virker det kun på netop den plan, knappen selv sætter.
// - Et angrebssted, spilleren har valgt efter trykket, bliver stående.
import { IF_CAPTAIN_DROPPED_FIELD } from "./ifCaptainDropped5574.ts";
import { STAY_IN_BUNCH_7884_FIELD, STAY_OFF } from "./stayInBunch7884.ts";
import { clearRiderPlan, TERMINAL_TASKS, validateStagePlanLegs, type StagePlanLeg, type StagePlanRole, type StagePlanRoute } from "../race/StagePlanModel.ts";
import { attackPlaceKey7884, plansWithoutOldAttack7884, planWithAttack7884, planWithoutAttack7884, withAttackRoute7884, type StagePlaces7884 } from "./longAttack7884Model.ts";
import { applyQuickEffort, QUICK_EFFORTS, type QuickEffort } from "./quickEffort8356.ts";

export type UndoRider = { rider_id: string; plan?: unknown; locked?: boolean; long_attack_route_7884?: unknown; [key: string]: unknown };

/** Rytteren, som han var, før han fik Let, Normal eller Hård. */
export interface EffortMemory {
  row: UndoRider;
  /** Hans egen række i kladden, når rollen skjulte dens plan (#9993). Den kommer igen, hvis rollen skiftes tilbage. */
  draft: UndoRider | null;
  role: StagePlanRole;
  /** Havde han sine egne ordrer (ikke holdets plan og ikke rollens forslag)? */
  own: boolean;
  /** Holdets plan for ham dengang: er den en anden nu, er rækken ikke længere "som før". */
  team: string;
  /** De steder, spilleren havde valgt (Vælg hvornår), før trykket. */
  wanted: readonly string[] | null;
  pick: QuickEffort;
  /** Planen efter trykket uden angrebssted, og stedet: kendetegn for, at intet andet er ændret siden. */
  result: string;
  place: string | null;
  /** #7884: angrebsstedet i planen lige efter det seneste tryk. */
  at: string | null;
}

const legsOf = (row: UndoRider | null | undefined): StagePlanLeg[] | null =>
  (Array.isArray(row?.plan) && row.plan.length ? (row.plan as StagePlanLeg[]) : null);
const bare = (row: UndoRider | null | undefined): StagePlanLeg[] | null => {
  const legs = legsOf(row);
  return legs ? planWithoutAttack7884(legs) : null;
};
const key = (legs: readonly StagePlanLeg[] | null) => JSON.stringify(legs);
/** Holdets plan kan have et angrebssted (#7884). Stedet er for sig, så indsatsen sammenlignes uden det. */
const withoutPlace = (team: readonly StagePlanLeg[] | null) => (team ? planWithoutAttack7884(team) : null);

/** #7884: har spilleren selv fjernet eller flyttet holdplanens angreb? Så er det hans egne ordrer, også når resten er holdets. */
const ownPlace = (row: UndoRider, team: readonly StagePlanLeg[] | null) => {
  const place = attackPlaceKey7884(team);
  return place !== null && attackPlaceKey7884(legsOf(row)) !== place;
};

/** Er rytterens plan stadig netop den, hans sidste tryk gav? */
export function memoryHolds(memory: EffortMemory | null | undefined, row: UndoRider | null | undefined): memory is EffortMemory {
  return !!memory && key(bare(row)) === memory.result;
}

/** #7884: med et valgt angreb lyser et af de tre valg kun som svar på et tryk, spilleren har givet med angrebet på plads. */
export function litWithAttack7884(memory: EffortMemory | null | undefined, row: UndoRider | null | undefined): QuickEffort | null {
  const place = attackPlaceKey7884(legsOf(row));
  return place !== null && memoryHolds(memory, row) && memory.at === place ? memory.pick : null;
}

/** Må et tryk på det valg, der lyser, fjerne det? Kun når rækken fra før er husket, eller planen er netop knappens egen. */
export function canPressAgain({ memory, row, team, role, route, level }: {
  memory: EffortMemory | null | undefined; row: UndoRider; team: readonly StagePlanLeg[] | null; role: StagePlanRole; route: StagePlanRoute; level: QuickEffort;
}): boolean {
  if (memoryHolds(memory, row)) return true;
  if (row[STAY_IN_BUNCH_7884_FIELD] === true && attackPlaceKey7884(team) !== null) return false; // holdplanens angreb ville slette valget
  return key(bare(row)) === key(applyQuickEffort(withoutPlace(team), role, level, route).legs);
}

/** Det, der skal huskes efter et tryk. Null = han havde kun et af de tre valg, så der er intet at hente. */
export function rememberEffort({ memory, before, draft = null, after, shown, team, role, route, wanted, pick }: {
  memory: EffortMemory | null | undefined;
  before: UndoRider;
  /** Rytterens række i kladden før trykket; `before` er den, der vises. */
  draft?: UndoRider | null;
  after: UndoRider;
  /** Det af de tre valg, der lyser før trykket (null = intet). */
  shown: QuickEffort | null;
  team: readonly StagePlanLeg[] | null;
  role: StagePlanRole;
  route: StagePlanRoute;
  wanted: readonly string[] | null;
  pick: QuickEffort;
}): EffortMemory | null {
  const at = attackPlaceKey7884(legsOf(after));
  const mark = { pick, result: key(bare(after)), place: at, at };
  if (memoryHolds(memory, before)) return { ...memory, ...mark, place: attackPlaceKey7884(legsOf(before)) === memory.place ? mark.place : memory.place };
  const legs = bare(before);
  // Egne ordrer kan også lyse som Let, Normal eller Hård (fx i læ og roligt i mål): så er de stadig hans egne.
  const hidden = draft && key(legsOf(draft)) !== key(legsOf(before)) ? draft : null;
  // Gav trykket et angreb, slettede det "Bliv i feltet": så er der altid noget at hente.
  const lostStay = before[STAY_IN_BUNCH_7884_FIELD] === true && !!legsOf(after)?.some((leg) => leg.task === "attack");
  if (!hidden && !lostStay && !ownPlace(before, team) && shown && key(legs) === key(applyQuickEffort(withoutPlace(team), role, shown, route).legs)) return null;
  return { row: before, draft: hidden, role, own: legs !== null && (key(legs) !== key(withoutPlace(team)) || ownPlace(before, team)), team: key(team ? [...team] : null), wanted, ...mark };
}

const NOT_EFFORT = ["locked", IF_CAPTAIN_DROPPED_FIELD, "own_race_off", STAY_IN_BUNCH_7884_FIELD, STAY_OFF];

/** Rytterens række uden hans valg af indsats, og hvad han så kører efter. */
export function withoutEffort({ memory, row, team, hasTeamPlan, role, route, places, roleDefault }: {
  memory: EffortMemory | null | undefined;
  row: UndoRider;
  team: readonly StagePlanLeg[] | null;
  hasTeamPlan: boolean;
  role: StagePlanRole;
  route: StagePlanRoute;
  places: StagePlaces7884 | null;
  roleDefault: Record<string, unknown> | null;
}): { row: UndoRider; draft?: UndoRider | null; back: "own" | "team" | "role"; wanted: readonly string[] | null } {
  const placeKey = attackPlaceKey7884(legsOf(row));
  const place = placeKey ? places?.places.find((p) => p.key === placeKey) ?? null : null;
  const fingerprint = places?.fingerprint ?? null;
  // Låsen, "eget løb" (#5574) og "Bliv i feltet" (#7884) hører ikke til indsatsen: de er, som de er nu, ikke som før trykket.
  // Felterne beholder deres plads: etapen sammenlignes med den gemte som tekst.
  // Undtagelsen: gav trykket et angreb, slettede det selv "Bliv i feltet". Så kommer valget igen sammen med rækken.
  const now = memoryHolds(memory, row) && legsOf(row)?.some((leg) => leg.task === "attack") && memory.row[STAY_IN_BUNCH_7884_FIELD] === true
    ? { ...row, [STAY_IN_BUNCH_7884_FIELD]: true } : row;
  const lock = (next: UndoRider): UndoRider => ({
    ...Object.fromEntries(Object.entries(next).filter(([field]) => !NOT_EFFORT.includes(field) || field in now).map(([field, value]) => [field, NOT_EFFORT.includes(field) ? now[field] : value])),
    ...Object.fromEntries(NOT_EFFORT.filter((field) => field in now && !(field in next)).map((field) => [field, now[field]])),
  }) as UndoRider;
  const back = hasTeamPlan ? "team" : "role";
  /** De gamle ordrer med det sted, der gælder nu. Et gammelt angreb i dem er afløst: der er altid kun ét. */
  const moveAttack = (legs: readonly StagePlanLeg[]): StagePlanLeg[] => {
    const base = plansWithoutOldAttack7884(legs, withoutPlace(team)).find((plan) => validateStagePlanLegs(plan, role, route) === null) ?? [...legs];
    return ((place && planWithAttack7884(base, place, route)) || base) as StagePlanLeg[];
  };

  if (memoryHolds(memory, row)) {
    // Må rollen nu køre den plan, der var skjult, er det den, han får igen.
    const hidden = bare(memory.draft);
    if (memory.draft && hidden && validateStagePlanLegs(hidden, role, route) === null) {
      // Et angrebssted, valgt eller fjernet efter trykket, gælder også her.
      const mine = placeKey === memory.place ? lock(memory.draft)
        : lock(withAttackRoute7884({ ...memory.draft, plan: moveAttack(hidden) }, fingerprint));
      return { row: mine, draft: mine, back: "own", wanted: memory.wanted };
    }
    const legs = bare(memory.row);
    const sameRole = memory.role === role;
    const usable = memory.own
      ? !!legs && (sameRole || validateStagePlanLegs(legs, role, route) === null)
      : sameRole && memory.team === key(team ? [...team] : null);
    if (usable) {
      const moved = placeKey !== memory.place;
      const roleMayAttack = sameRole || attackPlaceKey7884(legsOf(memory.row)) === null;
      if (!moved && roleMayAttack) return { row: lock(memory.row), draft: memory.draft && lock(memory.draft), back: memory.own ? "own" : back, wanted: memory.wanted };
      const base = legs ?? (place && team ? [...team] : null);
      const plan = base && moveAttack(base);
      return { row: lock(withAttackRoute7884({ ...memory.row, plan }, fingerprint)), back: memory.own ? "own" : back, wanted: memory.wanted };
    }
  }

  if (team?.length && (hasTeamPlan || place)) {
    const plan = place ? planWithAttack7884(team, place, route) ?? [...team] : [...team];
    const { hunt_off: _handled, ...rest } = row;
    return { row: withAttackRoute7884({ ...rest, plan } as UndoRider, fingerprint), back, wanted: null };
  }
  const cleared = clearRiderPlan({ riders: [row as never] }, row.rider_id, roleDefault).riders?.[0] as unknown as UndoRider;
  return { row: withAttackRoute7884(cleared, null), back: "role", wanted: null };
}

/**
 * Holdplanen, når mange ryttere har fået Let, Normal eller Hård. I dag skal over halvdelen køre planen præcist.
 * Her tælles de, der har et af de tre valg oven i planen, ikke imod den, så den kan kendes igen efter et gem.
 */
export function teamPlanBehindEfforts<K extends string>(kinds: readonly K[], plans: Partial<Record<K, { rows: ReadonlyMap<string, unknown>; roles: Readonly<Record<string, StagePlanRole>> } | null>>, team: ReadonlyArray<{ id: string; role: StagePlanRole; plan: unknown }>, route: StagePlanRoute, fallback: K | null = null): K | null {
  let best: K | null = null;
  let bestCount = 0;
  for (const kind of kinds) {
    const plan = plans[kind];
    if (!plan) continue;
    let same = 0, changed = 0, other = 0;
    for (const rider of team) {
      const row = plan.rows.get(rider.id);
      if (JSON.stringify(row ?? null) === JSON.stringify(rider.plan ?? null) && plan.roles[rider.id] === rider.role) same += 1;
      else if (effortOnPlan(row, rider, route)) changed += 1;
      else other += 1;
    }
    if (!changed || same <= bestCount && !(kind === fallback && same === 0 && best === null)) continue;
    if (same > other && (same >= 2 || kind === fallback) || (kind === fallback && same === 0 && other === 0)) { best = kind; bestCount = same; }
  }
  return best;
}

function effortOnPlan(planRow: unknown, rider: { role: StagePlanRole; plan: unknown }, route: StagePlanRoute): boolean {
  const legs = bare({ rider_id: "", plan: rider.plan });
  if (!legs?.some((leg) => !TERMINAL_TASKS.has(leg.task))) return false;
  const base = Array.isArray(planRow) && planRow.length ? planWithoutAttack7884(planRow as StagePlanLeg[]) : null;
  return QUICK_EFFORTS.some((effort) => key(applyQuickEffort(base, rider.role, effort, route).legs) === key(legs));
}

/** Så lang må listen være, hvis linjen på telefonen skal holde sig på én linje ved 360 px på alle fem sprog. */
const STAGE_LIST_MAX = 22;

/** "1", "1 og 3", "1-4 og 7" med sprogets eget bindeord. Null = for mange stykker til én linje: så siges antallet. */
export function stageListText(stages: readonly number[], and: string): string | null {
  const parts: string[] = [];
  for (let i = 0; i < stages.length; i += 1) {
    let end = i;
    while (stages[end + 1] === stages[end] + 1) end += 1;
    if (end - i < 2) parts.push(String(stages[i]));
    else { parts.push(`${stages[i]}-${stages[end]}`); i = end; }
  }
  const text = parts.length < 2 ? parts.join("") : [parts.slice(0, -1).join(", "), parts[parts.length - 1]].join(and);
  return text.length > STAGE_LIST_MAX ? null : text;
}

/** To tryk så tæt på hinanden er ét dobbelttryk, ikke et valg og en fortrydelse. */
export const DOUBLE_PRESS_MS = 400;
