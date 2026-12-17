import test from "node:test";
import { SQUAD_CAPS } from "./squads.js";
import assert from "node:assert/strict";

import { DEFAULT_AUCTION_CONFIG } from "./auctionEngine.js";
import {
  GRADUATION,
  isGraduateAge,
  detectGraduates,
  resolveGraduation,
  defaultResolveGraduate,
  closePendingGraduationOnRelease,
  releaseUnsoldGraduate,
  resolveUnsoldGraduate,
  completeStuckPromotion,
  resolveNeverGraduated,
  isPromotionPendingEnabled,
  isPromotionPendingActive,
  markPromotionPending,
  PROMOTION_PENDING_FLAG_KEY,
  PROMOTION_PENDING_GRAD_STATUS,
} from "./academyGraduation.js";

const CONTRACT_NOTICE_NOW = new Date("2026-10-26T12:00:00Z");

// ─── Mock-supabase ─────────────────────────────────────────────────────────────
// Dækker queries academyGraduation bruger: riders (fetchAllRows-list + maybeSingle
// + update), academy_graduation (fetchAllRows-list + maybeSingle + insert + update),
// auctions (insert). notify injiceres som spy (ingen notifikations-DB-queries).

function makeSupabase(cfg = {}) {
  const rec = { gradInserts: [], gradUpdates: [], riderUpdates: [], auctionInserts: [], listingUpdates: [] };
  const supabase = {
    from(table) {
      if (table === "riders") {
        return {
          select() {
            // #5133: filtrene håndhæves nu (kun på kolonner fixturen faktisk
            // bærer, så de eksisterende fixtures forbliver gyldige). Uden det
            // kunne testen for `team_id IS NOT NULL` aldrig fejle — mocken ville
            // levere akademi-fri-agenten uanset hvad prædikatet sagde.
            const filters = [];
            const api = {
              eq(col, val) { filters.push(["eq", col, val]); return api; },
              not(col, op, val) { if (op === "is") filters.push(["not-is", col, val]); return api; },
              order() { return api; },
              range() {
                const rows = (cfg.academyRiders || []).filter((r) => filters.every(([op, col, val]) => {
                  if (!(col in r)) return true;
                  return op === "eq" ? r[col] === val : r[col] !== val;
                }));
                return Promise.resolve({ data: rows, error: null });
              },
              maybeSingle() { return Promise.resolve({ data: cfg.rider ?? null, error: null }); },
            };
            return api;
          },
          update(payload) {
            // #4495: releaseUnsoldGraduate bruger en CONDITIONAL update
            // (.eq(id).eq(team_id).eq(is_academy).select("id")) saa et gentaget
            // kald rammer 0 raekker i stedet for at flytte en rytter der er
            // kommet videre. Mocken skal derfor baade kunne kaedes og kunne
            // svare med raekke-antal — og den skal HAANDHAEVE filtrene mod
            // cfg.rider, ellers kunne testen for idempotens aldrig fejle.
            const filters = [];
            const builder = {
              eq(col, val) {
                filters.push([col, val]);
                return builder;
              },
              select() {
                const row = cfg.rider ?? {};
                const matches = filters.every(([col, val]) =>
                  col === "id" ? row.id === val : (row[col] ?? null) === val
                );
                if (matches) rec.riderUpdates.push(payload);
                return Promise.resolve({ data: matches ? [{ id: row.id }] : [], error: null });
              },
              then(resolve, reject) {
                rec.riderUpdates.push(payload);
                return Promise.resolve({ error: null }).then(resolve, reject);
              },
            };
            return builder;
          },
        };
      }
      if (table === "academy_graduation") {
        // #4484: maybeSingle() modelleres nu som PostgREST FAKTISK opfører sig —
        // matcher filtrene MERE end én række, svarer den med en fejl (PGRST116)
        // og data=null, ikke med "den første række". Den gamle mock returnerede
        // cfg.gradRow uanset filtre og kunne derfor aldrig fange #4484, hvor to
        // grad-rækker for samme (hold, rytter) over to sæsoner låste både
        // sweepet og managerens egen knap fast.
        //
        // eq-filtre håndhæves kun på kolonner fixturen faktisk bærer, så de
        // eksisterende {id, status}-fixtures forbliver gyldige.
        const rows = cfg.gradRows ?? (cfg.gradRow ? [cfg.gradRow] : []);
        return {
          select() {
            const filters = [];
            let desc = false, cap = Infinity;
            const api = {
              eq(col, val) { filters.push([col, val]); return api; },
              order(col, opts) { desc = opts?.ascending === false; return api; },
              limit(n) { cap = n; return api; },
              range() {
                return Promise.resolve({ data: (cfg.existingGradRiderIds || []).map((rider_id) => ({ rider_id })), error: null });
              },
              maybeSingle() {
                let matched = rows.filter((r) => filters.every(([col, val]) => !(col in r) || r[col] === val));
                if (desc) matched = [...matched].reverse();
                matched = matched.slice(0, cap);
                if (matched.length > 1) {
                  return Promise.resolve({
                    data: null,
                    error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" },
                  });
                }
                return Promise.resolve({ data: matched[0] ?? null, error: null });
              },
            };
            return api;
          },
          insert(row) { rec.gradInserts.push(row); return Promise.resolve({ error: cfg.gradInsertError ?? null }); },
          update(payload) {
            // #7474: finishGraduation kæder .eq(id).eq(status,'pending').select("id")
            // (compare-and-set). cfg.gradAlreadyResolved = en anden afgørelse kom først.
            const rowsFor = () => ({ data: cfg.gradAlreadyResolved ? [] : [{ id: "g" }], error: null });
            return { eq(col, val) {
              const entry = { ...payload, __eq: [col, val] };
              rec.gradUpdates.push(entry);
              const b = {
                eq(c2, v2) { entry.__eq2 = [c2, v2]; return b; },
                select() { return Promise.resolve(rowsFor()); },
                then(resolve, reject) { return Promise.resolve({ error: null }).then(resolve, reject); },
              };
              return b;
            } };
          },
        };
      }
      // #7284: closeTransferListingsForRiders -> update({status}).in(rider_id).in(status).
      if (table === "transfer_listings") {
        return {
          update(patch) {
            const filters = {};
            const b = {
              in(col, vals) { filters[col] = vals; return b; },
              then(resolve, reject) {
                rec.listingUpdates.push({ patch: { ...patch }, filters: { ...filters } });
                return Promise.resolve({ error: cfg.listingError ?? null }).then(resolve, reject);
              },
            };
            return b;
          },
        };
      }
      if (table === "auctions") {
        return { insert(row) { rec.auctionInserts.push(row); return Promise.resolve({ error: null }); } };
      }
      // #4004: createGraduateAuction's sæson-transitions-grænse-opslag
      // (fetchSeasonTransitionBoundary) — cfg.appConfigRow/cfg.upcomingSeason
      // styrer grænsen; default (begge undefined) = ingen grænse (uændret
      // adfærd for alle eksisterende tests ovenfor).
      if (table === "app_config") {
        return { select() { return { eq() { return { maybeSingle() { return Promise.resolve({ data: cfg.appConfigRow ?? null, error: null }); } }; } }; } };
      }
      if (table === "seasons") {
        return { select() { return { eq() { return { maybeSingle() { return Promise.resolve({ data: cfg.upcomingSeason ?? null, error: null }); } }; } }; } };
      }
      // #9258: ingen ventende frigivelser og ingen etapeloeb i gang i disse fixtures
      // (hele forloebet: systemRelease9258.pglite.test.js).
      if (table === "pending_rider_releases" || table === "races") {
        const b = { select: () => b, eq: () => b, neq: () => b, gt: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) };
        return b;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { supabase, rec };
}

function spyNotify() {
  const calls = [];
  const fn = async (payload) => { calls.push(payload); };
  fn.calls = calls;
  return fn;
}

// birthdate så ageForSeason(birthdate, 1) = 2026 + 0 - birthYear giver ønsket alder.
const bornForAge = (age) => `${2026 - age}-06-15`;

// ─── konstanter + helper ────────────────────────────────────────────────────────

test("GRADUATION-konstanter", () => {
  // #4619: 22 → 23. Det tvungne valg ligger nu ved udgangen af U23-truppen,
  // ikke ved udgangen af det gamle akademi (YOUTH_RULES §2.2 + §7 modsigelse 6).
  assert.equal(GRADUATION.GRADUATE_AGE, 23);
  assert.ok(GRADUATION.DEADLINE_DAYS >= 1, "override-vindue mindst 1 dag");
});

test("isGraduateAge: 23+ er graduate, 22 og under er ikke (#4619)", () => {
  assert.equal(isGraduateAge(21), false);
  assert.equal(isGraduateAge(22), false, "en 22-årig er stadig U23");
  assert.equal(isGraduateAge(23), true);
  assert.equal(isGraduateAge(25), true);
  assert.equal(isGraduateAge(null), false);
});

// ─── detectGraduates ──────────────────────────────────────────────────────────

test("#4619 detectGraduates: BEGGE overgange — junior→u23 ved 19, u23→senior ved 23", async () => {
  const { supabase, rec } = makeSupabase({
    academyRiders: [
      { id: "r23", team_id: "t1", firstname: "Out", lastname: "OfU23", is_academy: true, squad: "u23", birthdate: bornForAge(23) },
      { id: "r19", team_id: "t1", firstname: "Out", lastname: "OfJunior", is_academy: true, squad: "junior", birthdate: bornForAge(19) },
      { id: "r18", team_id: "t1", firstname: "Still", lastname: "Junior", is_academy: true, squad: "junior", birthdate: bornForAge(18) },
      { id: "r22", team_id: "t1", firstname: "Still", lastname: "U23", is_academy: true, squad: "u23", birthdate: bornForAge(22) },
    ],
  });
  const notify = spyNotify();
  const res = await detectGraduates(supabase, { seasonId: "s1", seasonNumber: 1, now: new Date("2026-06-20T10:00:00Z"), notify });
  assert.equal(res.graduates, 2, "kun de to der er vokset ud");
  assert.deepEqual(rec.gradInserts.map((r) => r.rider_id).sort(), ["r19", "r23"]);

  const byRider = Object.fromEntries(rec.gradInserts.map((r) => [r.rider_id, r]));
  assert.equal(byRider.r19.from_squad, "junior");
  assert.equal(byRider.r19.to_squad, "u23");
  assert.equal(byRider.r23.from_squad, "u23");
  assert.equal(byRider.r23.to_squad, "senior");
  assert.equal(byRider.r23.status, "pending");
  assert.ok(byRider.r23.deadline, "deadline sat");
  assert.equal(notify.calls.length, 2);
  assert.equal(notify.calls[0].type, "academy_graduation_ready");
});

test("#4619 detectGraduates: FØR backfill (squad='senior' + is_academy=true) findes graduaten stadig", async () => {
  // Mellem migration og backfill står alle rækker på kolonnens DEFAULT. Et
  // direkte opslag på riders.squad ville tavst finde nul graduates i det vindue.
  const { supabase, rec } = makeSupabase({
    academyRiders: [
      { id: "r23", team_id: "t1", firstname: "Pre", lastname: "Backfill", is_academy: true, squad: "senior", birthdate: bornForAge(23) },
      { id: "r19", team_id: "t1", firstname: "Pre", lastname: "Junior", is_academy: true, squad: "senior", birthdate: bornForAge(19) },
    ],
  });
  const res = await detectGraduates(supabase, { now: CONTRACT_NOTICE_NOW, seasonId: "s1", seasonNumber: 1, notify: spyNotify() });
  assert.equal(res.graduates, 1, "kun 23-årigen: en 19-årig uden squad udledes som u23, ikke junior");
  assert.equal(rec.gradInserts[0].from_squad, "u23");
  assert.equal(rec.gradInserts[0].to_squad, "senior");
});

test("detectGraduates: idempotent — rytter med eksisterende grad-row skippes", async () => {
  const { supabase, rec } = makeSupabase({
    academyRiders: [{ id: "r22", team_id: "t1", firstname: "Old", lastname: "Enough", is_academy: true, squad: "u23", birthdate: bornForAge(23) }],
    existingGradRiderIds: ["r22"],
  });
  const res = await detectGraduates(supabase, { now: CONTRACT_NOTICE_NOW, seasonId: "s1", seasonNumber: 1, notify: spyNotify() });
  assert.equal(res.graduates, 0);
  assert.equal(rec.gradInserts.length, 0);
});

test("detectGraduates (dryRun): tæller uden writes", async () => {
  const { supabase, rec } = makeSupabase({
    academyRiders: [{ id: "r22", team_id: "t1", firstname: "Old", lastname: "Enough", is_academy: true, squad: "u23", birthdate: bornForAge(23) }],
  });
  const notify = spyNotify();
  const res = await detectGraduates(supabase, { now: CONTRACT_NOTICE_NOW, seasonId: "s1", seasonNumber: 1, dryRun: true, notify });
  assert.equal(res.dryRun, true);
  assert.equal(res.graduates, 1);
  assert.equal(rec.gradInserts.length, 0);
  assert.equal(notify.calls.length, 0);
});

// #5133: akademi-fri-agenten (team_id NULL) er invariant D's klasse, ikke
// gradueringens — og academy_graduation.team_id er NOT NULL i skemaet. Uden
// filteret ville hans insert kaste og afbryde HELE resten af batchen, så hver
// rytter efter ham i id-orden lydløst mistede sit override-vindue.
test("detectGraduates: springer akademi-fri-agent (team_id NULL) over og fortsætter batchen", async () => {
  const { supabase, rec } = makeSupabase({
    academyRiders: [
      { id: "r-a-stranded", team_id: null, firstname: "Stranded", lastname: "Agent", is_academy: true, squad: "u23", birthdate: bornForAge(24) },
      { id: "r-b-team", team_id: "t1", firstname: "Old", lastname: "Enough", is_academy: true, squad: "u23", birthdate: bornForAge(23) },
    ],
  });
  const notify = spyNotify();
  const res = await detectGraduates(supabase, { now: CONTRACT_NOTICE_NOW, seasonId: "s1", seasonNumber: 1, notify });
  assert.equal(res.graduates, 1, "kun rytteren med hold får en række");
  assert.deepEqual(rec.gradInserts.map((r) => r.rider_id), ["r-b-team"]);
  assert.equal(notify.calls.length, 1);
});

// Med to stier der kan indsætte (sæson-transition + #5133-sweepet) er en tabt
// race på UNIQUE(rider_id, season_id) "en anden nåede det først", ikke en fejl
// der skal vælte en sæson-transition.
test("detectGraduates: unique-violation tælles ikke som ny graduate og kaster ikke", async () => {
  const { supabase } = makeSupabase({
    academyRiders: [{ id: "r22", team_id: "t1", firstname: "Old", lastname: "Enough", is_academy: true, squad: "u23", birthdate: bornForAge(23) }],
    gradInsertError: { code: "23505", message: 'duplicate key value violates unique constraint "academy_graduation_rider_id_season_id_key"' },
  });
  const notify = spyNotify();
  const res = await detectGraduates(supabase, { now: CONTRACT_NOTICE_NOW, seasonId: "s1", seasonNumber: 1, notify });
  assert.equal(res.graduates, 0);
  assert.equal(notify.calls.length, 0, "ingen dublet-notifikation til manageren");
});

test("detectGraduates: ægte insert-fejl kaster stadig", async () => {
  const { supabase } = makeSupabase({
    academyRiders: [{ id: "r22", team_id: "t1", firstname: "Old", lastname: "Enough", is_academy: true, squad: "u23", birthdate: bornForAge(23) }],
    gradInsertError: { code: "23503", message: "insert or update violates foreign key constraint" },
  });
  await assert.rejects(
    () => detectGraduates(supabase, { now: CONTRACT_NOTICE_NOW, seasonId: "s1", seasonNumber: 1, notify: spyNotify() }),
    /foreign key constraint/,
  );
});

// ─── resolveGraduation ────────────────────────────────────────────────────────

const PENDING_GRAD = { id: "g1", status: "pending" };
// contract_length/contract_end_season EKSPLICIT null → contractOnAcquirePatch's
// #2902-forward-guard betragter pakken som ufuldstændig og healer den med en
// frisk standard-kontrakt (samme adfærd som en reelt kontraktløs rytter).
// #3620: nullene skal STÅ der. Et fixture der bare udelader felterne modellerer
// "kolonnen blev ikke SELECT'et", ikke "kolonnen er NULL" — to vidt forskellige
// ting, og netop den forveksling var root cause i #3620. resolveGraduation
// henter begge kolonner i prod, så fixturen skal have dem.
const RIDER = { id: "r1", team_id: "t1", firstname: "Grad", lastname: "Uate", base_value: 100000, prize_earnings_bonus: 0, market_value: 100000, salary: 500, contract_length: null, contract_end_season: null };
// #2881: akademirytter der bærer en KOMPLET, gyldig akademi-kontrakt (fra
// intake eller et tidligere demote()-ophold) ind i graduerings-øjeblikket —
// resolveGraduation(promote) må ALDRIG regenerere denne.
const RIDER_WITH_ACADEMY_CONTRACT = {
  id: "r5", team_id: "t1", firstname: "Academy", lastname: "Contracted",
  base_value: 100000, prize_earnings_bonus: 0, market_value: 100000,
  current_production_value: 40_000, salary: 3_200,
  contract_length: 3, contract_end_season: 3,
};

test("resolveGraduation promote: is_academy=false + ufuldstændig kontrakt healer til standard-kontrakt; grad promoted; notify", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  const notify = spyNotify();
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 1, getMarketState, notify });
  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates.length, 1);
  assert.equal(rec.riderUpdates[0].is_academy, false);
  assert.ok(rec.riderUpdates[0].salary > 0, "ny standard-kontrakt-løn sat");
  assert.ok(rec.riderUpdates[0].salary !== RIDER.salary, "healer den ufuldstændige pakke (#2902-gate)");
  assert.equal(rec.gradUpdates[0].status, "promoted");
  assert.equal(notify.calls[0].type, "academy_graduated");
});

