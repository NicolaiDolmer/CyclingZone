// #7884: dommer-scenarierne D1-D17 (docs/superpowers/specs/2026-11-26-7884-taktik-klager-og-angreb-paa-stigning.md,
// afsnit 5). Hvert scenarie fejler uden sin regel.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as stagePlan from "./stagePlan.ts";
import {
  LONG_ATTACK_7884_ENGINE_READY,
  LONG_ATTACK_7884_FLAG_KEY,
  attackPlaces7884,
  attackRouteFingerprint7884,
  effectivePlan7884,
  evaluateLongAttack7884Flag,
  placeForTrigger7884,
  planWithoutLongAttack7884,
  validateLongAttackLegs7884,
  validateStagePlan7884,
  PLACE_KINDS_7884,
  PLACE_TASKS_7884,
  attackPlacesView7884,
  longAttack7884OpenForRace,
  longAttackStorage7884,
  normalizeStagePlan7884,
  placeFacts7884,
  placeLabel7884,
  planHasLongAttack7884,
  routeFingerprintError7884,
} from "./tacticAttackTrigger7884.js";
import * as stagePlanApi from "./stagePlanApi.js";
import { stagePlanOrderFromRow } from "./stagePlanEngine.ts";

const MOUNTAIN = {
  distance_km: 175,
  profile_type: "high_mountain",
  climbs: [
    { name: "Côte de Brévin", category: "2", crest_km: 66, length_km: 8 },
    { name: "Col du Larzac", category: "1", crest_km: 128, length_km: 9 },
    { name: "Mont Aigu", category: "HC", crest_km: 175, length_km: 15, summit_finish: true },
  ],
};
const route = (raw) => stagePlan.stagePlanRouteFromRaw(raw);
const keys = (places) => places.map((p) => p.key);

// ── Stedlisten ──────────────────────────────────────────────────────────────

test("D1: alle kategoriserede stigninger i rutens raekkefoelge, ogsaa den midterste", () => {
  const places = attackPlaces7884(MOUNTAIN);
  assert.deepEqual(keys(places), ["climb:0", "climb:1", "climb:2", "finale"]);
  assert.deepEqual(places.map((p) => p.name), ["Côte de Brévin", "Col du Larzac", "Mont Aigu", null]);
  // Rodaarsagen til K1: de tre faste rutedele i dag viser kun den foerste og den sidste.
  assert.ok(places.some((p) => p.name === "Col du Larzac"));
});

test("D2: maalstigningen ved topankomst er et sted (den mangler paa planens liste i dag)", () => {
  const places = attackPlaces7884(MOUNTAIN);
  const summit = places.find((p) => p.key === "climb:2");
  assert.equal(summit.summit_finish, true);
  assert.equal(route(MOUNTAIN).climbs.some((c) => c.index === 2), false);
});

test("D3: Finalen findes paa hver vejetape, ogsaa uden stigninger, og begynder ved planens sidste km", () => {
  const flat = attackPlaces7884({ distance_km: 160, profile_type: "flat", climbs: [] });
  assert.deepEqual(keys(flat), ["finale"]);
  assert.equal(flat[0].foot_km, stagePlan.triggerKm({ at: "final_km" }, route({ distance_km: 160, profile_type: "flat", climbs: [] })));
});

test("D4: foden er toppen minus laengden, aldrig under 0; uden gyldig laengde er stigningen ikke et sted", () => {
  const places = attackPlaces7884({
    distance_km: 100,
    profile_type: "hilly",
    climbs: [
      { name: "kort start", category: "4", crest_km: 2, length_km: 5 },
      { name: "uden laengde", category: "3", crest_km: 40 },
      { name: "nul laengde", category: "3", crest_km: 50, length_km: 0 },
      { name: "normal", category: "2", crest_km: 70, length_km: 6 },
    ],
  });
  assert.deepEqual(keys(places), ["climb:0", "climb:3", "finale"]);
  assert.equal(places[0].foot_km, 0);
  assert.equal(places[1].foot_km, 64);
});

test("D5: ukategoriserede stigninger, toppe efter maal og tidskoersler giver ingen steder", () => {
  const places = attackPlaces7884({
    distance_km: 100,
    profile_type: "hilly",
    climbs: [
      { name: "ukategoriseret", category: "", crest_km: 30, length_km: 3 },
      { name: "efter maal", category: "2", crest_km: 120, length_km: 3 },
      { name: "ved start", category: "2", crest_km: 0, length_km: 3 },
    ],
  });
  assert.deepEqual(keys(places), ["finale"]);
  for (const profile_type of ["itt", "itt_hilly", "ttt"]) {
    assert.deepEqual(attackPlaces7884({ ...MOUNTAIN, profile_type }), []);
  }
  assert.deepEqual(attackPlaces7884({ distance_km: 0, climbs: [] }), []);
  assert.deepEqual(attackPlaces7884(null), []);
});

test("D6: to stigninger med samme navn er to steder (index er noeglen, navnet en etiket)", () => {
  const places = attackPlaces7884({
    distance_km: 190,
    profile_type: "hilly",
    climbs: [
      { name: "Muur", category: "3", crest_km: 40, length_km: 3 },
      { name: "Muur", category: "3", crest_km: 95, length_km: 3 },
    ],
  });
  assert.deepEqual(keys(places), ["climb:0", "climb:1", "finale"]);
  assert.equal(placeForTrigger7884({ at: "climb_start", kom_index: 1 }, places).foot_km, 92);
});

test("D7: fingeraftrykket er stabilt for samme rute og skifter, naar et sted flytter, omdoebes eller forsvinder", () => {
  const fp = attackRouteFingerprint7884(attackPlaces7884(MOUNTAIN));
  assert.equal(attackRouteFingerprint7884(attackPlaces7884(structuredClone(MOUNTAIN))), fp);
  const moved = structuredClone(MOUNTAIN); moved.climbs[1].length_km = 10;
  const renamed = structuredClone(MOUNTAIN); renamed.climbs[1].name = "Col du Nouveau";
  const removed = structuredClone(MOUNTAIN); removed.climbs[1].category = "";
  for (const changed of [moved, renamed, removed]) assert.notEqual(attackRouteFingerprint7884(attackPlaces7884(changed)), fp);
});

