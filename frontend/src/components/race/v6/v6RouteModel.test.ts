// #8253 · Én fælles rute i v6: rutens punkter, teksten ved mærkerne og
// reglen for etiketter uden overlap (smal og bred). Opdigtede stigninger.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  V6_ROUTE_NARROW_BELOW, v6ClimbTag, v6RouteCategory, v6RouteLabelPlan, v6RoutePoints,
  v6RouteSize, v6SprintLabelBox, v6SprintTag, v6SummitFinish, v6TextWidth,
} from "./v6RouteModel.ts";
import { boxesHit, climbMarkBoxes, sprintMarkBoxes } from "../climbLabels.ts";
import type { StageProfile } from "../stagePageV2/stagePageV2Model.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const mountainStage: StageProfile = {
  stage_number: 3,
  profile_type: "mountain",
  distance_km: 160,
  elevation_gain_m: 3200,
  climbs: [
    { name: "Col Sud", category: "1", crest_km: 120, length_km: 12, avg_gradient: 7 },
    { name: "Côte Nord", category: "3", crest_km: 56, length_km: 4, avg_gradient: 5 },
    { name: "Mont Final", category: "hc", crest_km: 159.6, length_km: 14, avg_gradient: 8 },
    { name: "Bad", category: "2", crest_km: 80, length_km: 0, avg_gradient: 6 },
  ],
  sprints: [
    { name: "Ville", km: 90, kind: "intermediate" },
    { name: "Bourg", km: 42, kind: "intermediate" },
    { name: "Finish", km: 160, kind: "finish" },
  ],
};

test("rutens punkter: bjergpriser nummereres efter top-km, kun mellemspurter, sidste 10 km", () => {
  const p = v6RoutePoints(mountainStage);
  assert.deepEqual(p.climbs.map((c) => [c.number, c.name, c.cat, c.km]), [
    [1, "Côte Nord", "3", 56],
    [2, "Col Sud", "1", 120],
    [3, "Mont Final", "HC", 159.6],
  ]);
  assert.deepEqual(p.sprints, [{ number: 1, km: 42 }, { number: 2, km: 90 }]);
  assert.equal(p.finishKm, 160);
  assert.equal(p.finalKmFrom, 150);
  assert.equal(v6SummitFinish(p), true);
  assert.equal(v6RoutePoints({ distance_km: 8 }).finalKmFrom, null, "en kort enkeltstart har ingen sidste 10 km-markering");
  assert.equal(v6SummitFinish(v6RoutePoints({ distance_km: 100, climbs: [{ crest_km: 60, length_km: 5, avg_gradient: 6, category: "2" }] })), false);
});

test("kategori-mærket skriver som Etape-fanen", () => {
  assert.equal(v6RouteCategory("hc"), "HC");
  assert.equal(v6RouteCategory("2"), "2");
  assert.equal(v6RouteCategory(null), "?");
});

test("to størrelser: smal under Etape-fanens grænse, ellers bred", () => {
  assert.equal(v6RouteSize(390), "narrow");
  assert.equal(v6RouteSize(400), "narrow");
  assert.equal(v6RouteSize(V6_ROUTE_NARROW_BELOW - 1), "narrow");
  assert.equal(v6RouteSize(V6_ROUTE_NARROW_BELOW), "wide");
  assert.equal(v6RouteSize(0), "wide", "ukendt bredde tegnes ikke smalt");
});

test("teksten ved mærket: bred = nummer + km, smal = kun nummer (km i listen)", () => {
  assert.equal(v6ClimbTag({ number: 2, km: 56.4 }, "wide"), "#2 · km 56");
  assert.equal(v6ClimbTag({ number: 2, km: 56.4 }, "narrow"), "#2");
  assert.equal(v6SprintTag({ km: 41.6 }, "wide"), "km 42");
  assert.equal(v6SprintTag({ km: 41.6 }, "narrow"), null);
});

