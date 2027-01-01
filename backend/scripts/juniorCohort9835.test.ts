import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { SupabaseClient } from "@supabase/supabase-js";
import { FIXTURE_LEVEL_SALARY_MODEL } from "../lib/__fixtures__/salaryLevel9003.js";
import { LEVEL_SALARY_CONFIG_KEY } from "../lib/salaryLevelModel.ts";
import type { RiderNation } from "../lib/riderNations/riderNations.ts";
import { tradition } from "../lib/riderNations/nameTradition.ts";
import { approvedCohort, parseArgs, prepareCohort, saveList, sealCohort, writeCohort, type Cohort } from "./juniorCohort9835.ts";

// Opdigtede tal: den rigtige fordeling er privat.
const PARAMS = {
  anchors: { 1: [5, 14], 1.5: [15, 22], 2: [23, 30], 2.5: [31, 38], 3: [39, 46], 3.5: [47, 54], 4: [55, 62], 4.5: [63, 69], 5: [70, 75], 5.5: [76, 80], 6: [81, 84] },
  academyDecay: 0.8,
};
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const NATIONS: RiderNation[] = [{
  iso2: "DK", federation: "DEN", weight: 1,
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
      gte: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]) >= v); return q; },
      lte: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]) <= v); return q; },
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
const NOW = "2026-12-24T12:00:00.000Z";
const SECRET = "5b0c9d0e-0000-4000-8000-000000000000";
const prepare = (db = emptyDb(), secret = SECRET): Promise<Cohort> => prepareCohort(db.client, SPEC, { now: NOW, secret });

test("kuldet har færdige rækker: evner, type, værdi og bedste rolle fra spillets egen beregning", async () => {
  const cohort = await prepare();
  assert.deepEqual([cohort.riders.length, cohort.profiles.length, cohort.abilities.length], [120, 120, 120]);
  cohort.riders.forEach((rider, i) => {
    assert.equal(cohort.abilities[i]!.rider_id, rider.id);
    assert.equal(cohort.profiles[i]!.rider_id, rider.id);
    assert.equal(rider.primary_type, (rider.archetype_draw as { primary: string }).primary, "typen er den, der blev trukket");
    assert.ok((rider.base_value as number) > 0 && (rider.current_production_value as number) > 0);
    assert.ok(rider.best_role && rider.valuation_type);
    assert.deepEqual([rider.team_id, rider.is_academy, rider.acquired_at, rider.is_u25], [null, false, null, true]);
  });
});

test("#9003: level1 giver alle 120 nyfødte et positivt heltalsgrundlag", async () => {
  const db = emptyDb();
  db.tables.app_config!.push({ key: "rider_production_value_model", value: "level1" });
  db.tables.private_config = [{ key: LEVEL_SALARY_CONFIG_KEY, value: FIXTURE_LEVEL_SALARY_MODEL }];
  const { riders } = await prepare(db);
  assert.equal(riders.length, 120);
  assert.ok(riders.every((rider) => Number.isInteger(rider.current_production_value)
    && Number(rider.current_production_value) > 0));
});

test("hver tørkørsel får sin egen tilfældige nøgle, og den står ikke i filen", async () => {
  const [a, b] = await Promise.all([1, 2].map(() => prepareCohort(emptyDb().client, SPEC, { now: NOW })));
  const ids = new Set(a!.riders.map((rider) => rider.id));
  assert.ok(b!.riders.every((rider) => !ids.has(rider.id)));
  assert.ok(!sealCohort(await prepare()).json.includes(SECRET));
});

test("kendte navne og navne, der er i spillet, bliver ikke givet til en ny rytter", async () => {
  const db = emptyDb();
  db.tables.riders!.push({ id: "00000000-0000-4000-8000-000000000001", firstname: "Ebbe", lastname: "Toft" });
  const nations = [{ ...NATIONS[0]!, traditions: [{ share: 1, names: tradition("Mads, Ebbe, Folke", "Pedersen, Ovesen, Toft") }] }];
  for (let i = 0; i < 4; i++) {
    const cohort = await prepareCohort(db.client, { ...SPEC, nations, ages: [{ age: 16, count: 7 }] }, { now: NOW, secret: SECRET.replace(/0$/, String(i)) });
    assert.deepEqual(cohort.riders.map((r) => `${r.firstname} ${r.lastname}`).sort(),
      ["Ebbe Ovesen", "Ebbe Pedersen", "Folke Ovesen", "Folke Pedersen", "Folke Toft", "Mads Ovesen", "Mads Toft"]);
  }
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
    const withoutAbilities = db.tables.riders!.length - db.tables.rider_derived_abilities!.length;
    assert.ok(withoutAbilities >= 0 && withoutAbilities <= 50, `${withoutAbilities} ryttere kan ses uden evner`);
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
  await assert.rejects(writeCohort(taken.client, cohort), /navn.*Lav listen igen/);
  assert.equal(taken.writes, 0);
  const later = emptyDb();
  later.tables.seasons![0]!.number = 7;
  await assert.rejects(writeCohort(later.client, cohort), /sæson/);
  assert.equal(later.writes, 0);
});