// ── Ordren ──────────────────────────────────────────────────────────────────

const PLACES = attackPlaces7884(MOUNTAIN);
const R = route(MOUNTAIN);
const atClimb = (kom_index) => ({ at: "climb_start", kom_index });

test("D8: kun opgaven Angrib kan have et sted, og formen er eksakt", () => {
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "tempo", from: atClimb(1) }], "helper", R, PLACES), "long_attack_needs_attack_task");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 1, extra: 1 } }], "captain", R, PLACES), "long_attack_unknown_place");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: "1" } }], "captain", R, PLACES), "long_attack_unknown_place");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale", kom_index: 0 } }], "captain", R, PLACES), "long_attack_unknown_place");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }], "captain", R, PLACES), null);
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }], "captain", R, PLACES), null);
  // Foerste led har aldrig et skiftepunkt, heller ikke et sted (de gamle regler).
  assert.equal(validateStagePlan7884([{ task: "attack", from: atClimb(1) }], "captain", R, PLACES), "stage_plan_first_has_trigger");
});

test("D9: alle seks roller maa faa ordren, ogsaa hjaelperen og den delte kaptajn", () => {
  for (const role of ["captain", "co_captain", "sprint_captain", "helper", "hunter", "free_role"]) {
    const first = role === "helper" || role === "hunter" ? "shelter_leader" : "stay_sheltered";
    assert.equal(validateStagePlan7884([{ task: first }, { task: "attack", from: atClimb(0) }], role, R, PLACES), null, role);
  }
  // Den gamle top-ordre er stadig forbeholdt de gamle roller (gemte planer).
  assert.equal(stagePlan.validateStagePlanLegs([{ task: "shelter_leader" }, { task: "attack", from: { at: "kom", kom_index: 0 } }], "helper", R), "stage_plan_task_not_for_role");
  assert.equal(validateLongAttackLegs7884([{ task: "stay_sheltered" }], "manager", R, PLACES), "stage_plan_task_not_for_role");
});

test("D10: et ukendt sted afvises", () => {
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: atClimb(7) }], "captain", R, PLACES), "long_attack_unknown_place");
  const noFinale = PLACES.filter((p) => p.key !== "finale");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }], "captain", R, noFinale), "long_attack_unknown_place");
});

test("D11: kronologi paa tvaers af gamle og nye punkter", () => {
  // Fra foden af Larzac og derefter fra toppen af Brévin: baglaens.
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }, { task: "follow_moves", from: { at: "kom", kom_index: 0 } }], "captain", R, PLACES, { newPlan: true }), "stage_plan_not_chronological");
  // Toppen af Brévin, saa foden af Larzac, saa "sat": gyldig.
  assert.equal(validateStagePlan7884([{ task: "follow_moves" }, { task: "stay_sheltered", from: { at: "kom", kom_index: 0 } }, { task: "attack", from: atClimb(1) }], "captain", R, PLACES), null);
  // Finalen foer en stigningsfod, der ligger tidligere: baglaens.
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }, { task: "attack", from: atClimb(1) }], "captain", R, PLACES), "stage_plan_not_chronological");
  // Et angreb fra en fod ved km 0 er ikke et skift.
  const atZero = attackPlaces7884({ distance_km: 100, profile_type: "hilly", climbs: [{ name: "Start", category: "4", crest_km: 2, length_km: 5 }] });
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: atClimb(0) }], "captain", route({ distance_km: 100, profile_type: "hilly", climbs: [] }), atZero), "stage_plan_not_chronological");
});

test("D12: ét forsoeg pr. stigning, flere angreb paa samme etape er tilladt", () => {
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }, { task: "attack", from: atClimb(1) }], "captain", R, PLACES), "stage_plan_not_chronological");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "attack", from: atClimb(0) }, { task: "attack", from: atClimb(1) }], "captain", R, PLACES), null);
});

test("D13: den gamle top-ordre er ikke et valg i nye planer, men gemte planer laeses", () => {
  const old = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 1 } }];
  assert.equal(validateStagePlan7884(old, "captain", R, PLACES), "long_attack_top_attack_retired");
  assert.equal(validateStagePlan7884(old, "captain", R, PLACES, { newPlan: false }), null);
  assert.equal(effectivePlan7884({ flagValue: "on", legs: old }), old);
});

// ── Kontakten ───────────────────────────────────────────────────────────────

// ---- BEGIN CORPUS (identisk med generatoren koert mod merge-basen) ----
const CORPUS_ROUTES_7884 = [
  { distance_km: 175, profile_type: "high_mountain", climbs: [
    { name: "A", category: "2", crest_km: 66, length_km: 8 },
    { name: "B", category: "1", crest_km: 128, length_km: 9 },
    { name: "C", category: "HC", crest_km: 175, length_km: 15, summit_finish: true },
  ] },
  { distance_km: 190, profile_type: "hilly", climbs: [
    { name: "A", category: "3", crest_km: 40, length_km: 3 },
    { name: "A", category: "4", crest_km: 95, length_km: 2 },
    { name: null, category: "2", crest_km: 150, length_km: 5 },
    { name: "D", category: "1", crest_km: 182, length_km: 6 },
  ] },
  { distance_km: 160, profile_type: "flat", climbs: [] },
  { distance_km: 210, profile_type: "medium_mountain", climbs: [
    { name: "X", category: "1", crest_km: 120, length_km: 11 },
    { name: "Y", category: "HC", crest_km: 196, length_km: 14 },
  ] },
];

