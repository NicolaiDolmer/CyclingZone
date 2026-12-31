// #8521: den aftalte fordeling af potentiale skal bruges, hver gang et nyt ungdomskuld trækkes.
//
// Fordelingen var bygget og læst fra private_config, men ingen kaldte læseren, så kuldene blev
// ved med at blive trukket med den gamle fordeling. Prøverne her låser koblingen: kernen henter
// selv tallene, og intet sted må trække et kuld uden at tage stilling til dem.
//
// Alle tal er OPDIGTEDE testfixtures, ikke kalibrering (hard rule 17).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { generateAcademyCandidates } from "./academyGenerator.js";
import { runAcademyIntake, seedAcademyCohortForTeam } from "./academyIntake.js";
import { makeRng } from "./fictionalRiderGenerator.js";
import { anchorFor, POTENTIAL_P_PARAMS_KEY, validatePotentialPParams } from "./potentialP6110.js";
import { clearPrivateConfigCache, privateConfigSpec, validatePrivateConfigValue } from "./privateConfig.ts";

const AGREED = Object.freeze({
  anchors: {
    "1": [5, 14], "1.5": [15, 22], "2": [23, 30], "2.5": [31, 38], "3": [39, 46], "3.5": [47, 54],
    "4": [55, 62], "4.5": [63, 69], "5": [70, 75], "5.5": [76, 80], "6": [81, 84],
  } as Record<string, [number, number]>,
  academyDecay: 0.8,
});
const SEASON = { id: "s-6", number: 6, start_date: "2026-11-30" };
const REFERENCE_YEAR = 2031;

// Kernen læser tallene med sin egen læser, og den gemmer dem kort. Uret står stille, så prøverne aldrig
// afhænger af klokken, og læseren er stadig den rigtige.
mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 23, 12) });

type Row = Record<string, unknown>;
interface Seen { riders: Row[]; atomic: Row[] }

/** Database med kontakten og de private tal. `privateValue: null` = tallene er ikke skrevet endnu. */
function database({ flag = "on", privateValue = AGREED as unknown, readError = null as string | null, flagError = null as string | null } = {}) {
  const seen: Seen = { riders: [], atomic: [] };
  const client = {
    from(table: string) {
      let key: unknown = null;
      const chain = {
        select: () => chain,
        eq: (_column: string, value: unknown) => { key = value; return chain; },
        maybeSingle: async () => {
          if (table === "app_config" && flagError) return { data: null, error: { message: flagError } };
          if (table === "app_config") return { data: key === "development_xp_model" ? { value: flag } : null, error: null };
          if (table === "private_config") {
            if (readError) return { data: null, error: { message: readError } };
            return { data: key === POTENTIAL_P_PARAMS_KEY && privateValue ? { value: privateValue } : null, error: null };
          }
          if (table === "seasons") return { data: SEASON, error: null };
          return { data: null, error: null };
        },
        insert(rows: Row[]) {
          if (table !== "riders") return Promise.resolve({ error: null });
          seen.riders.push(...rows);
          return { select: () => Promise.resolve({ data: rows.map((_, i) => ({ id: `rider-${i}` })), error: null }) };
        },
      };
      return chain;
    },
    rpc: async (_name: string, args: { p_candidates: { rider: Row }[] }) => {
      seen.atomic.push(...args.p_candidates.map((c) => c.rider));
      return { data: args.p_candidates.map((_, i) => `rider-${i}`), error: null };
    },
  };
  return { client, seen };
}

async function seedCohort(db: ReturnType<typeof database>, extra: Record<string, unknown> = {}) {
  clearPrivateConfigCache();
  const warn = console.warn;
  console.warn = () => {};
  try {
    await seedAcademyCohortForTeam(db.client as never, {
      teamId: "team-1", season: SEASON, referenceYear: REFERENCE_YEAR, existingNames: new Set<string>(),
      rng: makeRng(8521), countOverride: 40, ...extra,
    } as never);
  } finally {
    console.warn = warn;
  }
}

const drawn = (potentialP: unknown, extra: Record<string, unknown> = {}) => generateAcademyCandidates({
  rng: makeRng(8521), referenceYear: REFERENCE_YEAR, existingNames: new Set<string>(), countOverride: 40, potentialP, ...extra,
} as never) as unknown as { rider: Row }[];
const talent = (rows: Row[]) => rows.map((r) => ({ potentiale: r.potentiale, base_talent: r.base_talent, talent_ceiling: r.talent_ceiling }));

