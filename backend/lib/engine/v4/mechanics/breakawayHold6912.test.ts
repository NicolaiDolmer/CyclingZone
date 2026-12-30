// #6912 (KUN s5_profiles_v3 + kontakten breakaway_hold_6912, slukket): udbrudsreglerne paa bjerg.
// Reglerne hver for sig, og en soegning gennem hele motoren efter en managers ordre der bliver
// overtraadt. Ingen maalte tal (hard rule 17): graenserne laeses fra reglens egne knapper.
import test from "node:test";
import assert from "node:assert/strict";

import {
  BREAKAWAY_HOLD_6912_TUNING as T,
  assignChase6912,
  breakawayHold6912For,
  closeHold6912,
  favouriteGroup6912,
  favourites6912,
  frontBreakaway6912,
  gapToRiders6912,
  holdDistance6912,
  holdTuning6912,
  noteChases6912,
  restingTeams6912,
  overallWinThreatened6912,
  releaseAutoChase6912,
  sparedLastHelpers6912,
  type HoldEventParams6912,
  type HoldState6912,
} from "./breakawayHold6912.ts";
import { parseBreakawayOrders } from "./breakaway.ts";
import { NO_FRONT_CHASE_6912, TEAMS_6912, holdEvents6912, holdStageInput6912, runHoldStage6912 } from "../testUtils/holdField6912.ts";
import { stretch6912 } from "../testUtils/holdStretch6912.ts";
import { simulateStageV4 } from "../index.ts";
import { stageInputForRulesRevision } from "../s5Profiles.ts";
import type { Entrant, GcContext, RaceGroup, RiderState, StageInput, TimelineEvent } from "../types.ts";

type Role = Entrant["role"];
type Order = Parameters<typeof assignChase6912>[0]["orders"][number];

const entrant = (id: string, team: string, role: Role = "helper", climbing = 60): Entrant => ({ rider_id: id, team_id: team, role, effort: "normal", condition: 1, abilities: { climbing } } as unknown as Entrant);
const group = (id: string, kind: RaceGroup["kind"], rider_ids: string[], gap_seconds: number): RaceGroup => ({ id, kind, rider_ids, gap_seconds, ...(kind === "breakaway" ? { origin: "breakaway" } : {}) } as unknown as RaceGroup);
const racing = (ids: readonly string[], fresh: Record<string, number> = {}): Record<string, RiderState> => Object.fromEntries(ids.map((id) => [id, { status: "racing", team_cp_factor: fresh[id] ?? 1 } as unknown as RiderState]));

// Hold A, B og C har hver en kaptajn i toppen og tre hjaelpere; D og E har udbryderne.
const ENTRANTS: Record<string, Entrant> = Object.fromEntries([
  ...["A", "B", "C"].flatMap((t) => [entrant(`${t}1`, t, "captain", 80), entrant(`${t}2`, t), entrant(`${t}3`, t), entrant(`${t}4`, t)]),
  entrant("D1", "D", "hunter"), entrant("D2", "D", "captain", 50), entrant("E1", "E", "hunter"),
].map((e) => [e.rider_id, e]));
const PELOTON = ["A1", "A2", "A3", "A4", "B1", "B2", "B3", "B4", "C1", "C2", "C3", "C4", "D2"];
const BREAK = ["D1", "E1"];
const FAVOURITES = [{ rider_id: "A1", rank: 1 }, { rider_id: "B1", rank: 2 }, { rider_id: "C1", rank: 3 }];

type HoldInput = Parameters<typeof holdDistance6912>[0];
function hold(gap: number, over: Partial<HoldInput> & { fresh?: Record<string, number>; peloton?: RaceGroup[] } = {}) {
  const { fresh, peloton, ...rest } = over;
  const breakaway = group("breakaway-0", "breakaway", BREAK, 0);
  return holdDistance6912({
    groups: [breakaway, ...(peloton ?? [group("peloton-0", "peloton", PELOTON, gap)])], breakaway, harmless: true, formationKm: 0, entryGapOf: () => gap, descentFinish: false,
    segment: { from_km: 50, to_km: 70 }, entrants: ENTRANTS, riders: racing(Object.keys(ENTRANTS), fresh), favourites: () => FAVOURITES,
    interestByTeam: () => new Map(), ownAheadTeamIds: new Set(["D", "E"]), letGoTeamIds: new Set(), grownSeconds: 0, workOf: () => 1, engineOf: () => 60, fieldEngine: 60, state: undefined, ...rest,
  });
}
const gapOf = (r: ReturnType<typeof hold>, id = "peloton-0") => r.groups.find((g) => g.id === id)!.gap_seconds;
const paramsOf = (events: readonly TimelineEvent[]) => events.map((e) => e.params as HoldEventParams6912);

// ── Hvornaar reglerne gaelder ───────────────────────────────────────────────

test("#6912: kun med kontakten, kun s5_profiles_v3 og kun paa bjerg", () => {
  const input = (over: object) => ({ rules_revision: "s5_profiles_v3", breakaway_hold_6912: true, route: { profile_type: "mountain" }, ...over }) as unknown as StageInput;
  assert.deepEqual(breakawayHold6912For(input({})), { breakawayHold6912: { hold: true, lastHelper: true, assess: true, ownChase: true } });
  assert.ok(breakawayHold6912For(input({ route: { profile_type: "high_mountain" } })).breakawayHold6912);
  for (const over of [{ breakaway_hold_6912: undefined }, { breakaway_hold_6912: false }, { breakaway_hold_6912: null }, { rules_revision: "s5_profiles_v2" }, { rules_revision: undefined }]) {
    assert.deepEqual(breakawayHold6912For(input(over)), {}, JSON.stringify(over));
  }
  for (const profile_type of ["flat", "rolling", "hilly", "medium_mountain", "itt"]) assert.deepEqual(breakawayHold6912For(input({ route: { profile_type } })), {}, profile_type);
});

test("#6912 forrest: dagens udbrud, naar intet andet ligger foran, og er det delt, den forreste del", () => {
  const field = group("peloton-0", "peloton", PELOTON, 600), day = group("breakaway-0", "breakaway", ["D1"], 5), part = group("breakaway-9", "breakaway", ["E1"], 0);
  const attack = { ...group("breakaway-7", "breakaway", ["A2"], -30), origin: "descent_attack" } as unknown as RaceGroup;
  const front = (...groups: RaceGroup[]) => frontBreakaway6912(groups)?.id;
  assert.equal(front(field, day), "breakaway-0");
  assert.equal(front(field, day, part), "breakaway-9");
  assert.equal(front(field, { ...day, gap_seconds: 0 }, part), "breakaway-0", "lige langt fremme: kun den ene, i fast raekkefoelge");
  assert.equal(front(field, day, part, attack), undefined, "et senere angreb ligger foran");
  assert.equal(front(field), undefined);
});

