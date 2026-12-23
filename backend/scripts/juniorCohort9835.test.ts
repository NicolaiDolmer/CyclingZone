import assert from "node:assert/strict";
import test from "node:test";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { RiderNation } from "../lib/riderNations/riderNations.ts";
import { tradition } from "../lib/riderNations/nameTradition.ts";
import { parseArgs, prepareCohort, sealCohort, writeCohort, type Cohort } from "./juniorCohort9835.ts";

// Opdigtede tal: den rigtige fordeling er privat.
const PARAMS = {
  anchors: { 1: [5, 14], 1.5: [15, 22], 2: [23, 30], 2.5: [31, 38], 3: [39, 46], 3.5: [47, 54], 4: [55, 62], 4.5: [63, 69], 5: [70, 75], 5.5: [76, 80], 6: [81, 84] },
  academyDecay: 0.8,
};
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const NATIONS: RiderNation[] = [{
  iso2: "DK", federation: "DEN", weight: 1, namesReviewed: "2026-12-24",
  traditions: [{ share: 1, names: tradition(letters.map((l) => `${l}uno`).join(), letters.map((l) => `${l}elsen`).join()) }],
}];

type Row = Record<string, unknown>;
/** En database i hukommelsen med det, programmet bruger. `failOn` afbryder ved den n'te skrivning. */
function fakeDb(tables: Record<string, Row[]>, failOn = Infinity) {
  let writes = 0;
  const builder = (name: string) => {
    let rows = [...(tables[name] ??= [])];
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
      in: (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[c])); return q; },
      gt: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]) > v); return q; },
      order: (c: string) => { rows.sort((a, b) => (String(a[c]) < String(b[c]) ? -1 : 1)); return q; },
      limit: async (n: number) => ({ data: rows.slice(0, n), error: null }),
      range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      single: async () => ({ data: rows[0] ?? null, error: null }),
      upsert: async (incoming: Row[], { onConflict, ignoreDuplicates }: { onConflict: string; ignoreDuplicates?: boolean }) => {
        if (++writes >= failOn) return { data: null, error: { message: "forbindelsen røg" } };
        assert.equal(ignoreDuplicates, true, "en rytter, der allerede er oprettet, må aldrig skrives over");
        const table = tables[name]!;
        for (const row of incoming) if (!table.some((r) => r[onConflict] === row[onConflict])) table.push({ ...row });
        return { data: null, error: null };
      },
    };
    return q;
  };
  return { client: { from: builder } as unknown as SupabaseClient, tables, get writes() { return writes; } };
}
const SEASON = { id: "s", number: 6, status: "active" };
const emptyDb = (failOn?: number) => fakeDb({ seasons: [{ ...SEASON }], app_config: [], riders: [], rider_physiology_profiles: [], rider_derived_abilities: [] }, failOn);

const SPEC = { runId: "proeve", seasonNumber: 6, ages: [{ age: 16, count: 60 }, { age: 17, count: 60 }], params: PARAMS as never, nations: NATIONS };
const prepare = (db = emptyDb()): Promise<Cohort> => prepareCohort(db.client, SPEC, { now: "2026-12-24T12:00:00.000Z" });

test("kuldet har færdige rækker: evner, type, værdi og bedste rolle fra spillets egen beregning", async () => {
  const cohort = await prepare();
  assert.deepEqual([cohort.riders.length, cohort.profiles.length, cohort.abilities.length], [120, 120, 120]);
  cohort.riders.forEach((rider, i) => {
    assert.equal(cohort.abilities[i]!.rider_id, rider.id);
    assert.equal(cohort.profiles[i]!.rider_id, rider.id);
    assert.equal(rider.primary_type, (rider.archetype_draw as { primary: string }).primary, "typen er den, der blev trukket");
    assert.ok((rider.base_value as number) > 0 && (rider.current_production_value as number) > 0);
    assert.ok(rider.best_role && rider.valuation_type);
    assert.deepEqual([rider.team_id, rider.is_academy, rider.acquired_at], [null, false, null]);
  });
});

