// #6912 (KUN kontakten breakaway_hold_6912, slukket): et hold koerer forrest og jager dagens udbrud paa
// en bjergetape. Reglen for sig selv foerst, derefter gennem hele motoren. Ingen maalte tal (hard rule
// 17): graenserne laeses fra reglens egne knapper.
import test from "node:test";
import assert from "node:assert/strict";

import { OWN_CHASE_6912_TUNING as T, chasingTeams6912, ownChase6912 } from "./ownChase6912.ts";
import { breakawayHold6912For, outOfChase6912 } from "./breakawayHold6912.ts";
import { s5V3RealisticLeadCeilingSeconds } from "./breakawayV3_6804.ts";
import { finalClimbStartIndex } from "./mountainSelection.ts";
import { simulateStageV4 } from "../index.ts";
import { makeHookCtx } from "../testUtils/makeHookCtx.ts";
import { RACE_V4_TUNING } from "../tuning.ts";
import { NO_FRONT_CHASE_6912, TEAMS_6912, holdStageInput6912, runHoldStage6912, type HoldRunOptions } from "../testUtils/holdField6912.ts";
import { stretch6912, type Stretch6912Options } from "../testUtils/holdStretch6912.ts";
import type { EngineState, Entrant, RaceGroup, RiderState, RouteV2, StageInput } from "../types.ts";

type Role = Entrant["role"];
type Input = Parameters<typeof ownChase6912>[0];

const entrant = (id: string, team: string, role: Role = "helper", climbing = 60): Entrant => ({ rider_id: id, team_id: team, role, effort: "normal", condition: 1, abilities: { climbing } } as unknown as Entrant);
const group = (id: string, kind: RaceGroup["kind"], rider_ids: string[], gap_seconds: number, origin: string | null = kind === "breakaway" ? "breakaway" : null): RaceGroup => ({ id, kind, rider_ids, gap_seconds, ...(origin ? { origin } : {}) } as unknown as RaceGroup);
const racing = (ids: readonly string[], fresh: Record<string, number> = {}): Record<string, RiderState> => Object.fromEntries(ids.map((id) => [id, { status: "racing", team_cp_factor: fresh[id] ?? 1 } as unknown as RiderState]));

// A, B og C har hver en kaptajn i toppen. A og B har seks hjaelpere, C kun to. D og E har udbryderne.
const ENTRANTS: Record<string, Entrant> = Object.fromEntries([
  ...["A", "B"].flatMap((t) => [entrant(`${t}1`, t, "captain", 80), ...[2, 3, 4, 5, 6, 7].map((n) => entrant(`${t}${n}`, t))]),
  entrant("C1", "C", "captain", 78), entrant("C2", "C"), entrant("C3", "C"),
  entrant("D1", "D", "hunter"), entrant("D2", "D", "captain", 50), entrant("E1", "E", "hunter"),
].map((e) => [e.rider_id, e]));
const BREAK = ["D1", "E1"];
const PELOTON = Object.keys(ENTRANTS).filter((id) => !BREAK.includes(id));
const FAVOURITES = [{ rider_id: "A1", rank: 1 }, { rider_id: "B1", rank: 2 }, { rider_id: "C1", rank: 3 }];
const FOOT = 150;

/** Ét stykke paa ti km midt paa etapen. `gap` = udbruddets forspring til favoritgruppen. */
function chase(gap: number, over: Partial<Omit<Input, "teamIds">> & { teams?: string[]; fresh?: Record<string, number>; behind?: RaceGroup[] } = {}, tuning: Parameters<typeof ownChase6912>[1] = T) {
  const { teams = ["A"], fresh, behind, ...rest } = over;
  const breakaway = group("breakaway-0", "breakaway", BREAK, 0);
  const spared = outOfChase6912({ entrants: rest.entrants ?? ENTRANTS, workOf: rest.workOf ?? (() => 1) });
  return ownChase6912({
    groups: [breakaway, ...(behind ?? [group("peloton-0", "peloton", PELOTON, gap)])], breakaway, teamIds: new Set(teams), selfTeamIds: [], oneDay: false, spared, grownSeconds: 0,
    footKm: FOOT, segment: { from_km: 60, to_km: 70 }, fromKm: 60, descentFinish: false, entrants: ENTRANTS, riders: racing(Object.keys(ENTRANTS), fresh),
    favourites: () => FAVOURITES, scale: 1, closingScale: 1, workOf: () => 1, engineOf: () => 60, breakEngine: 60, ...rest,
  }, tuning);
}
const gapOf = (r: ReturnType<typeof chase>, id = "peloton-0") => r.groups.find((g) => g.id === id)!.gap_seconds;
const closedBy = (gap: number, over: Parameters<typeof chase>[1] = {}) => gap - gapOf(chase(gap, over));
const workers = (r: ReturnType<typeof chase>) => [...(r.work?.byRider.keys() ?? [])].sort();
/** Saa langt foran, at jagten koerer for fuld kraft. */
const FAR = T.secondsPerKmToFoot * FOOT;

// ── Managerens Jag ──────────────────────────────────────────────────────────

test("#6912 Jag: holdet henter noget af forspringet fra foerste maalepunkt, hvor langt foran udbruddet end er", () => {
  for (const gap of [20, 90, 300, 600, FAR, 3 * FAR]) {
    const r = chase(gap);
    assert.ok(gapOf(r) < gap, `${gap} sekunder foran`);
    assert.ok(gapOf(r) >= 0);
    assert.ok(workers(r).length > 0, "og nogen arbejder for det");
  }
});

test("#6912 Jag: uden en ordre sker intet", () => {
  const r = chase(600, { teams: [] });
  assert.equal(gapOf(r), 600);
  assert.equal(r.work, null);
});

test("#6912 Jag: jagten koerer aldrig forbi udbruddet, heller ikke hvis den var langt staerkere, og input aendres ikke", () => {
  const groups = [group("breakaway-0", "breakaway", BREAK, 0), group("peloton-0", "peloton", PELOTON, 20)];
  const before = JSON.stringify(groups);
  const r = chase(20, { groups }, { ...T, closingSecondsPerKm: 1e4 });
  assert.equal(gapOf(r), 0);
  assert.equal(gapOf(r, "breakaway-0"), 0);
  assert.equal(JSON.stringify(groups), before);
});

test("#6912 Jag: jagten henter altid mindst saa hurtigt, som hjaelperne betaler for, saa et udbrud lige foran ikke bliver haengende", () => {
  const km = 10, full = T.closingSecondsPerKm * km; // ét hold med friske hjaelpere paa et stykke midt paa etapen
  for (const gap of [1, 5, 20, 60, 200, FAR]) {
    const r = chase(gap), share = Math.max(...r.work!.byRider.values());
    assert.ok(share >= T.minIntensity);
    assert.ok(Math.abs(gap - gapOf(r) - Math.min(gap, share * full)) < 1e-9, `${gap} sekunder foran: hentede ${gap - gapOf(r)} for ${share}`);
  }
  let gap = 20;
  for (let from_km = 60; from_km < FOOT - 40 && gap > 0; from_km += km) gap = gapOf(chase(gap, { segment: { from_km, to_km: from_km + km } }));
  assert.equal(gap, 0, "tyve sekunder foran, og et helt hold jager: det er hentet laenge foer foden");
});

test("#6912 Jag: kaptajnen koerer aldrig forrest, og de friskeste hjaelpere tager foeringerne", () => {
  const r = chase(FAR, { fresh: { A2: 0.8, A3: 0.85 } });
  assert.deepEqual(workers(r), ["A4", "A5", "A6", "A7"]);
  assert.equal(workers(r).length, T.maxWorkers);
  for (const share of r.work!.byRider.values()) assert.ok(share >= T.minIntensity && share <= 1);
});