test("#6912 delt udbrud: holdet holder afstanden til den forreste del, og kun én gang i stykket", () => {
  const alone = { gap: 900, parts: { ownChase: false } }, whole = stretch6912(alone), split = stretch6912({ ...alone, split: 10 });
  assert.equal(split.events.filter((e) => e.type === "breakaway_hold_6912").length, 1);
  assert.equal(split.gap, whole.gap);
  for (const id of whole.field) assert.equal(split.paid(id), whole.paid(id), id);
});

test("#6912: i et endagsloeb vurderer holdene ikke selv jagten, den er som foer (ejer 27/10: ingen forvaerring)", () => {
  const parts = (status: string) => breakawayHold6912For({ rules_revision: "s5_profiles_v3", breakaway_hold_6912: true, route: { profile_type: "mountain" }, gc_context: { status } } as unknown as StageInput).breakawayHold6912;
  assert.deepEqual(parts("one_day"), { hold: true, lastHelper: true, assess: false, ownChase: true });
  assert.deepEqual(parts("standings"), { hold: true, lastHelper: true, assess: true, ownChase: true });
});

const partsFor = (squad?: string | null, status = "standings") => breakawayHold6912For({ rules_revision: "s5_profiles_v3", breakaway_hold_6912: true, route: { profile_type: "mountain" }, gc_context: { status }, squad } as unknown as StageInput).breakawayHold6912!;
const tuningFor = (squad?: string | null) => holdTuning6912(partsFor(squad));

test("#6912 ungdom: U23 og junior har hver deres lavere graenser, og alt andet er som i et seniorloeb", () => {
  const u23 = tuningFor("u23"), junior = tuningFor("junior"), own = ["releaseSeconds", "startSeconds", "targetSeconds"] as const;
  for (const key of own) assert.ok(junior[key] < u23[key] && u23[key] < T[key], key);
  for (const t of [T, u23, junior]) assert.ok(t.releaseSeconds < t.startSeconds && t.startSeconds < t.targetSeconds);
  for (const t of [u23, junior]) assert.deepEqual({ ...t, ...Object.fromEntries(own.map((key) => [key, T[key]])) }, T);
  for (const squad of ["u23", "junior"]) for (const status of ["standings", "one_day"]) assert.deepEqual({ ...partsFor(squad, status), limits: undefined }, { ...partsFor(null, status), limits: undefined });
  for (const squad of [undefined, null, "senior", "ukendt"]) assert.equal(tuningFor(squad), T, String(squad));
});

// ── Ét hold holder afstanden ────────────────────────────────────────────────

test("#6912 hold: begynder foerst ved graensen, og aldrig ved et farligt udbrud eller en nedkoersel mod maal", () => {
  for (const r of [hold(T.startSeconds - 1), hold(2000, { harmless: false }), hold(2000, { descentFinish: true })]) {
    assert.equal(r.events.length, 0);
    assert.equal(r.work, null);
  }
  const r = hold(T.startSeconds);
  assert.equal(r.state?.span?.team_id, "A");
  assert.equal(gapOf(r), T.startSeconds, "under maalet er der intet at lukke");
});

test("#6912 hold: holdet lukker mod maalet, aldrig under det, og input muteres ikke", () => {
  const groups = [group("breakaway-0", "breakaway", BREAK, 0), group("peloton-0", "peloton", PELOTON, 5000)];
  const before = JSON.stringify(groups);
  const far = hold(5000, { groups });
  assert.equal(JSON.stringify(groups), before);
  assert.ok(gapOf(far) < 5000 && gapOf(far) > T.targetSeconds, "ét stykke raekker ikke til det hele");
  assert.equal(gapOf(hold(T.targetSeconds + 30)), T.targetSeconds);
  for (let gap = T.startSeconds; gap < 3000; gap += 37) assert.ok(gapOf(hold(gap)) >= Math.min(gap, T.targetSeconds) - 1e-9, `hullet ${gap}`);
});

test("#6912 hold: foererens hold foerst; Lad gaa fritager, Neutral goer ikke, og egen rytter foran fritager", () => {
  assert.deepEqual([hold(900).state?.span?.team_id, hold(900).state?.span?.reason], ["A", "leader"]);
  const next = hold(900, { letGoTeamIds: new Set(["A"]) });
  assert.notEqual(next.state?.span?.team_id, "A");
  assert.equal(next.state?.span?.reason, "favourite");
  assert.equal(hold(900, { ownAheadTeamIds: new Set(["A", "B"]) }).state?.span?.team_id, "C");
});

test("#6912 hold: det staerkeste favorithold er det med den bedste chance for etapen, saa bedste placering", () => {
  const noLeader = { ownAheadTeamIds: new Set(["A"]) };
  assert.equal(hold(900, noLeader).state?.span?.team_id, "B", "lige staerke: bedst placerede");
  const chance = { interestByTeam: () => new Map([["A", 9], ["B", 1], ["C", 2], ["D", 5]]) };
  assert.equal(hold(900, { ...noLeader, ...chance }).state?.span?.team_id, "C", "D har en god klatrer, men ingen af klassementets forreste");
  assert.equal(hold(900, { ...noLeader, ...chance, fresh: { C2: 0.8, C3: 0.8, C4: 0.8 } }).state?.span?.team_id, "C", "lidt friskere hjaelpere hos B aendrer det ikke");
  assert.equal(hold(900, { interestByTeam: () => new Map([["C", 2]]) }).state?.span?.team_id, "A", "foererens hold er altid foerst");
});

const workers = (r: ReturnType<typeof hold>) => [...(r.work?.byRider.keys() ?? [])].sort();

test("#6912 hold: et begraenset antal hjaelpere, aldrig kaptajnen, og kun et hold med friske nok", () => {
  const r = hold(2000);
  assert.deepEqual(workers(r), ["A3", "A4"]);
  const onlyOne = hold(900, { fresh: { A2: T.minFreshness - 0.01, A3: T.minFreshness - 0.01 } });
  assert.equal(onlyOne.state?.span?.team_id, "B", "A har kun én frisk hjaelper");
  for (const w of r.work!.byRider.values()) assert.ok(w >= T.minIntensity && w <= 1);
});