test("#7474: en samtidig afgørelse af samme række sender ikke en ekstra besked (compare-and-set)", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER, gradAlreadyResolved: true });
  const notify = spyNotify();
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 1, getMarketState, notify });
  assert.deepEqual(rec.gradUpdates[0].__eq2, ["status", "pending"], "opdateringen kræver status=pending");
  assert.equal(notify.calls.filter((c) => c.type === "academy_graduated").length, 0);
});

// #2881 regression: resolveGraduation(promote) overskrev UBETINGET
// salary/contract_length/contract_end_season på enhver graduerende akademirytter
// — samme #1309-invariant-brud som academyTransfer.js promote() (fixet i
// #2929), bare via graduerings-stien. Låser fast at en akademirytter med en
// KOMPLET, gyldig akademi-kontrakt IKKE får den rørt ved graduering — kun
// is_academy flipper.
test("resolveGraduation promote: #2881 — eksisterende akademi-kontrakt overlever UÆNDRET, kun is_academy flipper", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER_WITH_ACADEMY_CONTRACT });
  const notify = spyNotify();
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", action: "promote", seasonNumber: 2, getMarketState, notify });
  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates.length, 1);
  // #4619: squad skrives nu SAMMEN med is_academy (is_academy er afledt).
  // Kontraktfelterne er stadig UBERØRT — det er hele #2881-invarianten.
  assert.deepEqual(rec.riderUpdates[0], { squad: "senior", is_academy: false }, "kun trup-felterne sat — kontraktfelter UBERØRT");
  assert.equal(res.salary, RIDER_WITH_ACADEMY_CONTRACT.salary, "løn arvet uændret");
  assert.equal(rec.gradUpdates[0].status, "promoted");
  assert.equal(notify.calls[0].type, "academy_graduated");
});