test("#6912 Jag: en hjaelper, som manageren har bedt spare sig, jager aldrig (ejer 21/12)", () => {
  const saving = (...ids: string[]) => ({ workOf: (id: string) => (ids.includes(id) ? 0.5 : 1) });
  assert.deepEqual(workers(chase(FAR, saving("A2", "A3", "A4", "A5"))), ["A6", "A7"]);
  const all = chase(FAR, saving("A2", "A3", "A4", "A5", "A6", "A7"));
  assert.equal(all.work, null);
  assert.equal(gapOf(all), FAR);
});

test("#6912 Jag: en rytter i fri rolle koerer sit eget loeb og jager aldrig for holdet", () => {
  const free = { ...ENTRANTS, A4: entrant("A4", "A", "free_role"), A5: entrant("A5", "A", "free_role") };
  assert.deepEqual(workers(chase(FAR, { entrants: free })), ["A2", "A3", "A6", "A7"]);
});

test("#6912 Jag: ryttere bag favoritterne taber kun den tid, jagten henter paa udbruddet, ikke den der bare standser dets fart", () => {
  const behind = [group("peloton-0", "peloton", PELOTON.filter((id) => id !== "B7"), FAR), group("late-0", "chase", ["B7"], FAR + 120)];
  const lost = (grownSeconds: number) => { const r = chase(FAR, { behind, grownSeconds }); return gapOf(r, "late-0") - gapOf(r) - 120; };
  const closed = closedBy(FAR);
  assert.ok(closed > 2, "ellers proever testen intet");
  assert.ok(Math.abs(lost(0) - closed) < 1e-9, "voksede hullet ikke, er det hele et ryk");
  assert.ok(Math.abs(lost(closed - 2) - 2) < 1e-9);
  assert.equal(lost(closed + 50), 0, "jagten standser kun en del af vaeksten: feltet koerer ikke hurtigere end udbruddet");
});

test("#6912 Jag: brugte hjaelpere jager ikke, og er alle brugt, stopper jagten", () => {
  const spent = T.minFreshness - 0.01;
  assert.deepEqual(workers(chase(FAR, { fresh: { A2: spent, A3: spent, A4: spent, A5: spent } })), ["A6", "A7"]);
  assert.equal(chase(FAR, { fresh: Object.fromEntries(["A2", "A3", "A4", "A5", "A6", "A7"].map((id) => [id, spent])) }).work, null);
});

test("#6912 Jag: flere, friskere og staerkere hjaelpere henter mere", () => {
  const without = (...ids: string[]) => ({ behind: [group("peloton-0", "peloton", PELOTON.filter((id) => !ids.includes(id)), FAR)] });
  const full = closedBy(FAR);
  assert.ok(closedBy(FAR, without("A2", "A3", "A4", "A5")) < full, "to hjaelpere henter mindre end fire");
  assert.ok(closedBy(FAR, { fresh: Object.fromEntries(["A2", "A3", "A4", "A5", "A6", "A7"].map((id) => [id, 0.8])) }) < full, "traette henter mindre");
  assert.ok(closedBy(FAR, { engineOf: () => 45 }) < full, "svagere end udbryderne henter mindre");
  assert.ok(closedBy(FAR, { closingScale: 1.2 }) > full, "faa mand foran er lettere at hente");
});

test("#6912 Jag: jagten slutter, naar den sidste stigning begynder", () => {
  const segment = (from_km: number, to_km: number) => chase(600, { segment: { from_km, to_km } });
  assert.ok(segment(FOOT - 10, FOOT).work);
  assert.equal(segment(FOOT, FOOT + 5).work, null);
  assert.equal(gapOf(segment(FOOT, FOOT + 5)), 600);
});

test("#6912 Jag: aldrig paa nedkoerslen mod maal", () => {
  assert.equal(chase(600, { descentFinish: true }).work, null);
});

test("#6912 Jag: et hold mere paa Jag hjaelper, men langt mindre end det foerste", () => {
  const one = closedBy(FAR), two = closedBy(FAR, { teams: ["A", "B"] }), three = closedBy(FAR, { teams: ["A", "B", "C"] });
  assert.ok(two > one && two < 1.5 * one);
  assert.ok(three > two && three - two < two - one);
  assert.deepEqual([...new Set(workers(chase(FAR, { teams: ["A", "B"] })).map((id) => id[0]))], ["A", "B"], "begge hold arbejder");
});

test("#6912 Jag: farten foelger behovet: er udbruddet taet paa, koerer holdet roligere og betaler mindre", () => {
  const share = (gap: number) => chase(gap).work!.byRider.get("A4")!;
  assert.equal(share(FAR), 1, "langt foran: fuld kraft");
  assert.ok(share(FAR / 2) < 1);
  assert.equal(share(5), T.minIntensity, "men aldrig gratis");
  assert.ok(closedBy(120) < closedBy(FAR));
});

test("#6912 Jag: holdet henter og betaler kun fra det sted i stykket, hvor jagten begynder", () => {
  const half = chase(FAR, { fromKm: 65 });
  assert.equal(half.work?.km, 5);
  assert.ok(FAR - gapOf(half) < closedBy(FAR));
  // Hvor stykket selv begynder, betyder intet, heller ikke naar farten foelger behovet.
  for (const gap of [FAR, FAR / 2]) assert.deepEqual(chase(gap, { fromKm: 65 }), chase(gap, { fromKm: 65, segment: { from_km: 65, to_km: 70 } }));
});

test("#6912 Jag: grupper imellem koeres op, ingen gruppe overhales, og grupper bagved staar stille", () => {
  const between = group("chase-1", "chase", ["C2"], 595), favs = group("favs", "peloton", PELOTON.filter((id) => id !== "C2" && id !== "C3"), 600), dropped = group("dropped", "gruppetto", ["C3"], 700);
  const r = chase(0, { behind: [between, favs, dropped] });
  assert.ok(gapOf(r, "favs") < 595, "ellers proever testen intet");
  assert.equal(gapOf(r, "chase-1"), gapOf(r, "favs"));
  assert.equal(gapOf(r, "dropped"), 700);
});

// ── Holdet, der selv gaar i gang ────────────────────────────────────────────

test("#6912 selv i gang: kun ét hold, det foerste i raekken, der har friske hjaelpere", () => {
  const self = (over: Parameters<typeof chase>[1] = {}) => [...new Set(workers(chase(FAR, { teams: [], selfTeamIds: ["B", "A", "C"], ...over })).map((id) => id[0]))];
  assert.deepEqual(self(), ["B"]);
  const spent = Object.fromEntries(["B2", "B3", "B4", "B5", "B6", "B7"].map((id) => [id, T.minFreshness - 0.01]));
  assert.deepEqual(self({ fresh: spent }), ["A"], "det naeste tager over, naar det foerste ikke kan mere");
});

test("#6912 selv i gang: holdet venter, naar et hold paa Jag jager mindst saa staerkt, som det selv ville (andres arbejde taeller med)", () => {
  const teamsOf = (teams: string[], fresh?: Record<string, number>, oneDay = true) => [...new Set(workers(chase(FAR, { teams, selfTeamIds: ["B"], fresh, oneDay })).map((id) => id[0]))];
  assert.deepEqual(teamsOf(["A"]), ["A"], "A er lige saa staerkt");
  assert.deepEqual(teamsOf(["C"]), ["B", "C"], "C har kun to hjaelpere");
  const tired = Object.fromEntries(["A4", "A5", "A6", "A7"].map((id) => [id, T.minFreshness - 0.01]));
  assert.deepEqual(teamsOf(["A", "C"], tired), ["A", "B", "C"], "to svage hold er ikke lige saa staerke som ét, for der er kun plads til faa forrest");
  assert.deepEqual(teamsOf(["C"], undefined, false), ["C"], "i etapeloeb ville B kun sende én hjaelper");
});