test("#8521: et nyt ungdomskuld trækkes med den aftalte fordeling, og P gemmes sammen med stjernerne", async () => {
  const db = database();
  await seedCohort(db);
  assert.equal(db.seen.riders.length, 40);
  assert.deepEqual(talent(db.seen.riders), talent(drawn(AGREED).map((c) => c.rider)));
  for (const rider of db.seen.riders) {
    const [lo, hi] = anchorFor(AGREED, rider.potentiale as number);
    assert.ok((rider.base_talent as number) >= lo && (rider.base_talent as number) <= hi, "P skal ligge i stjernernes interval");
    assert.equal(rider.talent_ceiling, rider.base_talent);
  }
});

test("#8521: kuldet ved et sæsonskifte bruger samme fordeling", async () => {
  const db = database();
  await seedCohort(db, { atomicSeasonIntake: true });
  assert.equal(db.seen.riders.length, 0);
  assert.deepEqual(talent(db.seen.atomic), talent(drawn(AGREED).map((c) => c.rider)));
});

test("#8521: uden de private tal eller med slukket kontakt er kuldet præcis som før", async () => {
  const before = drawn(null).map((c) => c.rider);
  for (const [why, db] of [
    ["tallene mangler", database({ privateValue: null })],
    ["kontakten er slukket", database({ flag: "off" })],
  ] as const) {
    await seedCohort(db);
    assert.equal(db.seen.riders.length, before.length, why);
    db.seen.riders.forEach((rider, i) => {
      assert.ok(!("base_talent" in rider) && !("talent_ceiling" in rider), `${why}: P må ikke skrives`);
      for (const [column, value] of Object.entries(before[i])) assert.deepEqual(rider[column], value, `${why}: ${column}`);
    });
  }
});

// Et kuld er blivende, og ugens hentning kan kun bruges én gang. En læsefejl må derfor ikke stille
// give holdet den gamle fordeling: hentningen stopper, før noget er skrevet, og kan prøves igen.
test("#8521: ved en læsefejl eller ugyldige tal stopper kuldet, før noget er skrevet", async () => {
  for (const [why, db] of [
    ["tallene kan ikke læses", database({ readError: "timeout" })],
    ["kontakten kan ikke læses", database({ flagError: "timeout" })],
    ["tallene er ugyldige", database({ privateValue: { anchors: AGREED.anchors } })],
  ] as const) {
    await assert.rejects(seedCohort(db), why);
    assert.equal(db.seen.riders.length, 0, why);
  }
});

test("#8521: tallene hentes én gang pr. kuld og aldrig pr. rytter", async () => {
  const db = database();
  let reads = 0;
  await seedCohort(db, { loadPotentialP: async () => { reads++; return AGREED; } });
  assert.equal(reads, 1);
});

test("#8521: prøvekørslen og den rigtige kørsel af alle hold bruger begge den aftalte fordeling", async () => {
  // Seedet er valgt, så de to fordelinger giver hvert sit antal; ellers ville prøven bestå uden koblingen.
  const seed = 11;
  const count = (potentialP: unknown) => {
    const rng = makeRng(seed);
    const names = new Set<string>();
    return [0, 1, 2].reduce((sum) => sum + (generateAcademyCandidates({ rng, referenceYear: REFERENCE_YEAR, existingNames: names, potentialP } as never) as unknown[]).length, 0);
  };
  assert.notEqual(count(AGREED), count(null));
  const calls: unknown[] = [];
  let db = database();
  const withEmptyLists = (fresh: ReturnType<typeof database>) => {
    const from = fresh.client.from;
    fresh.client.from = ((table: string) => {
      if (table !== "riders" && table !== "academy_intake") return from(table);
      const empty = { select: () => empty, eq: () => empty, order: () => empty, gte: () => empty, gt: () => empty, lt: () => empty,
        limit: async () => ({ data: [], error: null }), range: async () => ({ data: [], error: null }),
        insert: (rows: Row[]) => from(table).insert(rows) };
      return empty;
    }) as never;
    return fresh;
  };
  const teams = ["a", "b", "c"].map((id) => ({ id, season_1_identity_basis: null }));
  const run = (dryRun: boolean) => runAcademyIntake(db.client as never, {
    dryRun, seed, getManagerTeams: async () => teams, deriveRiders: async () => {},
    loadPotentialP: async (args: unknown) => { calls.push(args); return AGREED; },
  } as never);
  db = withEmptyLists(database());
  assert.equal((await run(true)).candidates, count(AGREED));
  assert.equal(calls.length, 1, "én læsning pr. kørsel, så alle hold får samme fordeling");
  assert.equal(db.seen.riders.length, 0);

  db = withEmptyLists(database());
  assert.equal((await run(false)).candidates, count(AGREED));
  assert.equal(calls.length, 2, "den rigtige kørsel læser også kun én gang");
  assert.equal(db.seen.riders.length, count(AGREED));
  assert.ok(db.seen.riders.every((rider) => typeof rider.base_talent === "number"), "alle ryttere skal være trukket med den aftalte fordeling");
});