function corpusDigest7884(stagePlan, transform) {
  const hash = createHash("sha256");
  let count = 0;
  const roles = ["captain", "co_captain", "sprint_captain", "helper", "hunter", "free_role"];
  for (const raw of CORPUS_ROUTES_7884) {
    const route = stagePlan.stagePlanRouteFromRaw(raw);
    const triggers = [
      ...route.climbs.map((c) => ({ at: "kom", kom_index: c.index })),
      { at: "final_km" },
      { at: "dropped" },
    ];
    const tasks = stagePlan.STAGE_PLAN_TASKS;
    const chains = [];
    for (const t0 of tasks) {
      chains.push([{ task: t0 }]);
      for (const t1 of tasks) for (const f1 of triggers) {
        chains.push([{ task: t0 }, { task: t1, from: f1 }]);
        for (const t2 of tasks) for (const f2 of triggers) chains.push([{ task: t0 }, { task: t1, from: f1 }, { task: t2, from: f2 }]);
      }
    }
    for (const role of roles) {
      for (const sugg of [false, true]) {
        const s = stagePlan.suggestStagePlan({ role, route, teamHasSprintCaptain: sugg });
        hash.update(JSON.stringify(s === null ? null : stagePlan.normalizeStagePlanLegs(transform(s))));
        count += 1;
      }
      for (const legs of chains) {
        const err = stagePlan.validateStagePlanLegs(legs, role, route);
        hash.update(err === null ? JSON.stringify(stagePlan.normalizeStagePlanLegs(transform(legs))) : err);
        count += 1;
      }
    }
  }
  return { count, sha256: hash.digest("hex") };
}
// ---- END CORPUS ----

// Frosset: genereret af korpus-koden ovenfor mod MERGE-BASENS stagePlan.ts (f3702709a49d00cd8b96702a00292b8a3bcd473d),
// i et separat checkout, med identitet som transform. Genereres ALDRIG igen med den nye kode (#7587).
const FROZEN_BASE_DIGEST_7884 = { count: 760656, sha256: "f3cdf06910dfca1256ff853a788c5bc02b8902514eb6282df459e964cc08bee0" };

test("D14: slukket er bit-identisk: samme objekt, og korpus-digest = den frosne fra merge-basen", () => {
  let sameObject = true;
  const digest = corpusDigest7884(stagePlan, (legs) => {
    const out = effectivePlan7884({ flagValue: undefined, legs });
    if (out !== legs) sameObject = false;
    return out;
  });
  assert.deepEqual(digest, FROZEN_BASE_DIGEST_7884);
  assert.equal(sameObject, true);
  // Ogsaa med kontakten taendt, saa laenge motorens trin ikke findes.
  const on = corpusDigest7884(stagePlan, (legs) => effectivePlan7884({ flagValue: "on", legs }));
  assert.deepEqual(on, FROZEN_BASE_DIGEST_7884);
});

test("D15: slukket erstattes et angreb paa et sted af den forrige opgave; resultatet er altid gyldigt efter de gamle regler", () => {
  assert.deepEqual(
    planWithoutLongAttack7884([{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }, { task: "ride_in", from: { at: "dropped" } }]),
    [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "dropped" } }],
  );
  // To ens led i traek bliver til ét; det foerste beholder sit punkt.
  assert.deepEqual(
    planWithoutLongAttack7884([{ task: "follow_moves" }, { task: "attack", from: atClimb(1) }, { task: "follow_moves", from: { at: "final_km" } }]),
    [{ task: "follow_moves" }],
  );
  // Egenskab: hver plan der er gyldig med de nye steder, giver en gyldig plan efter de gamle regler.
  const tasks = stagePlan.STAGE_PLAN_TASKS;
  const triggers = [...PLACES.map((p) => p.trigger), ...R.climbs.map((c) => ({ at: "kom", kom_index: c.index })), { at: "final_km" }, { at: "dropped" }];
  let checked = 0;
  for (const role of ["captain", "co_captain", "sprint_captain", "helper", "hunter", "free_role"]) {
    for (const t0 of tasks) for (const t1 of tasks) for (const f1 of triggers) for (const t2 of tasks) for (const f2 of triggers) {
      const legs = [{ task: t0 }, { task: t1, from: f1 }, { task: t2, from: f2 }];
      if (validateStagePlan7884(legs, role, R, PLACES) !== null) continue;
      checked += 1;
      assert.equal(stagePlan.validateStagePlanLegs(planWithoutLongAttack7884(legs), role, R), null, JSON.stringify({ role, legs }));
    }
  }
  assert.ok(checked > 0);
});

test("D16: taendt foer motorens trin findes = som slukket; kun taendt OG klar koerer stederne", () => {
  // #8828 trin 3: motorens trin er tilsluttet (stagePlanEngine + startstemplet); kontakten er stadig slukket.
  assert.equal(LONG_ATTACK_7884_ENGINE_READY, false); // laast til trin 5/6/8 (29/11)
  const legs = [{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }];
  assert.deepEqual(effectivePlan7884({ flagValue: "on", legs, engineReady: false }), [{ task: "stay_sheltered" }]);
  assert.equal(effectivePlan7884({ flagValue: "on", legs, engineReady: true }), legs);
  assert.deepEqual(effectivePlan7884({ flagValue: "off", legs, engineReady: true }), [{ task: "stay_sheltered" }]);
});

test("D17: kun den eksakte vaerdi 'on' taender", () => {
  assert.equal(LONG_ATTACK_7884_FLAG_KEY, "long_attack_7884");
  assert.equal(evaluateLongAttack7884Flag("on"), true);
  for (const value of [undefined, null, "", "off", "beta", "ON", " on", true, 1, {}]) assert.equal(evaluateLongAttack7884Flag(value), false, String(value));
});

// ── #8828 trin 2: etiket, gem og laesning (dommer-scenarier D18-D27, skrevet foer koden) ──

test("D18: en stigning uden navn vises som kategori + km (toppens km); en navngiven ved navn; finalen for sig", () => {
  const places = attackPlaces7884({
    distance_km: 160, profile_type: "hilly",
    climbs: [
      { name: "", category: "3", crest_km: 87.4, length_km: 4 },
      { name: "Côte X", category: "2", crest_km: 120, length_km: 5 },
    ],
  });
  assert.deepEqual(places.map(placeLabel7884), [
    { key: "climbUnnamed", category: "3", km: 87, summit_finish: false },
    { key: "climb", name: "Côte X", summit_finish: false },
    { key: "finale", from_km: 150, to_go_km: 10 },
  ]);
  assert.deepEqual(PLACE_KINDS_7884, ["climb", "sector", "finale"]);
  assert.deepEqual(places.map((p) => p.kind), ["climb", "climb", "finale"]);
});

