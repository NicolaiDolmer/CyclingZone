// #5574 · "Hvis kaptajnen er sat" på siden: valget, hvor det følger med, og hvad der står efter etapen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as engine from "../../../../backend/lib/engine/v4/mechanics/helperOwnRace5574.ts";
import {
  IF_CAPTAIN_DROPPED_FIELD, OWN_RACE, allHelpersOwnRace5574, canOwnRace5574, copyOwnRace5574, hasLeader5574, hasOwnRace5574,
  orderWithoutOwnRace5574, ownRaceClosedByFill5574, ownRaceLines5574, recapWithOwnRace5574, setOwnRace5574,
} from "./ifCaptainDropped5574.ts";
import { sameStageOrder7864, tacticsOrderPayload7864 } from "../../lib/tacticsOrderPayload7864.ts";
import { withoutRoadOrders } from "../../lib/tacticsProfileGate.ts";
import { mergeOrderWithRoster, withIntentionEfforts } from "../../lib/tacticsPlan.js";
import { setRiderPlan, withoutStagePlans, type StagePlanLeg } from "../race/StagePlanModel.ts";
import { buildTeamPlan, teamPlanFingerprint, type TeamPlanOrder } from "../race/tacticsReady7864.ts";

const LEGS: StagePlanLeg[] = [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }];
const base: TeamPlanOrder = { breakaway_stance: "neutral", riders: [
  { rider_id: "cap", effort: "normal", plan: LEGS },
  { rider_id: "h1", effort: "normal", plan: LEGS },
  { rider_id: "h2", effort: "normal" },
] };
const chosen = setOwnRace5574(base, "h1", true);
const row = (o: { riders?: unknown[] }, id: string) => (o.riders ?? []).find((r) => (r as { rider_id: string }).rider_id === id) as Record<string, unknown>;
const ev = (km: number, params: Record<string, unknown>) => ({ km, type: "helper_own_race", params });

test("#5574 feltet og værdien er motorens egne", () => {
  assert.equal(IF_CAPTAIN_DROPPED_FIELD, engine.IF_CAPTAIN_DROPPED_FIELD);
  assert.equal(OWN_RACE, engine.IF_CAPTAIN_DROPPED_OWN_RACE);
});

test("#5574 kun Hjælper og Luksushjælper kan få ordren", () => {
  assert.deepEqual(["helper", "luxury_helper", "captain", "co_captain", "sprint_captain", "hunter", "free_role", null].map(canOwnRace5574), [true, true, false, false, false, false, false, false]);
});

test("#5574 valget sættes og fjernes hos én rytter, og kildeordren røres ikke", () => {
  assert.equal(hasOwnRace5574(row(chosen, "h1")), true);
  assert.equal(hasOwnRace5574(row(chosen, "h2")), false);
  assert.equal(hasOwnRace5574(row(base, "h1")), false);
  assert.deepEqual(setOwnRace5574(chosen, "h1", false), base);
});

test("#5574 valget gemmes, også for en hjælper uden plan, og uden valget er det gemte som før", () => {
  const saved = tacticsOrderPayload7864(setOwnRace5574(chosen, "h2", true), true);
  assert.deepEqual(saved.riders.map((r) => (r as Record<string, unknown>).if_captain_dropped), [undefined, "own_race", "own_race"]);
  assert.ok(!JSON.stringify(tacticsOrderPayload7864(base, true)).includes("if_captain_dropped"));
  assert.equal(sameStageOrder7864(base, chosen), false, "et ændret valg er en ændring");
});

test("#5574 valget overlever planskift, hurtigvalg, holdets plan, kopi til næste etape og indsatsen", () => {
  const riders = [{ rider_id: "cap", role: "captain", baseRole: "captain" }, { rider_id: "h1", role: "helper", baseRole: "helper" }, { rider_id: "h2", role: "helper", baseRole: "helper" }];
  const route = { distance_km: 150, profile_type: "mountain", climbs: [{ index: 0, km: 100, name: "Col", category: "1" }] };
  const team = buildTeamPlan("gc", { riders, route, order: chosen } as unknown as Parameters<typeof buildTeamPlan>[1]);
  assert.ok(team);
  for (const [name, order] of Object.entries({
    plan: setRiderPlan(chosen, "h1", [{ task: "stay_sheltered" }]), copy: withoutStagePlans(chosen), team: team.order,
    effort: withIntentionEfforts(chosen, () => "save"), roster: mergeOrderWithRoster(chosen, ["cap", "h1", "h2"]),
  })) assert.equal(hasOwnRace5574(row(order as { riders: unknown[] }, "h1")), true, name);
});