test("#4619 resolveGraduation promote: junior→u23 laander i U23, IKKE i senior", async () => {
  // Den anden overgang. `to_squad` paa grad-raekken afgoer maalet, og is_academy
  // skal BLIVE true — rytteren er stadig ungdom, bare en trup hoejere.
  const { supabase, rec } = makeSupabase({
    gradRow: { id: "g2", status: "pending", from_squad: "junior", to_squad: "u23" },
    rider: RIDER_WITH_ACADEMY_CONTRACT,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", action: "promote", seasonNumber: 2, getMarketState, notify: spyNotify() });
  assert.equal(res.action, "promoted");
  assert.deepEqual(rec.riderUpdates[0], { squad: "u23", is_academy: true });
});

// #5903: spionen på oprydningen. Rækkefølgen tæller: oprydningen må først ske
// EFTER at trup-skiftet er skrevet (ellers kunne en fejlet update efterlade
// rytteren i den gamle trup uden hans løb).
function spyClear(rec) {
  const calls = [];
  const fn = async (_supabase, args) => {
    calls.push({ ...args, riderUpdatesBefore: rec.riderUpdates.length });
    return { cleared: 1 };
  };
  fn.calls = calls;
  return fn;
}

test("#5903 resolveGraduation promote junior→u23: rydder rytterens kommende løb uden for U23 efter skiftet", async () => {
  const { supabase, rec } = makeSupabase({
    gradRow: { id: "g2", status: "pending", from_squad: "junior", to_squad: "u23" },
    rider: RIDER_WITH_ACADEMY_CONTRACT,
  });
  const clear = spyClear(rec);
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r5", action: "promote", seasonNumber: 2, getMarketState, notify: spyNotify(),
    clearEntriesOutsideSquad: clear,
  });
  assert.equal(clear.calls.length, 1);
  assert.equal(clear.calls[0].riderId, "r5");
  assert.equal(clear.calls[0].squad, "u23");
  assert.equal(clear.calls[0].riderUpdatesBefore, 1, "oprydningen kører efter trup-opdateringen");
});

test("#5903 resolveGraduation sell: ingen trup-oprydning (rytteren bliver i sin trup indtil salget)", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: { id: "g1", status: "pending" }, rider: RIDER_WITH_ACADEMY_CONTRACT });
  const clear = spyClear(rec);
  await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r5", action: "sell", seasonNumber: 1, auctionConfig: DEFAULT_AUCTION_CONFIG,
    notify: spyNotify(), clearEntriesOutsideSquad: clear,
  });
  assert.equal(clear.calls.length, 0);
});

test("#5903 resolveGraduation promote: fejlet oprydning vælter ikke graduationen", async () => {
  const { supabase, rec } = makeSupabase({
    gradRow: { id: "g2", status: "pending", from_squad: "junior", to_squad: "u23" },
    rider: RIDER_WITH_ACADEMY_CONTRACT,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const orig = console.error;
  console.error = () => {};
  let res;
  try {
    // Mock-supabase kender ikke race_entries og kaster: den ægte safe-wrapper skal sluge det.
    res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", action: "promote", seasonNumber: 2, getMarketState, notify: spyNotify() });
  } finally {
    console.error = orig;
  }
  assert.equal(res.action, "promoted");
  assert.equal(rec.gradUpdates[0].status, "promoted");
});

test("#4619 resolveGraduation promote: grad-raekke UDEN trup-felter falder tilbage til senior", async () => {
  // Raekker fra foer #4619 har from_squad/to_squad = NULL. Fallback skal vaere
  // den gamle adfaerd (akademi → senior), ikke et kast.
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER_WITH_ACADEMY_CONTRACT });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", action: "promote", seasonNumber: 2, getMarketState, notify: spyNotify() });
  assert.deepEqual(rec.riderUpdates[0], { squad: "senior", is_academy: false });
});

test("#4619 resolveGraduation promote: fuld U23-trup afviser junior->u23", async () => {
  const { supabase } = makeSupabase({
    gradRow: { id: "g2", status: "pending", from_squad: "junior", to_squad: "u23" },
    rider: RIDER,
  });
  // Seniortruppen er HALVTOM — den maa ikke redde en fuld U23-trup.
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 5, balance: 5000 });
  await assert.rejects(
    () => resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW,
      teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 1,
      getMarketState, countSquad: async () => SQUAD_CAPS.u23, notify: spyNotify(),
    }),
    /squad_cap_violation/,
  );
});

test("#4619 resolveGraduation promote: FULD seniortrup blokerer IKKE junior->u23", async () => {
  // Den falske blokering: getTeamMarketState taeller kun seniorryttere
  // (akademiryttere tæller ALDRIG mod 30-cappen), saa en flytning der slet ikke
  // roerer seniortruppen maa ikke afvises af dens cap.
  const { supabase, rec } = makeSupabase({
    gradRow: { id: "g2", status: "pending", from_squad: "junior", to_squad: "u23" },
    rider: RIDER,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 1,
    getMarketState, countSquad: async () => 3, notify: spyNotify(),
  });
  assert.equal(res.action, "promoted");
  assert.deepEqual(rec.riderUpdates[0].squad, "u23");
});

test("#4619 defaultResolveGraduate: fuld seniortrup saelger IKKE en junior-graduate der har plads i U23", async () => {
  const { supabase, rec } = makeSupabase({
    gradRow: { id: "g2", status: "pending", from_squad: "junior", to_squad: "u23" },
    rider: RIDER,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", seasonNumber: 1,
    getMarketState, countSquad: async () => 3, notify: spyNotify(),
  });
  assert.equal(res.action, "promoted");
  assert.equal(rec.auctionInserts.length, 0, "ingen auktion oprettet");
});

test("resolveGraduation promote: afviser ved fuld senior-trup", async () => {
  const { supabase } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 });
  await assert.rejects(
    () => resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 1, getMarketState, notify: spyNotify() }),
    /squad_cap_violation/,
  );
});