test("D19: fakta fra ruten: foden, antal stigninger efter, topankomst", () => {
  assert.deepEqual(PLACES.map((p) => placeFacts7884(p, PLACES)), [
    { foot_km: 58, climbs_after: 2, summit_finish: false, valley_after_km: 53, category: "2", length_km: 8 }, // #8828: dalen til naeste fod
    { foot_km: 119, climbs_after: 1, summit_finish: false, valley_after_km: 32, category: "1", length_km: 9 },
    { foot_km: 160, climbs_after: 0, summit_finish: true, valley_after_km: null, category: "HC", length_km: 15 },
    { foot_km: 165, climbs_after: 0, summit_finish: false, valley_after_km: null, category: null },
  ]);
  const view = attackPlacesView7884(MOUNTAIN);
  assert.equal(view.fingerprint, attackRouteFingerprint7884(PLACES));
  assert.deepEqual(view.places.map((p) => p.key), ["climb:0", "climb:1", "climb:2", "finale"]);
  assert.deepEqual(view.places.map((p) => p.foot_km), PLACES.map((p) => p.foot_km), "siden bygger planen med den noejagtige fod");
});

test("D20: den kanoniske form beholder stigningens index (de gamle regler ville tabe det)", () => {
  const legs = [{ task: "stay_sheltered", extra: 1 }, { task: "attack", from: { at: "climb_start", kom_index: 1 } }, { task: "attack", from: { at: "finale" } }];
  assert.deepEqual(normalizeStagePlan7884(legs), [{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }, { task: "attack", from: { at: "finale" } }]);
  // Uden de nye steder: praecis de gamle reglers form.
  const old = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 0 } }];
  assert.deepEqual(normalizeStagePlan7884(old), stagePlan.normalizeStagePlanLegs(old));
});

test("D21: gem baerer planen uden stederne ved siden af, fingeraftrykket og de gamle felter fra den", () => {
  const legs = [{ task: "breakaway" }, { task: "attack", from: atClimb(1) }, { task: "ride_in", from: { at: "dropped" } }];
  const row = longAttackStorage7884(legs, "fp", stagePlan.legacyOrderFromPlan);
  assert.deepEqual(row.plan, legs);
  assert.deepEqual(row.plan_no_long_attack, [{ task: "breakaway" }, { task: "ride_in", from: { at: "dropped" } }]);
  assert.equal(row.long_attack_route_7884, "fp");
  assert.deepEqual([row.effort, row.try_break, row.leadout], ["normal", true, false]);
  assert.equal("plan_no_hunt" in row, false);
  // Med troejejagt: planen uden jagt er ogsaa uden stederne.
  const hunt = longAttackStorage7884([{ task: "breakaway", hunt: "hunt_points" }, { task: "attack", from: { at: "finale" } }], "fp", stagePlan.legacyOrderFromPlan);
  assert.deepEqual(hunt.plan_no_hunt, [{ task: "breakaway" }]);
  assert.equal(planHasLongAttack7884(hunt.plan_no_hunt), false);
});

test("D22: gem med et andet fingeraftryk (ruten er aendret) afvises neutralt; planer uden steder roeres ikke", () => {
  const plan = [{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }];
  assert.equal(routeFingerprintError7884({ plan, long_attack_route_7884: "a" }, "a"), null);
  assert.equal(routeFingerprintError7884({ plan, long_attack_route_7884: "a" }, "b"), "long_attack_route_changed");
  assert.equal(routeFingerprintError7884({ plan }, "b"), "long_attack_route_changed");
  assert.equal(routeFingerprintError7884({ plan: [{ task: "stay_sheltered" }] }, "b"), null);
});

test("D23: API'et tager kun imod stederne med kontakten on, etapeplanens revision OG motorens trin", async () => {
  assert.equal(longAttack7884OpenForRace({ flagValue: "on", revisionOk: true, engineReady: false }), false); // motorens trin mangler
  assert.equal(longAttack7884OpenForRace({ flagValue: "on", revisionOk: true, engineReady: true }), true);
  assert.equal(longAttack7884OpenForRace({ flagValue: "on", revisionOk: false, engineReady: true }), false);
  assert.equal(longAttack7884OpenForRace({ flagValue: "off", revisionOk: true, engineReady: true }), false);
  // #8828 trin 3: med motorens trin afgoer loebets stempel (longAttack7884Flag.longAttack7884OpenForRaceStamped);
  // uden etapeplanens revision sker intet opslag.
  let asked = 0;
  const openForRace = async () => { asked += 1; return true; };
  const race = { engine_rules_revision: "s5_profiles_v3", stages_completed: 0 };
  // Laast 29/11 (LONG_ATTACK_7884_ENGINE_READY = false til trin 5/6/8): API'et er lukket uden opslag.
  assert.equal(await stagePlanApi.longAttack7884OpenForRaceApi({ supabase: null, race, openForRace }), LONG_ATTACK_7884_ENGINE_READY);
  assert.equal(await stagePlanApi.longAttack7884OpenForRaceApi({ supabase: null, race: { engine_rules_revision: "official_times_v5", stages_completed: 0 }, openForRace }), false);
  assert.equal(asked, LONG_ATTACK_7884_ENGINE_READY ? 1 : 0);
});

test("D24: med stederne aabne valideres og gemmes planen; et sted uden konteksten er et ukendt punkt som i dag", () => {
  const ctx = stagePlanApi.withLongAttack7884Context({ route: R, roleByRider: new Map([["r1", "helper"]]), hasRoute: true }, MOUNTAIN);
  const plan = [{ task: "shelter_leader" }, { task: "attack", from: atClimb(1) }];
  const rider = { rider_id: "r1", effort: "normal", try_break: false, leadout: false, plan, long_attack_route_7884: ctx.fingerprint7884 };
  assert.equal(stagePlanApi.validateRiderPlans([rider], ctx), null);
  assert.equal(stagePlanApi.validateRiderPlans([{ ...rider, long_attack_route_7884: "old" }], ctx), "long_attack_route_changed");
  const captain = { ...rider, plan: [{ task: "stay_sheltered" }, { task: "attack", from: atClimb(1) }] };
  assert.equal(stagePlanApi.validateRiderPlans([captain], { route: R, roleByRider: new Map([["r1", "captain"]]), hasRoute: true }), "stage_plan_unknown_trigger");
  const saved = stagePlanApi.withStagePlan({ rider_id: "r1", effort: "normal", try_break: false, leadout: false }, rider);
  assert.deepEqual(saved.plan_no_long_attack, [{ task: "shelter_leader" }]);
  assert.equal(saved.long_attack_route_7884, ctx.fingerprint7884);
  // Den gemte raekke kommer til motoren som planen uden stederne (motorens trin er ikke tilsluttet).
  const order = stagePlanOrderFromRow("t", { riders: [saved] }, "s5_profiles_v3", () => true);
  assert.deepEqual(order.params.riders[0].legs, [{ task: "shelter_leader" }]);
});