test("#6912 hold: én frisk hjaelper bliver altid hos kaptajnen, helst den bedste klatrer", () => {
  const two = [group("peloton-0", "peloton", PELOTON.filter((id) => id !== "A4"), 2000)];
  assert.deepEqual(workers(hold(2000, { peloton: two })), ["A3"], "to hjaelpere: den ene arbejder, den anden bliver");
  const one = [group("peloton-0", "peloton", PELOTON.filter((id) => id !== "A3" && id !== "A4"), 2000)];
  assert.equal(hold(2000, { peloton: one }).state?.span?.team_id, "B", "den sidste hjaelper holder aldrig afstanden");
  const climber = { ...ENTRANTS, A4: entrant("A4", "A", "helper", 75) };
  assert.deepEqual(workers(hold(2000, { entrants: climber })), ["A2", "A3"], "den bedste klatrer bliver");
  assert.deepEqual(workers(hold(2000, { entrants: climber, fresh: { A2: 0.8, A3: 0.9 } })), ["A2", "A3"], "ogsaa naar de andre bliver traette");
  const worn = hold(2000, { fresh: { A3: T.minFreshness - 0.01, A4: T.minFreshness - 0.01 } });
  assert.equal(worn.state?.span?.team_id, "B", "er de andre brugt op, overtager han ikke arbejdet");
});

test("#6912 hold: en rytter der er sat til at spare sig, arbejder aldrig (ejer 21/12), men taeller som den der bliver", () => {
  const saving = (...ids: string[]) => ({ workOf: (id: string) => (ids.includes(id) ? 0.5 : 1) });
  assert.deepEqual(workers(hold(2000, saving("A2", "A3"))), ["A4"]);
  assert.deepEqual(workers(hold(2000, saving("A2"))), ["A3", "A4"]);
  assert.equal(hold(2000, saving("A2", "A3", "A4")).state?.span?.team_id, "B", "alle sparer sig: holdet er fritaget");
});

test("#6912 hold: en rytter i fri rolle koerer sit eget loeb: han holder aldrig afstanden og er heller ikke hjaelperen der bliver", () => {
  const free = { entrants: { ...ENTRANTS, A4: entrant("A4", "A", "free_role", 75) } };
  assert.deepEqual(workers(hold(2000, free)), ["A3"], "af de to hjaelpere arbejder den ene, og den anden bliver");
  const oneHelper = [group("peloton-0", "peloton", PELOTON.filter((id) => id !== "A3"), 2000)];
  assert.equal(hold(2000, { ...free, peloton: oneHelper }).state?.span?.team_id, "B", "én hjaelper og en fri rytter: holdet kan ikke undvaere ham");
  assert.deepEqual(workers(hold(2000, { entrants: { ...ENTRANTS, A4: entrant("A4", "A", "hunter") } })), ["A3", "A4"], "en udbrudsjaeger arbejder for holdet, naar han ikke er i udbruddet");
});

test("#6912 hold: overlader alle hold i toppen det til andre, holder det hold der har stoerst chance for etapen", () => {
  const teams = Object.fromEntries(["F", "G"].flatMap((t) => [entrant(`${t}1`, t, "captain", 75), entrant(`${t}2`, t), entrant(`${t}3`, t)]).map((e) => [e.rider_id, e]));
  const entrants = { ...ENTRANTS, ...teams };
  const holder = (letGo: string[], chances: [string, number][], over: Parameters<typeof hold>[1] = {}) => hold(2000, {
    entrants, riders: racing(Object.keys(entrants)), peloton: [group("peloton-0", "peloton", [...PELOTON, ...Object.keys(teams)], 2000)],
    letGoTeamIds: new Set(letGo), interestByTeam: () => new Map(chances), ...over,
  }).state?.span?.team_id;
  const chances: [string, number][] = [["F", 1], ["G", 2]];
  assert.equal(holder(["A", "B", "C"], chances), "G");
  assert.equal(holder(["A", "B", "C", "G"], chances), "F", "Overlad det til andre fritager ogsaa her");
  assert.equal(holder(["A", "B"], chances), "C", "et hold i toppen, der ikke har sagt fra, gaar stadig foran");
  assert.equal(holder(["A", "B", "C"], []), null, "uden en af dagens bedste har et hold ingen grund til at holde afstanden");
  assert.equal(holder(["A", "B", "C"], chances, { ownAheadTeamIds: new Set(["D", "E", "G"]) }), "F", "og aldrig et hold med en rytter foran");
});

test("#6912 hold: kan holdet ikke mere, afloeses det, og et brugt hold udpeges aldrig igen", () => {
  let state: HoldState6912 | undefined;
  const teams: Array<string | null> = [];
  const events: TimelineEvent[] = [];
  for (let i = 0; i < 6; i++) {
    const r = hold(9000, { state, segment: { from_km: 50 + i, to_km: 51 + i } });
    state = r.state;
    teams.push(state?.span?.team_id ?? null);
    events.push(...r.events);
  }
  assert.deepEqual(teams, ["A", "B", "C", null, null, null]);
  assert.deepEqual(paramsOf(events).map((p) => `${p.phase}:${p.reason}:${p.team_id}`), [
    "start:leader:A", "end:leader:A", "start:relief:B", "end:relief:B", "start:relief:C", "end:relief:C", "start:no_team:null",
  ]);
  assert.deepEqual(paramsOf(events).filter((p) => p.reason === "relief" && p.phase === "start").map((p) => p.relieved_team_id), ["A", "B"]);
});

test("#6912 hold: kan ingen, koerer udbruddet videre: uden arbejde stopper intet det, og ingen betaler", () => {
  const r = hold(1500, { letGoTeamIds: new Set(["A", "B", "C"]), grownSeconds: 200 });
  assert.equal(gapOf(r), 1500, "ingen usynlig mur");
  assert.equal(r.work, null);
  assert.equal(r.state?.span?.team_id, null);
  assert.deepEqual(paramsOf(r.events).map((p) => `${p.phase}:${p.reason}:${p.team_id}`), ["start:no_team:null"], "det bliver meldt uden at sige hvorfor: andres valg er skjulte (ejer 21/12)");
});