test("#6912 selv i gang: i et etapeloeb koerer én hjaelper forrest, den friskeste; i et endagsloeb og paa managerens Jag koerer holdet med fuld styrke (ejer 23/12)", () => {
  const fresh = { B2: 0.7, B3: 0.7, B4: 0.7, B5: 0.7, B6: 0.95, B7: 0.7 };
  const self = (oneDay: boolean) => workers(chase(FAR, { teams: [], selfTeamIds: ["B"], fresh, oneDay }));
  assert.deepEqual(self(false), ["B6"]);
  assert.equal(self(true).length, T.maxWorkers);
  for (const oneDay of [false, true]) assert.equal(workers(chase(FAR, { teams: ["B"], fresh, oneDay })).length, T.maxWorkers, "en ordre er altid fuld styrke");
  const tired = { ...fresh, B6: T.minFreshness - 0.01, B7: 0.9 };
  assert.deepEqual(workers(chase(FAR, { teams: [], selfTeamIds: ["B"], fresh: tired })), ["B7"], "den naeste tager over, naar han er brugt");
});

test("#6912 Jag: det staerkeste hold taeller foerst, uanset i hvilken raekkefoelge ordrerne kommer", () => {
  assert.equal(closedBy(FAR, { teams: ["C", "A"] }), closedBy(FAR, { teams: ["A", "C"] }));
});

test("#6912 selv i gang: kaptajnens sidste hjaelper bliver hjemme, men aldrig mod managerens Jag (ejer 22/12)", () => {
  const last = { oneDay: true, late: ["A3", "A4", "A5", "B3", "B4", "B5", "C3", "C4", "C5", "D3", "D4", "D5"] };
  assert.deepEqual(stretch(last).workers, [], "alle har kun én hjaelper tilbage: ingen gaar selv i gang");
  assert.deepEqual(stretch({ ...last, jag: ["C"] }).workers, ["C2"]);
});

test("#6912 selv i gang: den bedste friske klatrer bliver hos kaptajnen; en ordre om Jag bruger alle", () => {
  const entrants = { ...ENTRANTS, C3: entrant("C3", "C", "helper", 70) };
  assert.deepEqual(workers(chase(FAR, { teams: [], selfTeamIds: ["C"], entrants })), ["C2"]);
  assert.deepEqual(workers(chase(FAR, { teams: ["C"], entrants })), ["C2", "C3"]);
});

// ── Hvem der jager ──────────────────────────────────────────────────────────

type Order = Parameters<typeof chasingTeams6912>[0]["orders"][number];
const own = (team_id: string, breakaway_stance: Order["breakaway_stance"]): Order => ({ team_id, breakaway_stance, own_stance_6912: true });
const auto = (team_id: string, breakaway_stance: Order["breakaway_stance"]): Order => ({ team_id, breakaway_stance });
const teams = (orders: Order[], over: Partial<Parameters<typeof chasingTeams6912>[0]> = {}) => {
  const r = chasingTeams6912({ orders, ownAheadTeamIds: new Set(["D", "E"]), interestByTeam: () => new Map([["A", 1], ["B", 3], ["C", 2], ["D", 9]]), ...over });
  return { ordered: [...r.teamIds].sort(), self: r.selfTeamIds };
};

test("#6912 hvem jager: kun managerens egen Jag er en ordre, og aldrig med en rytter i udbruddet", () => {
  assert.deepEqual(teams([own("A", "chase"), own("B", "neutral"), own("C", "let_go"), own("D", "chase"), auto("E", "chase")]), { ordered: ["A"], self: ["B"] });
  assert.deepEqual(teams([auto("A", "chase"), auto("B", "neutral")]).ordered, [], "computerholdenes jagt er den almindelige");
  const { stoppedTeamIds } = chasingTeams6912({ orders: [own("A", "chase"), own("D", "chase"), auto("E", "chase")], ownAheadTeamIds: new Set(["D", "E"]), interestByTeam: () => new Map() });
  assert.deepEqual(stoppedTeamIds, ["D"], "kun en ordre fra manageren staar stille");
});

test("#6912 hvem jager: holdene, der selv maa gaa i gang, staar efter deres chance for etapen", () => {
  assert.deepEqual(teams([]), { ordered: [], self: ["B", "C", "A"] }, "D har en rytter foran");
  assert.deepEqual(teams([own("B", "let_go"), auto("C", "let_go")]).self, ["A"], "Lad gaa er et nej");
  assert.deepEqual(teams([own("B", "chase")]), { ordered: ["B"], self: ["C", "A"] });
  assert.deepEqual(teams([], { interestByTeam: () => new Map([["A", 0], ["B", 0]]) }).self, [], "uden en chance for etapen gaar ingen i gang");
  assert.deepEqual(teams([], { interestByTeam: () => new Map([["C", 1], ["B", 1]]) }).self, ["B", "C"], "lige stor chance: fast raekkefoelge, ingen lodtraekning");
});

// ── Ét stykke gennem jagten: hvem betaler ───────────────────────────────────

type StretchOptions = Stretch6912Options & { jag?: string[]; ownChase?: boolean };
/** Ét stykke med fire hold i toppen og et ufarligt udbrud paa fire mand (holdStretch6912.ts). `jag` = hold med managerens Jag. */
const stretch = ({ jag = [], ownChase = true, ...rest }: StretchOptions = {}) =>
  stretch6912({ ...rest, stances: Object.fromEntries(jag.map((team) => [team, "chase" as const])), parts: { ownChase, ...rest.parts } });
/** Det samme stykke, uden at noget hold koerer forrest: hverken paa Jag eller af sig selv. */
const calm = (o: StretchOptions = {}) => stretch({ ...o, ownChase: false });
const HELPERS = ["A", "B", "C", "D"].flatMap((team) => [2, 3, 4, 5].map((n) => `${team}${n}`));
/** Reglen er den samme i etapeloeb og endagsloeb (ejer 23/12). */
const RACES = [["etapeloeb", false], ["endagsloeb", true]] as const;

test("#6912 motoren kender foden: jagten slutter, hvor den sidste stigning begynder, ikke ved maal", () => {
  const extra = (from: number) => stretch({ jag: ["A"], from, ownChase: false }).gap - stretch({ jag: ["A"], from }).gap;
  assert.ok(extra(140) > 0, "det sidste stykke foer stigningen");
  assert.equal(extra(150), 0, "paa stigningen");
});

test("#6912 Jag: holdet gaar foerst frem, naar feltet holder op med at give udbruddet plads", () => {
  const started = (o: Stretch6912Options) => { const r = stretch({ ...o, jag: ["A"] }); return { r, start: r.events.find((e) => e.type === "front_chase_6912" && e.params.phase === "start") }; };
  const early = started({ from: 12, gap: 100 });
  assert.equal(early.start, undefined, "feltet giver stadig plads: ingen koerer forrest");
  assert.deepEqual(early.r.workers, [], "og ingen betaler");
  assert.equal(started({ from: 12, gap: s5V3RealisticLeadCeilingSeconds("mountain", true) }).start?.km, 12, "forspringet er saa stort, som feltet tillader");
  const during = started({ from: 30, gap: 400 }), after = started({ from: 60, gap: 400 });
  assert.ok(during.start!.km > 30 && during.start!.km < 40, `midt i stykket: ${during.start?.km}`);
  assert.equal(after.start!.km, 60);
  assert.ok(during.r.paid("A2") > 0 && during.r.paid("A2") < after.r.paid("A2"), "holdet betaler kun for det, det koerer");
});