test("#5574 en tidskørsel gemmer aldrig valget", () => {
  assert.equal(hasOwnRace5574(row(withoutRoadOrders(chosen as Parameters<typeof withoutRoadOrders>[0], "itt") as { riders: unknown[] }, "h1")), false);
  assert.equal(hasOwnRace5574(row(withoutRoadOrders(chosen as Parameters<typeof withoutRoadOrders>[0], "mountain") as { riders: unknown[] }, "h1")), true);
});

test("#5574 \"Brug på flere etaper\" tager valgene med til de andre etaper", () => {
  const target: TeamPlanOrder = { breakaway_stance: "chase", riders: [{ rider_id: "h1", effort: "save" }, { rider_id: "h2", effort: "save", [IF_CAPTAIN_DROPPED_FIELD]: OWN_RACE }] };
  const copied = copyOwnRace5574(chosen, target);
  assert.deepEqual(copied, { breakaway_stance: "chase", riders: [{ rider_id: "h1", effort: "save", if_captain_dropped: "own_race" }, { rider_id: "h2", effort: "save" }] });
  assert.equal(copyOwnRace5574(base, base), base, "intet valg: samme objekt");
});

test("#5574 holdets plan er stadig markeret; valget ændrer kun fingeraftrykket, når det er sat", () => {
  const roles = { cap: "captain", h1: "helper", h2: "helper" } as const;
  assert.notEqual(teamPlanFingerprint(base, roles), teamPlanFingerprint(chosen, roles));
  assert.equal(teamPlanFingerprint(base, roles), JSON.stringify(["neutral", [["cap", "captain", LEGS], ["h1", "helper", LEGS], ["h2", "helper", null]]]));
});

test("#5574 har løbet ikke reglen, vises og gemmes ordren uden valget, og rytteren er mærket", () => {
  const off = orderWithoutOwnRace5574(chosen);
  assert.equal(hasOwnRace5574(row(off, "h1")), false);
  assert.equal(row(off, "h1").own_race_off, true);
  assert.equal(row(off, "h2").own_race_off, undefined);
  assert.ok(!JSON.stringify(tacticsOrderPayload7864(off, true)).includes("own_race"));
  assert.equal(row(setOwnRace5574(off, "h1", true), "h1").own_race_off, undefined);
  assert.equal(orderWithoutOwnRace5574(base), base);
});

test("#5574 advarslen kommer kun, når alle hjælpere, der er med, har ordren", () => {
  const team = [{ id: "cap", role: "captain" }, { id: "h1", role: "helper" }, { id: "h2", role: "luxury_helper" }, { id: "out", role: "helper", abandoned: true }];
  assert.equal(allHelpersOwnRace5574(team, new Set(["h1"])), false);
  assert.equal(allHelpersOwnRace5574(team, new Set(["h1", "h2"])), true);
  assert.equal(allHelpersOwnRace5574([team[0]], new Set()), false);
  assert.equal(allHelpersOwnRace5574(team.slice(1), new Set(["h1", "h2"])), false, "uden kaptajn er ingen alene");
});

test("#5574 efter etapen: hver af motorens grunde har sin egen linje på alle sprog", () => {
  const src = readFileSync(new URL("../../../../backend/lib/engine/v4/mechanics/helperOwnRace5574.ts", import.meta.url), "utf8");
  const cases: Array<[string, string]> = [["on", "dropped"], ["on", "dropped_earlier"], ["on", "captain_out"], ["off", "captain_back"], ["off", "helper_dropped"], ["off", "other_leader"], ["none", "helper_away"], ["none", "captain_out_late"], ["none", "captain_not_dropped"], ["none", "helper_dropped"], ["none", "too_late"], ["none", "other_leader"], ["none", "captain_chasing"], ["none", "no_captain"]];
  for (const reason of new Set(cases.map(([, r]) => r))) assert.ok(src.includes(`"${reason}"`), reason);
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const races = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8"));
    for (const [phase, reason] of cases) {
      const { lines } = ownRaceLines5574([ev(127.6, { rider_id: "h1", captain_id: "cap", phase, reason, leader_id: "co" })], "h1", (id) => (id === "co" ? "Pavel Novak" : null));
      assert.equal(lines.length, 1, `${phase}/${reason}`);
      const text = lines[0].key.split(".").reduce((o, k) => o?.[k], races);
      assert.equal(typeof text, "string", `${lang}: ${lines[0].key}`);
      if (phase !== "none") assert.equal(lines[0].params?.km, 128);
      if (reason === "other_leader") assert.equal(lines[0].params?.name, "Pavel Novak");
    }
  }
});

