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
    { teamId: "begge", squads: [{ squad: "junior", riders: 3, expiring: 5, trainOnly: false, aged: false, onJunior: false }, { squad: "u23", riders: 2, expiring: 1, trainOnly: false, aged: false, onJunior: false }] },
    { teamId: "kun-traening", squads: [{ squad: "u23", riders: 8, expiring: 0, trainOnly: true, aged: false, onJunior: false }] },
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

test("alderen nævnes kun, når holdets egen side viser andre ryttere end dem, der tæller", () => {
  const flags = (riders: Rider[]) => Object.fromEntries((youthTeamsAtRisk(mine(riders))[0]?.squads ?? []).map((s) => [s.squad, [s.aged, s.onJunior]]));
  const u23 = many(6, { squad: "u23", age: 20, end: 8 }), junior: Rider = { squad: "junior", age: 17, end: 6 };
  assert.deepEqual(flags([...u23, ...many(6, junior)]), { junior: [false, false] });
  // En 18-årig på Juniorhold tæller ikke som junior, men til U23, også hvis hans kontrakt løber videre.
  assert.deepEqual(flags([junior, { ...junior, age: 18, end: 8 }]), { junior: [true, false], u23: [true, true] });
  assert.deepEqual(flags([...many(6, { ...junior, end: 8 }), { squad: "u23", age: 22, end: 6 }]), { u23: [true, false] });
  // Rigtig alder på en trup, der ikke tæller: forlænger holdet dem, mister det stadig pladsen.
  assert.deepEqual(flags([...u23, junior, { squad: "senior", age: 17, end: 6 }]), { junior: [true, false] });
  assert.deepEqual(flags([...u23, junior, { squad: "u23", age: 17, end: 6 }]), { junior: [true, false] });
  assert.deepEqual(flags([...many(6, { ...junior, end: 8 }), { squad: "u23", age: 20, end: 6 }, { squad: "senior", age: 20, end: 6 }]), { u23: [true, false] });
  // En solgt rytter og en, der stopper, er ikke holdets længere.
  assert.deepEqual(flags([...u23, { ...junior, age: 18, to: "andet" }, { ...junior, age: 18, leaving: true }]), { junior: [false, false] });
});

const risk = (extra: Partial<SquadAtRisk>): SquadAtRisk => ({ squad: "junior", riders: 6, expiring: 0, trainOnly: false, aged: false, onJunior: false, ...extra });
const text = (extra: Partial<SquadAtRisk>, language: string | null) => buildYouthSeatNotice([risk(extra)], language).message;

test("teksten er den, ejeren har sagt ja til, ordret", () => {
  assert.equal(buildYouthSeatNotice([risk({ riders: 0 }), risk({ squad: "u23", riders: 2 })], "da").message, `Du kan nå det indtil lørdag 26. december kl. 17. Ellers får andre hold pladserne i sæson 7.

Juniorløb: Du skal have mindst 6 juniorer, der er højst 17 år nu. Du har ingen tilbage efter sæsonskiftet. Hent mindst 6 nye.

U23-løb: Du skal have mindst 6 ryttere, der er 18 til 21 år nu. Du har kun 2 tilbage efter sæsonskiftet. Hent mindst 4 nye.

Hver rytter skal have en kontrakt, der rækker ud over sæson 6. Unge ryttere på din seniortrup tæller først med, når du flytter dem ned med Flyt trup.

Vil du kun træne, skal du ikke gøre noget.`);
});