test("#6912 hold: slipper under slip-graensen, men foerst efter det mindste stykke", () => {
  const low = T.releaseSeconds - 1;
  const mid = 50 + T.minHoldKm - 1;
  const started = hold(900, { segment: { from_km: 50, to_km: mid } }).state;
  const short = hold(low, { state: started, segment: { from_km: mid, to_km: mid + 5 } });
  assert.equal(short.state?.span?.team_id, "A", "stykket er for kort, der hvor arbejdet ville stoppe");
  const done = hold(low, { state: short.state, segment: { from_km: mid + 5, to_km: mid + 10 } });
  assert.equal(done.state?.span, null);
  assert.deepEqual(paramsOf(done.events).map((p) => p.phase), ["end"]);
  assert.deepEqual(paramsOf(closeHold6912(started).events).map((p) => p.phase), ["end"], "hentet eller i maal");
  assert.deepEqual(closeHold6912(undefined), { state: undefined, events: [] });
});

test("#6912 hold: koerer nogle af udbryderne fra resten, er det stadig det samme stykke arbejde", () => {
  const started = hold(900, { segment: { from_km: 50, to_km: 60 } }).state;
  const front = group("breakaway-9", "breakaway", ["D1"], 0);
  // Ogsaa mellem slip-graensen og start-graensen: holdet slap ikke foeringen, fordi udbruddet delte sig.
  for (const gap of [900, T.startSeconds - 1]) {
    const moved = hold(gap, { state: started, segment: { from_km: 60, to_km: 70 }, breakaway: front, groups: [front, group("peloton-0", "peloton", PELOTON, gap)] });
    assert.deepEqual(moved.events, [], `${gap} sekunder foran`);
    assert.deepEqual([moved.state?.span?.team_id, moved.state?.span?.from_km, moved.state?.span?.last_km], ["A", 50, 70]);
    assert.deepEqual(paramsOf(closeHold6912(moved.state).events).map((p) => [p.phase, p.group_id, p.from_km, p.to_km]), [["end", "breakaway-9", 50, 70]], "slutningen naevner dem, der endte forrest");
  }
});

test("#6912 hold: et stykke uden reglen slutter det gamle stykke arbejde", () => {
  const started = hold(900, { segment: { from_km: 50, to_km: 60 } }).state;
  const later = hold(900, { state: started, segment: { from_km: 80, to_km: 90 } });
  assert.deepEqual(paramsOf(later.events).map((p) => [p.phase, p.phase === "end" ? p.to_km : p.from_km]), [["end", 60], ["start", 80]]);
});

test("#6912 hold: hullet maales til gruppen med flest favoritter, og grupper imellem koeres op", () => {
  const front = group("chase-1", "chase" as RaceGroup["kind"], ["D2"], 850);
  const favs = group("favs", "peloton", ["A1", "A2", "A3", "B1", "B2", "B3"], 1000);
  const big = group("big", "peloton", ["A4", "B4", "C1", "C2", "C3", "C4"], 1300);
  assert.equal(favouriteGroup6912([group("breakaway-0", "breakaway", BREAK, 0), big, favs, front], FAVOURITES)?.id, "favs");
  assert.equal(favouriteGroup6912([big, favs, front], [])?.id, "big", "uden favoritter den stoerste (lige store: id)");
  const r = hold(0, { peloton: [front, favs, big] });
  assert.equal(gapOf(r, "big"), 1300, "gruppen bag favoritterne staar stille");
  assert.ok(gapOf(r, "favs") < 1000);
  assert.ok(gapOf(r, "chase-1") <= gapOf(r, "favs"), "ingen gruppe overhales");
});

test("#6912 hold: en rytter bag favoritterne taber ikke den tid, holdet kun bruger paa at foelge udbruddets fart; det ekstra det lukker, er favoritgruppens eget", () => {
  // Kaptajnen C1 er lige bag favoritterne efter et uheld, og en lille gruppe, der ikke arbejder, koerer imellem.
  const run = (gap: number, grownSeconds: number) => {
    const r = hold(0, { peloton: [group("mid", "chase", ["D2"], 400), group("favs", "peloton", PELOTON.filter((id) => id !== "D2" && id !== "C1"), gap), group("late", "chase", ["C1"], gap + 25)], grownSeconds });
    return { mid: gapOf(r, "mid"), favs: gapOf(r, "favs"), late: gapOf(r, "late") };
  };
  assert.deepEqual(run(T.targetSeconds + 60, 60), { mid: 400, favs: T.targetSeconds, late: T.targetSeconds + 25 }, "feltet holder kun farten: afstanden bagud er den samme");
  assert.deepEqual(run(T.targetSeconds + 60, 0), { mid: 400, favs: T.targetSeconds, late: T.targetSeconds + 85 }, "holdets egen lukning flytter kun favoritterne, som en almindelig jagt");
  assert.deepEqual(run(T.targetSeconds + 60, 20), { mid: 400, favs: T.targetSeconds, late: T.targetSeconds + 65 }, "foerst vaeksten, saa resten");
  assert.deepEqual(run(T.targetSeconds + 10, 60), { mid: 400, favs: T.targetSeconds, late: T.targetSeconds + 25 }, "aldrig mere end holdet standser");
  const nobody = hold(0, { peloton: [group("favs", "peloton", PELOTON.filter((id) => id !== "C1"), 900), group("late", "chase", ["C1"], 925)], grownSeconds: 60, letGoTeamIds: new Set(["A", "B", "C"]) });
  assert.deepEqual([gapOf(nobody, "favs"), gapOf(nobody, "late")], [900, 925], "uden et hold sker intet");
});

test("#6912 hold: en haendelse staar aldrig foer udbruddets dannelse", () => {
  assert.equal(hold(900, { formationKm: 56 }).events[0].km, 56);
  assert.equal(hold(900, { formationKm: 12 }).events[0].km, 50);
});

test("#6912 haendelse: forspringet foelger rytterne, ikke gruppernes navne, og maales fra dannelsen, naar udbruddet er koert i stykket", () => {
  const standing = [group("x", "breakaway", ["E1", "E2", "E3"], 0), group("y", "chase", ["A2"], 90), group("z", "peloton", ["A1", "A3", "A4", "B1"], 240)];
  assert.equal(gapToRiders6912([standing], ["E3"], ["A2", "A3", "A4"]), 240, "gruppen hvor flest af dem sad");
  assert.equal(gapToRiders6912([standing], ["E3"], ["A2"]), 90);
  const start = [group("p", "peloton", ["E1", "A1", "A2"], 0)], formed = [group("b", "breakaway", ["E1"], 0), group("p", "peloton", ["A1", "A2"], 25)];
  assert.equal(gapToRiders6912([start, formed], ["E1"], ["A2"]), 25, "sad de sammen, da stykket begyndte, maales lige efter, udbruddet koerte");
  assert.equal(gapToRiders6912([undefined, start], ["E1"], ["A2"]), null);
});