test("#5574 er Sprinteren holdets eneste leder, kalder linjen ham ikke kaptajn", () => {
  const lead = (leader_role?: string) => ownRaceLines5574([ev(60, { rider_id: "h1", captain_id: "x", phase: "on", reason: "dropped", ...(leader_role ? { leader_role } : {}) })], "h1", () => null).lines[0].params?.lead;
  assert.equal(lead(), "captain");
  assert.equal(lead("sprint_captain"), "sprinter");
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const own = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8")).racePageV6.tacticsAfter.ownRace;
    for (const key of ["dropped", "droppedEarlier", "captainOut", "captainOutLate", "captainBack", "notDropped", "tooLate", "captainChasing"]) assert.match(own[key], /^\{lead, select, sprinter \{/, `${lang}.${key}`);
  }
});

test("#5574 kom han uden for tidsgrænsen på sit eget løb, siger siden det stadig", () => {
  const on = ev(60, { rider_id: "h1", phase: "on", reason: "dropped" });
  const late = { km: 170, type: "outside_time_limit", params: { rider_ids: ["h1"] } };
  const keys = (events: unknown[]) => ownRaceLines5574(events as Parameters<typeof ownRaceLines5574>[0], "h1", () => null).lines.map((l) => l.key.split(".").pop());
  assert.deepEqual(keys([on, late]), ["dropped", "outOfTime"]);
  assert.deepEqual(keys([on, late, { km: 170, type: "jury_reinstated", params: { rider_ids: ["h1"] } }]), ["dropped"]);
  assert.deepEqual(keys([on, ev(80, { rider_id: "h1", phase: "off", reason: "captain_back" }), late]), ["dropped", "captainBack"], "planen kørte videre og siger det selv");
});

test("#5574 uden en kaptajn eller Sprinter på etapen gør valget ingen forskel, og siden siger det", () => {
  assert.equal(hasLeader5574([{ role: "captain" }, { role: "helper" }]), true);
  assert.equal(hasLeader5574([{ role: "sprint_captain" }]), true);
  assert.equal(hasLeader5574([{ role: "captain", abandoned: true }, { role: "co_captain" }]), false);
});

test("#5574 \"Brug på flere etaper\": siden opdager, at reglen lukkede undervejs", () => {
  assert.equal(ownRaceClosedByFill5574({ receipt: { omitted_if_captain_dropped: ["h1"] }, readback: null }), true);
  assert.equal(ownRaceClosedByFill5574({ receipt: null, readback: { orderCtx: { helperIfCaptainDropped5574: false } } }), true, "også når kun genlæsningen siger det");
  assert.equal(ownRaceClosedByFill5574({ receipt: {}, readback: { orderCtx: { helperIfCaptainDropped5574: true } } }), false);
  assert.equal(ownRaceClosedByFill5574({ receipt: {}, readback: null }), false);
});

test("#5574 en ukendt grund, en anden rytter eller ingen hændelse giver ingen linje", () => {
  assert.deepEqual(ownRaceLines5574([ev(1, { rider_id: "h2", phase: "on", reason: "dropped" }), ev(2, { rider_id: "h1", phase: "on", reason: "ny grund" })], "h1", () => null), { lines: [], ownFromKm: null, late: false });
  assert.deepEqual(ownRaceLines5574(null, "h1", () => null), { lines: [], ownFromKm: null, late: false });
});

test("#5574 kørte han sit eget løb til mål, slutter planens opgave dér, og resten af planen dømmes ikke", () => {
  const on = ev(128, { rider_id: "h1", phase: "on", reason: "dropped" });
  const back = ev(140, { rider_id: "h1", phase: "off", reason: "captain_back" });
  assert.equal(ownRaceLines5574([on], "h1", () => null).ownFromKm, 128);
  assert.equal(ownRaceLines5574([on, back], "h1", () => null).ownFromKm, null, "planen kører videre");
  const items = [
    { task: "tempo", status: "to_finish", endReason: "finish", endKm: null, fromKm: 60, endLeg: null },
    { task: "ride_in", status: "not_reached", endReason: null, endKm: null, fromKm: null, endLeg: null },
  ] as Parameters<typeof recapWithOwnRace5574>[0];
  assert.deepEqual(recapWithOwnRace5574(items, 128), [{ ...items[0], status: "done", endReason: null, endKm: 128 }, items[1]]);
  assert.equal(recapWithOwnRace5574(items, null), items);
});
