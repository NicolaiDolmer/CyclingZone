import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SCREEN_WORDS, buildYouthSeatNotice, seatRuleProblem, youthTeamsAtRisk, type SquadAtRisk } from "./youthSeatNotice8931.ts";
import type { YouthSeasonState } from "./youthSeasonState8931.ts";

// Fødselsår, der holder rytteren i samme trup i sæson 7 (2015 er 17 år, 2012 er 20).
const BORN = { junior: "2015-06-01", u23: "2012-06-01" };
interface Squad { squad: "junior" | "u23"; stay: number; expire: number }
function state(teams: Array<{ id: string; ai?: boolean; seat?: boolean; frozen?: boolean; squads: Squad[]; trainOnly?: string[] }>): YouthSeasonState {
  return {
    today: "2026-12-23", activeSeason: 6, targetSeason: 7, seasonNumberById: new Map(), standings: [], injuredIds: new Set(), leavingIds: new Set(),
    pools: [{ id: 1, index: 0, squad: "junior" }, { id: 2, index: 0, squad: "u23" }],
    teams: teams.map((t) => ({
      id: t.id, is_ai: t.ai === true, is_frozen: t.frozen === true,
      junior_league_division_id: t.seat === false ? null : 1, u23_league_division_id: t.seat === false ? null : 2,
    })),
    trainOnly: new Set(teams.flatMap((t) => (t.trainOnly ?? []).map((s) => `${t.id}|${s}`))),
    riders: teams.flatMap((t) => t.squads.flatMap(({ squad, stay, expire }) => Array.from({ length: stay + expire }, (_, i) => ({
      id: `${t.id}-${squad}-${i}`, team_id: t.id, squad, birthdate: BORN[squad], is_retired: false, pending_team_id: null, contract_end_season: i < stay ? 8 : 6,
    })))),
  } as unknown as YouthSeasonState;
}
const both = (junior: [number, number], u23: [number, number]): Squad[] => [
  { squad: "junior", stay: junior[0], expire: junior[1] }, { squad: "u23", stay: u23[0], expire: u23[1] },
];

test("kun managerhold med plads, der står til at miste den, og én post pr. hold", () => {
  const found = youthTeamsAtRisk(state([
    { id: "ok", squads: both([6, 0], [7, 2]) },
    { id: "begge", squads: both([3, 5], [2, 1]) },
    { id: "kun-traening", squads: both([6, 0], [8, 0]), trainOnly: ["u23"] },
    { id: "computer", ai: true, squads: both([0, 0], [0, 0]) },
    { id: "uden-plads", seat: false, squads: both([0, 0], [0, 0]) },
    { id: "frosset", frozen: true, squads: both([0, 0], [0, 0]) },
  ]));
  assert.deepEqual(found, [
    { teamId: "begge", squads: [{ squad: "junior", riders: 3, expiring: 5, trainOnly: false }, { squad: "u23", riders: 2, expiring: 1, trainOnly: false }] },
    { teamId: "kun-traening", squads: [{ squad: "u23", riders: 8, expiring: 0, trainOnly: true }] },
  ]);
});

interface Rider { squad: string; age: number; end: number; team?: string; to?: string; leaving?: boolean }
/** Holdet "mit" har plads i begge løb. Alderen er den, spilleren ser nu. */
function mine(riders: Rider[]): YouthSeasonState {
  const base = state([{ id: "mit", squads: [] }, { id: "andet", squads: [], seat: false }]);
  return {
    ...base,
    leavingIds: new Set(riders.flatMap((r, i) => (r.leaving ? [`r${i}`] : []))),
    riders: riders.map((r, i) => ({
      id: `r${i}`, team_id: r.team ?? "mit", squad: r.squad, birthdate: `${2031 - r.age}-06-01`, is_retired: false,
      pending_team_id: r.to ?? null, contract_end_season: r.end,
    })),
  } as unknown as YouthSeasonState;
}
const many = (n: number, rider: Rider) => Array.from({ length: n }, () => rider);
const atRisk = (riders: Rider[]) => Object.fromEntries((youthTeamsAtRisk(mine(riders))[0]?.squads ?? []).map((s) => [s.squad, [s.riders, s.expiring]]));