test("#6912 favoritter: klassementet, og paa foerste etape klassementsevnen", () => {
  const abilityOf = (e: Entrant) => e.abilities.climbing;
  const gc = { status: "standings", stage_number: 4, leader_id: "B1", standings: [{ rider_id: "B1", rank: 1, gap_seconds: 0 }, { rider_id: "A1", rank: 2, gap_seconds: 9 }] } as GcContext;
  assert.deepEqual(favourites6912({ gc, entrants: ENTRANTS, abilityOf }).map((f) => f.rider_id), ["B1", "A1"]);
  for (const first of [{ status: "first_stage", stage_number: 1 } as GcContext, { ...gc, first_stage: true } as unknown as GcContext, null]) {
    assert.deepEqual(favourites6912({ gc: first, entrants: ENTRANTS, abilityOf }).slice(0, 3).map((f) => f.rider_id), ["A1", "B1", "C1"]);
  }
});

// ── Kaptajnens sidste hjaelper ──────────────────────────────────────────────

const own = (team_id: string, breakaway_stance: Order["breakaway_stance"]): Order => ({ team_id, breakaway_stance, own_stance_6912: true });
const auto = (team_id: string, breakaway_stance: Order["breakaway_stance"] = "chase"): Order => ({ team_id, breakaway_stance });

test("#6912 sidste hjaelper: kun den ene der er tilbage hos en kaptajn i samme gruppe, og aldrig mod managerens Jag", () => {
  const groups = [group("g1", "peloton", ["A1", "A2", "B1", "B2", "B3", "C2"], 0), group("g2", "peloton", ["A3", "A4", "C1"], 60)];
  const riders = racing(Object.keys(ENTRANTS));
  assert.deepEqual([...sparedLastHelpers6912({ groups, entrants: ENTRANTS, riders, orders: [auto("A")] })], [["A2", "A"]]);
  assert.deepEqual([...sparedLastHelpers6912({ groups, entrants: ENTRANTS, riders, orders: [own("A", "chase")] })], []);
  assert.deepEqual([...sparedLastHelpers6912({ groups, entrants: ENTRANTS, riders, orders: [own("A", "neutral")] })], [["A2", "A"]]);
});

test("#6912 sidste hjaelper: en rytter i fri rolle taeller ikke som hjaelper", () => {
  const groups = [group("g1", "peloton", ["A1", "A2", "A4"], 0)], riders = racing(Object.keys(ENTRANTS));
  const spared = (entrants: Record<string, Entrant>) => [...sparedLastHelpers6912({ groups, entrants, riders, orders: [] })];
  assert.deepEqual(spared(ENTRANTS), [], "to hjaelpere");
  assert.deepEqual(spared({ ...ENTRANTS, A4: entrant("A4", "A", "free_role") }), [["A2", "A"]]);
});

test("#6912 jagten: en rytter manageren har bedt spare sig, eller sat i fri rolle, jager aldrig (ejer 21/12: ordren gaelder altid)", () => {
  // Managerens Jag, en automatisk jagt paa et farligt udbrud, og en reaktion, hvor den samlede sejr er truet.
  const others = { B: "let_go", C: "let_go", D: "let_go" } as const;
  const chases = {
    jag: { from: 120, stances: { ...others, A: "chase" as const } },
    farligt: { from: 90, deficits: { E1: 160 }, climbing: { E1: 78 }, gap: 120, stances: others },
    truet: { from: 90, deficits: { E1: 160 }, climbing: { E1: 78 }, gap: 220, stances: others },
  };
  for (const [name, chase] of Object.entries(chases)) {
    assert.ok(stretch6912(chase).paid("A2") > 0, `${name}: ellers proever testen intet`);
    for (const over of [{ save: ["A2"] }, { roles: { A2: "free_role" as const } }]) {
      const r = stretch6912({ ...chase, ...over });
      assert.equal(r.paid("A2"), 0, `${name}: ${JSON.stringify(over)}`);
      assert.ok(r.paid("A3") > 0, `${name}: resten af holdet jager stadig`);
    }
  }
  assert.equal(stretch6912({ ...chases.truet, late: ["A3", "A4", "A5"], save: ["A2"] }).paid("A2"), 0, "heller ikke som sidste hjaelper, naar sejren er truet");
});

test("#6912 samlet sejr truet: kun en trussel mod en af de forreste", () => {
  const standings = Array.from({ length: 6 }, (_, i) => ({ rider_id: `r${i + 1}`, rank: i + 1, gap_seconds: i }));
  const gc = { status: "standings", stage_number: 5, leader_id: "r1", standings } as GcContext;
  const threat = (rider: string, severity = "serious") => ({ severity, protected_rider_id: rider });
  const favs = () => favourites6912({ gc, entrants: {}, abilityOf: () => 0 });
  assert.equal(overallWinThreatened6912(threat(`r${T.overallWinRanks}`), gc, favs), true);
  assert.equal(overallWinThreatened6912(threat(`r${T.overallWinRanks + 1}`), gc, favs), false);
  assert.equal(overallWinThreatened6912(threat("r1", "moderate"), gc, favs), true, "taet paa er ogsaa truet: holdet skal reagere tidligt (ejer 21/12)");
  assert.equal(overallWinThreatened6912(threat("r1", "none"), gc, favs), false);
  assert.equal(overallWinThreatened6912(threat("r1"), { status: "one_day" }, favs), false);
  assert.equal(overallWinThreatened6912({ severity: "serious", protected_rider_id: null }, gc, favs), false);
  // Foerste etape: alle staar som nummer 1, saa kun de staerkeste paa evne taeller, aldrig hvert hold.
  const ids = Array.from({ length: T.overallWinRanks + 3 }, (_, i) => `f${i}`);
  const field = Object.fromEntries(ids.map((id, i) => [id, entrant(id, `T${i}`, "captain", 90 - i)]));
  const first = { status: "standings", stage_number: 1, leader_id: null, standings: ids.map((rider_id) => ({ rider_id, rank: 1, gap_seconds: 0 })), threat_model: "s5", first_stage: true } as unknown as GcContext;
  const byAbility = () => favourites6912({ gc: first, entrants: field, abilityOf: (e) => e.abilities.climbing ?? 0 });
  assert.deepEqual(ids.filter((id) => overallWinThreatened6912(threat(id), first, byAbility)), ids.slice(0, T.overallWinRanks));
});