test("de øvrige udgaver har samme afsnit, og kun dem, der gælder holdet", () => {
  const advice = {
    en: "Every rider needs a contract that runs past season 6. Young riders on your senior squad only count once you move them down with Move squad.",
    da: "Hver rytter skal have en kontrakt, der rækker ud over sæson 6. Unge ryttere på din seniortrup tæller først med, når du flytter dem ned med Flyt trup.",
  };
  const cases: Array<[Partial<SquadAtRisk>, string, string, boolean]> = [
    [{ riders: 3, expiring: 5 },
      "Junior races: You need at least 6 juniors. You will only have 3 left after the season change, because 5 contracts expire. Extend at least 3 of them under Contracts on My Team.",
      "Juniorløb: Du skal have mindst 6 juniorer. Du har kun 3 tilbage efter sæsonskiftet, fordi 5 kontrakter udløber. Forlæng mindst 3 af dem under Kontrakter på Mit Hold.", false],
    [{ riders: 0, expiring: 6, aged: true },
      "Junior races: You need at least 6 juniors who are 17 or younger now. You will have none left after the season change, because 6 contracts expire. Extend all 6 riders of that age from your Junior team under Contracts on My Team.",
      "Juniorløb: Du skal have mindst 6 juniorer, der er højst 17 år nu. Du har ingen tilbage efter sæsonskiftet, fordi 6 kontrakter udløber. Forlæng alle 6 ryttere i den alder fra dit Juniorhold under Kontrakter på Mit Hold.", false],
    [{ riders: 5, expiring: 1 },
      "Junior races: You need at least 6 juniors. You will only have 5 left after the season change, because 1 contract expires. Extend it under Contracts on My Team.",
      "Juniorløb: Du skal have mindst 6 juniorer. Du har kun 5 tilbage efter sæsonskiftet, fordi 1 kontrakt udløber. Forlæng den under Kontrakter på Mit Hold.", false],
    [{ squad: "u23", riders: 4, expiring: 3, aged: true, onJunior: true },
      "U23 races: You need at least 6 U23 riders who are 18 to 21 now. You will only have 4 left after the season change, because 3 contracts expire. Extend at least 2 riders of that age from your U23 team or Junior team under Contracts on My Team.",
      "U23-løb: Du skal have mindst 6 ryttere, der er 18 til 21 år nu. Du har kun 4 tilbage efter sæsonskiftet, fordi 3 kontrakter udløber. Forlæng mindst 2 ryttere i den alder fra dit U23-hold eller Juniorhold under Kontrakter på Mit Hold.", false],
    [{ riders: 1, expiring: 2 },
      "Junior races: You need at least 6 juniors who are 17 or younger now. You will only have 1 left after the season change, because 2 contracts expire. Extend both riders of that age from your Junior team under Contracts on My Team and sign at least 3 new juniors.",
      "Juniorløb: Du skal have mindst 6 juniorer, der er højst 17 år nu. Du har kun 1 tilbage efter sæsonskiftet, fordi 2 kontrakter udløber. Forlæng begge ryttere i den alder fra dit Juniorhold under Kontrakter på Mit Hold, og hent mindst 3 nye.", true],
    [{ squad: "u23", riders: 5 },
      "U23 races: You need at least 6 U23 riders who are 18 to 21 now. You will only have 5 left after the season change. Sign at least 1 new U23 rider.",
      "U23-løb: Du skal have mindst 6 ryttere, der er 18 til 21 år nu. Du har kun 5 tilbage efter sæsonskiftet. Hent mindst 1 ny.", true],
    [{ squad: "u23", riders: 8, expiring: 2, trainOnly: true, aged: true, onJunior: true },
      "U23 races: Your team must be set to Enter races. It is set to Train only now. Open U23 team and set Races to Enter races.",
      "U23-løb: Dit hold skal stå på Kør løb. Nu står det på Kun træning. Åbn U23-hold, og sæt Løb til Kør løb.", false],
    [{ riders: 4, expiring: 4, trainOnly: true },
      "Junior races: You need at least 6 juniors. You will only have 4 left after the season change, because 4 contracts expire. Extend at least 2 of them under Contracts on My Team. Your team is also set to Train only, so open Junior team and set Races to Enter races.",
      "Juniorløb: Du skal have mindst 6 juniorer. Du har kun 4 tilbage efter sæsonskiftet, fordi 4 kontrakter udløber. Forlæng mindst 2 af dem under Kontrakter på Mit Hold. Dit hold står også på Kun træning, så åbn Juniorhold, og sæt Løb til Kør løb.", false],
  ];
  for (const [extra, en, da, signing] of cases) {
    assert.deepEqual(text(extra, "en").split("\n\n"), ["You have until Saturday 26 December at 17:00 Danish time. Otherwise, another team gets the place in season 7.", en, ...(signing ? [advice.en] : []), "If you only want to train, you don't need to do anything."]);
    assert.deepEqual(text(extra, "da").split("\n\n"), ["Du kan nå det indtil lørdag 26. december kl. 17. Ellers får et andet hold pladsen i sæson 7.", da, ...(signing ? [advice.da] : []), "Vil du kun træne, skal du ikke gøre noget."]);
  }
});

test("mangler kun den ene af to trupper ryttere, står rådene der stadig én gang", () => {
  const paragraphs = buildYouthSeatNotice([risk({ riders: 0 }), risk({ squad: "u23", riders: 8, trainOnly: true })], "en").message.split("\n\n");
  assert.equal(paragraphs.length, 5);
  assert.equal(paragraphs[0], "You have until Saturday 26 December at 17:00 Danish time. Otherwise, other teams get the places in season 7.");
  assert.equal(paragraphs.filter((p) => p.includes("Move squad")).length, 1);
});