test("D25: 'holdet foerer fra' og 'km foer maal' kan saettes ind uden omskrivning (kun Angrib i dag)", () => {
  assert.deepEqual(PLACE_TASKS_7884, ["attack"]);
  assert.equal(validateLongAttackLegs7884([{ task: "shelter_leader" }, { task: "tempo", from: atClimb(1) }], "helper", R, PLACES), "long_attack_needs_attack_task");
});

// Frossen golden (#7587): korpusserne koeres mod MERGE-BASENS kode (079e9e9dd775bbe2db8e70cd742f94069c1c6ffd) i et
// separat checkout; digesterne genereres ALDRIG igen med den nye kode.
function rowCorpus8828() {
  const plans = [
    undefined, null, [], [{ task: "stay_sheltered" }],
    [{ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 1 } }],
    [{ task: "shelter_leader" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }, { task: "ride_in", from: { at: "dropped" } }],
    [{ task: "breakaway", hunt: "hunt_points" }, { task: "ride_for_result", from: { at: "dropped" } }],
    [{ task: "stay_sheltered" }, { task: "ride_for_result", from: { at: "final_km" } }],
    "not-an-array",
  ];
  const extras = [{}, { plan_no_hunt: [{ task: "breakaway" }] }, { locked: true }, { effort: "normal", try_break: false, leadout: true }];
  const rows = [undefined, { riders: "x" }, { riders: [] }, { riders: [null, 7, { rider_id: 5, plan: [] }] }];
  let n = 0;
  for (const plan of plans) for (const extra of extras) {
    n += 1;
    rows.push({ riders: [{ rider_id: `r${n}`, ...(plan === undefined ? {} : { plan }), ...extra }, { rider_id: `s${n}`, plan: plans[(n % (plans.length - 1)) + 1] }] });
  }
  return rows;
}
const FROZEN_ROW_DIGEST_8828 = { count: 80, sha256: "6e30fe1389084433f26a2411c3b23b39df023f7c2ab6e9151bd5853afb6d293c" };
const FROZEN_API_DIGEST_8828 = { count: 7776, sha256: "d5cada47d8f25e16dc2dc126d2ba38eaf8a33768275c2a3184acf072fb7eb232" };

test("D26: slukket faar motorens ordre-adapter praecis samme ordre som merge-basen (frossen digest)", () => {
  const hash = createHash("sha256");
  let count = 0;
  for (const rev of ["legacy", "s5_profiles_v3"]) {
    for (const row of rowCorpus8828()) {
      hash.update(JSON.stringify(stagePlanOrderFromRow("team-a", row, rev, (r) => r === "s5_profiles_v3")) ?? "undefined");
      hash.update("\n");
      count += 1;
    }
  }
  assert.deepEqual({ count, sha256: hash.digest("hex") }, FROZEN_ROW_DIGEST_8828);
});

test("D27: slukket validerer og gemmer API'et praecis som merge-basen, ogsaa naar en klient sender et sted (frossen digest)", () => {
  const RAW = {
    distance_km: 175, profile_type: "high_mountain",
    climbs: [
      { name: "A", category: "2", crest_km: 66, length_km: 8 },
      { name: "B", category: "1", crest_km: 128, length_km: 9 },
      { name: "C", category: "HC", crest_km: 175, length_km: 15, summit_finish: true },
    ],
  };
  const r = stagePlan.stagePlanRouteFromRaw(RAW);
  const triggers = [undefined, { at: "kom", kom_index: 0 }, { at: "kom", kom_index: 1 }, { at: "kom", kom_index: 2 }, { at: "final_km" }, { at: "dropped" },
    { at: "climb_start", kom_index: 0 }, { at: "climb_start", kom_index: 1 }, { at: "finale" }];
  const hash = createHash("sha256");
  let count = 0;
  for (const role of ["captain", "co_captain", "sprint_captain", "helper", "hunter", "free_role"]) for (const t0 of stagePlan.STAGE_PLAN_TASKS) for (const t1 of stagePlan.STAGE_PLAN_TASKS) for (const trig of triggers) {
    const plan = [{ task: t0 }, trig ? { task: t1, from: trig } : { task: t1 }];
    const rider = { rider_id: "r1", effort: "normal", try_break: false, leadout: false, plan };
    const err = stagePlanApi.validateRiderPlans([rider], { route: r, roleByRider: new Map([["r1", role]]), hasRoute: true });
    hash.update(String(err));
    if (err === null) hash.update(JSON.stringify(stagePlanApi.withStagePlan({ rider_id: "r1", effort: "normal", try_break: false, leadout: false }, rider)));
    hash.update("\n");
    count += 1;
  }
  assert.deepEqual({ count, sha256: hash.digest("hex") }, FROZEN_API_DIGEST_8828);
});

// ── Brosten og grus (ejer 31/12) ────────────────────────────────────────────