test("skrivningen opretter alt én gang og kan gentages uden at ændre noget", async () => {
  const cohort = await prepare();
  const db = emptyDb();
  assert.deepEqual(await writeCohort(db.client, cohort), { created: 120, existing: 0 });
  const stored = structuredClone(db.tables);
  assert.equal(stored.riders!.length, 120);
  assert.deepEqual(await writeCohort(db.client, cohort), { created: 0, existing: 120 });
  assert.deepEqual(db.tables, stored);
});

test("en afbrudt skrivning gøres færdig, uanset hvor den stopper", async () => {
  const cohort = await prepare();
  const whole = emptyDb();
  await writeCohort(whole.client, cohort);
  for (let failOn = 1; failOn <= whole.writes; failOn++) {
    const db = emptyDb(failOn);
    await assert.rejects(writeCohort(db.client, cohort), /forbindelsen røg/);
    const again = fakeDb(db.tables);
    await writeCohort(again.client, cohort);
    for (const table of ["riders", "rider_physiology_profiles", "rider_derived_abilities"]) {
      assert.deepEqual(new Set(again.tables[table]), new Set(whole.tables[table]), `${table} efter stop ved ${failOn}`);
    }
  }
});

test("en rytter, der er købt eller trænet i mellemtiden, bliver ikke rørt", async () => {
  const cohort = await prepare();
  const db = emptyDb();
  await writeCohort(db.client, cohort);
  Object.assign(db.tables.riders![3]!, { team_id: "hold", base_value: 1 });
  Object.assign(db.tables.rider_derived_abilities![3]!, { climbing: 99 });
  const before = structuredClone(db.tables);
  await writeCohort(db.client, cohort);
  assert.deepEqual(db.tables, before);
});

test("er et navn taget siden listen, eller er sæsonen en anden, skrives intet", async () => {
  const cohort = await prepare();
  const { firstname, lastname } = cohort.riders[5]!;
  const taken = emptyDb();
  taken.tables.riders!.push({ id: "00000000-0000-4000-8000-000000000001", firstname, lastname });
  await assert.rejects(writeCohort(taken.client, cohort), /navn/);
  assert.equal(taken.writes, 0);
  const later = emptyDb();
  later.tables.seasons![0]!.number = 7;
  await assert.rejects(writeCohort(later.client, cohort), /sæson/);
  assert.equal(later.writes, 0);
});

test("listen er låst: samme indhold giver samme mærke, og en ændring giver et andet", async () => {
  const cohort = await prepare();
  const sealed = sealCohort(cohort);
  assert.equal(sealCohort(JSON.parse(sealed.json) as Cohort).sha256, sealed.sha256);
  const other = structuredClone(cohort);
  other.riders[0]!.lastname = "Andet";
  assert.notEqual(sealCohort(other).sha256, sealed.sha256);
});

test("kommandoen læser kun, medmindre alle fire dele af godkendelsen er med", () => {
  const plan = ["--run=2026-12-24", "--season=6", "--ages=16:165,17:165", "--params=p.json", "--out=u.json"];
  assert.deepEqual(parseArgs(plan), {
    mode: "plan", runId: "2026-12-24", seasonNumber: 6, ages: [{ age: 16, count: 165 }, { age: 17, count: 165 }], params: "p.json", out: "u.json",
  });
  const sha = "a".repeat(64);
  assert.deepEqual(parseArgs(["--apply", "--owner-go", "--manifest=u.json", `--sha=${sha}`]), { mode: "apply", manifest: "u.json", sha });
  for (const bad of [["--apply", "--manifest=u.json", `--sha=${sha}`], ["--apply", "--owner-go", "--manifest=u.json"], ["--apply", "--owner-go", `--sha=${sha}`], plan.slice(1), [...plan, "--ukendt"], ["--run=x", "--season=6", "--ages=16", "--params=p", "--out=u"]]) {
    assert.throws(() => parseArgs(bad), new RegExp("."), bad.join(" "));
  }
});