test("resolveGraduation sell: opretter senior-auktion (seller=hold, is_youth=false); grad sold", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "sell", seasonNumber: 1, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify() });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
  assert.equal(rec.auctionInserts[0].seller_team_id, "t1");
  assert.equal(rec.auctionInserts[0].is_youth, false);
  assert.equal(rec.gradUpdates[0].status, "sold");
});

// #4004 (ejer-tillæg 21/8): den automatiserede FA-sti (createGraduateAuction)
// springer oprettelsen over — INGEN fejl — når den beregnede sluttid ville
// krydse sæson-transitionen. Grad-rækken forbliver 'pending', så et senere
// kald (næste sweep-run) opretter auktionen naturligt.
test("resolveGraduation sell: #4004 — springer auktionsoprettelse over når sluttid krydser sæson-transitionen; grad forbliver pending", async () => {
  const { supabase, rec } = makeSupabase({
    gradRow: PENDING_GRAD,
    rider: RIDER,
    upcomingSeason: { start_date: "2026-08-24" }, // grænse = 2026-08-23T18:00 dansk tid (CEST)
  });
  const now = new Date("2026-08-23T10:00:00Z"); // 12t-gulvet presser sluttid forbi grænsen
  const res = await resolveGraduation(supabase, {
    teamId: "t1", riderId: "r1", action: "sell", seasonNumber: 1,
    now, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify(),
  });
  assert.equal(res.action, "sell_deferred_season_boundary");
  assert.equal(rec.auctionInserts.length, 0, "ingen auktion oprettet");
  assert.equal(rec.gradUpdates.length, 0, "grad-status IKKE flyttet — forbliver pending");
});

test("resolveGraduation sell: #4004 — opretter normalt når sluttid ligger FØR sæson-transitionen", async () => {
  const { supabase, rec } = makeSupabase({
    gradRow: PENDING_GRAD,
    rider: RIDER,
    upcomingSeason: { start_date: "2026-08-24" }, // grænse = 2026-08-23T18:00 dansk tid (CEST)
  });
  const now = new Date("2026-08-01T10:00:00Z"); // langt før grænsen
  const res = await resolveGraduation(supabase, {
    teamId: "t1", riderId: "r1", action: "sell", seasonNumber: 1,
    now, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify(),
  });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
  assert.equal(rec.gradUpdates[0].status, "sold");
});

test("resolveGraduation release: free agent (team_id=NULL, is_academy=false); grad released", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "release", seasonNumber: 1, notify: spyNotify() });
  assert.equal(res.action, "released");
  assert.equal(rec.riderUpdates[0].team_id, null);
  assert.equal(rec.riderUpdates[0].is_academy, false);
  assert.equal(rec.gradUpdates[0].status, "released");
});

// #7488: rytteren er frigivet (eller flyttet) uden at grad-rækken blev lukket.
// Ingen af de tre grene må røre rytteren eller sende besked; rækken lukkes lydløst.
for (const action of ["promote", "sell", "release"]) {
  test(`resolveGraduation ${action}: #7488 — rytter ikke længere på holdet springes over, grad lukkes lydløst`, async () => {
    const offTeam = { ...RIDER, team_id: null };
    const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: offTeam });
    const notify = spyNotify();
    const res = await resolveGraduation(supabase, {
      now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action, seasonNumber: 1,
      auctionConfig: DEFAULT_AUCTION_CONFIG, notify,
    });
    assert.deepEqual(res, { riderId: "r1", action: "skipped", reason: "not_on_team" });
    assert.equal(rec.riderUpdates.length, 0, "rytteren røres ikke");
    assert.equal(rec.auctionInserts.length, 0, "ingen auktion");
    assert.equal(rec.listingUpdates.length, 0, "ingen listing-ændringer");
    assert.equal(notify.calls.length, 0, "ingen besked til manageren");
    assert.equal(rec.gradUpdates.length, 1);
    assert.equal(rec.gradUpdates[0].status, "released");
    assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g1"]);
    assert.deepEqual(rec.gradUpdates[0].__eq2, ["status", "pending"]);
  });
}

test("resolveGraduation: #7488 — rytter på et andet hold springes også over", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: { ...RIDER, team_id: "t2" } });
  const res = await resolveGraduation(supabase, {
    now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "release", seasonNumber: 1, notify: spyNotify(),
  });
  assert.equal(res.reason, "not_on_team");
  assert.equal(rec.riderUpdates.length, 0);
});

test("defaultResolveGraduate: #7488 — rytter uden hold kaster ikke (sweepet kan ikke gå i stå)", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: { ...RIDER, team_id: null } });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 5, balance: 5000 });
  const res = await defaultResolveGraduate(supabase, {
    now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify(),
  });
  assert.equal(res.action, "skipped");
  assert.equal(rec.riderUpdates.length, 0);
});

test("closePendingGraduationOnRelease: #7488 — lukker kun pending for (hold, rytter) lydløst; fejl kaster ikke", async () => {
  const calls = [];
  const mk = (error) => ({ from(table) {
    assert.equal(table, "academy_graduation");
    return { update(patch) { const eqs = []; const b = {
      eq(c, v) { eqs.push([c, v]); return b; },
      then(resolve, reject) { calls.push({ patch, eqs }); return Promise.resolve({ error }).then(resolve, reject); },
    }; return b; } };
  } });
  await closePendingGraduationOnRelease(mk(null), { teamId: "t1", riderId: "r1", now: CONTRACT_NOTICE_NOW });
  assert.equal(calls[0].patch.status, "released");
  assert.deepEqual(calls[0].eqs, [["team_id", "t1"], ["rider_id", "r1"], ["status", "pending"]]);
  await closePendingGraduationOnRelease(mk({ message: "boom" }), { teamId: "t1", riderId: "r1", now: CONTRACT_NOTICE_NOW });
  await closePendingGraduationOnRelease(mk(null), { teamId: null, riderId: "r1", now: CONTRACT_NOTICE_NOW });
  assert.equal(calls.length, 2, "ingen hold = intet kald");
});

// #2881-følgefund: release efterlod tidligere en fri agent med en IKKE-null
// akademi-kontrakt — brød "kontrakter kun på ejede ryttere"-invarianten
// (#1309) og ville få et senere contractOnAcquirePatch-kald (auktion/
// transfer) til fejlagtigt at bevare den stale kontrakt i stedet for at give
// en frisk. Låser fast at release nu nuller kontraktfelterne.
test("resolveGraduation release: #2881 — nuller salary/contract_length/contract_end_season (fri agent skal være kontraktløs)", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER_WITH_ACADEMY_CONTRACT });
  await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r5", action: "release", seasonNumber: 1, notify: spyNotify() });
  assert.equal(rec.riderUpdates[0].salary, null);
  assert.equal(rec.riderUpdates[0].contract_length, null);
  assert.equal(rec.riderUpdates[0].contract_end_season, null);
});

// #7284: en frigivet graduate efterlod tidligere et aabent transfer_listing.
test("#7284 resolveGraduation release: lukker rytterens aabne transfer_listings som withdrawn", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "release", seasonNumber: 1, notify: spyNotify() });
  assert.equal(rec.listingUpdates.length, 1);
  assert.equal(rec.listingUpdates[0].patch.status, "withdrawn");
  assert.deepEqual(rec.listingUpdates[0].filters.rider_id, ["r1"]);
  assert.deepEqual(rec.listingUpdates[0].filters.status, ["open", "negotiating"]);
});

test("resolveGraduation: afviser hvis ingen pending grad-row", async () => {
  const { supabase } = makeSupabase({ gradRow: null, rider: RIDER });
  await assert.rejects(
    () => resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 1, notify: spyNotify() }),
    /not_pending/,
  );
});

// #4484 regression: academy_graduation er UNIQUE(rider_id, season_id) — én
// række pr. rytter PR. SÆSON. En rytter med akademi-ophold over to sæsoner på
// samme hold har derfor to rækker, og det gamle opslag (team_id + rider_id,
// ingen status/sæson-scope) ramte dem begge → PostgREST svarede med fejl +
// data=null → kalderen læste "ingen række" → 'not_pending'.
//
// Målt i prod 31/8: én rytter (S2 'sold' + S3 'pending') fik graduerings-
// sweepet til at fejle 23 gange på én nat, og manageren fik 409 på sin egen
// promovér/sælg/slip-knap. Låser fast at opslaget nu rammer PENDING-rækken.
const SOLD_GRAD_PREV_SEASON = { id: "g-s2", team_id: "t1", rider_id: "r1", status: "sold", created_at: "2026-07-26T19:30:44Z" };
const PENDING_GRAD_THIS_SEASON = { id: "g-s3", team_id: "t1", rider_id: "r1", status: "pending", created_at: "2026-08-23T18:32:01Z" };