// Kun den fil, ejeren har godkendt, må skrives.
test("en fil, der er ændret siden godkendelsen, bliver afvist", async () => {
  const cohort = await prepare();
  const { json, sha256 } = sealCohort(cohort);
  assert.deepEqual(approvedCohort(json, sha256), JSON.parse(json));
  for (const at of [30, json.length >> 1, json.length - 4]) {
    assert.throws(() => approvedCohort(`${json.slice(0, at)}~${json.slice(at + 1)}`, sha256), /ikke den, der blev godkendt/, `tegn ${at}`);
  }
  assert.throws(() => approvedCohort(json, "a".repeat(64)), /ikke den, der blev godkendt/);
});

test("to lister med samme navn kan ikke begge blive skrevet", async () => {
  const approved = await prepare();
  const other = await prepare(emptyDb(), SECRET.replace(/0$/, "9"));
  const db = emptyDb();
  await writeCohort(db.client, approved);
  const stored = structuredClone(db.tables);
  await assert.rejects(writeCohort(db.client, other), /anden liste/);
  await assert.rejects(prepare(db), /120 ryttere/);
  assert.deepEqual(db.tables, stored);
});

test("en godkendt liste kan ikke blive skrevet over af en ny tørkørsel", () => {
  const path = join(tmpdir(), "juniorCohort9835-godkendt-liste.json");
  writeFileSync(path, "godkendt");
  assert.throws(() => saveList(path, "ny"), /EEXIST/);
  assert.equal(readFileSync(path, "utf8"), "godkendt");
});

// Fx når den første kørsel ser ud til at hænge, og nogen starter den igen.
test("køres den samme liste to gange på én gang, ligner den anden kørsels ryttere ikke en anden liste", async () => {
  const cohort = await prepare();
  for (const nth of [1, 2, 3]) { // før navnene læses, før id'erne læses og lige før der skrives
    const db = emptyDb();
    let reads = 0;
    const racing = { from: (table: string) => {
      if (table === "riders" && ++reads === nth) db.tables.riders!.push({ ...cohort.riders[0]! });
      return db.client.from(table);
    } } as unknown as SupabaseClient;
    await writeCohort(racing, cohort);
    for (const table of ["riders", "rider_physiology_profiles", "rider_derived_abilities"]) assert.equal(db.tables[table]!.length, 120, `${table}, læsning ${nth}`);
  }
});

test("mangler der rækker til sidst, melder programmet det", async () => {
  const cohort = await prepare();
  const db = emptyDb();
  const deaf = { from: (table: string) => (table === "rider_derived_abilities"
    ? Object.assign(db.client.from(table), { upsert: async () => ({ data: null, error: null }) })
    : db.client.from(table)) } as unknown as SupabaseClient;
  await assert.rejects(writeCohort(deaf, cohort), /rider_derived_abilities har 0 af 120/);
});

test("er listen skrevet halvt, og er et navn i resten taget, får de oprettede deres evner, og fejlen siger, hvor mange de er", async () => {
  const cohort = await prepare();
  const half = emptyDb(3); // låsen og 50 ryttere, men ikke deres profiler
  await assert.rejects(writeCohort(half.client, cohort), /forbindelsen røg/);
  const db = fakeDb(half.tables);
  const missing = cohort.riders.find((rider) => !db.tables.riders!.some((row) => row.id === rider.id))!;
  db.tables.riders!.push({ id: "00000000-0000-4000-8000-000000000001", firstname: missing.firstname, lastname: missing.lastname });
  const begun = db.tables.riders!.map((row) => row.id);
  await assert.rejects(writeCohort(db.client, cohort), /50 af 120.*nyt navn til resten/);
  assert.deepEqual(db.tables.riders!.map((row) => row.id), begun, "ingen nye ryttere");
  for (const table of ["rider_physiology_profiles", "rider_derived_abilities"]) {
    assert.deepEqual(db.tables[table]!.map((row) => row.rider_id), begun.slice(0, 50), table);
  }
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