test("smal: kun numre, og målstigningen og den hårdeste får dem først", () => {
  const W = 400, D = 180;
  const x = (km: number) => (km / D) * W;
  const points = v6RoutePoints({
    distance_km: D,
    climbs: [
      { name: "A", category: "3", crest_km: 100, length_km: 3, avg_gradient: 5 },
      { name: "C", category: "2", crest_km: 104, length_km: 6, avg_gradient: 6 },
      { name: "B", category: "HC", crest_km: 108, length_km: 10, avg_gradient: 8 },
    ],
    sprints: [{ km: 102, kind: "intermediate" }],
  });
  const plan = v6RouteLabelPlan(points, "narrow", W, x, () => 120);
  assert.deepEqual(plan.climbs.map((c) => [c.tag, c.name]), [["#1", null], ["#2", null], ["#3", null]]);
  assert.ok(plan.climbs[2].spot, "HC-stigningen har sit nummer på profilen");
  assert.ok(plan.sprints.every((s) => s.side === null && s.tag === null), "smal: spurten har kun mærket");
});

test("etiketterne rammer aldrig hinanden, mærkerne eller målets tekst (smal og bred)", () => {
  let seed = 8253;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let run = 0; run < 300; run++) {
    const size = run % 2 === 0 ? "narrow" : "wide";
    const W = size === "narrow" ? 360 + Math.floor(rnd() * 270) : 640 + Math.floor(rnd() * 600);
    const D = 40 + Math.floor(rnd() * 200);
    const climbs = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i) => ({
      name: `Climb ${i} ${"x".repeat(Math.floor(rnd() * 14))}`,
      category: ["HC", "1", "2", "3", "4"][Math.floor(rnd() * 5)],
      crest_km: Math.round(rnd() * D * 10) / 10,
      length_km: 1 + rnd() * 10,
      avg_gradient: 5,
    }));
    const sprints = Array.from({ length: Math.floor(rnd() * 3) }, () => ({ km: Math.round(rnd() * D), kind: "intermediate" }));
    const points = v6RoutePoints({ distance_km: D, climbs, sprints });
    const x = (km: number) => (km / D) * W;
    const y = (km: number) => 190 - 100 * Math.abs(Math.sin(km / 17));
    const finish = { x0: W - 6 - v6TextWidth("Finish · 1,234 m", 11), x1: W, y0: 33, y1: 47 };
    const plan = v6RouteLabelPlan(points, size, W, x, y, { blocked: [finish] });
    const texts = [
      ...plan.climbs.flatMap((c) => (c.spot ? [c.spot.box] : [])),
      ...plan.sprints.flatMap((s, i) => (s.side && s.tag ? [v6SprintLabelBox(x(points.sprints[i].km), y(points.sprints[i].km), s.side, s.tag)] : [])),
    ];
    const marks = [finish, ...points.climbs.flatMap((c) => climbMarkBoxes(x(c.km), y(c.km))), ...points.sprints.flatMap((s) => sprintMarkBoxes(x(s.km), y(s.km)))];
    texts.forEach((box, i) => {
      assert.ok(box.x0 >= 0 && box.x1 <= W, `etiket ${i} står uden for tegningen`);
      for (const other of texts.slice(i + 1)) assert.ok(!boxesHit(box, other), `etiket ${i} overlapper en anden etiket`);
      for (const mark of marks) assert.ok(!boxesHit(box, mark), `etiket ${i} dækker et mærke eller målets tekst`);
    });
  }
});

test("kontrakt: én rute i v6 bygget på Etape-fanens profil, ingen ny tekst", () => {
  const route = read("./V6Route.tsx");
  const panel = read("./V6RouteProfile.tsx");
  assert.match(route, /from "\.\.\/stagePageV2\/StageProfileV2\.tsx"/);
  assert.match(route, /<GradientLegend profile=\{profile\} \/>/); // #8259: forklaringen viser brosten/grus
  assert.match(route, /climbText=\{false\}/);
  assert.match(panel, /<V6Route profile=\{profile\} \/>/);
  assert.doesNotMatch(panel, /StageProfileGraph/);
  // Alle tekster findes allerede i races-navnerummet (en + da); ingen nye nøgler.
  const keys = [...route.matchAll(/t\("([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 4);
  for (const lng of ["en", "da"]) {
    const json = JSON.parse(read(`../../../../public/locales/${lng}/races.json`));
    for (const k of keys) {
      const v = k.split(".").reduce<unknown>((o, part) => (o && typeof o === "object" ? (o as Record<string, unknown>)[part] : undefined), json);
      assert.equal(typeof v, "string", `${lng}: ${k} mangler`);
    }
  }
});