test("resolveGraduation: #4484 — rytter med grad-række i to sæsoner resolveres (rammer den pending, ikke begge)", async () => {
  const { supabase, rec } = makeSupabase({
    gradRows: [SOLD_GRAD_PREV_SEASON, PENDING_GRAD_THIS_SEASON],
    rider: RIDER,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 3, getMarketState, notify: spyNotify() });
  assert.equal(res.action, "promoted");
  assert.equal(rec.gradUpdates.length, 1, "kun ÉN grad-række rørt");
  assert.equal(rec.gradUpdates[0].status, "promoted");
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g-s3"], "opdaterer den pending række fra i år, ikke sidste sæsons solgte");
});

test("defaultResolveGraduate: #4484 — sweep-stien fejler ikke længere på en to-sæsoners rytter", async () => {
  const { supabase, rec } = makeSupabase({
    gradRows: [SOLD_GRAD_PREV_SEASON, PENDING_GRAD_THIS_SEASON],
    rider: RIDER,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 3, getMarketState, notify: spyNotify() });
  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates[0].is_academy, false);
});

// Forsvar i dybden: skulle to rækker begge stå 'pending' (fx en sæson hvor
// sweepet aldrig nåede at resolve den gamle), tager opslaget den NYESTE —
// den aktive sæsons — i stedet for at fejle igen.
test("resolveGraduation: #4484 — to PENDING rækker → nyeste vinder, ingen fejl", async () => {
  const { supabase, rec } = makeSupabase({
    gradRows: [
      { ...SOLD_GRAD_PREV_SEASON, status: "pending" },
      PENDING_GRAD_THIS_SEASON,
    ],
    rider: RIDER,
  });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "promote", seasonNumber: 3, getMarketState, notify: spyNotify() });
  assert.equal(res.action, "promoted");
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g-s3"], "nyeste (aktive sæsons) række");
});

test("resolveGraduation: afviser ugyldig action", async () => {
  const { supabase } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  await assert.rejects(
    () => resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "bogus", seasonNumber: 1, notify: spyNotify() }),
    /invalid_action/,
  );
});

// ─── defaultResolveGraduate ───────────────────────────────────────────────────

test("defaultResolveGraduate: promover når plads + solvent", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, notify: spyNotify() });
  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates[0].is_academy, false);
});

test("defaultResolveGraduate: sælger når trup fuld", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify() });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
});

test("defaultResolveGraduate: sælger når hold i gæld (konservativ auto-default)", async () => {
  const { supabase } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: -2000 });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", seasonNumber: 1, getMarketState, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify() });
  assert.equal(res.action, "sold");
});

// ─── #4495 · usolgt graduate-auktion → fri agent ────────────────────────────────
// Kontrakten stod i createGraduateAuction's docblok ("free agent ved ingen bud")
// men fandtes ikke i koden: kun vinder-stien flippede is_academy, så en auktion
// uden bud efterlod rytteren hos sælgeren med is_academy=true og en grad-række
// der allerede var stemplet 'sold'. 8 ryttere på 22-23 år på 6 hold i prod 31/8.

const STUCK_ACADEMY_RIDER = {
  id: "r9", team_id: "t1", is_academy: true, firstname: "Unsold", lastname: "Graduate",
};
const SOLD_GRAD = { id: "g-sold", team_id: "t1", rider_id: "r9", status: "sold" };

test("#4495 releaseUnsoldGraduate: usolgt graduate bliver fri agent (team_id NULL, is_academy false, kontraktfelter nullet)", async () => {
  const { supabase, rec } = makeSupabase({ rider: STUCK_ACADEMY_RIDER, gradRows: [SOLD_GRAD] });
  const notify = spyNotify();
  const res = await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify });

  assert.equal(res.released, true);
  assert.equal(rec.riderUpdates.length, 1);
  assert.equal(rec.riderUpdates[0].team_id, null);
  assert.equal(rec.riderUpdates[0].is_academy, false);
  // #1309: kontrakter kun på ejede ryttere — ellers arver et senere
  // contractOnAcquirePatch-kald fejlagtigt akademi-kontrakten.
  assert.equal(rec.riderUpdates[0].salary, null);
  assert.equal(rec.riderUpdates[0].contract_length, null);
  assert.equal(rec.riderUpdates[0].contract_end_season, null);
  assert.equal(notify.calls.length, 1);
  assert.equal(notify.calls[0].type, "academy_graduated");
});

test("#7284 releaseUnsoldGraduate: lukker rytterens aabne transfer_listings som withdrawn", async () => {
  const { supabase, rec } = makeSupabase({ rider: STUCK_ACADEMY_RIDER, gradRows: [SOLD_GRAD] });
  await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify: spyNotify() });
  assert.equal(rec.listingUpdates.length, 1);
  assert.equal(rec.listingUpdates[0].patch.status, "withdrawn");
  assert.deepEqual(rec.listingUpdates[0].filters.rider_id, ["r9"]);
});

test("#7284 listing-fejl vaelter ikke graduationen: release-gren faerdiggoeres stadig", async () => {
  const { supabase, rec } = makeSupabase({ gradRow: PENDING_GRAD, rider: RIDER, listingError: { message: "boom" } });
  const res = await resolveGraduation(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", action: "release", seasonNumber: 1, notify: spyNotify() });
  assert.equal(res.action, "released");
  assert.equal(rec.gradUpdates[0].status, "released");
});

test("#7284 listing-fejl vaelter ikke graduationen: releaseUnsoldGraduate restemper og notificerer stadig", async () => {
  const { supabase, rec } = makeSupabase({ rider: STUCK_ACADEMY_RIDER, gradRows: [SOLD_GRAD], listingError: { message: "boom" } });
  const notify = spyNotify();
  const res = await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify });
  assert.equal(res.released, true);
  assert.equal(rec.gradUpdates[0].status, "released");
  assert.equal(notify.calls.length, 1);
});

test("#7284 releaseUnsoldGraduate: idempotent no-op rorer ikke transfer_listings", async () => {
  const { supabase, rec } = makeSupabase({ rider: { ...STUCK_ACADEMY_RIDER, is_academy: false }, gradRows: [SOLD_GRAD] });
  await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify: spyNotify() });
  assert.equal(rec.listingUpdates.length, 0);
});

test("#4495 releaseUnsoldGraduate: retter den fejlagtige 'sold'-stempling til 'released'", async () => {
  const { supabase, rec } = makeSupabase({ rider: STUCK_ACADEMY_RIDER, gradRows: [SOLD_GRAD] });
  await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify: spyNotify() });
  assert.equal(rec.gradUpdates.length, 1);
  assert.equal(rec.gradUpdates[0].status, "released");
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g-sold"]);
});

test("#4495 releaseUnsoldGraduate: uden 'sold'-række frigives rytteren stadig (best-effort restempling)", async () => {
  const { supabase, rec } = makeSupabase({ rider: STUCK_ACADEMY_RIDER, gradRows: [] });
  const res = await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify: spyNotify() });
  assert.equal(res.released, true);
  assert.equal(rec.gradUpdates.length, 0);
});

test("#4495 releaseUnsoldGraduate: idempotent — rytter der ikke længere er akademi røres ikke", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...STUCK_ACADEMY_RIDER, is_academy: false },
    gradRows: [SOLD_GRAD],
  });
  const notify = spyNotify();
  const res = await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify });
  assert.equal(res.released, false);
  assert.equal(res.reason, "not_academy");
  assert.equal(rec.riderUpdates.length, 0);
  assert.equal(notify.calls.length, 0);
});

test("#4495 releaseUnsoldGraduate: rytter der imens er skiftet hold røres ikke", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...STUCK_ACADEMY_RIDER, team_id: "t-other" },
    gradRows: [SOLD_GRAD],
  });
  const res = await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify: spyNotify() });
  assert.equal(res.released, false);
  assert.equal(res.reason, "not_on_team");
  assert.equal(rec.riderUpdates.length, 0);
});

test("#4495 releaseUnsoldGraduate: ukendt rytter giver rider_not_found uden writes", async () => {
  const { supabase, rec } = makeSupabase({ rider: null, gradRows: [] });
  const res = await releaseUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r9", notify: spyNotify() });
  assert.equal(res.released, false);
  assert.equal(res.reason, "rider_not_found");
  assert.equal(rec.riderUpdates.length, 0);
});