test("#6912 Jag: saa laenge et hold jager, giver feltet ikke udbruddet mere plads", () => {
  // Et ufarligt udbrud, og et med E1, som klassementsholdene foerst passer paa, naar forspringet er stoerre.
  for (const deficits of [{}, { E1: 300 }] as Array<Record<string, number>>) {
    const o = { from: 12, gap: 100, deficits, jag: ["D"] };
    assert.ok(stretch(o).gap > 100, "ellers proever testen intet: feltet giver plads, indtil nogen jager");
    assert.ok(stretch({ ...o, chasing: ["D"] }).gap < 100, JSON.stringify(deficits));
  }
  // Saa er hele stykket jagt, ogsaa for klassementsholdene: de betaler det samme som senere paa etapen.
  const guard = (from: number, chasing: string[]) => stretch({ from, gap: 300, deficits: { E1: 300 }, jag: ["D"], chasing }).paid("A2");
  assert.ok(guard(12, []) < guard(100, []), "ellers proever testen intet");
  assert.ok(Math.abs(guard(12, ["D"]) - guard(100, [])) < 1e-9, `${guard(12, ["D"])} mod ${guard(100, [])}`);
});

test("#6912 Jag: jager et hold, faar et ufarligt udbrud ikke mere plads end andre udbrud", () => {
  const ceiling = s5V3RealisticLeadCeilingSeconds("mountain", true);
  for (const from of [30, 40]) {
    const gap = ceiling - 40, free = calm({ from, gap });
    assert.ok(free.gap > ceiling, "ellers proever testen intet: jager ingen, faar et ufarligt udbrud lov at koere");
    for (const jag of [["A"], []]) assert.ok(stretch({ from, gap, jag }).gap < ceiling, `fra ${from} km, ${jag.length} hold paa Jag`);
    assert.equal(stretch({ from, gap, jag: ["A"], save: HELPERS }).gap, calm({ from, gap, save: HELPERS }).gap, "kan ingen hjaelper koere, jager ingen");
  }
});

test("#6912 pris: hjaelperne paa Jag betaler for det, de koerer, og ingen andre goer", () => {
  const without = calm(), chased = stretch({ jag: ["A"] });
  assert.ok(chased.gap < without.gap);
  assert.ok(chased.paid("A2") > without.paid("A2"));
  for (const id of ["A1", "B2", "C2", "D2"]) assert.equal(chased.paid(id), without.paid(id), id);
});

test("#6912 pris: en hjaelper, som manageren har bedt spare sig, jager heller ikke i holdets almindelige jagt (ejer 21/12)", () => {
  for (const from of [60, 120]) {
    const r = stretch({ jag: ["A"], save: ["A2", "A3"], from });
    assert.equal(r.paid("A2"), 0, `ved ${from} km`);
    assert.ok(r.paid("A4") > 0, `ved ${from} km: resten af holdet jager stadig`);
  }
  const none = stretch({ jag: ["A"], save: ["A2", "A3", "A4", "A5"], from: 120 });
  assert.equal(none.gap, stretch({ save: ["A2", "A3", "A4", "A5"], from: 120 }).gap, "sparer alle holdets hjaelpere, goer ordren ingen forskel");
});

test("#6912 pris: et hold, der baade jager og holder afstanden, betaler kun for det haardeste af de to", () => {
  const chases = stretch({ gap: 500, jag: ["A"] }); // for taet paa til, at holdreglen gaelder
  for (const gap of [900, 1100]) {
    const holds = calm({ gap }), both = stretch({ gap, jag: ["A"] });
    assert.ok(holds.paid("A3") > 0 && chases.paid("A3") > 0, "ellers proever testen intet");
    for (const id of ["A2", "A3", "A4", "A5"]) assert.ok(both.paid(id) <= Math.max(holds.paid(id), chases.paid(id)) + 1e-12, `${gap}: ${id} betalte ${both.paid(id)}`);
  }
});

test("#6912 naar ét hold jager, og et andet holder afstanden, taber ryttere bag favoritterne stadig kun det, feltet henter paa udbruddet", () => {
  for (const gap of [500, 900, 1100, 1400]) for (const o of [{ ownChase: false }, {}, { jag: ["A"] }, { jag: ["A", "B"] }] as StretchOptions[]) {
    const r = stretch({ gap, late: ["C4", "C5"], ...o });
    assert.ok(Math.abs(r.behind! - 120 - Math.max(0, gap - r.gap)) < 1e-6, `${gap} sekunder foran, ${JSON.stringify(o)}: ${r.behind} bagved, forspring ${r.gap}`);
  }
});

test("#6912 delt udbrud: holdet jager kun de forreste, og det henter og betaler det samme, hvad enten to mand mere ligger lige bag dem eller ej", () => {
  for (const from of [12, 40, 60, 100]) for (const gap of [300, 500]) {
    // Uden E1 i klassementet er alle fire ufarlige. Med ham faar hans del mindre plads, og den anden del kan koere forbi den.
    for (const deficits of [{}, { E1: 100 }] as Array<Record<string, number>>) for (const chasing of [[], ["D"]]) {
      const own = (o: Stretch6912Options) => {
        const base = { from, gap, chasing, deficits: { D1: 2300, ...deficits }, jag: ["D"], ...o }, chased = stretch(base);
        return { closed: stretch({ ...base, ownChase: false }).gap - chased.gap, paid: chased.paid("D2") };
      };
      const alone = own({ breakers: ["E1", "F1"] }), split = own({ split: 10 });
      const where = `fra ${from} km, ${gap} sekunder foran, ${JSON.stringify(deficits)}, ${chasing.length} jager`;
      if (from >= 60) assert.ok(alone.closed > 0 && alone.paid > 0, "ellers proever testen intet");
      assert.ok(Math.abs(split.closed - alone.closed) < 0.01, `${where}: henter ${split.closed} mod ${alone.closed}`);
      assert.ok(split.paid <= alone.paid + 1e-9, `${where}: betaler ${split.paid} mod ${alone.paid}`);
    }
  }
});

// Feltet er 300 sekunder efter de forreste i de naeste tre: halvvejs er 150.
test("#6912 delt udbrud: et hold paa Jag jager aldrig sin egen rytter, heller ikke naar han er lidt efter de forreste (ejer 5/10, #6187)", () => {
  const paid = (breakers: string[], split: number) => stretch({ split, breakers, jag: ["A"] }).paid("A2");
  assert.equal(paid(["A6", "F1", "G1", "H1"], 60), 0, "han koerer forrest");
  for (const split of [4, 20, 60, 140]) assert.equal(paid(["E1", "F1", "A6", "H1"], split), 0, `${split} sekunder efter de forreste: jagten ville hente ham foerst`);
  for (const split of [160, 290]) assert.ok(paid(["E1", "F1", "A6", "H1"], split) > 0, `${split} sekunder efter: han er sat af og naesten hentet, saa ordren gaelder igen`);
});

test("#6912 Jag: det samme gaelder en egen rytter, der koerer mellem udbruddet og favoritterne", () => {
  const paid = (betweenGap: number) => stretch({ between: ["A5"], betweenGap, jag: ["A"] }).paid("A2");
  for (const behind of [30, 140]) assert.equal(paid(behind), 0, `${behind} sekunder efter udbruddet`);
  assert.ok(paid(280) > 0, "tyve sekunder foran favoritterne: han er sat af");
});

test("#6912 Jag: staar ordren stille for en egen rytter mellem udbruddet og favoritterne, siger filmen hvorfor", () => {
  const lines = (o: Stretch6912Options & { jag?: string[] }) => stretch({ jag: ["A"], ...o }).events.filter((e) => e.type === "own_riders_ahead").map((e) => [e.params.team_id, e.params.rider_ids]);
  assert.deepEqual(lines({ between: ["A5"], betweenGap: 30 }), [["A", ["A5"]]]);
  assert.deepEqual(lines({ between: ["A5"], betweenGap: 280 }), [], "han er sat af, og holdet jager");
  assert.deepEqual(lines({ between: ["B5"], betweenGap: 30 }), [], "det er en andens rytter");
  assert.deepEqual(lines({ between: ["A5"], betweenGap: 30, jag: [] }), [], "holdet har ingen ordre om Jag");
  assert.deepEqual(lines({ between: ["A5"], betweenGap: 30, late: ["A1", "A2", "A3", "A4"] }), [], "holdet kunne alligevel ikke jage: resten er sat af");
  assert.deepEqual(lines({ between: ["A5"], betweenGap: 30, from: 150 }), [], "paa den sidste stigning jager ingen hold");
});