test("kun kontrakter, der redder truppen, tæller: ryttere, der skifter trup, regnes hvor de kører i sæson 7", () => {
  // Kontrakter viser 8 udløb i juniortruppen i dag. Kun de 5 på 17 år er juniorer i sæson 7.
  const juniors = [...many(3, { squad: "junior", age: 17, end: 8 }), ...many(5, { squad: "junior", age: 17, end: 6 }), ...many(3, { squad: "junior", age: 18, end: 6 })];
  assert.deepEqual(atRisk(juniors), { junior: [3, 5], u23: [0, 3] });
  // En 22-årig er senior i sæson 7, og seniortruppens unge tæller først, når de er flyttet.
  assert.deepEqual(atRisk([
    ...many(6, { squad: "junior", age: 17, end: 8 }), ...many(2, { squad: "u23", age: 20, end: 7 }), { squad: "u23", age: 21, end: 6 },
    ...many(4, { squad: "u23", age: 22, end: 6 }), ...many(4, { squad: "senior", age: 20, end: 6 }), ...many(4, { squad: "senior", age: 20, end: 8 }),
  ]), { u23: [2, 1] });
  // En 17-årig på U23-holdet tæller som U23, men er ikke nævnt i teksten, så han er ikke talt som en af dem, der kan forlænges.
  assert.deepEqual(atRisk([...many(6, { squad: "junior", age: 17, end: 8 }), { squad: "u23", age: 17, end: 8 }, { squad: "u23", age: 17, end: 6 }]), { u23: [1, 0] });
});

test("en købt rytter på vej tæller hos køberen, og en solgt eller frigivet rytter tæller ikke", () => {
  const five = many(5, { squad: "junior", age: 16, end: 8 }), u23 = many(6, { squad: "u23", age: 20, end: 8 });
  const incoming: Rider = { squad: "junior", age: 16, end: 8, team: "andet", to: "mit" };
  assert.deepEqual(atRisk([...u23, ...five, incoming]), {});
  assert.deepEqual(atRisk([...u23, ...five, { ...incoming, end: 6 }]), { junior: [5, 0] });
  assert.deepEqual(atRisk([...u23, ...five, { squad: "junior", age: 16, end: 8, to: "andet" }]), { junior: [5, 0] });
  assert.deepEqual(atRisk([...u23, ...five, { squad: "junior", age: 16, end: 8, leaving: true }]), { junior: [5, 0] });
});