// ─── completeStuckPromotion (#4495-reparation, 5/9) ────────────────────────────
// Tilstand (b): grad-række 'promoted' men is_academy stadig true — samme felter
// + cap-tjek som resolveGraduation's promote-gren, men UDEN en pending grad-
// række at resolve'e imod (den findes allerede, afsluttet).

const STUCK_PROMOTED_RIDER = {
  id: "r11", team_id: "t1", is_academy: true, firstname: "Halfway", lastname: "Promoted",
  salary: 500, contract_length: null, contract_end_season: null,
};

test("#4495 completeStuckPromotion: fuldfører — is_academy=false, kontrakt healet, notify", async () => {
  const { supabase, rec } = makeSupabase({ rider: STUCK_PROMOTED_RIDER });
  const notify = spyNotify();
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await completeStuckPromotion(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r11", seasonNumber: 3, getMarketState, notify });
  assert.equal(res.completed, true);
  assert.equal(rec.riderUpdates.length, 1);
  assert.equal(rec.riderUpdates[0].is_academy, false);
  assert.ok(rec.riderUpdates[0].salary > 0);
  assert.equal(notify.calls[0].type, "academy_graduated");
  assert.equal(notify.calls[0].metadata.messageCode, "notif.academyGraduated.promote");
});

test("#5903 completeStuckPromotion: rydder ungdomsløbene efter skiftet til senior", async () => {
  const { supabase, rec } = makeSupabase({ rider: STUCK_PROMOTED_RIDER });
  const clear = spyClear(rec);
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  await completeStuckPromotion(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r11", seasonNumber: 3, getMarketState, notify: spyNotify(), clearEntriesOutsideSquad: clear,
  });
  assert.equal(clear.calls.length, 1);
  assert.equal(clear.calls[0].squad, "senior");
  assert.equal(clear.calls[0].riderUpdatesBefore, 1);
});

test("#5903 completeStuckPromotion: allerede løst → ingen oprydning", async () => {
  const { supabase, rec } = makeSupabase({ rider: { ...STUCK_PROMOTED_RIDER, is_academy: false } });
  const clear = spyClear(rec);
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  await completeStuckPromotion(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r11", seasonNumber: 3, getMarketState, notify: spyNotify(), clearEntriesOutsideSquad: clear,
  });
  assert.equal(clear.calls.length, 0);
});

test("#4495 completeStuckPromotion: afviser ved fuld senior-trup (squad_cap_violation)", async () => {
  const { supabase } = makeSupabase({ rider: STUCK_PROMOTED_RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 });
  await assert.rejects(
    () => completeStuckPromotion(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r11", seasonNumber: 3, getMarketState, notify: spyNotify() }),
    /squad_cap_violation/,
  );
});

test("#4495 completeStuckPromotion: idempotent — rytter der ikke længere er akademi røres ikke", async () => {
  const { supabase, rec } = makeSupabase({ rider: { ...STUCK_PROMOTED_RIDER, is_academy: false } });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await completeStuckPromotion(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r11", seasonNumber: 3, getMarketState, notify: spyNotify() });
  assert.equal(res.completed, false);
  assert.equal(res.reason, "not_academy");
  assert.equal(rec.riderUpdates.length, 0);
});

test("#4495 completeStuckPromotion: rytter der imens er skiftet hold røres ikke", async () => {
  const { supabase, rec } = makeSupabase({ rider: { ...STUCK_PROMOTED_RIDER, team_id: "t-other" } });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await completeStuckPromotion(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r11", seasonNumber: 3, getMarketState, notify: spyNotify() });
  assert.equal(res.completed, false);
  assert.equal(res.reason, "not_on_team");
  assert.equal(rec.riderUpdates.length, 0);
});

// ─── resolveUnsoldGraduate (#4495, ejer-ændring 6/9) ──────────────────────────
// "Kan han ikke automatisk rykkes op på seniorholdet, når han ikke kan være på
// ungdomsholdet mere?" Udgangen for en graduate-auktion uden bud er nu
// promovér-FØRST (friskt plads+råd-tjek), slip kun som sidste led.

const UNSOLD_GRADUATE = {
  id: "r9", team_id: "t1", is_academy: true, firstname: "Unsold", lastname: "Graduate",
  current_production_value: 12000, salary: 900, contract_length: 2, contract_end_season: 4,
};
const ROOM_AND_MONEY = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });

test("#4495 resolveUnsoldGraduate: plads + råd → promoverer, rytteren BLIVER på holdet", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  const notify = spyNotify();
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, getMarketState: ROOM_AND_MONEY, notify,
  });

  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates.length, 1);
  assert.equal(rec.riderUpdates[0].is_academy, false);
  // Oprykning flytter IKKE rytteren væk fra holdet, og en komplet kontrakt
  // arves uændret (#2881/#1309 — regenerér aldrig).
  assert.equal("team_id" in rec.riderUpdates[0], false);
  assert.equal("salary" in rec.riderUpdates[0], false);
  assert.equal(notify.calls.length, 1);
  assert.equal(notify.calls[0].metadata.messageCode, "notif.academyGraduated.unsoldPromoted");
});

test("#4495 resolveUnsoldGraduate: promovering restempler den fejlagtige 'sold'-række til 'promoted'", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, getMarketState: ROOM_AND_MONEY, notify: spyNotify(),
  });
  assert.equal(rec.gradUpdates.length, 1);
  assert.equal(rec.gradUpdates[0].status, "promoted");
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g-sold"]);
});

test("#4495 resolveUnsoldGraduate: fuld seniortrup → slip (sidste led i kæden)", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  const notify = spyNotify();
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, notify,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 }),
  });

  assert.equal(res.action, "released");
  assert.equal(rec.riderUpdates.length, 1);
  assert.equal(rec.riderUpdates[0].team_id, null);
  assert.equal(rec.riderUpdates[0].is_academy, false);
  assert.equal(rec.riderUpdates[0].salary, null);
  assert.equal(rec.gradUpdates[0].status, "released");
  assert.equal(notify.calls[0].metadata.messageCode, "notif.academyGraduated.unsold");
});

test("#4495 resolveUnsoldGraduate: negativ saldo → slip (samme råd-kriterium som defaultResolveGraduate)", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, notify: spyNotify(),
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: -1 }),
  });
  assert.equal(res.action, "released");
  assert.equal(rec.riderUpdates[0].team_id, null);
});

test("#4495 resolveUnsoldGraduate: race mellem tjek og skriv (squad_cap_violation) falder til slip", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  let calls = 0;
  // 1. kald: resolveUnsoldGraduates eget tjek siger plads. 2. kald:
  // completeStuckPromotions INTERNE tjek lige før skrivningen siger fuld trup —
  // en anden handling tog pladsen imens.
  const getMarketState = async () => {
    calls += 1;
    return calls === 1
      ? { squad_limits: { max: 30 }, future_count: 10, balance: 5000 }
      : { squad_limits: { max: 30 }, future_count: 30, balance: 5000 };
  };
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, getMarketState, notify: spyNotify(),
  });
  assert.equal(res.action, "released");
  assert.equal(rec.riderUpdates.length, 1, "promote-forsøget skrev intet — kastede FØR update");
  assert.equal(rec.riderUpdates[0].team_id, null);
});

test("#4495 resolveUnsoldGraduate: rytter der ikke længere er akademi røres slet ikke", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...UNSOLD_GRADUATE, is_academy: false }, gradRows: [SOLD_GRAD],
  });
  const notify = spyNotify();
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, getMarketState: ROOM_AND_MONEY, notify,
  });
  assert.equal(res.action, "skipped");
  assert.equal(res.reason, "not_academy");
  assert.equal(rec.riderUpdates.length, 0);
  assert.equal(rec.gradUpdates.length, 0);
  assert.equal(notify.calls.length, 0);
});

test("#4495 resolveUnsoldGraduate: rytter der imens er skiftet hold røres slet ikke", async () => {
  const { supabase, rec } = makeSupabase({
    rider: { ...UNSOLD_GRADUATE, team_id: "t-other" }, gradRows: [SOLD_GRAD],
  });
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, getMarketState: ROOM_AND_MONEY, notify: spyNotify(),
  });
  assert.equal(res.action, "skipped");
  assert.equal(res.reason, "not_on_team");
  assert.equal(rec.riderUpdates.length, 0);
});

test("#4495 resolveUnsoldGraduate: ukendt sæsonnummer springer oprykningen over og slipper", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  let marketReads = 0;
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", notify: spyNotify(),
    getMarketState: async () => { marketReads += 1; return { squad_limits: { max: 30 }, future_count: 1, balance: 5000 }; },
  });
  // Uden sæsonnummer kan contract_end_season ikke dateres — gæt aldrig, slip i
  // stedet (dokumenteret udgang). Plads/råd slås derfor slet ikke op.
  assert.equal(res.action, "released");
  assert.equal(marketReads, 0);
  assert.equal(rec.riderUpdates[0].team_id, null);
});