test("#6912 sidste hjaelper: jager kun, naar udbryderen reelt kan tage den samlede sejr, ikke bare fordi han er i top ti (ejer 22/12)", () => {
  // Kaptajnen A1 foerer og har én hjaelper hos sig. Resten er to minutter bagude, og de andre hold overlader det til andre.
  const alone = { late: ["A3", "A4", "A5"], stances: { B: "let_go", C: "let_go", D: "let_go" }, from: 90 } as const;
  const paid = (climbing: number, deficit: number, gap: number, over: object = {}) => stretch6912({ ...alone, late: [...alone.late], ...over, climbing: { E1: climbing }, deficits: { E1: deficit }, gap }).paid("A2");
  assert.ok(paid(78, 160, 120) > 0, "2:40 efter og 2:00 foran: hjaelperen arbejder, foer troejen er vaek");
  for (const climbing of [60, 78]) for (const [deficit, gap] of [[540, 180], [650, 180], [540, 240]]) {
    assert.equal(paid(climbing, deficit, gap), 0, `klatrer ${climbing}, ${deficit} sekunder efter og ${gap} foran: han spares`);
    assert.ok(paid(climbing, deficit, gap, { late: [] }) > 0, "ellers proever testen intet: med flere hjaelpere jager holdet ham");
  }
  assert.ok(paid(78, 540, 520) > 0, "9:00 efter og 8:40 foran: nu er sejren truet");
});

// ── Vurderingen af jagten ───────────────────────────────────────────────────

function assign(orders: Order[], over: Partial<Parameters<typeof assignChase6912>[0]> = {}) {
  return assignChase6912({
    orders: releaseAutoChase6912(orders), harmless: false, chaseGroupRiderIds: PELOTON, entrants: ENTRANTS, riders: racing(Object.keys(ENTRANTS)), spared: null, ownAheadTeamIds: new Set(["D", "E"]),
    reactingTeamIds: new Set(), interestByTeam: () => new Map([["A", 1], ["B", 3], ["C", 2]]), workOf: () => 1, state: undefined, fromKm: 50, ...over,
  } as Parameters<typeof assignChase6912>[0]);
}
const chasing = (orders: readonly Order[]) => orders.filter((o) => o.breakaway_stance === "chase").map((o) => o.team_id);

test("#6912 vurdering: stoerst interesse foerst, og ikke flere hold end der skal til", () => {
  const picked = chasing(assign([auto("A"), auto("B"), auto("C"), auto("D")]));
  assert.ok(picked.includes("B") && !picked.includes("D"), "D har en rytter foran");
  assert.deepEqual(chasing(assign([auto("A"), auto("B"), auto("C")], { reactingTeamIds: new Set(["A", "B"]), workOf: () => 2 })), [], "andre arbejder allerede nok");
  assert.deepEqual(chasing(assign([auto("A"), auto("B"), auto("C")], { harmless: true })), [], "et ufarligt udbrud hentes ikke");
  assert.deepEqual(chasing(assign([auto("A"), auto("B")], { riders: racing(Object.keys(ENTRANTS), { B2: 0.5, B3: 0.5, B4: 0.5 }) })), ["A"], "et traet hold venter");
});

test("#6912 sen jagt, vurdering: uden en ordre jager kun hold med en grund, managerens Jag altid", () => {
  const over = { interestByTeam: () => new Map([["B", 3]]) };
  assert.deepEqual(chasing(assign([auto("A"), auto("B"), auto("C")], { ...over, onlyWithReason: true })), ["B"]);
  assert.deepEqual(chasing(assign([own("A", "chase"), auto("C")], { interestByTeam: () => new Map(), onlyWithReason: true })), ["A"]);
  assert.ok(chasing(assign([auto("A"), auto("B"), auto("C")], over)).length > 1, "slukket: som i dag");
});

test("#6912 vurdering: jagten der er gaaet i staa, holder pause og vurderes igen", () => {
  const orders = assign([auto("B")]);
  const note = (state: HoldState6912 | undefined, toKm: number, gapBefore: number, gapAfter: number) => noteChases6912({ state, orders, groupId: "breakaway-0", chaseKm: 6, toKm, gapBefore, gapAfter });
  let state = note(undefined, 56, 300, 299);
  assert.equal(state?.chases?.B.rest_until_km, undefined, "for kort et stykke");
  state = note(state, 62, 299, 298);
  const rest = state!.chases!.B.rest_until_km!;
  assert.equal(rest, 62 + T.stalledRestKm);
  assert.deepEqual(chasing(assign([auto("B")], { state, fromKm: 62 })), []);
  assert.deepEqual(chasing(assign([auto("B")], { state, fromKm: rest })), ["B"]);
  assert.deepEqual(chasing(assign([own("B", "chase")], { state, fromKm: 62 })), ["B"], "managerens Jag holder aldrig pause");
  const working = note(note(undefined, 56, 300, 280), 62, 280, 250);
  assert.equal(working?.chases?.B.rest_until_km, undefined, "en jagt der lukker, fortsaetter");
});

test("#6912 vurdering: kun sammenhaengende arbejde taeller, og et hold i pause har heller ingen etapeinteresse", () => {
  const orders = assign([auto("B")]);
  const note = (state: HoldState6912 | undefined, toKm: number, gapBefore: number, gapAfter: number) => noteChases6912({ state, orders, groupId: "breakaway-0", chaseKm: 6, toKm, gapBefore, gapAfter });
  const first = note(undefined, 56, 300, 299);
  const resumed = note(first, 90, 299, 298);
  assert.equal(resumed?.chases?.B.rest_until_km, undefined, "pausen imellem er ikke holdets jagt");
  assert.equal(resumed?.chases?.B.km, 84);
  const stalled = note(first, 62, 299, 298);
  const rest = stalled!.chases!.B.rest_until_km!;
  const resting = (o: Order[], fromKm: number, reacting: string[] = []) => restingTeams6912({ orders: assign(o, { state: stalled, fromKm }), state: stalled, reactingTeamIds: new Set(reacting), fromKm });
  assert.deepEqual([...(resting([auto("B"), auto("C")], 62) ?? [])], ["B"]);
  assert.equal(resting([auto("B")], rest), null);
  assert.equal(resting([own("B", "chase")], 62), null, "managerens Jag");
  assert.equal(resting([auto("B")], 62, ["B"]), null, "en klassementsreaktion");
});