test("beskeden sendes kun, når reglen om Train only er inde", () => {
  assert.equal(seatRuleProblem(), null);
  assert.match(seatRuleProblem((() => ({ managersKept: ["prøve"] })) as never) ?? "", /#9768/);
});

test("efter skiftet er beskeden for sent på den", () => {
  assert.throws(() => youthTeamsAtRisk({ ...state([]), activeSeason: 7 }), /for sent/);
});

const line = (risk: Partial<SquadAtRisk>, language: string | null) => (
  buildYouthSeatNotice([{ squad: "junior", riders: 6, expiring: 0, trainOnly: false, ...risk }], language).message.split("\n\n")[1]);

test("teksten er den, ejeren får vist", () => {
  const cases: Array<[Partial<SquadAtRisk>, string, string]> = [
    [{ riders: 3, expiring: 5 },
      "Junior: you will have 3 riders, because 5 contracts expire for riders aged 17 or younger on your Junior team. Extend at least 3 of them under Contracts on My Team.",
      "Junior: du får 3 ryttere, fordi 5 kontrakter udløber for ryttere på højst 17 år på dit Juniorhold. Forlæng mindst 3 af dem under Kontrakter på Mit Hold."],
    [{ riders: 0, expiring: 6 },
      "Junior: you will have no riders, because 6 contracts expire for riders aged 17 or younger on your Junior team. Extend all of them under Contracts on My Team.",
      "Junior: du får ingen ryttere, fordi 6 kontrakter udløber for ryttere på højst 17 år på dit Juniorhold. Forlæng dem alle under Kontrakter på Mit Hold."],
    [{ riders: 5, expiring: 1 },
      "Junior: you will have 5 riders, because 1 contract expires for a rider aged 17 or younger on your Junior team. Extend it under Contracts on My Team.",
      "Junior: du får 5 ryttere, fordi 1 kontrakt udløber for en rytter på højst 17 år på dit Juniorhold. Forlæng den under Kontrakter på Mit Hold."],
    [{ riders: 2, expiring: 1 },
      "Junior: you will have 2 riders, so you need 4 more. 1 contract expires for a rider aged 17 or younger on your Junior team, and you can extend it under Contracts on My Team. You can also sign riders aged 17 or younger. If their contract expires at the end of season 6, extend it too. Riders of that age on your senior squad only count once you move them to your Junior team with Move squad.",
      "Junior: du får 2 ryttere, så du mangler 4. 1 kontrakt udløber for en rytter på højst 17 år på dit Juniorhold, og du kan forlænge den under Kontrakter på Mit Hold. Du kan også hente ryttere på højst 17 år. Udløber kontrakten efter sæson 6, skal du også forlænge den. Ryttere i den alder på din seniortrup tæller først med, når du flytter dem til dit Juniorhold med Flyt trup."],
    [{ squad: "u23", riders: 1 },
      "U23: you will have 1 rider, so you need 5 more. You can sign riders aged 18 to 21. If their contract expires at the end of season 6, extend it too. Riders of that age on your senior squad only count once you move them to your U23 team with Move squad.",
      "U23: du får 1 rytter, så du mangler 5. Du kan hente ryttere på 18 til 21 år. Udløber kontrakten efter sæson 6, skal du også forlænge den. Ryttere i den alder på din seniortrup tæller først med, når du flytter dem til dit U23-hold med Flyt trup."],
    [{ squad: "u23", riders: 8, trainOnly: true },
      "U23: your team is set to Train only. Open U23 team and set Races to Enter races.",
      "U23: dit hold står på Kun træning. Åbn U23-hold, og sæt Løb til Kør løb."],
    [{ riders: 4, trainOnly: true },
      "Junior: you will have 4 riders, so you need 2 more. You can sign riders aged 17 or younger. If their contract expires at the end of season 6, extend it too. Riders of that age on your senior squad only count once you move them to your Junior team with Move squad. Your team is also set to Train only. Open Junior team and set Races to Enter races.",
      "Junior: du får 4 ryttere, så du mangler 2. Du kan hente ryttere på højst 17 år. Udløber kontrakten efter sæson 6, skal du også forlænge den. Ryttere i den alder på din seniortrup tæller først med, når du flytter dem til dit Juniorhold med Flyt trup. Dit hold står også på Kun træning. Åbn Juniorhold, og sæt Løb til Kør løb."],
  ];
  for (const [risk, en, da] of cases) {
    assert.equal(line(risk, "en"), en);
    assert.equal(line(risk, "da"), da);
  }
});

test("titlen nævner de ramte trupper, og hvert sprog får sin egen tekst", () => {
  const junior: SquadAtRisk = { squad: "junior", riders: 0, expiring: 0, trainOnly: false }, u23: SquadAtRisk = { ...junior, squad: "u23" };
  assert.equal(buildYouthSeatNotice([junior], "da").title, "Du er ved at miste din plads i juniorløbene");
  assert.equal(buildYouthSeatNotice([u23], "da").title, "Du er ved at miste din plads i U23-løbene");
  assert.equal(buildYouthSeatNotice([junior, u23], "da").title, "Du er ved at miste din plads i junior- og U23-løbene");
  for (const language of [null, "en", "de", "toString"]) {
    assert.equal(buildYouthSeatNotice([junior, u23], language).title, "You are about to lose your place in the junior and U23 races");
  }
  assert.equal(new Set(["en", "da", "fr", "es", "nl"].map((l) => buildYouthSeatNotice([junior], l).message)).size, 5);
});

const LANGUAGES = ["en", "da", "fr", "es", "nl"] as const;
test("ordene er dem, spilleren ser på skærmen, på alle fem sprog", () => {
  for (const language of LANGUAGES) {
    const file = (name: string) => JSON.parse(readFileSync(new URL(`../../frontend/public/locales/${language}/${name}.json`, import.meta.url), "utf8"));
    const nav = file("common").nav.item, optOut = file("squad").optOut, rider = file("rider");
    assert.deepEqual(SCREEN_WORDS[language], {
      myTeam: nav.team, contracts: file("team").tabs.contracts, junior: nav.juniorTeam, u23: nav.u23Team,
      races: optOut.label, enterRaces: optOut.enter, trainOnly: optOut.trainOnly, moveSquad: (rider.manage ?? rider.actions.manage).move.button,
    }, language);
  }
});

test("alle udgaver af linjen er hele sætninger med de rigtige tal og ord på alle fem sprog", () => {
  for (const language of LANGUAGES) for (const squad of ["junior", "u23"] as const) for (let riders = 0; riders <= 7; riders += 1) for (let expiring = 0; expiring <= 8; expiring += 1) for (const trainOnly of [false, true]) {
    if (riders >= 6 && !trainOnly) continue;
    const words = SCREEN_WORDS[language], parts = buildYouthSeatNotice([{ squad, riders, expiring, trainOnly }], language).message.split("\n\n");
    const [intro, text, deadline] = parts, missing = 6 - riders, where = `${language} ${squad} ${riders}/${expiring}/${trainOnly}: ${text}`;
    assert.equal(parts.length, 3);
    assert.ok(intro.includes(words.enterRaces) && /26/.test(deadline) && /17/.test(deadline), where);
    assert.doesNotMatch(parts.join(" "), /—|undefined|NaN|null| {2}|\.\./, where);
    assert.equal(text.includes(words.trainOnly), trainOnly, where);
    assert.equal(text.includes(words.contracts), missing > 0 && expiring > 0, where);
    assert.equal(text.includes(words.moveSquad), missing > 0 && expiring < missing, where);
    if (missing > 0 && expiring > 0) assert.ok(text.includes(String(expiring)), where);
    if (missing > 0 && expiring < missing) assert.ok(text.includes(String(missing)), where);
  }
});
