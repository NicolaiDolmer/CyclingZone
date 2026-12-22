import test from "node:test";
import assert from "node:assert/strict";
import { buildYouthSeatNotice, youthTeamsAtRisk, type SquadAtRisk } from "./youthSeatNotice8931.ts";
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

test("efter skiftet er beskeden for sent på den", () => {
  assert.throws(() => youthTeamsAtRisk({ ...state([]), activeSeason: 7 }), /for sent/);
});

const line = (risk: Partial<SquadAtRisk>, language: string | null) => (
  buildYouthSeatNotice([{ squad: "junior", riders: 6, expiring: 0, trainOnly: false, ...risk }], language).message.split("\n\n")[1]);

test("teksten er den, ejeren får vist", () => {
  const cases: Array<[Partial<SquadAtRisk>, string, string]> = [
    [{ riders: 3, expiring: 5 },
      "Junior: you will have 3 riders, because 5 contracts expire. Extend at least 3 of them under Contracts on My Team.",
      "Junior: du får 3 ryttere, fordi 5 kontrakter udløber. Forlæng mindst 3 af dem under Kontrakter på Mit Hold."],
    [{ riders: 0, expiring: 6 },
      "Junior: you will have no riders, because 6 contracts expire. Extend all of them under Contracts on My Team.",
      "Junior: du får ingen ryttere, fordi 6 kontrakter udløber. Forlæng dem alle under Kontrakter på Mit Hold."],
    [{ riders: 5, expiring: 1 },
      "Junior: you will have 5 riders, because 1 contract expires. Extend it under Contracts on My Team.",
      "Junior: du får 5 ryttere, fordi 1 kontrakt udløber. Forlæng den under Kontrakter på Mit Hold."],
    [{ riders: 2, expiring: 1 },
      "Junior: you will have 2 riders, so you need 4 more. 1 contract expires, and you can extend it under Contracts on My Team. You can also sign riders who are 18 or younger next season.",
      "Junior: du får 2 ryttere, så du mangler 4. 1 kontrakt udløber, og du kan forlænge den under Kontrakter på Mit Hold. Du kan også hente ryttere, der er højst 18 år næste sæson."],
    [{ squad: "u23", riders: 1 },
      "U23: you will have 1 rider, so you need 5 more. You can sign riders who are 22 or younger next season.",
      "U23: du får 1 rytter, så du mangler 5. Du kan hente ryttere, der er højst 22 år næste sæson."],
    [{ squad: "u23", riders: 8, trainOnly: true },
      "U23: your team is set to Train only. Open your U23 team and set Races to Enter races.",
      "U23: dit hold står på Kun træning. Åbn dit U23-hold, og sæt Løb til Kør løb."],
    [{ riders: 4, trainOnly: true },
      "Junior: you will have 4 riders, so you need 2 more. You can sign riders who are 18 or younger next season. Your team is also set to Train only, so set Races to Enter races.",
      "Junior: du får 4 ryttere, så du mangler 2. Du kan hente ryttere, der er højst 18 år næste sæson. Dit hold står også på Kun træning, så sæt Løb til Kør løb."],
  ];
  for (const [risk, en, da] of cases) {
    assert.equal(line(risk, "en"), en);
    assert.equal(line(risk, "da"), da);
  }
});

test("titlen nævner de ramte trupper, og andre sprog end dansk får engelsk", () => {
  const junior: SquadAtRisk = { squad: "junior", riders: 0, expiring: 0, trainOnly: false }, u23: SquadAtRisk = { ...junior, squad: "u23" };
  assert.equal(buildYouthSeatNotice([junior], "da").title, "Du er ved at miste din plads i juniorløbene");
  assert.equal(buildYouthSeatNotice([u23], "da").title, "Du er ved at miste din plads i U23-løbene");
  assert.equal(buildYouthSeatNotice([junior, u23], "da").title, "Du er ved at miste din plads i junior- og U23-løbene");
  for (const language of [null, "en", "fr", "nl"]) {
    assert.equal(buildYouthSeatNotice([junior, u23], language).title, "You are about to lose your place in the junior and U23 races");
  }
  const { message } = buildYouthSeatNotice([junior, u23], "en");
  assert.equal(message.split("\n\n").length, 4);
  assert.doesNotMatch(message + buildYouthSeatNotice([junior, u23], "da").message, /—|undefined|NaN/);
});