// ── En managers egen ordre overtraedes aldrig ───────────────────────────────

/** Lille deterministisk talraekke til soegningen (ingen Math.random). */
function sequence(seed: number) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 2 ** 32; };
}
const pick = <V>(next: () => number, values: readonly V[]): V => values[Math.floor(next() * values.length)];

test("#6912 soegning: vurderingen og den sidste hjaelper aendrer aldrig en ordre fra manageren", () => {
  const stances = ["chase", "neutral", "let_go"] as const;
  for (let n = 0; n < 3000; n++) {
    const next = sequence(n);
    const orders: Order[] = ["A", "B", "C", "D"].flatMap((t) => (next() < 0.15 ? [] : [next() < 0.5 ? own(t, pick(next, stances)) : auto(t, pick(next, stances))]));
    const riders = racing(Object.keys(ENTRANTS), Object.fromEntries(Object.keys(ENTRANTS).map((id) => [id, next()])));
    const groups = [group("g1", "peloton", PELOTON.filter(() => next() < 0.7), 0)];
    const spared = sparedLastHelpers6912({ groups, entrants: ENTRANTS, riders, orders });
    const out = assign(orders, { harmless: next() < 0.3, chaseGroupRiderIds: groups[0].rider_ids, riders, spared, reactingTeamIds: new Set(["A", "B", "C"].filter(() => next() < 0.3)) });
    for (const o of orders) {
      const after = out.find((x) => x.team_id === o.team_id)!;
      if (o.own_stance_6912) assert.deepEqual(after, o, `soegning ${n}: ${o.team_id}`);
      else if (o.breakaway_stance !== "chase") assert.equal(after.breakaway_stance, o.breakaway_stance, `soegning ${n}: et hold uden ordre begynder ikke at jage af reglen`);
      if (o.own_stance_6912 && o.breakaway_stance === "chase") assert.equal([...spared.values()].includes(o.team_id), false, `soegning ${n}: Jag bruger ogsaa sidste hjaelper`);
    }
  }
});

test("#6912 soegning gennem motoren: Jag og Lad gaa naar frem uaendret, Vurder undervejs er som ingen ordre, Lad gaa arbejder aldrig, og hoejst ét hold holder ad gangen", () => {
  let holds = 0, chases = 0, letGo = 0, judging = 0;
  for (let n = 0; n < 60; n++) {
    const next = sequence(1000 + n);
    const rows = TEAMS_6912.flatMap((team_id) => (next() < 0.2 ? [] : [{ team_id, breakaway_stance: pick(next, ["chase", "neutral", "let_go"]), riders: [] }]));
    const options = { seed: `soeg-${n}`, profileType: n % 5 === 0 ? "high_mountain" as const : "mountain" as const, rows, hold: n % 2 === 0 ? true as const : NO_FRONT_CHASE_6912 };
    const ordersOf = (saved: typeof rows) => new Map(parseBreakawayOrders(holdStageInput6912({ ...options, rows: saved }).orders).map((o) => [o.team_id, o]));
    const orders = ordersOf(rows), unsaved = ordersOf([]);
    for (const row of rows) {
      const order = orders.get(row.team_id)!;
      if (row.breakaway_stance === "neutral") {
        assert.deepEqual(order, unsaved.get(row.team_id), `soegning ${n}: Vurder undervejs er som ingen ordre`);
        if (order.breakaway_stance === "chase") judging++;
      } else assert.deepEqual([order.breakaway_stance, order.own_stance_6912], [row.breakaway_stance, true], `soegning ${n}: ordren naar motoren uaendret`);
    }
    const output = runHoldStage6912(options);
    const refused = new Set(rows.filter((r) => r.breakaway_stance === "let_go").map((r) => r.team_id));
    letGo += refused.size;
    let active: string | null | undefined;
    for (const e of output.timeline.events) {
      const p = e.params as Record<string, unknown>;
      if (e.type === "gc_reaction" && p.status === "started") {
        assert.equal(refused.has(p.team_id as string), false, `soegning ${n}: Lad gaa reagerede`);
      }
      if (e.type === "front_chase_6912") {
        assert.equal(refused.has(p.team_id as string), false, `soegning ${n}: Lad gaa koerte forrest`);
        chases++;
      }
      if (e.type === "breakaway_hold_6912") {
        assert.equal(refused.has(p.team_id as string), false, `soegning ${n}: Lad gaa holdt afstanden`);
        if (p.phase === "start") { assert.equal(active, undefined, `soegning ${n}: to hold paa én gang`); active = p.team_id as string | null; holds++; }
        else { assert.equal(active, p.team_id, `soegning ${n}: slut uden start`); active = undefined; }
      }
      if (e.type === "breakaway_caught") for (const t of (p.chasing_team_ids as string[] | undefined) ?? []) {
        assert.equal(refused.has(t), false, `soegning ${n}: Lad gaa jagede`);
      }
    }
    assert.equal(active, undefined, `soegning ${n}: hvert hold der begynder, slutter ogsaa`);
  }
  assert.ok(holds > 0 && chases > 0 && letGo > 0 && judging > 0, "soegningen rammer begge regler, ordren og et hold der selv vurderer");
});

// ── Gennem hele motoren ─────────────────────────────────────────────────────
// Holdreglen proeves for sig selv (NO_FRONT_CHASE_6912): koerer et hold forrest og jager, naar udbruddet sjaeldent ud til graensen.

const maxGap = (output: ReturnType<typeof runHoldStage6912>) => Math.max(0, ...output.timeline.events.filter((e) => e.type === "gap_update").map((e) => Number(e.params?.separation_seconds ?? 0)));