// ─── resolveNeverGraduated (#4495-reparation, 5/9) ─────────────────────────────
// Tilstand (c): INGEN grad-række overhovedet — default-kæden (YOUTH_RULES §2.2):
// promovér hvis plads+råd, ellers sælg, ellers slip. Genbruger completeStuck-
// Promotion, den eksporterede createGraduateAuction og releaseUnsoldGraduate —
// ingen ny implementation.

const NEVER_GRADUATED_RIDER = {
  id: "r12", team_id: "t1", is_academy: true, firstname: "Never", lastname: "Offered",
  base_value: 100000, prize_earnings_bonus: 0, market_value: 100000,
  salary: 500, contract_length: null, contract_end_season: null,
};

test("#4495 resolveNeverGraduated: plads + råd → promoverer (default-kædens 1. led)", async () => {
  const { supabase, rec } = makeSupabase({ rider: NEVER_GRADUATED_RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 });
  const res = await resolveNeverGraduated(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r12", seasonNumber: 3, getMarketState, notify: spyNotify() });
  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates[0].is_academy, false);
  assert.equal(rec.auctionInserts.length, 0);
});

test("#4495 resolveNeverGraduated: ingen plads → sælger (default-kædens 2. led, graduate-auktion)", async () => {
  const { supabase, rec } = makeSupabase({ rider: NEVER_GRADUATED_RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 });
  const res = await resolveNeverGraduated(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r12", seasonNumber: 3, getMarketState, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify() });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
  assert.equal(rec.auctionInserts[0].is_youth, false);
  assert.equal(rec.riderUpdates.length, 0, "is_academy rører IKKE ved salg — uændret til auktionen afgøres");
});

test("#4495 resolveNeverGraduated: negativ saldo → sælger (default-kædens 2. led)", async () => {
  const { supabase, rec } = makeSupabase({ rider: NEVER_GRADUATED_RIDER });
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: -2000 });
  const res = await resolveNeverGraduated(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r12", seasonNumber: 3, getMarketState, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify() });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
});

test("#4495 resolveNeverGraduated: salg udskudt af #4004-sæsongrænsen → sidste led, slip", async () => {
  const { supabase, rec } = makeSupabase({
    rider: NEVER_GRADUATED_RIDER,
    upcomingSeason: { start_date: "2026-08-24" }, // grænse = 2026-08-23T18:00 dansk tid
  });
  const now = new Date("2026-08-23T10:00:00Z"); // 12t-gulvet presser sluttid forbi grænsen
  const getMarketState = async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 }); // ingen plads → forsøg salg
  const res = await resolveNeverGraduated(supabase, { teamId: "t1", riderId: "r12", seasonNumber: 3, now, getMarketState, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify() });
  assert.equal(res.action, "released");
  assert.equal(rec.auctionInserts.length, 0, "auktion ikke oprettet — sæsongrænsen blokerede");
  assert.equal(rec.riderUpdates[0].team_id, null);
  assert.equal(rec.riderUpdates[0].is_academy, false);
});

test("#4495 resolveNeverGraduated: race mellem tjek og skriv (squad_cap_violation) falder til salg", async () => {
  const { supabase, rec } = makeSupabase({ rider: NEVER_GRADUATED_RIDER });
  let calls = 0;
  // Første kald (resolveNeverGraduateds eget tjek) siger plads; andet kald
  // (completeStuckPromotion's INTERNE tjek, lige før selve skrivningen) siger
  // fuld trup — modellerer en anden handling der lige har taget pladsen imens.
  const getMarketState = async () => {
    calls += 1;
    return calls === 1
      ? { squad_limits: { max: 30 }, future_count: 10, balance: 5000 }
      : { squad_limits: { max: 30 }, future_count: 30, balance: 5000 };
  };
  const res = await resolveNeverGraduated(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r12", seasonNumber: 3, getMarketState, auctionConfig: DEFAULT_AUCTION_CONFIG, notify: spyNotify() });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
  assert.equal(rec.riderUpdates.length, 0, "promote-forsøget skrev intet — kastede squad_cap_violation FØR update");
});

test("#4495 resolveNeverGraduated: rytter der imens er kommet videre (is_academy=false) springes over", async () => {
  const { supabase, rec } = makeSupabase({ rider: { ...NEVER_GRADUATED_RIDER, is_academy: false } });
  const res = await resolveNeverGraduated(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r12", seasonNumber: 3, notify: spyNotify() });
  assert.equal(res.action, "skipped");
  assert.equal(res.reason, "already_resolved");
  assert.equal(rec.riderUpdates.length, 0);
  assert.equal(rec.auctionInserts.length, 0);
});

// ─── #6710: "Afventer oprykning" i stedet for salg/slip ved fuld mål-trup ─────
// Plan-PR 1 i #5833 (ejer-go 16/10). Flag on: fuld mål-trup → rytteren bliver i
// sin trup med klub og kontrakt og venter (riders.promotion_pending_*), grad-
// rækken lukkes 'expired'. Flag off: den gamle kæde, uændret.

const FLAG_ON = async () => true;
const FLAG_OFF = async () => false;
const JUNIOR_GRAD = { id: "g7", team_id: "t1", rider_id: "r1", status: "pending", from_squad: "junior", to_squad: "u23" };
const U23_GRAD = { id: "g8", team_id: "t1", rider_id: "r1", status: "pending", from_squad: "u23", to_squad: "senior" };

test("#6710 isPromotionPendingEnabled: kun 'on'/true taender; beta, off, fravaer og fejl er off", async () => {
  const flagClient = (value, error = null) => ({
    from(table) {
      assert.equal(table, "app_config");
      return { select() { return { eq(col, key) { assert.equal(key, PROMOTION_PENDING_FLAG_KEY); return { maybeSingle: async () => ({ data: value === undefined ? null : { value }, error }) }; } }; } };
    },
  });
  assert.equal(await isPromotionPendingEnabled(flagClient("on")), true);
  assert.equal(await isPromotionPendingEnabled(flagClient(true)), true);
  assert.equal(await isPromotionPendingEnabled(flagClient("beta")), false);
  assert.equal(await isPromotionPendingEnabled(flagClient("off")), false);
  assert.equal(await isPromotionPendingEnabled(flagClient(undefined)), false);
  assert.equal(await isPromotionPendingEnabled(flagClient("on", { message: "boom" })), false);
});

test("#6710 isPromotionPendingActive: kun aktiv mens rytteren staar UNDER maal-truppen", () => {
  assert.equal(isPromotionPendingActive({ squad: "junior", is_academy: true, promotion_pending_to: "u23" }), true);
  assert.equal(isPromotionPendingActive({ squad: "u23", is_academy: true, promotion_pending_to: "senior" }), true);
  // Flyttet op ad en anden vej (Move squad, Graduation Day) → gamle felter er harmloese.
  assert.equal(isPromotionPendingActive({ squad: "u23", is_academy: true, promotion_pending_to: "u23" }), false);
  assert.equal(isPromotionPendingActive({ squad: "senior", is_academy: false, promotion_pending_to: "u23" }), false);
  assert.equal(isPromotionPendingActive({ squad: "junior", is_academy: true, promotion_pending_to: null }), false);
  assert.equal(isPromotionPendingActive({ squad: "junior", is_academy: true, promotion_pending_to: "bogus" }), false);
  assert.equal(isPromotionPendingActive(null), false);
});

test("#6710 defaultResolveGraduate flag ON + fuld U23-trup: afventer i stedet for salg; klub, trup og kontrakt uroert", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [JUNIOR_GRAD], rider: RIDER });
  const notify = spyNotify();
  const now = new Date("2026-10-25T21:00:00Z");
  const res = await defaultResolveGraduate(supabase, {
    teamId: "t1", riderId: "r1", seasonNumber: 1, now,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 }),
    countSquad: async () => SQUAD_CAPS.u23, notify, isPendingEnabled: FLAG_ON,
  });

  assert.deepEqual(res, { riderId: "r1", action: "pending", to: "u23" });
  assert.equal(rec.auctionInserts.length, 0, "ingen auktion");
  assert.equal(rec.riderUpdates.length, 1);
  // KUN ventefelterne skrives: squad/is_academy/team_id/kontrakt er uroerte.
  assert.deepEqual(rec.riderUpdates[0], { promotion_pending_to: "u23", promotion_pending_since: now.toISOString() });
  assert.equal(rec.gradUpdates.length, 1);
  assert.equal(rec.gradUpdates[0].status, PROMOTION_PENDING_GRAD_STATUS);
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g7"]);
  assert.equal(notify.calls.length, 1);
  assert.equal(notify.calls[0].type, "academy_graduated");
  assert.equal(notify.calls[0].metadata.titleCode, "notif.promotionPending.title");
  assert.equal(notify.calls[0].metadata.messageCode, "notif.promotionPending.u23");
  assert.deepEqual(notify.calls[0].metadata.messageParams, { name: "Grad Uate" });
});