test("fristen og truppernes afsnit er rigtige på alle fem sprog", () => {
  const expected = {
    en: ["17:00 Danish time. Otherwise, another team gets the place in season 7.", "17:00 Danish time. Otherwise, other teams get the places in season 7.", "Junior races: ", "U23 races: "],
    da: ["kl. 17. Ellers får et andet hold pladsen i sæson 7.", "kl. 17. Ellers får andre hold pladserne i sæson 7.", "Juniorløb: ", "U23-løb: "],
    fr: ["17 h, heure danoise. Sinon, une autre équipe prend la place en saison 7.", "17 h, heure danoise. Sinon, d'autres équipes prennent les places en saison 7.", "Courses juniors\u00a0: ", "Courses U23\u00a0: "],
    es: ["17:00, hora danesa. Si no, la plaza será para otro equipo en la temporada 7.", "17:00, hora danesa. Si no, las plazas serán para otros equipos en la temporada 7.", "Carreras júnior: ", "Carreras sub-23: "],
    nl: ["17.00 uur Deense tijd. Anders krijgt een ander team de plaats in seizoen 7.", "17.00 uur Deense tijd. Anders krijgen andere teams de plaatsen in seizoen 7.", "Juniorenkoersen: ", "U23-koersen: "],
  };
  const junior = risk({ riders: 0 }), u23 = risk({ squad: "u23", riders: 0 });
  for (const [language, [one, both, juniorRaces, u23Races]] of Object.entries(expected)) {
    const single = buildYouthSeatNotice([u23], language).message.split("\n\n"), double = buildYouthSeatNotice([junior, u23], language).message.split("\n\n");
    assert.ok(single[0].endsWith(one) && double[0].endsWith(both), `${language}: ${single[0]} / ${double[0]}`);
    assert.ok(single[1].startsWith(u23Races) && double[1].startsWith(juniorRaces) && double[2].startsWith(u23Races), language);
  }
});

test("titlen nævner de ramte trupper, og hvert sprog får sin egen tekst", () => {
  const junior = risk({ riders: 0 }), u23 = risk({ squad: "u23", riders: 0 });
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

test("alle udgaver er hele sætninger med de rigtige tal og ord på alle fem sprog", () => {
  const flags = [false, true];
  for (const language of LANGUAGES) for (const squad of ["junior", "u23"] as const) for (let riders = 0; riders <= 7; riders += 1) for (let expiring = 0; expiring <= 8; expiring += 1)
    for (const trainOnly of flags) for (const aged of flags) for (const both of flags) {
      if (riders >= 6 && !trainOnly) continue;
      const words = SCREEN_WORDS[language], one = risk({ squad, riders, expiring, trainOnly, aged, onJunior: aged && squad === "u23" });
      const message = both ? buildYouthSeatNotice([one, risk({ squad: "u23", riders: 6, trainOnly: true })], language).message : buildYouthSeatNotice([one], language).message;
      const paragraphs = message.split("\n\n"), body = paragraphs[1], missing = 6 - riders, toSign = Math.max(0, missing - expiring), where = `${language} ${squad} ${riders}/${expiring}/${trainOnly}: ${message}`;
      assert.doesNotMatch(message, /—|undefined|NaN|null| {2}|\.\.|,\.|,,| ,|[^\n]\n[^\n]/, where);
      assert.equal(paragraphs.length, 3 + Number(both) + Number(toSign > 0), where);
      for (const sentence of message.split(/(?<=\.)\s+(?=\p{Lu})/u)) assert.match(sentence, /^\p{Lu}.*\.$/su, where);
      // Fristen står præcis én gang, også når begge trupper er ramt.
      assert.equal(message.match(/\b26\b/g)?.length, 1, where);
      assert.match(paragraphs[0], /\b26\b/, where);
      assert.equal(body.includes(words.trainOnly), trainOnly, where);
      assert.equal(body.includes(words.contracts), missing > 0 && expiring > 0, where);
      assert.equal(message.includes(words.moveSquad), toSign > 0, where);
      // Alderen (17 eller 21) står der altid, når holdet skal hente ryttere eller kunne forlænge de forkerte.
      assert.equal((squad === "junior" ? /17 (or younger|år nu|ans ou|años o|jaar of)/ : /\b21\b/).test(body), missing > 0 && (aged || toSign > 0), where);
      if (missing > 0 && riders > 0) assert.match(body, new RegExp(`\\b${riders}\\b`), where);
      if (missing > 0 && expiring > 0) assert.match(body, new RegExp(`\\b${expiring}\\b`), where);
      // Nævnes alderen ved en forlængelse, nævnes truppen også: Kontrakter viser alle trupper, også seniortruppen.
      if (missing > 0 && expiring > 0 && (aged || toSign > 0)) assert.ok(body.includes(words[squad]) && (!one.onJunior || body.includes(words.junior)), where);
      if (toSign > 0) assert.match(body, new RegExp(`\\b${toSign}\\b`), where);
    }
});