test("#8521: typer, lande og alder er uændrede, og startevnerne er ens ved samme stjerner", () => {
  const cohort = (potentialP: unknown) => generateAcademyCandidates({
    rng: makeRng(20261223), referenceYear: REFERENCE_YEAR, existingNames: new Set<string>(), countOverride: 6000, potentialP,
  } as never) as unknown as { rider: Row; archetypeDraw: { primary: string }; birthAbilities: Record<string, number> }[];
  const before = cohort(null);
  const after = cohort(AGREED);
  const share = (rows: typeof before, of: (row: (typeof before)[number]) => unknown) => {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(String(of(row)), (counts.get(String(of(row))) ?? 0) + 1 / rows.length);
    return counts;
  };
  for (const [what, of] of [
    ["type", (r: (typeof before)[number]) => r.archetypeDraw.primary],
    ["land", (r: (typeof before)[number]) => r.rider.nationality_code],
    ["alder", (r: (typeof before)[number]) => String(r.rider.birthdate).slice(0, 4)],
  ] as const) {
    const a = share(before, of);
    const b = share(after, of);
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      assert.ok(Math.abs((a.get(key) ?? 0) - (b.get(key) ?? 0)) < 0.025, `${what} ${key}: andelen flyttede sig`);
    }
  }
  const level = (rows: typeof before) => {
    const pool = rows.filter((r) => r.rider.potentiale === 1.5).map((r) => Math.max(...Object.values(r.birthAbilities)));
    return pool.reduce((sum, v) => sum + v, 0) / pool.length;
  };
  assert.ok(Math.abs(level(before) - level(after)) < 0.6, "samme stjerner skal give samme startevner");
});

test("#8521: indstillingen kan skrives med husets eget program: kendt, privat og kontrolleret", () => {
  const spec = privateConfigSpec(POTENTIAL_P_PARAMS_KEY);
  assert.ok(spec, "nøglen skal stå i registret, ellers afviser skriveprogrammet den");
  assert.equal(spec.private, true);
  assert.ok(validatePrivateConfigValue(spec.parse, AGREED).ok);
  assert.ok(!validatePrivateConfigValue(spec.parse, { anchors: AGREED.anchors }).ok, "uden akademiets faktor ville kuldene stille blive ved den gamle fordeling");
  assert.ok(!validatePrivateConfigValue(spec.parse, { academyDecay: 0.8 }).ok);
  assert.ok(validatePotentialPParams(AGREED));
});

// Fejlen var, at koden fandtes uden en kalder. Derfor skal hvert sted, der trækker et kuld, sende
// fordelingen med eller stå her med en grund. Et nyt sted fejler, til der er taget stilling.
const WITHOUT_AGREED_DISTRIBUTION: Record<string, string> = {
  "scripts/generateYouthSquadsS4.js": "computerholdenes ungdomstrupper er en egen beslutning",
  "scripts/youthSeasonRiders8931.ts": "computerholdenes ungdomstrupper er en egen beslutning",
  "scripts/byggRacePopulationer3709.mjs": "måling: opretter ingen ryttere",
  "scripts/diagArchetypeBootstrap3458.js": "måling: opretter ingen ryttere",
  "scripts/diagCapsClassification3458.js": "måling: opretter ingen ryttere",
  "scripts/fitRiderTypesBaselineYouth.js": "måling: opretter ingen ryttere",
  "scripts/generatorVisibleTest5283.js": "måling: opretter ingen ryttere",
  "scripts/rytterudviklingScorecard.js": "måling: opretter ingen ryttere",
  "scripts/simArchetypeCalibration3458.js": "måling: opretter ingen ryttere",
  "scripts/simArchetypeGeneration3458.js": "måling: opretter ingen ryttere",
  "scripts/simSecondaryArchetype3632.js": "måling: opretter ingen ryttere",
  "scripts/simYouthClassificationFix3458.js": "måling: opretter ingen ryttere",
};