// Bakken foerst, saa brosten (Muur), brosten og bakke sammen (Bosberg), brosten foerst (Leberg), en bakke helt inde i et
// stykke (Molenhoek) og et stykke for sig selv. Segmenterne er skrevet som rutegeneratoren goer det: den foerste vinder.
const COBBLES = {
  distance_km: 200,
  profile_type: "cobbles",
  climbs: [
    { name: "Leberg", category: "4", crest_km: 120, length_km: 0.9 },
    { name: "Berendries", category: "3", crest_km: 131, length_km: 0.9 },
    { name: "Molenhoek", category: "4", crest_km: 150, length_km: 0.8 },
    { name: "Muur", category: "3", crest_km: 186, length_km: 1.1 },
    { name: "Bosberg", category: "4", crest_km: 190, length_km: 1 },
  ],
  sectors: [
    { kind: "cobbles", name: "Haaghoek", start_km: 112, length_km: 2 },
    { kind: "cobbles", name: "Leberg", start_km: 119, length_km: 0.9 },
    { kind: "gravel", name: "Paddestraat", start_km: 148, length_km: 2.4 },
    { kind: "cobbles", name: "Muur", start_km: 185, length_km: 1.1 },
    { kind: "cobbles", name: "Bosberg", start_km: 189, length_km: 1 },
  ],
  segments: [
    { kind: "flat", from_km: 0, to_km: 112 },
    { kind: "cobbles", from_km: 112, to_km: 114, sector_name: "Haaghoek", stars: 2 },
    { kind: "flat", from_km: 114, to_km: 119 },
    { kind: "cobbles", from_km: 119, to_km: 119.9, sector_name: "Leberg", stars: 1 },
    { kind: "climb", from_km: 119.9, to_km: 120, category: "4", avg_gradient: 6, top_elevation_m: 90 },
    { kind: "flat", from_km: 120, to_km: 130.1 },
    { kind: "climb", from_km: 130.1, to_km: 131, category: "3", avg_gradient: 7, top_elevation_m: 100 },
    { kind: "flat", from_km: 131, to_km: 148 },
    { kind: "cobbles", from_km: 148, to_km: 150.4, sector_name: "Paddestraat", stars: 5 },
    { kind: "flat", from_km: 150.4, to_km: 184.9 },
    { kind: "climb", from_km: 184.9, to_km: 186, category: "3", avg_gradient: 9, top_elevation_m: 110 },
    { kind: "cobbles", from_km: 186, to_km: 186.1, sector_name: "Muur", stars: 4 },
    { kind: "flat", from_km: 186.1, to_km: 189 },
    { kind: "climb", from_km: 189, to_km: 190, category: "4", avg_gradient: 6, top_elevation_m: 90 },
    { kind: "flat", from_km: 190, to_km: 200 },
  ],
};

test("D28: hvert stykke brosten og grus er et sted, og en bakke sammen med et stykke er ét sted", () => {
  const view = attackPlacesView7884(COBBLES);
  assert.deepEqual(view.places.map((p) => [p.key, p.label.name ?? null, p.foot_km]), [
    ["sector:0", "Haaghoek", 112],
    ["sector:1", "Leberg", 119],
    ["climb:1", "Berendries", 130.1],
    ["sector:2", "Paddestraat", 148],
    ["climb:3", "Muur", 184.9],
    ["climb:4", "Bosberg", 189],
    ["finale", null, 190],
  ]);
  assert.deepEqual(view.places[0].trigger, { at: "sector_start", sector_index: 0 });
  assert.deepEqual(view.places[3].label, { key: "sector", name: "Paddestraat", surface: "gravel" });
});

test("D29: stedet siger, hvad det er: laengde, haardhed, bakken i stykket og underlaget paa en bakke", () => {
  const facts = Object.fromEntries(attackPlacesView7884(COBBLES).places.map((p) => [p.key, p.facts]));
  assert.deepEqual(facts["sector:0"], { foot_km: 112, climbs_after: 5, summit_finish: false, valley_after_km: null, category: null, length_km: 2, stars: 2 });
  assert.equal(facts["sector:2"].climb_name, "Molenhoek");
  assert.equal(facts["sector:2"].climbs_after, 2, "bakken i stykket er ikke efter stykket");
  assert.equal(facts["climb:1"].length_km, 0.9);
  assert.equal("surface" in facts["climb:1"], false);
  assert.equal(facts["climb:3"].surface, "cobbles");
  assert.equal(facts["climb:1"].valley_after_km, 17, "naeste bakke begynder med stykket, den ligger i");
});

test("D30: uden gemte segmenter eller uden stykker er stederne som foer, og en tidskoersel har ingen", () => {
  const { segments: _segments, ...noSegments } = COBBLES;
  assert.deepEqual(keys(attackPlaces7884(noSegments)), ["climb:0", "climb:1", "climb:2", "climb:3", "climb:4", "finale"]);
  assert.deepEqual(keys(attackPlaces7884({ ...COBBLES, sectors: [] })), ["climb:0", "climb:1", "climb:2", "climb:3", "climb:4", "finale"]);
  assert.deepEqual(attackPlaces7884({ ...COBBLES, profile_type: "itt" }), []);
});

test("D31: en bjergvej, der begynder hvor stykket slutter, er sit eget sted, medmindre det er samme bakke", () => {
  const raw = (name) => ({
    distance_km: 100, profile_type: "gravel",
    climbs: [{ name, category: "1", crest_km: 60, length_km: 8 }],
    sectors: [{ kind: "gravel", name: "Sterrato", start_km: 50, length_km: 2 }],
    segments: [
      { kind: "flat", from_km: 0, to_km: 50 }, { kind: "cobbles", from_km: 50, to_km: 52, sector_name: "Sterrato", stars: 3 },
      { kind: "climb", from_km: 52, to_km: 60, category: "1", avg_gradient: 7, top_elevation_m: 900 }, { kind: "flat", from_km: 60, to_km: 100 },
    ],
  });
  assert.deepEqual(keys(attackPlaces7884(raw("Col"))), ["sector:0", "climb:0", "finale"]);
  assert.deepEqual(keys(attackPlaces7884(raw("Sterrato"))), ["sector:0", "finale"]);
});

test("D31b: et stykke og en bakke med samme navn lige efter hinanden er ét sted, men ikke langt fra hinanden", () => {
  const raw = (foot) => ({
    distance_km: 200, profile_type: "cobbles",
    climbs: [{ name: "Paterhelling", category: "4", crest_km: foot + 0.4, length_km: 0.4 }],
    sectors: [{ kind: "cobbles", name: "Paterhelling", start_km: 165, length_km: 0.4 }],
    segments: [
      { kind: "flat", from_km: 0, to_km: 165 }, { kind: "cobbles", from_km: 165, to_km: 165.4, sector_name: "Paterhelling", stars: 3 },
      { kind: "flat", from_km: 165.4, to_km: foot }, { kind: "climb", from_km: foot, to_km: foot + 0.4, category: "4", avg_gradient: 12, top_elevation_m: 80 },
      { kind: "flat", from_km: foot + 0.4, to_km: 200 },
    ],
  });
  assert.deepEqual(keys(attackPlaces7884(raw(165.6))), ["sector:0", "finale"]);
  assert.deepEqual(keys(attackPlaces7884(raw(170))), ["sector:0", "climb:0", "finale"]);
});