test("#6912 motoren: et ufarligt udbrud holdes ved graensen, hvor det foer loeb vaek", () => {
  for (const seed of ["s0", "s1", "s2", "s3"]) {
    const off = runHoldStage6912({ seed, hold: false }), on = runHoldStage6912({ seed, hold: NO_FRONT_CHASE_6912 });
    assert.ok(maxGap(off) > T.targetSeconds, `${seed}: ellers proever testen intet`);
    assert.ok(maxGap(on) <= T.targetSeconds + 1, seed);
    assert.ok(maxGap(runHoldStage6912({ seed })) <= T.targetSeconds + 1, `${seed}: med alle reglerne`);
    assert.ok(holdEvents6912(on).some((e) => e.params.team_id !== null), seed);
    assert.equal(holdEvents6912(off).length, 0);
    assert.ok(on.timeline.events.some((e) => e.type === "breakaway_survived"), `${seed}: udbruddet kan stadig holde hjem`);
  }
});

test("#6912 motoren: i et ungdomsloeb holdes udbruddet ved ungdommens egen graense", () => {
  for (const squad of ["u23", "junior"] as const) for (const seed of ["s0", "s1", "s2", "s3"]) {
    const limit = tuningFor(squad).targetSeconds, on = runHoldStage6912({ seed, squad, hold: { ...partsFor(squad), ownChase: false } });
    assert.ok(maxGap(runHoldStage6912({ seed, squad, hold: false })) > T.targetSeconds, `${seed}: ellers proever testen intet`);
    assert.ok(limit < T.targetSeconds && maxGap(on) <= limit + 1, `${squad} ${seed}: ${maxGap(on)}`);
    assert.ok(maxGap(runHoldStage6912({ seed, squad })) <= limit + 1, `${squad} ${seed}: med alle reglerne`);
    assert.ok(holdEvents6912(on).some((e) => e.params.team_id !== null), `${squad} ${seed}`);
  }
});

const breakSize = (output: ReturnType<typeof runHoldStage6912>) => ((output.timeline.events.find((e) => e.type === "breakaway_formed")?.params?.rider_ids as string[] | undefined) ?? []).length;

test("#6912 motoren: ogsaa et udbrud paa en eller to mand holdes ved graensen, hele vejen til det holder op med at vokse", () => {
  // Et lille udbruds forspring vokser langsommere og derfor laengere, til hjaelperne er traette af at passe deres kaptajn.
  const sizes = new Set<number>();
  for (const breakers of [1, 2]) for (const seed of ["s0", "s3", "s4", "s6"]) for (const distanceKm of [120, 140, 160]) {
    const run = { seed, breakers, distanceKm }, off = runHoldStage6912({ ...run, hold: false });
    if (maxGap(off) <= T.targetSeconds) continue;
    sizes.add(breakSize(off));
    for (const hold of [NO_FRONT_CHASE_6912, true] as const) assert.ok(maxGap(runHoldStage6912({ ...run, hold })) <= T.targetSeconds + 1, `${seed}, ${distanceKm} km, ${breakSize(off)} mand`);
  }
  assert.deepEqual([...sizes].sort(), [1, 2], "ellers proever testen intet");
});

test("#6912 motoren: deterministisk, og slaaet fra (udeladt, false, aeldre revision, andre profiler) aendrer intet", () => {
  const run = (o: Parameters<typeof runHoldStage6912>[0]) => JSON.stringify(runHoldStage6912(o));
  assert.equal(run({ seed: "s1" }), run({ seed: "s1" }));
  for (const [profileType, revision] of [["hilly", "s5_profiles_v3"], ["flat", "s5_profiles_v3"], ["mountain", "s5_profiles_v2"]] as const) {
    assert.equal(run({ seed: "s1", profileType, revision }), run({ seed: "s1", profileType, revision, hold: false }), `${profileType} ${revision}`);
  }
  const off = holdStageInput6912({ seed: "s1", hold: false });
  assert.equal("breakaway_hold_6912" in off, false);
});

test("#6912 motoren: et mellembjerg er ikke en bjergetape, heller ikke naar motoren regner det som bjerg", () => {
  const input = (hold: boolean, profile_type: string) => {
    const base = holdStageInput6912({ seed: "s1", hold });
    return { ...base, route: { ...base.route, profile_type, finale_type: "long_climb" } } as StageInput;
  };
  const run = (hold: boolean, profile: string) => JSON.stringify(simulateStageV4(input(hold, profile)));
  assert.equal(stageInputForRulesRevision(input(true, "medium_mountain")).route.profile_type, "mountain", "ellers proever testen intet");
  assert.notEqual(run(true, "mountain"), run(false, "mountain"), "paa bjerg flytter reglerne den samme etape");
  assert.equal(run(true, "medium_mountain"), run(false, "medium_mountain"));
});

test("#6912 motoren: forspringet i start-haendelsen er det, alle kan se paa vejen dér, ogsaa naar grupper er samlet eller har skiftet navn", () => {
  let checked = 0;
  for (const seed of ["s0", "s1", "s2", "s3", "s7"]) {
    const output = runHoldStage6912({ seed, distanceKm: 210, breakers: 2, hold: NO_FRONT_CHASE_6912 });
    for (const { params: s } of holdEvents6912(output).filter((e) => e.params.phase === "start")) {
      const there = output.groupSnapshots!.find((q) => Math.abs(q.km - s.from_km) < 0.01);
      if (!there) continue; // udbruddet blev dannet midt i stykket
      const field = [...there.groups].sort((x, y) => y.rider_ids.length - x.rider_ids.length)[0].gap_seconds, front = Math.min(...there.groups.map((g) => g.gap_seconds));
      assert.ok(Math.abs(s.gap_before_seconds - (field - front)) < 0.02, `${seed}, km ${s.from_km}: ${s.gap_before_seconds} mod ${field - front}`);
      checked++;
    }
  }
  assert.ok(checked > 0, "ellers proever testen intet");
});

test("#6912 motoren: haendelsen baerer hvem, hvorfor, hvor og afstanden, og aldrig motorens tal", () => {
  const events = holdEvents6912(runHoldStage6912({ seed: "s2", hold: NO_FRONT_CHASE_6912 }));
  assert.ok(events.length >= 2);
  const allowed = new Set(["phase", "group_id", "team_id", "reason", "relieved_team_id", "relieved_by_team_id", "from_km", "to_km", "gap_before_seconds", "gap_after_seconds", "front_km", "exact_km", "exact_time"]);
  for (const e of events) {
    assert.deepEqual(Object.keys(e.params).filter((k) => !allowed.has(k)), []);
    assert.ok(e.km >= 0 && Number.isFinite(e.params.gap_before_seconds));
    if (e.params.phase === "end") assert.ok(e.params.to_km! >= e.params.from_km);
  }
});