test("#6912 Jag: er klassementsrytteren selv foran, kommer linjen ikke (den ville sige, at holdet omkring ham har ham foran, og roebe ordren)", () => {
  const run = (rider: string) => stretch({ jag: ["A"], between: [rider], betweenGap: 30 });
  const lines = (rider: string) => run(rider).events.filter((e) => e.type === "own_riders_ahead").length;
  assert.equal(lines("A5"), 1, "ellers proever testen intet");
  assert.equal(lines("A1"), 0);
  assert.equal(run("A1").paid("A2"), 0, "ordren staar stadig stille");
});

test("#6912 Jag: filmens linje roeber ikke, om holdet havde ordren eller selv ville have jaget (ejer 21/12: skjulte ordrer maa ikke afsloeres)", () => {
  const line = (jag: string[]) => stretch({ jag, deficits: { E1: 300 }, breakers: ["A6", "E1", "G1", "H1"] }).events.filter((e) => e.type === "own_riders_ahead").map((e) => e.params);
  assert.equal(line([]).length, 1, "ellers proever testen intet");
  assert.deepEqual(line(["A"]), line([]));
});

test("#6912 delt udbrud: staar ordren stille for en egen rytter, jager holdet heller ikke den anden del i den almindelige jagt (ejer 5/10, #6187)", () => {
  // Ogsaa naar E1 truer kaptajnen: et hold jager aldrig et udbrud med egne ryttere i for at beskytte ham. 150 er den sidste stigning.
  for (const deficits of [{}, { E1: 300 }] as Array<Record<string, number>>) for (const from of [60, 100, 140, 150]) {
    for (const [where, split, breakers] of [["bagerst", 4, ["E1", "F1", "A6", "H1"]], ["forrest", 10, ["A6", "E1", "G1", "H1"]]] as Array<[string, number, string[]]>) {
      const r = stretch({ from, deficits, split, breakers, jag: ["A", "B"] }), what = `${where}, fra ${from} km, ${JSON.stringify(deficits)}`;
      for (const id of ["A2", "A3", "A4", "A5"]) assert.equal(r.paid(id), 0, `${what}: ${id}`);
      assert.ok(r.paid("B2") > 0, `${what}: B har ingen rytter foran og jager`);
      assert.deepEqual(r.events.filter((e) => e.type === "own_riders_ahead").map((e) => [e.params.team_id, e.params.rider_ids]), [["A", ["A6"]]], what);
    }
  }
});

test("#6912 Jag: staar ordren stille, betaler holdets hjaelpere i feltet heller ikke, naar en anden gruppe er naermest udbruddet (ejer 5/10, #6187)", () => {
  // Paa en stigning jager feltet et farligt udbrud, ogsaa naar en gruppe koerer imellem. A5 er foran, til han er taettere paa favoritterne end paa de forreste.
  const paid = (betweenGap: number) => {
    const r = stretch({ climb: true, gap: 820, deficits: { E1: 300 }, between: ["A5"], betweenGap, jag: ["A"] });
    return { A: ["A2", "A3", "A4"].reduce((sum, id) => sum + r.paid(id), 0), B: r.paid("B2") };
  };
  for (const behind of [30, 200, 400]) {
    assert.equal(paid(behind).A, 0, `${behind} sekunder efter udbruddet`);
    assert.ok(paid(behind).B > 0, "de andre hold jager som foer");
  }
  assert.ok(paid(420).A > 0, "han er sat af, saa ordren gaelder igen");
});

test("#6912 uden en ordre: et hold med en egen rytter foran jager heller aldrig udbruddet bag ham eller foran ham (ejer 23/12: nej, aldrig)", () => {
  // E1 truer A's kaptajn, saa A ville ellers jage af sig selv i den almindelige jagt.
  const helpers = (r: ReturnType<typeof stretch>) => ["A2", "A3", "A4"].reduce((sum, id) => sum + r.paid(id), 0);
  for (const ownChase of [true, false]) {
    const o: StretchOptions = { climb: true, gap: 820, deficits: { E1: 300 }, ownChase };
    assert.ok(helpers(stretch(o)) > 0, "ellers proever testen intet");
    for (const betweenGap of [30, 200, 400]) assert.equal(helpers(stretch({ ...o, between: ["A5"], betweenGap })), 0, `${betweenGap} sekunder efter udbruddet`);
    for (const [split, breakers] of [[4, ["E1", "F1", "A6", "H1"]], [10, ["A6", "E1", "G1", "H1"]]] as Array<[number, string[]]>) {
      assert.equal(helpers(stretch({ ...o, split, breakers })), 0, `delt udbrud, ${breakers.join(" ")}`);
    }
    // Undtagelsen "sat af og naesten hentet" er kun for en ordre. Uden en ordre gaelder "aldrig", saa laenge han er foran favoritterne.
    for (const betweenGap of [420, 600, 800]) {
      assert.equal(helpers(stretch({ ...o, between: ["A5"], betweenGap })), 0, `${betweenGap} sekunder efter udbruddet`);
      assert.ok(helpers(stretch({ ...o, between: ["A5"], betweenGap, jag: ["A"] })) > 0, "med en ordre maa holdet koere igen");
    }
    assert.ok(helpers(stretch({ ...o, between: ["A5"], betweenGap: 900 })) > 0, "han er bag favoritterne, saa holdet jager igen");
  }
});

test("#6912 Jag: er holdets egen rytter forrest i et senere angreb foran dagens udbrud, jager holdet heller ikke udbruddet lige bag ham (ejer 5/10, #6187)", () => {
  const run = (attacker: string, jag: string[]) => stretch({ deficits: { E1: 300 }, between: [attacker], betweenGap: -20, betweenAttacks: true, jag });
  const helpers = (r: ReturnType<typeof stretch>) => ["A2", "A3", "A4"].map((id) => r.paid(id));
  assert.ok(helpers(run("B5", ["A"]))[0] > 0, "ellers proever testen intet: en andens rytter foran stopper ikke ordren");
  assert.deepEqual(helpers(run("A5", ["A"])), [0, 0, 0]);
  assert.deepEqual(run("A5", ["A"]).events.filter((e) => e.type === "own_riders_ahead").map((e) => [e.params.team_id, e.params.rider_ids]), [["A", ["A5"]]]);
});

test("#6912 Jag: et senere angreb uden egne ryttere jages som foer, ogsaa naar ordren staar stille over for dagens udbrud", () => {
  const paid = (ownChase: boolean) => stretch({ breakers: ["A6", "E1", "G1", "H1"], between: ["C5"], betweenAttacks: true, jag: ["A"], ownChase }).paid("A2");
  assert.ok(paid(false) > 0, "ellers proever testen intet");
  assert.equal(paid(true), paid(false));
});

test("#6912 delt udbrud: filmen naevner holdets egen rytter, ogsaa naar en anden gruppe jager ham", () => {
  // Paa den sidste stigning: C5 jager A6 foran, og feltet med hold A er naermest den anden del, hvor holdet ingen har.
  const events = stretch({ from: 150, breakers: ["A6", "E1", "G1", "H1"], split: 10, between: ["C5"], betweenGap: 5, jag: ["A"] }).events;
  assert.deepEqual(events.filter((e) => e.type === "own_riders_ahead").map((e) => [e.params.team_id, e.params.group_id, e.params.rider_ids]), [["A", "breakaway-0", ["A6"]]]);
});