test("D32: et stykke kan vaelges, valideres og gemmes som en stigning, og en anden rute afvises", () => {
  const places = attackPlaces7884(COBBLES);
  const at = (sector_index, extra = {}) => [{ task: "stay_sheltered" }, { task: "attack", from: { at: "sector_start", sector_index, ...extra } }];
  assert.equal(validateStagePlan7884(at(0), "captain", route(COBBLES), places), null);
  assert.equal(validateStagePlan7884(at(3), "captain", route(COBBLES), places), "long_attack_unknown_place", "resten af stykket efter Muur er ikke et sted");
  assert.equal(validateStagePlan7884(at(0, { kom_index: 0 }), "captain", route(COBBLES), places), "long_attack_unknown_place");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, { task: "tempo", from: { at: "sector_start", sector_index: 0 } }], "helper", route(COBBLES), places), "long_attack_needs_attack_task");
  assert.equal(validateStagePlan7884([...at(2), { task: "attack", from: { at: "sector_start", sector_index: 0 } }], "captain", route(COBBLES), places), "stage_plan_not_chronological");
  const saved = longAttackStorage7884(at(2, {}), "fp", stagePlan.legacyOrderFromPlan);
  assert.deepEqual(saved.plan[1].from, { at: "sector_start", sector_index: 2 });
  assert.deepEqual(saved.plan_no_long_attack, [{ task: "stay_sheltered" }]);
  const longer = structuredClone(COBBLES);
  longer.segments[1].to_km = 115; longer.segments[2].from_km = 115;
  assert.notEqual(attackRouteFingerprint7884(places), attackRouteFingerprint7884(attackPlaces7884(longer)));
});

test("D33: API'et henter stykkerne og segmenterne, saa stederne naar frem", async () => {
  const selects = [];
  const supabase = { from: () => ({ select(columns) { selects.push(columns); return { eq: async () => ({ data: [{ stage_number: 1, ...COBBLES }], error: null }) }; } }) };
  const byStage = await stagePlanApi.loadLongAttack7884Places({ supabase, raceId: "r" });
  assert.equal(byStage[1].places[0].key, "sector:0");
  assert.match(selects[0], /sectors/);
  assert.match(selects[0], /segments/);
});

test("D34: en bakke, hvis fod ligger i et stykke, der ikke er et sted, er heller ikke et sted (motoren har den ikke)", () => {
  // Stykket begynder inde i den foerste bakke, saa resten af det er skjult. Den naeste bakke begynder i den rest.
  const raw = {
    distance_km: 100, profile_type: "cobbles",
    climbs: [{ name: "Foerste", category: "4", crest_km: 50, length_km: 2.1 }, { name: "Anden", category: "4", crest_km: 53, length_km: 1.5 }],
    sectors: [{ kind: "cobbles", name: "Stenvej", start_km: 49, length_km: 4.1 }],
    segments: [
      { kind: "flat", from_km: 0, to_km: 47.9 }, { kind: "climb", from_km: 47.9, to_km: 50, category: "4", avg_gradient: 6, top_elevation_m: 90 },
      { kind: "cobbles", from_km: 50, to_km: 53.1, sector_name: "Stenvej", stars: 3 }, { kind: "flat", from_km: 53.1, to_km: 100 },
    ],
  };
  assert.deepEqual(keys(attackPlaces7884(raw)), ["climb:0", "finale"]);
});

test("D35: et stykke fra km 0 eller uden raekke i `sectors` er ikke et sted", () => {
  const raw = (from, name) => ({
    distance_km: 100, profile_type: "cobbles", climbs: [], sectors: [{ kind: "cobbles", name: "Stenvej", start_km: from, length_km: 2 }],
    segments: [...(from > 0 ? [{ kind: "flat", from_km: 0, to_km: from }] : []), { kind: "cobbles", from_km: from, to_km: from + 2, sector_name: name, stars: 3 }, { kind: "flat", from_km: from + 2, to_km: 100 }],
  });
  assert.deepEqual(keys(attackPlaces7884(raw(40, "Stenvej"))), ["sector:0", "finale"]);
  assert.deepEqual(keys(attackPlaces7884(raw(0, "Stenvej"))), ["finale"]);
  assert.deepEqual(keys(attackPlaces7884(raw(40, "En anden vej"))), ["finale"]);
});

test("D36: underlaget er med i fingeraftrykket, og nummeret paa et stykke er et helt tal", () => {
  const places = attackPlaces7884(COBBLES), other = structuredClone(COBBLES);
  other.sectors[2].kind = "cobbles";
  assert.notEqual(attackRouteFingerprint7884(places), attackRouteFingerprint7884(attackPlaces7884(other)));
  for (const sector_index of ["0", 0.5, null]) {
    const legs = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "sector_start", sector_index } }];
    assert.equal(validateStagePlan7884(legs, "captain", route(COBBLES), places), "long_attack_unknown_place");
  }
});

test("D37: flere bakker i et stykke: den laengste giver navnet, og alle kan genkendes; underlaget naevnes kun ved mindst halvdelen", () => {
  const raw = structuredClone(COBBLES);
  raw.climbs.splice(2, 1, { name: "Kort", category: "4", crest_km: 148.6, length_km: 0.3 }, { name: "Lang", category: "4", crest_km: 150, length_km: 0.8 });
  const sector = attackPlacesView7884(raw).places.find((p) => p.key === "sector:2");
  assert.equal(sector.facts.climb_name, "Lang");
  assert.deepEqual(sector.climb_indexes, [2, 3]);
  const half = structuredClone(COBBLES);
  half.sectors[3] = { ...half.sectors[3], start_km: 185.6, length_km: 0.5 };
  assert.equal("surface" in attackPlacesView7884(half).places.find((p) => p.key === "climb:3").facts, false);
});