/** Kaldene til en funktion i en fil, med deres argumenter. Selve funktionen og kommentarer tæller ikke. */
function callsTo(name: string, source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(new RegExp(`function (${name})\\s*\\(`), "");
  return [...code.matchAll(new RegExp(`\\b(${name})\\s*\\(`, "g"))].map((m) => {
    let depth = 0;
    const start = m.index + m[0].length - 1;
    for (let i = start; i < code.length; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")" && --depth === 0) return code.slice(start, i + 1);
    }
    return code.slice(start);
  });
}

const backend = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Alle serverens filer. scripts/dev er engangsmålinger; det ene, der har skrevet ryttere, er med. */
function serverFiles(): string[] {
  return [
    ...readdirSync(backend, { encoding: "utf8" }),
    ...readdirSync(backend, { encoding: "utf8", withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "node_modules")
      .flatMap((d) => readdirSync(join(backend, d.name), { recursive: true, encoding: "utf8" }).map((f) => join(d.name, f))),
  ].map((f) => f.replaceAll("\\", "/")).filter((f) => /\.(js|mjs|ts)$/.test(f) && !/\.test\.|(^|\/)node_modules\//.test(f)
    && (!f.startsWith("scripts/dev/") || f === "scripts/dev/compensationIntake3576.mjs"));
}

test("#8521: intet sted på serveren trækker et ungdomskuld uden at tage stilling til fordelingen", () => {
  const found = new Set<string>();
  const silent: string[] = [];
  for (const file of serverFiles()) {
    const source = readFileSync(join(backend, file), "utf8");
    if (!source.includes("generateAcademyCandidates")) continue;
    const calls = callsTo("generateAcademyCandidates", source);
    if (calls.length > 0) found.add(file);
    if (!(file in WITHOUT_AGREED_DISTRIBUTION) && calls.some((call) => !/\bpotentialP\b/.test(call))) silent.push(file);
  }
  for (const known of ["lib/academyIntake.js", "lib/academyBoardGift.ts", "scripts/dev/compensationIntake3576.mjs"]) assert.ok(found.has(known), `scanneren skal finde ${known}`);
  assert.deepEqual(silent, []);
  assert.deepEqual(Object.keys(WITHOUT_AGREED_DISTRIBUTION).filter((f) => !found.has(f)), [], "undtagelsen findes ikke længere og skal fjernes");
});

// Et hold eller en uge bliver reserveret, før kuldet trækkes. Fejler læsningen først derefter, kan
// holdet miste sit kuld. Derfor læser hvert sted fordelingen før reservationen og giver den videre.
test("#8521: hvert sted, der bruger kernen, har læst fordelingen, før noget er reserveret", () => {
  const readsInTheCore: Record<string, number> = {};
  const handedOver: string[] = [];
  for (const file of serverFiles()) {
    const calls = callsTo("seedAcademyCohortForTeam|seedCohortFn", readFileSync(join(backend, file), "utf8"));
    const inTheCore = calls.filter((call) => !/\bloadPotentialP: async \(\) => potentialP\b/.test(call)).length;
    if (inTheCore > 0) readsInTheCore[file] = inTheCore;
    if (calls.length > inTheCore) handedOver.push(file);
  }
  // Nye hold får først deres mærke, når kuldet er oprettet, så dér kan kernen selv læse.
  assert.deepEqual(readsInTheCore, { "lib/academyIntake.js": 1 });
  assert.deepEqual(handedOver.sort(), ["lib/academyBoardGift.ts", "lib/academyIntake.js", "lib/academyIntakePull.js", "lib/seasonAcademyIntake.js",
    "lib/sundayIntakeTick.js", "scripts/dev/compensationIntake3576.mjs"]);
});