test("#6912: at foelge et hjul (#8828) giver stadig ingen linje om, at holdet ikke jager", () => {
  assert.deepEqual(stretch({ breakers: ["A6", "E1", "G1", "H1"], follower: "A6" }).events.filter((e) => e.type === "own_riders_ahead"), []);
});

test("#6912 Jag: rytteren mellem udbruddet og favoritterne maa stadig selv koere op til de forreste", () => {
  const alone = (ownChase: boolean) => stretch({ from: 140, between: ["A5"], betweenGap: 30, jag: ["A"], ownChase }).paid("A5");
  assert.ok(alone(false) > 0, "ellers proever testen intet");
  assert.equal(alone(true), alone(false));
});

test("#6912 Jag: koerer holdet forrest, siger filmen ikke samtidig, at det ikke jager", () => {
  // A6 er sat af de forreste og naesten hentet, saa ordren gaelder. Truer H1 kaptajnen, sidder A6 desuden paa hjul i sin gruppe.
  for (const deficits of [{}, { H1: 300 }] as Array<Record<string, number>>) for (const split of [160, 290]) {
    const o: Stretch6912Options = { split, breakers: ["E1", "F1", "A6", "H1"], deficits };
    const types = (r: ReturnType<typeof stretch>) => r.events.filter((e) => e.params.team_id === "A").map((e) => e.type).sort();
    assert.deepEqual(types(stretch({ ...o, jag: ["A"] })), ["front_chase_6912"], `${split} sekunder efter de forreste, ${JSON.stringify(deficits)}`);
    assert.ok(!types(stretch(o)).includes("front_chase_6912"), "uden en ordre gaar holdet aldrig selv i gang, saa laenge han er foran (ejer 23/12: nej, aldrig)");
    if (deficits.H1) assert.deepEqual(types(calm(o)), ["own_riders_ahead"], "koerer det ikke forrest, siger filmen stadig, at han sidder paa hjul");
  }
});

test("#6912 Jag: er holdets hjaelpere brugt, siger filmen ikke, at det er en egen rytter, der holder det tilbage", () => {
  // A6 er sat af de forreste, saa ordren gaelder.
  const told = (freshness: number) => stretch({ split: 160, breakers: ["E1", "F1", "A6", "H1"], jag: ["A"], fresh: Object.fromEntries(["A2", "A3", "A4", "A5"].map((id) => [id, freshness])) })
    .events.filter((e) => e.params.team_id === "A").map((e) => e.type);
  assert.deepEqual(told(1), ["front_chase_6912"], "ellers proever testen intet");
  assert.deepEqual(told(T.minFreshness - 0.01), []);
});

test("#6912 Jag: er udbruddet koert forbi af favoritterne, siger filmen ikke, at holdet har egne ryttere foran", () => {
  const lines = (o: Stretch6912Options) => stretch({ jag: ["A"], ...o }).events.filter((e) => e.type === "own_riders_ahead");
  assert.equal(lines({ between: ["A5"], betweenGap: 30 }).length, 1, "ellers proever testen intet");
  for (const gap of [-30, -300]) for (const breakers of [undefined, ["A6", "F1", "G1", "H1"]]) assert.deepEqual(lines({ gap, breakers }), [], `${-gap} sekunder bag favoritterne`);
  // Heller ikke naar ryttere bag udbruddet, ogsaa holdets egne, stadig koerer efter det.
  const behind: Stretch6912Options = { breakers: ["A6", "F1", "G1", "H1"], late: ["A", "C"].flatMap((t) => [2, 3, 4, 5].map((n) => `${t}${n}`)), lateGap: 400 };
  assert.equal(lines({ ...behind, gap: 30 }).length, 1, "ellers proever testen intet");
  for (const gap of [-30, -300]) assert.deepEqual(lines({ ...behind, gap }), [], `${-gap} sekunder bag favoritterne, med ryttere bagved`);
  // Men er egen rytter i et senere angreb foran favoritterne, er han foran, og linjen kommer som foer.
  assert.deepEqual(lines({ gap: -60, between: ["A5"], betweenGap: -200, betweenAttacks: true }).map((e) => e.params.rider_ids), [["A5"]]);
});

test("#6912 Jag: er gruppen med holdets egen rytter koert forbi af favoritterne, siger filmen ikke, at han er foran, heller ikke naar andre udbrydere er det", () => {
  // Et senere angreb er forrest, saa ingen hold koerer forrest. Udbruddet er delt, A6 er i den bageste del, og holdets hjaelpere er bag den.
  const lines = (o: Stretch6912Options) => stretch({ gap: 60, split: 90, breakers: ["F1", "G1", "A6", "H1"], between: ["C5"], betweenGap: -20, betweenAttacks: true, late: ["A2", "A3", "A4", "A5", "C2", "C3", "C4"], lateGap: 400, jag: ["A"], ...o })
    .events.filter((e) => e.type === "own_riders_ahead").map((e) => [e.params.team_id, e.params.group_id, e.params.rider_ids]);
  assert.deepEqual(lines({ split: 40 }), [["A", "breakaway-9", ["A6"]]], "ellers proever testen intet: her er han stadig foran favoritterne");
  assert.deepEqual(lines({}), []);
  // Har holdet ogsaa en rytter i den forreste del, er han foran, og linjen naevner ham.
  assert.deepEqual(lines({ breakers: ["A7", "G1", "A6", "H1"], late: ["A1", "A2", "A3", "A4", "A5"] }), [["A", "breakaway-0", ["A7"]]]);
  // Det samme gaelder et senere angreb, som favoritterne er koert forbi.
  const attack = (betweenGap: number) => lines({ gap: -60, split: undefined, breakers: undefined, between: ["A5"], betweenGap, late: ["A2", "A3", "A4", "C2", "C3", "C4"] });
  assert.deepEqual(attack(-80), [["A", "between-0", ["A5"]]], "ellers proever testen intet: her er han stadig foran favoritterne");
  assert.deepEqual(attack(-20), []);
  // Med kontakten slukket er linjen som i dag.
  assert.deepEqual(lines({ off: true }), [["A", "breakaway-9", ["A6"]]]);
});

test("#6912 Jag: er udbruddet koert forbi af favoritterne, jager holdet det ikke, og det mister heller ikke sin plads", () => {
  const ceiling = s5V3RealisticLeadCeilingSeconds("mountain", true);
  const o: Stretch6912Options = { from: 30, gap: -60, late: ["C", "D"].flatMap((t) => [1, 2, 3, 4, 5].map((n) => `${t}${n}`)), lateGap: ceiling + 20 };
  const lead = (r: ReturnType<typeof stretch>) => r.behind! + r.gap; // til gruppen bag udbruddet
  const free = calm(o);
  assert.ok(lead(free) > ceiling, "ellers proever testen intet");
  for (const jag of [["A"], []]) {
    const r = stretch({ ...o, jag });
    assert.equal(lead(r), lead(free), `${jag.length} hold paa Jag`);
    assert.deepEqual(r.workers, free.workers);
  }
});

test("#6912 en egen rytter lige bag de forreste: holdet gaar heller ikke selv i gang og holder ikke afstanden, men et andet hold goer", () => {
  const teams = (r: ReturnType<typeof stretch>) => [...new Set(r.field.filter((id) => r.paid(id) > 0).map((id) => id[0]))];
  for (const [what, o] of Object.entries({ "selv i gang": {}, "selv i gang i endagsloeb": { oneDay: true }, "holder afstanden": { gap: 900, ownChase: false } } as Record<string, StretchOptions>)) {
    const [first] = teams(stretch(o)), [other] = teams(stretch({ ...o, split: 10, breakers: ["E1", "F1", `${first}6`, "H1"] }));
    assert.ok(first && other, `${what}: ellers proever testen intet`);
    assert.notEqual(other, first, what);
  }
});