test("D38: begynder et stykke eller en stigning praecis ved de sidste 10 km, bliver opgaven der staaende og koeres bagefter", () => {
  const raw = {
    distance_km: 100, profile_type: "cobbles", climbs: [], sectors: [{ kind: "cobbles", name: "Stenvej", start_km: 90, length_km: 2 }],
    segments: [{ kind: "flat", from_km: 0, to_km: 90 }, { kind: "cobbles", from_km: 90, to_km: 92, sector_name: "Stenvej", stars: 3 }, { kind: "flat", from_km: 92, to_km: 100 }],
  };
  const places = attackPlaces7884(raw), attack = { task: "attack", from: { at: "sector_start", sector_index: 0 } }, last = { task: "ride_for_result", from: { at: "final_km" } };
  const check = (legs) => validateStagePlan7884([{ task: "stay_sheltered" }, ...legs], "captain", route(raw), places);
  assert.equal(check([attack, last]), null);
  assert.equal(check([last, attack]), "stage_plan_not_chronological", "opgaven kommer efter angrebet, aldrig foer");
  assert.equal(check([{ task: "attack", from: { at: "finale" } }, last]), "stage_plan_not_chronological", "angrebet paa de sidste 10 km holder til maal");
  assert.equal(check([attack, { task: "attack", from: { at: "finale" } }]), "stage_plan_not_chronological", "et forsoeg pr. sted");
});

test("D39: paa en nedkoersel mod maal begynder den sidste del dér, hvor motoren skifter: paa toppen eller ved naermeste graense", () => {
  const raw = (name, crest = 121) => ({
    distance_km: 140, profile_type: "high_mountain", sectors: [],
    climbs: [{ name: "Foerste", category: "1", crest_km: 60, length_km: 10, avg_gradient: 7 }, { name, category: "2", crest_km: crest, length_km: 8, avg_gradient: 8.4 }],
    segments: [{ kind: "flat", from_km: 0, to_km: 50 }, { kind: "climb", from_km: 50, to_km: 60, category: "1" }, { kind: "flat", from_km: 60, to_km: 113 }, { kind: "climb", from_km: 113, to_km: 121, category: "2" }, { kind: "descent", from_km: 121, to_km: 140 }],
  });
  // 10 km-graensen ligger i nedkoerslens foerste halvdel.
  const finale = (r) => attackPlacesView7884(r).places.at(-1);
  assert.deepEqual([finale(raw("Portet")).foot_km, finale(raw("Portet")).label], [121, { key: "finale", from_km: 121, to_go_km: 19, name: "Portet" }]);
  assert.deepEqual(finale(raw("Portet", 100)).label, { key: "finale", from_km: 121, to_go_km: 19 });
  assert.deepEqual(finale({ ...raw("Portet"), segments: null }).label, { key: "finale", from_km: 130, to_go_km: 10 });
  assert.equal(attackPlacesView7884(raw("Portet")).places[1].facts.valley_after_km, 19, "dalen efter sidste top gaar til maal");
  assert.equal(attackPlacesView7884(raw("Portet")).places[1].facts.gradient, 8.4);
  const places = attackPlaces7884(raw("Portet")), attack = { task: "attack", from: { at: "finale" } };
  const check = (legs) => validateStagePlan7884([{ task: "stay_sheltered" }, ...legs], "captain", route(raw("Portet")), places);
  assert.equal(check([attack]), null);
  assert.equal(check([attack, { task: "ride_for_result", from: { at: "final_km" } }]), "stage_plan_not_chronological", "angrebet holder til maal");
  assert.equal(check([{ task: "ride_for_result", from: { at: "final_km" } }, attack]), "stage_plan_not_chronological");
});

test("D40: foden har én decimal som paa ruten, saa en bakke praecis ved de sidste 10 km ikke faar angrebet afvist i motoren", () => {
  let floats = 0;
  for (let tenths = 10; tenths < 90; tenths++) {
    const length = tenths / 10, crest = Math.round((130.1 + length) * 10) / 10;
    if (crest - length !== 130.1) floats++;
    const [climb, finale] = attackPlaces7884({ distance_km: 140.1, profile_type: "hilly", climbs: [{ name: "A", category: "3", crest_km: crest, length_km: length }] });
    assert.deepEqual([climb.key, climb.foot_km, finale.foot_km], ["climb:0", 130.1, 130.1], `${crest} minus ${length}`);
  }
  assert.ok(floats > 0, "proeven rammer mindst en afrundingsfejl");
});

test("D41: begynder den sidste del senere end 10 km foer maal, tager angrebet stadig opgaven dér (motoren regner planen fra 10 km)", () => {
  const raw = { distance_km: 165, profile_type: "mountain", climbs: [{ name: "A", category: "1", crest_km: 140, length_km: 10 }], sectors: [],
    segments: [{ kind: "flat", from_km: 0, to_km: 130 }, { kind: "climb", from_km: 130, to_km: 140, category: "1" }, { kind: "descent", from_km: 140, to_km: 156 }, { kind: "flat", from_km: 156, to_km: 165 }] };
  const places = attackPlaces7884(raw), attack = { task: "attack", from: { at: "finale" } }, last = { task: "ride_for_result", from: { at: "final_km" } };
  assert.equal(places.at(-1).foot_km, 156, "stedet er dér, hvor motoren skifter");
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, attack], "captain", route(raw), places), null);
  assert.equal(validateStagePlan7884([{ task: "stay_sheltered" }, last, attack], "captain", route(raw), places), "stage_plan_not_chronological");
});

test("D42: gaar en nedkoersel saa langt mod maal, at motoren foerst skifter i maal, er den sidste del ikke et sted", () => {
  const raw = { distance_km: 165, profile_type: "mountain", climbs: [{ name: "A", category: "1", crest_km: 140, length_km: 10 }], sectors: [],
    segments: [{ kind: "flat", from_km: 0, to_km: 130 }, { kind: "climb", from_km: 130, to_km: 140, category: "1" }, { kind: "descent", from_km: 140, to_km: 165 }] };
  assert.deepEqual(attackPlaces7884(raw).map((p) => p.key), ["climb:0"]);
  assert.deepEqual(attackPlaces7884({ ...raw, segments: null }).map((p) => p.key), ["climb:0", "finale"], "uden gemte segmenter som foer");
});
