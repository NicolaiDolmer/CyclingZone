// Plan B (#1441) — loadTrainingStaffContext: DB → { facilityTier, staff } for trænings-motoren.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTrainingStaffContext, TrainingStaffContextRetryError } from "./trainingStaffContext.js";
import { deriveStaffAbilities } from "./staffAbilityDerivation.js";

const TEAM_ID = "team-1";

// Minimal thenable query-mock: state = { tabel: rækker[] }; filtre via .eq()/.in() på alle kolonner.
// #3489: .in() tilføjet — trainingStaffContext henter nu staff_derived_abilities for
// FLERE staff-id'er ad gangen (op til MAX_STAFF_SLOTS_PER_ROLE aktive trænings-staff).
function createSupabaseMock(state, opts = {}) {
  function builder(table, filters = []) {
    return {
      select() { return builder(table, filters); },
      eq(col, val) { return builder(table, [...filters, { col, eq: val }]); },
      in(col, vals) { return builder(table, [...filters, { col, in: vals }]); },
      then(resolve, reject) {
        // #6596: opts.throwTable → selve kaldet afvises (fx en fetch der kaster).
        if (opts.throwTable === table) {
          return Promise.reject(opts.thrown ?? new Error("TypeError: fetch failed")).then(resolve, reject);
        }
        if (opts.errorTable === table) {
          // #6596: opts.error/opts.status simulerer et konkret postgrest-svar
          // (fx Cloudflares 502-HTML-side). Default = vedvarende fejl uden status.
          const error = opts.error ?? { message: "boom" };
          return Promise.resolve({ data: null, error, status: opts.status ?? 400 }).then(resolve);
        }
        const rows = (state[table] ?? []).filter((r) =>
          filters.every((f) => ("eq" in f ? r[f.col] === f.eq : f.in.includes(r[f.col]))));
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
  }
  return { from(table) { return builder(table); } };
}

test("neutral: hold uden facilitet + uden staff → { 0, null }", async () => {
  const ctx = await loadTrainingStaffContext(createSupabaseMock({}), TEAM_ID);
  assert.deepEqual(ctx, { facilityTier: 0, staff: null });
});

test("facilitet uden chef → { tier, staff: null }", async () => {
  const supabase = createSupabaseMock({
    team_facilities: [{ team_id: TEAM_ID, track: "training", tier: 3 }, { team_id: TEAM_ID, track: "medical", tier: 5 }],
  });
  const ctx = await loadTrainingStaffContext(supabase, TEAM_ID);
  assert.deepEqual(ctx, { facilityTier: 3, staff: null });
});

test("facilitet + chef m. persisteret ability-række (allerede u23-migreret) → staff = { overall, dimensions, levels }", async () => {
  const supabase = createSupabaseMock({
    team_facilities: [{ team_id: TEAM_ID, track: "training", tier: 4 }],
    team_staff: [{ id: "st-1", team_id: TEAM_ID, role: "training", status: "active", tier: 4, name: "Karel Novotny" }],
    staff_derived_abilities: [{ staff_id: "st-1", overall: 77, dimensions: { physical: 88 }, levels: { u23: 70 } }],
  });
  const ctx = await loadTrainingStaffContext(supabase, TEAM_ID);
  assert.equal(ctx.facilityTier, 4);
  assert.deepEqual(ctx.staff, { overall: 77, dimensions: { physical: 88 }, levels: { u23: 70 } });
});

// #2529: DB-rækker fra FØR migrationen kan stadig have det gamle youth/junior-format
// i vinduet mellem merge og ejer-apply — graceful læsning må ikke knække.
test("facilitet + chef m. FØR-migration ability-række (youth/junior) → normaliseret til u23=MAX", async () => {
  const supabase = createSupabaseMock({
    team_facilities: [{ team_id: TEAM_ID, track: "training", tier: 4 }],
    team_staff: [{ id: "st-3", team_id: TEAM_ID, role: "training", status: "active", tier: 4, name: "Ane Iturriaga" }],
    staff_derived_abilities: [{ staff_id: "st-3", overall: 80, dimensions: { physical: 90 }, levels: { youth: 55, junior: 71, senior: 60 } }],
  });
  const ctx = await loadTrainingStaffContext(supabase, TEAM_ID);
  assert.deepEqual(ctx.staff.levels, { u23: 71, senior: 60 });
});

test("self-heal: manglende ability-række → deterministisk derivation fra (role,tier,name)", async () => {
  const supabase = createSupabaseMock({
    team_facilities: [{ team_id: TEAM_ID, track: "training", tier: 2 }],
    team_staff: [{ id: "st-2", team_id: TEAM_ID, role: "training", status: "active", tier: 2, name: "Sofie Lindqvist" }],
  });
  const ctx = await loadTrainingStaffContext(supabase, TEAM_ID);
  const expected = deriveStaffAbilities({ role: "training", tier: 2, name: "Sofie Lindqvist" });
  assert.equal(ctx.staff.overall, expected.overall);
  assert.deepEqual(ctx.staff.dimensions, expected.dimensions);
  assert.deepEqual(ctx.staff.levels, expected.levels);
});

// #3489: op til 2 samtidige aktive trænings-staff nu (fx en U23- + en senior-
// træner) — dagsbonussen skal bruge den STÆRKESTE (højeste overall), uanset
// hvilken kom først i DB-rækkefølgen.
test("2 aktive trænings-staff → bruger den stærkeste (højeste overall)", async () => {
  const supabase = createSupabaseMock({
    team_facilities: [{ team_id: TEAM_ID, track: "training", tier: 4 }],
    team_staff: [
      { id: "st-weak", team_id: TEAM_ID, role: "training", status: "active", tier: 2, name: "Weak Coach" },
      { id: "st-strong", team_id: TEAM_ID, role: "training", status: "active", tier: 5, name: "Strong Coach" },
    ],
    staff_derived_abilities: [
      { staff_id: "st-weak", overall: 40, dimensions: { physical: 45 }, levels: { u23: 50, senior: 40 } },
      { staff_id: "st-strong", overall: 92, dimensions: { physical: 95 }, levels: { u23: 60, senior: 90 } },
    ],
  });
  const ctx = await loadTrainingStaffContext(supabase, TEAM_ID);
  assert.equal(ctx.facilityTier, 4);
  assert.deepEqual(ctx.staff, { overall: 92, dimensions: { physical: 95 }, levels: { u23: 60, senior: 90 } });
});

// #9302: samme regel som klubsiden (primaryStaff, #6238). Databasen svarer uden fast rækkefølge, så ved
// lige niveau afgør pladsen, ikke tilfældet, hvem der træner holdet.
for (const track of ["training", "medical"]) test(`to lige stærke i ${track}: den på laveste plads tæller, uanset databasens rækkefølge`, async () => {
  const climber = { id: "st-b", team_id: TEAM_ID, role: track, status: "active", tier: 5, name: "Zoe", slot: 1 };
  const sprinter = { id: "st-a", team_id: TEAM_ID, role: track, status: "active", tier: 5, name: "Adam", slot: 2 };
  const abilities = [
    { staff_id: "st-a", overall: 76, dimensions: { physical: 61, technical: 99 }, levels: { u23: 99, senior: 48 } },
    { staff_id: "st-b", overall: 76, dimensions: { physical: 99, technical: 40 }, levels: { u23: 93, senior: 58 } },
  ];
  for (const team_staff of [[climber, sprinter], [sprinter, climber]]) {
    const ctx = await loadTrainingStaffContext(createSupabaseMock({
      team_facilities: [{ team_id: TEAM_ID, track, tier: 5 }], team_staff, staff_derived_abilities: abilities,
    }), TEAM_ID, { track });
    assert.deepEqual(ctx.staff, { overall: 76, dimensions: { physical: 99, technical: 40 }, levels: { u23: 93, senior: 58 } });
  }
});

test("kun ANDRE spors staff/faciliteter → neutral (training-filter)", async () => {
  const supabase = createSupabaseMock({
    team_facilities: [{ team_id: TEAM_ID, track: "scouting", tier: 5 }],
    team_staff: [{ id: "st-3", team_id: TEAM_ID, role: "medical", status: "active", tier: 3, name: "X" }],
  });
  assert.deepEqual(await loadTrainingStaffContext(supabase, TEAM_ID), { facilityTier: 0, staff: null });
});

test("fyret chef (status != active) tæller ikke", async () => {
  const supabase = createSupabaseMock({
    team_facilities: [{ team_id: TEAM_ID, track: "training", tier: 1 }],
    team_staff: [{ id: "st-4", team_id: TEAM_ID, role: "training", status: "fired", tier: 1, name: "Y" }],
  });
  const ctx = await loadTrainingStaffContext(supabase, TEAM_ID);
  assert.deepEqual(ctx, { facilityTier: 1, staff: null });
});

test("BEST-EFFORT: vedvarende DB-fejl → neutral kontekst, kaster ikke (træningsdagen må ikke vælte)", async () => {
  const supabase = createSupabaseMock({}, { errorTable: "team_facilities" });
  const ctx = await loadTrainingStaffContext(supabase, TEAM_ID);
  assert.deepEqual(ctx, { facilityTier: 0, staff: null });
});

// ── #6596: forbigående fejl må ALDRIG give neutral kontekst ──────────────────
// Kort udgave af den HTML-side Supabase-gatewayen (Cloudflare) sender ved 502.
// Den rigtige side er ca. 120 linjer; længden testes nedenfor.
const CF_502_HTML = [
  "<!DOCTYPE html>",
  "<html class=\"no-js\" lang=\"en-US\"><head>",
  "<title>supabase.co | 502: Bad gateway</title>",
  "<meta charset=\"UTF-8\" />",
  "</head><body><div id=\"cf-error-details\">",
  "<span class=\"code-label\">Error code 502</span>",
  ...Array.from({ length: 100 }, (_, i) => `<p class="filler-${i}">Cloudflare Ray ID: 8f00000000000000</p>`),
  "</div></body></html>",
].join("\n");
const FAC_TIER4 = { team_facilities: [{ team_id: TEAM_ID, track: "training", tier: 4 }] };
const ONE_COACH = {
  ...FAC_TIER4,
  team_staff: [{ id: "st-1", team_id: TEAM_ID, role: "training", status: "active", tier: 4, name: "Coach" }],
};

async function assertRetry(supabase, labelRe) {
  await assert.rejects(
    () => loadTrainingStaffContext(supabase, TEAM_ID, { retryOnTransient: true }),
    (err) => {
      assert.ok(err instanceof TrainingStaffContextRetryError, `forventede retry-fejl, fik ${err?.name}`);
      assert.equal(err.retryable, true);
      assert.match(err.message, labelRe);
      assert.match(err.message, /retry on next sweep/);
      assert.doesNotMatch(err.message, /<!DOCTYPE|<html|cf-error-details/i, "ingen HTML i fejlbeskeden");
      assert.ok(err.message.length < 300, `beskeden er kort (${err.message.length} tegn)`);
      return true;
    },
  );
}

test("#6596: 502 Cloudflare-HTML på team_facilities → kaster retry-fejl, ingen neutral kontekst", async () => {
  const supabase = createSupabaseMock(FAC_TIER4, {
    errorTable: "team_facilities", error: { message: CF_502_HTML }, status: 502,
  });
  await assertRetry(supabase, /team_facilities load: Supabase unavailable \(502 Bad gateway\)/);
});

test("#6596: 503 på team_staff → kaster retry-fejl", async () => {
  const supabase = createSupabaseMock(ONE_COACH, {
    errorTable: "team_staff", error: { message: "Service Unavailable" }, status: 503,
  });
  await assertRetry(supabase, /team_staff load: Service Unavailable/);
});

test("#6596: 504 på staff_derived_abilities → kaster retry-fejl", async () => {
  const supabase = createSupabaseMock(ONE_COACH, {
    errorTable: "staff_derived_abilities", error: { message: "upstream request timeout" }, status: 504,
  });
  await assertRetry(supabase, /staff_derived_abilities load: upstream request timeout/);
});

test("#6596: netværksfejl (postgrest status 0) → kaster retry-fejl", async () => {
  const supabase = createSupabaseMock(FAC_TIER4, {
    errorTable: "team_facilities", error: { message: "TypeError: fetch failed", code: "" }, status: 0,
  });
  await assertRetry(supabase, /team_facilities load: TypeError: fetch failed/);
});

test("#6596: statement-timeout (57014) → kaster retry-fejl", async () => {
  const supabase = createSupabaseMock(FAC_TIER4, {
    errorTable: "team_facilities", error: { message: "canceling statement due to statement timeout", code: "57014" }, status: 500,
  });
  await assertRetry(supabase, /team_facilities load: canceling statement/);
});

test("#6596: afvist kald (fetch kaster) → kaster retry-fejl", async () => {
  const supabase = createSupabaseMock(FAC_TIER4, { throwTable: "team_facilities" });
  await assertRetry(supabase, /trainingStaffContext load \(team team-1\): TypeError: fetch failed/);
});

test("#6596: vedvarende fejl (permission denied, 403) → stadig neutral (ingen retry-løkke)", async () => {
  const supabase = createSupabaseMock(FAC_TIER4, {
    errorTable: "team_facilities", error: { message: "permission denied for table team_facilities", code: "42501" }, status: 403,
  });
  assert.deepEqual(await loadTrainingStaffContext(supabase, TEAM_ID), { facilityTier: 0, staff: null });
});

test("#6596: uden retryOnTransient (akademi-visningen) giver 502 stadig neutral kontekst", async () => {
  const supabase = createSupabaseMock(FAC_TIER4, {
    errorTable: "team_facilities", error: { message: CF_502_HTML }, status: 502,
  });
  assert.deepEqual(await loadTrainingStaffContext(supabase, TEAM_ID), { facilityTier: 0, staff: null });
});