test("#6912 delt udbrud: jager et hold, faar ingen af delene mere plads, end feltet ellers giver", () => {
  const ceiling = s5V3RealisticLeadCeilingSeconds("mountain", true);
  for (const from of [30, 40]) {
    const o = { from, gap: ceiling - 40, split: 10 }, free = calm(o);
    assert.ok(Math.min(free.gap, free.gapBack!) > ceiling, "ellers proever testen intet");
    for (const jag of [["A"], []]) {
      const chased = stretch({ ...o, jag });
      assert.ok(Math.max(chased.gap, chased.gapBack!) < ceiling, `fra ${from} km, ${jag.length} hold paa Jag: ${chased.gap} og ${chased.gapBack}`);
    }
  }
});

/** Dem i feltet, der betaler, fordi et hold er gaaet selv i gang. */
const startedThemselves = (o: Stretch6912Options) => {
  const r = stretch(o), without = calm(o);
  return r.field.filter((id) => r.paid(id) > without.paid(id));
};

test("#6912 selv i gang: uden ordrer koerer ét hold forrest, i etapeloeb og endagsloeb, og én frisk hjaelper bliver hos kaptajnen (ejer 23/12)", () => {
  for (const [race, oneDay] of RACES) {
    assert.ok(stretch({ oneDay }).gap < calm({ oneDay }).gap, race);
    const riding = startedThemselves({ oneDay });
    assert.equal(new Set(riding.map((id) => id[0])).size, 1, `${race}: kun ét hold`);
    assert.deepEqual(riding.map((id) => id.slice(1)), oneDay ? ["3", "4", "5"] : ["3"], `${race}: aldrig kaptajnen, og i et etapeloeb kun én hjaelper`);
  }
});

test("#6912 selv i gang: ryttere mellem udbruddet og favoritterne aendrer ikke, hvilket hold det bliver", () => {
  for (const [race, oneDay] of RACES) {
    const team = (between: string[]) => [...new Set(startedThemselves({ oneDay, between }).map((id) => id[0]))];
    const alone = team([]);
    assert.equal(alone.length, 1, "ellers proever testen intet");
    for (const between of [["C5"], ["C1"], ["C5", "D5"]]) assert.deepEqual(team(between), alone, `${race}: ${between.join(" og ")}`);
  }
});

test("#6912 endagsloeb: koerer et hold selv forrest, siger filmen ikke samtidig, at det ikke jager", () => {
  // En hjaelper er med i et senere angreb lige foran feltet. Hold A ville ellers selv gaa i gang, men goer det aldrig med sin egen rytter foran.
  const told = (rider: string, ownChase?: boolean) => stretch({ oneDay: true, automatic: ["A", "B", "C", "D"], between: [rider], betweenGap: 250, betweenAttacks: true, ownChase })
    .events.filter((e) => e.type === "front_chase_6912" || e.type === "own_riders_ahead").map((e) => [e.params.team_id, e.type]).sort();
  assert.deepEqual(told("A5", false), [["A", "own_riders_ahead"]], "ellers proever testen intet");
  assert.deepEqual(told("A5").filter(([team]) => team === "A"), [["A", "own_riders_ahead"]]);
  assert.deepEqual(told("B5"), [["A", "front_chase_6912"], ["B", "own_riders_ahead"]], "B koerer ikke forrest, saa linjen er sand");
});

test("#6912 etapeloeb: koerer et hold paa Jag forrest, faar det ikke linjen, naar en rytter i angrebet truer dets kaptajn, og uden en ordre koerer det ikke", () => {
  // B2 er taet paa i klassementet og med i et senere angreb sammen med A5. A reagerer ikke paa ham, fordi A5 er med.
  const told = (ownChase: boolean, jag: string[] = []) => stretch({ between: ["A5", "B2"], betweenGap: 250, betweenAttacks: true, deficits: { B2: 90 }, ownChase, jag })
    .events.filter((e) => e.params.team_id === "A").map((e) => e.type).sort();
  assert.deepEqual(told(false), ["own_riders_ahead"], "ellers proever testen intet");
  assert.deepEqual(told(true), ["own_riders_ahead"]);
  assert.deepEqual(told(true, ["A"]), ["front_chase_6912"]);
});

test("#6912 hentet: holdet, der koerte forrest, staar som et af dem, der hentede udbruddet", () => {
  const caught = (o: Parameters<typeof stretch>[0]) => {
    const { events } = stretch({ oneDay: true, ...o });
    return { front: events.some((e) => e.type === "front_chase_6912" && e.params.team_id === "A"), by: events.filter((e) => e.type === "breakaway_caught").map((e) => [e.params.chase_group_id, e.params.chasing_team_ids]) };
  };
  assert.deepEqual(caught({ gap: 3, ownChase: false }), { front: false, by: [] }, "ellers proever testen intet");
  assert.deepEqual(caught({ gap: 3 }).by, [["peloton-0", ["A"]]]);
  // Henter en gruppe foran favoritterne udbruddet, var det ikke holdet, der koerte bagved, som gjorde det.
  assert.deepEqual(caught({ gap: 60, from: 140, between: ["B2", "C2"], betweenGap: 3 }), { front: true, by: [["between-0", undefined]] });
  // Holdet koerer mod dagens udbrud. Rulles dets egen rytter i et senere angreb op imens, har det ikke jaget ham.
  assert.deepEqual(caught({ gap: 250, between: ["A5"], betweenGap: 246, betweenAttacks: true, jag: ["A"] }), { front: true, by: [["peloton-0", undefined]] });
});

test("#6912 selv i gang: jager et hold paa Jag mindst saa staerkt, venter de andre hold", () => {
  for (const [race, oneDay] of RACES) {
    const paying = (jag: string[]) => { const r = stretch({ oneDay, jag }); return [...new Set(r.field.filter((id) => r.paid(id) > 0).map((id) => id[0]))]; };
    assert.ok(paying([]).length === 1 && paying([])[0] !== "D", `${race}: ellers proever testen intet`);
    assert.deepEqual(paying(["D"]), ["D"], race);
  }
});

test("#6912 selv i gang: en ordre om Jag goer aldrig jagten svagere (ejer 27/10: ingen forvaerring)", () => {
  const tired = T.minFreshness - 0.01;
  for (const [race, oneDay] of RACES) {
    const without = stretch({ oneDay }).gap;
    for (const fresh of [{}, { D5: tired }, { D4: tired, D5: tired }, { D3: tired, D4: tired, D5: tired }, { D2: 0.7, D3: 0.7, D4: 0.7, D5: 0.7 }] as Array<Record<string, number>>) {
      const gap = stretch({ oneDay, jag: ["D"], fresh }).gap;
      assert.ok(gap <= without + 1e-9, `${race}, ${JSON.stringify(fresh)}: ${gap} mod ${without} uden en ordre`);
    }
  }
});

// ── Gennem hele motoren ─────────────────────────────────────────────────────

test("#6912 Jag er en del af reglerne bag kontakten, i etapeloeb og endagsloeb", () => {
  for (const status of ["standings", "one_day"]) {
    const parts = breakawayHold6912For({ rules_revision: "s5_profiles_v3", breakaway_hold_6912: true, route: { profile_type: "mountain" }, gc_context: { status } } as unknown as StageInput).breakawayHold6912;
    assert.equal(parts?.ownChase, true, status);
  }
});

