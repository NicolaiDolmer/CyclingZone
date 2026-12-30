import test from "node:test";
import assert from "node:assert/strict";
import { chaseLines, chaseDetail, withChaseLines } from "./chaseFilmModel.ts";

const cast = { nameOf: (id: string) => new Map([["a", "Vale"], ["b", "Orris"], ["c", "North"]]).get(id) ?? null };
const params = { exact_km: 42.5, role: "chase", rider_ids: ["a", "b"], group_id: "chase", reference_group_id: "solo",
  from_gap_seconds: 24, to_gap_seconds: 18.5, front_gap_seconds: 50, group_size: 3 };
const event = { type: "valley_chase_8824", km: 42.5, params };
const group = { groupId: "chase", riderIds: ["a","b","c"], size: 3, gapS: 50 };
const read = (extra = {}) => chaseLines([{ ...event, params: { ...params, ...extra } }], cast, 2, 100);

test("føringen tilhører kun den målte gruppe ved den præcise passage", () => {
  for (const to of [18.5, 24, 30]) {
    const lines = read({ to_gap_seconds: to });
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0].names, ["Vale", "Orris"]);
    assert.equal(lines[0].gap?.to, to);
    assert.equal(chaseDetail(lines, group, 42.5)?.frontGap, 50);
    assert.equal(chaseDetail(lines, group, 42.49), null);
    assert.equal(chaseDetail(lines, group, 43), null);
    assert.equal(chaseDetail(lines, { ...group, riderIds: ["b", "c"] }, 42.5), null);
    assert.equal(chaseDetail(lines, { ...group, gapS: 48 }, 42.5), null);
    assert.equal(chaseDetail(lines, { ...group, groupId: "other" }, 42.5), null);
  }
});

test("#6350: på filmens ur vises føringen i linjens eget øjeblik, også når de forreste er længere fremme", () => {
  const turns = read({ known_time: 450 }).map((l) => ({ ...l, known: 450 }));
  const now = { ...group, gapS: 47.3 };
  assert.equal(chaseDetail(turns, now, 43.6, 450)?.frontGap, 50);
  assert.equal(chaseDetail(turns, now, 43.6, 451), null);
  assert.equal(chaseDetail(turns, { ...now, riderIds: ["b", "c"] }, 43.6, 450), null);
  assert.equal(chaseDetail(turns, now, 42.5), null, "uden uret gælder kilometeren og hullet som i dag");
  // Kender uret ikke linjens øjeblik, ved ingen, hvornår gruppen selv er fremme. Et uændret hul beviser det ikke.
  const unknown = turns.map((l) => ({ ...l, known: null }));
  assert.equal(chaseDetail(unknown, now, 42.5, 440), null);
  assert.equal(chaseDetail(unknown, group, 42.5, 440), null);
  assert.equal(chaseDetail(unknown, group, 42.5)?.frontGap, 50, "uden uret som i dag");
});

test("ny reference, huller i loggen og navneløse føringer giver ingen opdigtet tidsforskel", () => {
  for (const bad of [{to_gap_seconds:null},{to_gap_seconds:-1},{reference_group_id:"chase"},{from_gap_seconds:NaN}]) {
    const lines = read(bad);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].gap, null);
    assert.equal(chaseDetail(lines, group, 42.5), null);
  }
  assert.equal(read({ rider_ids: ["unknown"] }).length, 0);
  assert.equal(read({ exact_km: null }).length, 0);
  assert.equal(read({ role: "intent" }).length, 0);
  assert.equal(chaseLines([event], cast, 1, 100).length, 0);
  assert.equal(chaseLines([event], cast, 2, 40).length, 0);
  assert.equal(read({ role:"defend" })[0].gap, null);
  assert.deepEqual(withChaseLines([{kind:"finish",km:42.5}], read()).map(l => l.kind), ["chase8824","finish"]);
});

test("reaktionen tilskrives holdet, aldrig de ryttere der truer", () => {
  const gc = { type:"gc_reaction", km:10, params: {status:"started", protected_rider_id:"c", rider_ids:["a","b"], exact_km:10} };
  const marked = { ...gc, params:{...gc.params, chase_report:true} };
  const lines = chaseLines([gc, marked, { ...marked, params:{ ...marked.params, status:"stopped" }}], cast, 2, 100);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].role, "reaction");
  assert.equal(lines[0].protectedName, "North");
  assert.deepEqual(lines[0].names, ["Vale", "Orris"]);
  assert.equal(chaseDetail(lines, group, 10), null);
});

test("et stykke offentliggøres i passagerækkefølge uden at tildele føringen et starttidspunkt", () => {
  const turns = read({ known_time: 450 });
  assert.equal(turns[0].known_time, 450);
  assert.ok(!("time" in turns[0]));
  assert.equal(read({ known_time: -1 })[0].known_time, null);
  const passage = [
    { kind: "split", km: 42.5, time: 415 },
    { kind: "attack", km: 42.5, time: 400, known_time: 460 },
    { kind: "finish", km: 42.5, time: 405 },
  ];
  assert.deepEqual(withChaseLines(passage, turns).map(l => l.kind), ["split", "chase8824", "attack", "finish"]);
  assert.deepEqual(withChaseLines(passage, read()).map(l => l.kind), ["split", "attack", "chase8824", "finish"]);
  assert.equal(withChaseLines(passage, []), passage);
  const overlap = [{ kind: "span", km: 25, kmTo: 48 }, { kind: "attack", km: 40 }];
  assert.deepEqual(withChaseLines(overlap, turns).map(l => l.kind), ["attack", "chase8824", "span"]);
  assert.deepEqual(overlap.map(l => l.kind), ["span", "attack"]);
  assert.equal(withChaseLines([{kind: "span", km: 40, kmTo: 45}], turns)[0].kind, "chase8824");
});