test("#6710 defaultResolveGraduate flag ON + fuld seniortrup (u23->senior): afventer senior-plads", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [U23_GRAD], rider: RIDER });
  const notify = spyNotify();
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", seasonNumber: 1,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 }),
    notify, isPendingEnabled: FLAG_ON, auctionConfig: DEFAULT_AUCTION_CONFIG,
  });
  assert.equal(res.action, "pending");
  assert.equal(res.to, "senior");
  assert.equal(rec.auctionInserts.length, 0);
  assert.equal(notify.calls[0].metadata.messageCode, "notif.promotionPending.senior");
});

test("#6710 defaultResolveGraduate flag ON + fuld trup + negativ saldo: afventer (pladsen er grunden, ikke salg)", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [U23_GRAD], rider: RIDER });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", seasonNumber: 1,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: -500 }),
    notify: spyNotify(), isPendingEnabled: FLAG_ON, auctionConfig: DEFAULT_AUCTION_CONFIG,
  });
  assert.equal(res.action, "pending");
  assert.equal(rec.auctionInserts.length, 0);
});

test("#6710 defaultResolveGraduate flag ON + plads: promoverer som foer, flaget roerer intet", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [JUNIOR_GRAD], rider: RIDER });
  let flagReads = 0;
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", seasonNumber: 1,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 }),
    countSquad: async () => 4, notify: spyNotify(),
    isPendingEnabled: async () => { flagReads += 1; return true; },
  });
  assert.equal(res.action, "promoted");
  assert.equal(rec.riderUpdates[0].squad, "u23");
  assert.equal("promotion_pending_to" in rec.riderUpdates[0], false, "ingen nye kolonner paa promote-stien");
  assert.equal(flagReads, 0, "flaget laeses kun naar der IKKE er plads");
});

test("#6710 defaultResolveGraduate flag ON + plads men negativ saldo: saelger som foer", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [U23_GRAD], rider: RIDER });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", seasonNumber: 1,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: -1 }),
    notify: spyNotify(), isPendingEnabled: FLAG_ON, auctionConfig: DEFAULT_AUCTION_CONFIG,
  });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
});

test("#6710 defaultResolveGraduate flag OFF + fuld U23-trup: dagens adfaerd (saelg), ingen nye kolonner", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [JUNIOR_GRAD], rider: RIDER });
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", seasonNumber: 1,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 }),
    countSquad: async () => SQUAD_CAPS.u23, notify: spyNotify(), isPendingEnabled: FLAG_OFF, auctionConfig: DEFAULT_AUCTION_CONFIG,
  });
  assert.equal(res.action, "sold");
  assert.equal(rec.auctionInserts.length, 1);
  assert.ok(rec.riderUpdates.every((u) => !("promotion_pending_to" in u)));
  assert.ok(rec.gradUpdates.every((u) => u.status !== PROMOTION_PENDING_GRAD_STATUS));
});

test("#6710 defaultResolveGraduate flag ON: race mellem tjek og skriv (squad_cap_violation) → afventer, ikke salg", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [JUNIOR_GRAD], rider: RIDER });
  let counts = 0;
  // 1. taelling (defaultResolve): plads. 2. taelling (resolveGraduation's promote): fuld.
  const countSquad = async () => { counts += 1; return counts === 1 ? SQUAD_CAPS.u23 - 1 : SQUAD_CAPS.u23; };
  const res = await defaultResolveGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", seasonNumber: 1,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: 5000 }),
    countSquad, notify: spyNotify(), isPendingEnabled: FLAG_ON, auctionConfig: DEFAULT_AUCTION_CONFIG,
  });
  assert.equal(res.action, "pending");
  assert.equal(rec.auctionInserts.length, 0);
});

test("#6710 markPromotionPending: idempotent — samme maal beholder since og sender ingen ny besked", async () => {
  const since = "2026-10-20T10:00:00.000Z";
  const { supabase, rec } = makeSupabase({
    gradRows: [JUNIOR_GRAD],
    rider: { ...RIDER, promotion_pending_to: "u23", promotion_pending_since: since },
  });
  const notify = spyNotify();
  const res = await markPromotionPending(supabase, {
    teamId: "t1", riderId: "r1", targetSquad: "u23", grad: JUNIOR_GRAD, now: new Date("2026-11-30T21:00:00Z"), notify,
  });
  assert.equal(res.action, "pending");
  assert.equal(rec.riderUpdates[0].promotion_pending_since, since);
  assert.equal(notify.calls.length, 0);
});

test("#6710 markPromotionPending: rytter paa et andet hold roeres ikke", async () => {
  const { supabase, rec } = makeSupabase({ gradRows: [JUNIOR_GRAD], rider: { ...RIDER, team_id: "t2" } });
  const res = await markPromotionPending(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r1", targetSquad: "u23", grad: JUNIOR_GRAD, notify: spyNotify(),
  });
  assert.deepEqual(res, { riderId: "r1", action: "skipped", reason: "not_on_team" });
  assert.equal(rec.riderUpdates.length, 0);
  assert.equal(rec.gradUpdates.length, 0);
});

test("#6710 markPromotionPending: ugyldigt maal kaster", async () => {
  const { supabase } = makeSupabase({ rider: RIDER });
  await assert.rejects(
    () => markPromotionPending(supabase, { now: CONTRACT_NOTICE_NOW, teamId: "t1", riderId: "r1", targetSquad: "junior", notify: spyNotify() }),
    /invalid targetSquad/,
  );
});

test("#6710 resolveUnsoldGraduate flag ON + fuld seniortrup: afventer i stedet for slip; 'sold' restemples 'expired'", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  const notify = spyNotify();
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, notify, isPendingEnabled: FLAG_ON,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 }),
  });
  assert.deepEqual(res, { riderId: "r9", action: "pending" });
  assert.equal(rec.riderUpdates.length, 1);
  assert.equal(rec.riderUpdates[0].promotion_pending_to, "senior");
  assert.equal("team_id" in rec.riderUpdates[0], false, "rytteren bliver paa holdet");
  assert.equal(rec.gradUpdates.length, 1);
  assert.equal(rec.gradUpdates[0].status, PROMOTION_PENDING_GRAD_STATUS);
  assert.deepEqual(rec.gradUpdates[0].__eq, ["id", "g-sold"]);
  assert.equal(notify.calls[0].metadata.messageCode, "notif.promotionPending.senior");
});

test("#6710 resolveUnsoldGraduate flag ON + race (squad_cap_violation): afventer, slipper ikke", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  let calls = 0;
  const getMarketState = async () => {
    calls += 1;
    return calls === 1
      ? { squad_limits: { max: 30 }, future_count: 10, balance: 5000 }
      : { squad_limits: { max: 30 }, future_count: 30, balance: 5000 };
  };
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, getMarketState, notify: spyNotify(), isPendingEnabled: FLAG_ON,
  });
  assert.equal(res.action, "pending");
  assert.ok(rec.riderUpdates.every((u) => u.team_id !== null));
});

test("#6710 resolveUnsoldGraduate flag ON + plads men negativ saldo: slipper som foer (ikke pga. plads)", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, notify: spyNotify(), isPendingEnabled: FLAG_ON,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 10, balance: -1 }),
  });
  assert.equal(res.action, "released");
  assert.equal(rec.riderUpdates[0].team_id, null);
});

test("#6710 resolveUnsoldGraduate flag OFF + fuld seniortrup: slipper som foer", async () => {
  const { supabase, rec } = makeSupabase({ rider: UNSOLD_GRADUATE, gradRows: [SOLD_GRAD] });
  const res = await resolveUnsoldGraduate(supabase, { now: CONTRACT_NOTICE_NOW,
    teamId: "t1", riderId: "r9", seasonNumber: 3, notify: spyNotify(), isPendingEnabled: FLAG_OFF,
    getMarketState: async () => ({ squad_limits: { max: 30 }, future_count: 30, balance: 5000 }),
  });
  assert.equal(res.action, "released");
  assert.equal(rec.riderUpdates[0].team_id, null);
});