const isLeader = (role: string) => role === "captain" || role === "co_captain" || role === "sprint_captain";
/** Koer etapen, og find udbrydernes hold, forspringet ved foden af den sidste stigning (til gruppen med flest kaptajner) og vinderen. */
function ride(options: HoldRunOptions) {
  const input = holdStageInput6912(options), output = runHoldStage6912(options);
  const teamOf = new Map(input.startlist.map((r) => [r.rider_id, r.team_id as string])), roleOf = new Map(input.startlist.map((r) => [r.rider_id, r.role as string]));
  const footKm = input.route.segments[finalClimbStartIndex(input.route.segments)].from_km;
  const foot = output.groupSnapshots!.filter((s) => s.km <= footKm + 1e-6).at(-1)!;
  const captains = (ids: readonly string[]) => ids.filter((id) => isLeader(roleOf.get(id)!)).length;
  const favourites = foot.groups.filter((g) => g.kind !== "breakaway").sort((a, b) => captains(b.rider_ids) - captains(a.rider_ids) || a.gap_seconds - b.gap_seconds)[0];
  const breakRiders = new Set(output.timeline.events.filter((e) => e.type === "breakaway_formed").flatMap((e) => e.params!.rider_ids as string[]));
  const winner = [...output.results].sort((a, b) => a.rank - b.rank)[0].rider_id;
  return { output, gapAtFoot: favourites.gap_seconds, breakTeams: new Set([...breakRiders].map((id) => teamOf.get(id)!)), breakWins: breakRiders.has(winner), breakAtFoot: foot.groups.some((g) => g.kind === "breakaway") };
}
const jag = (...ids: string[]) => ids.map((team_id) => ({ team_id, breakaway_stance: "chase" as const, riders: [] }));
const SEEDS = ["s0", "s1", "s2", "s3", "s4", "s5"];

test("#6912 motoren: ét hold paa Jag giver et mindre forspring ved foden, ogsaa naar et andet hold holder afstanden", () => {
  for (const seed of SEEDS) {
    const without = ride({ seed }), calmer = ride({ seed, hold: NO_FRONT_CHASE_6912 });
    assert.ok(without.breakAtFoot && calmer.breakAtFoot, `${seed}: ellers proever testen intet`);
    assert.ok(without.gapAtFoot < calmer.gapAtFoot, `${seed}: uden ordrer gaar ét hold selv i gang`);
    for (const team of TEAMS_6912.filter((id) => !without.breakTeams.has(id)).slice(0, 2)) {
      const chased = ride({ seed, rows: jag(team) });
      assert.ok(chased.gapAtFoot < without.gapAtFoot, `${seed}, ${team}: ${chased.gapAtFoot} mod ${without.gapAtFoot}`);
    }
  }
});

test("#6912 motoren: to hold paa Jag henter mere end ét, og Jag giver aldrig udbruddet en sejr, det ellers ikke fik", () => {
  for (const profileType of ["mountain", "high_mountain"] as const) for (const seed of SEEDS) {
    const without = ride({ seed, profileType });
    const free = TEAMS_6912.filter((id) => !without.breakTeams.has(id));
    const one = ride({ seed, profileType, rows: jag(free[0]) }), two = ride({ seed, profileType, rows: jag(...free.slice(0, 2)) }), all = ride({ seed, profileType, rows: jag(...free) });
    if (free.length > 1 && profileType === "mountain") assert.ok(two.gapAtFoot < one.gapAtFoot, `${seed}: ${two.gapAtFoot} mod ${one.gapAtFoot}`);
    for (const chased of [one, two, all]) assert.ok(!chased.breakWins || without.breakWins, `${profileType} ${seed}: Jag gav udbruddet sejren`);
  }
});

test("#6912 motoren: Jag giver aldrig udbruddet mere plads, heller ikke naar klassementsholdene passer paa en udbryder", () => {
  let watched = 0;
  for (const seed of SEEDS) {
    const breakers = runHoldStage6912({ seed }).timeline.events.find((e) => e.type === "breakaway_formed")!.params!.rider_ids as string[];
    // Den foerste udbryder ligger taet nok paa i klassementet til, at feltet kun taaler et vist forspring.
    const near = (input: StageInput): StageInput => {
      const gc = input.gc_context;
      if (gc?.status !== "standings") throw new Error("etapeloeb uden klassement");
      const standings = gc.standings.map((r) => (r.rider_id === breakers[0] ? { ...r, gap_seconds: 800 } : r)).sort((a, b) => a.gap_seconds - b.gap_seconds).map((r, i) => ({ ...r, rank: i + 1 }));
      return { ...input, gc_context: { ...gc, standings } };
    };
    const run = (rows: HoldRunOptions["rows"]) => {
      const input = near(holdStageInput6912({ seed, rows })), output = simulateStageV4(input);
      const footKm = input.route.segments[finalClimbStartIndex(input.route.segments)].from_km;
      return { output, teamOf: new Map(input.startlist.map((r) => [r.rider_id, r.team_id as string])), lead: output.groupSnapshots!.filter((s) => s.km <= footKm + 1e-6).map((s) => s.groups.find((g) => g.kind !== "breakaway")!.gap_seconds) };
    };
    const without = run([]);
    if (without.output.timeline.events.some((e) => e.type === "gc_reaction")) watched++;
    const ahead = new Set(breakers.map((id) => without.teamOf.get(id)));
    for (const team of TEAMS_6912.filter((id) => !ahead.has(id))) {
      const chased = run(jag(team));
      assert.ok(Math.max(...chased.lead) < Math.max(...without.lead) + 10, `${seed}, ${team}: ${Math.max(...chased.lead)} mod ${Math.max(...without.lead)}`);
    }
  }
  assert.ok(watched > 0, "ellers proever testen intet");
});

test("#6912 motoren: uden ordrer koerer der aldrig to hold forrest paa samme tid (ejer 23/12: ét hold)", () => {
  let chases = 0;
  for (const [race, oneDay] of RACES) for (const profileType of ["mountain", "high_mountain"] as const) for (const seed of SEEDS) {
    const spans = runHoldStage6912({ seed, profileType, oneDay }).timeline.events.filter((e) => e.type === "front_chase_6912" && e.params!.phase === "end")
      .map((e) => [Number(e.params!.from_km), Number(e.params!.to_km)] as const).sort((a, b) => a[0] - b[0]);
    chases += spans.length;
    for (const [i, [from]] of spans.entries()) assert.ok(i === 0 || from >= spans[i - 1][1] - 1e-6, `${race}, ${profileType} ${seed}: ${JSON.stringify(spans)}`);
  }
  assert.ok(chases > 0, "ellers proever testen intet");
});

test("#6912 motoren: et hold med en rytter i udbruddet jager det ikke, heller ikke paa Jag", () => {
  for (const seed of SEEDS) {
    const without = ride({ seed });
    const team = [...without.breakTeams].sort()[0];
    assert.equal(ride({ seed, rows: jag(team) }).gapAtFoot, without.gapAtFoot, `${seed}, ${team}`);
  }
});

test("#6912 motoren: uden ordrer bliver forspringet mindre, i etapeloeb og endagsloeb, og reglen giver aldrig udbruddet en sejr (ejer 27/10: ingen forvaerring)", () => {
  for (const [race, oneDay] of RACES) {
    const before = { ...NO_FRONT_CHASE_6912, assess: !oneDay };
    const runs = (["mountain", "high_mountain"] as const).flatMap((profileType) => SEEDS.map((seed) => ({ name: `${race}, ${profileType} ${seed}`, now: ride({ seed, profileType, oneDay }), was: ride({ seed, profileType, oneDay, hold: before }) })));
    for (const { name, now, was } of runs) assert.ok(!now.breakWins || was.breakWins, `${name}: reglen gav udbruddet sejren`);
    // Hjaelperne bliver traette af at koere, saa et udbrud, feltet alligevel henter, kan holde et par km laengere.
    assert.ok(runs.filter(({ now, was }) => now.gapAtFoot < was.gapAtFoot).length > runs.length / 2, `${race}: mindre forspring ved foden i de fleste`);
  }
});
