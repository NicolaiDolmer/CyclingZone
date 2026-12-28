import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyRaises, assertUntil, onlyApproved, planRaises, restoreRaises } from "./raise-9987-picked-sponsor-deals.js";
import { generateOffers } from "../lib/sponsorOffers.js";
import { renownTarget } from "../lib/renownEngine.js";

const SEASON = 8;
const DAYS = 26;
const UNTIL = "2026-12-29T12:00:00Z";
const STANDINGS = [
  { team_id: "best", division: 2, rank_in_division: 1, total_points: 900 },
  { team_id: "mid", division: 2, rank_in_division: 2, total_points: 300 },
  { team_id: "last", division: 2, rank_in_division: 3, total_points: 0 },
];
const FLAT = renownTarget({ division: 2, lastSeasonStanding: null, divisionStandings: [] });
const RIGHT = renownTarget({ division: 2, lastSeasonStanding: STANDINGS[0], divisionStandings: STANDINGS });

function deal(teamId, variant, target, over = {}) {
  const o = generateOffers({ teamId, seasonNumber: SEASON, renownTargetValue: target, calendarDays: DAYS }).find((x) => x.variant === variant);
  return {
    id: `c-${teamId}`, team_id: teamId, status: "pending", start_season: SEASON, variant, signed_division: 2,
    sponsor_name: o.sponsorName, guaranteed_base: o.guaranteedBase, guaranteed_fraction: o.guaranteedFraction,
    race_day_share: o.raceDayShare, per_race_day_rate: o.perRaceDayRate, bonus_clauses: o.clauses,
    created_at: "2026-12-27T10:00:00Z", ...over,
  };
}
const plan = (contracts) => planRaises({ contracts, standings: STANDINGS, seasonNumber: SEASON, calendarDays: DAYS, until: UNTIL });

// Lille falsk database: update rammer kun rækker, der opfylder alle eq-betingelser.
function fakeDb(rows) {
  return {
    from(table) {
      let patch = null;
      const eq = [];
      const run = () => {
        assert.equal(table, "sponsor_contracts", "scriptet må kun røre sponsoraftaler");
        const hit = rows.filter((r) => eq.every(([k, v]) => r[k] === v));
        if (patch) hit.forEach((r) => Object.assign(r, patch));
        return { data: structuredClone(hit), error: null };
      };
      const q = {
        select: () => q,
        update: (p) => { patch = p; return q; },
        eq: (k, v) => { eq.push([k, v]); return q; },
        then: (ok, no) => Promise.resolve(run()).then(ok, no),
      };
      return q;
    },
  };
}

async function withFile(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cz-9987-"));
  const file = join(dir, "backup.json");
  try {
    await fn(file);
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
}

test("hæver garanti, løbsdagspenge og bonus til prisen fra sidste sæson, og intet andet", () => {
  const { raises, untouched } = plan([deal("best", "ambition", FLAT)]);
  assert.equal(untouched.length, 0);
  const right = deal("best", "ambition", RIGHT);
  assert.deepEqual(raises[0].after, {
    guaranteed_base: right.guaranteed_base, per_race_day_rate: right.per_race_day_rate, bonus_clauses: right.bonus_clauses,
  });
  assert.ok(raises[0].after.bonus_clauses[0].amount > raises[0].before.bonus_clauses[0].amount);
});

test("sænker aldrig, og en aftale med rigtig pris røres ikke", () => {
  assert.equal(plan([deal("best", "safe", RIGHT)]).untouched[0].reason, "already-right");
  assert.equal(plan([deal("last", "safe", RIGHT)]).untouched[0].reason, "would-lower");
  const mixed = deal("best", "ambition", FLAT);
  mixed.bonus_clauses = [{ ...mixed.bonus_clauses[0], amount: 99_999_999 }];
  assert.equal(plan([mixed]).untouched[0].reason, "would-lower");
});

test("rører kun ventende aftaler til den rette sæson, valgt før rettelsen kom ud", () => {
  const { raises, untouched } = plan([
    deal("best", "safe", FLAT, { status: "active" }),
    deal("best", "safe", FLAT, { start_season: 9 }),
    deal("best", "safe", FLAT, { created_at: UNTIL }),
  ]);
  assert.equal(raises.length, 0);
  assert.deepEqual(untouched.map((u) => u.reason), ["not-in-scope", "not-in-scope", "picked-after-fix"]);
});

test("en aftale, der ikke ligner holdets tilbud, meldes og røres ikke", () => {
  assert.equal(plan([deal("best", "safe", FLAT, { sponsor_name: "Someone Else" })]).untouched[0].reason, "offer-mismatch");
  assert.equal(plan([deal("best", "safe", FLAT, { variant: "unknown" })]).untouched[0].reason, "offer-mismatch");
  assert.equal(plan([deal("best", "safe", FLAT, { signed_division: null })]).untouched[0].reason, "no-division");
  assert.equal(plan([deal("newcomer", "safe", FLAT)]).untouched[0].reason, "no-last-season");
});

test("backup skrives, og anden kørsel ændrer intet", () => withFile(async (file) => {
  const rows = [deal("best", "safe", FLAT), deal("mid", "safe", FLAT)];
  const { raises } = plan(structuredClone(rows));
  const result = await applyRaises({ supabase: fakeDb(rows), raises, backupFile: file });
  assert.equal(result.raised.length, 2);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).raises, raises);
  assert.equal(rows[0].guaranteed_base, deal("best", "safe", RIGHT).guaranteed_base);
  assert.equal(plan(rows).raises.length, 0);
}));

test("findes backupfilen allerede, stopper kørslen, før noget ændres", () => withFile(async (file) => {
  const rows = [deal("best", "safe", FLAT)];
  const { raises } = plan(structuredClone(rows));
  await applyRaises({ supabase: fakeDb(structuredClone(rows)), raises, backupFile: file });
  await assert.rejects(applyRaises({ supabase: fakeDb(rows), raises, backupFile: file }), /EEXIST/);
  assert.equal(rows[0].guaranteed_base, deal("best", "safe", FLAT).guaranteed_base);
}));

test("har holdet valgt om imens, røres aftalen ikke", () => withFile(async (file) => {
  const rows = [deal("best", "safe", FLAT)];
  const { raises } = plan(structuredClone(rows));
  rows[0].status = "replaced";
  const result = await applyRaises({ supabase: fakeDb(rows), raises, backupFile: file });
  assert.equal(result.raised.length, 0);
  assert.deepEqual(result.changedMeanwhile, ["c-best"]);
  assert.equal(rows[0].guaranteed_base, deal("best", "safe", FLAT).guaranteed_base);
}));

test("tilbagerulning giver præcis de gamle tal", () => withFile(async (file) => {
  const rows = [deal("best", "ambition", FLAT)];
  const original = structuredClone(rows);
  await applyRaises({ supabase: fakeDb(rows), raises: plan(structuredClone(rows)).raises, backupFile: file });
  assert.notDeepEqual(rows, original);
  assert.equal((await restoreRaises({ supabase: fakeDb(rows), backupFile: file })).restored.length, 1);
  assert.deepEqual(rows, original);
}));

test("en aftale over grundprisen markeres, så ejeren kan se den i listen", () => {
  assert.equal(plan([deal("best", "safe", FLAT)]).raises[0].was_flat_price, true);
  assert.equal(plan([deal("best", "safe", Math.round(FLAT * 1.1))]).raises[0].was_flat_price, false);
});

test("kun aftaler på ejerens godkendte liste hæves, og kun med præcis de beløb, ejeren har set", () => {
  const { raises } = plan([deal("best", "safe", FLAT), deal("mid", "safe", FLAT)]);
  assert.equal(raises.length, 2);
  // jsonb giver ikke nødvendigvis nøglerne i samme rækkefølge, så listen læses fra en fil.
  const seen = JSON.parse(JSON.stringify([raises[0]]));
  assert.deepEqual(onlyApproved(raises, seen), { approved: [raises[0]], notApproved: [raises[1]] });
  seen[0].after.guaranteed_base += 1;
  assert.deepEqual(onlyApproved(raises, seen), { approved: [], notApproved: raises });
});

test("tidspunktet skal have tidszone og må ikke ligge i fremtiden", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  assert.doesNotThrow(() => assertUntil("2026-12-29T12:30:00+01:00", now));
  assert.throws(() => assertUntil("2026-12-29T11:00:00", now), /tidszone/);
  assert.throws(() => assertUntil("2026-12-30T12:00:00Z", now), /fremtiden/);
  assert.throws(() => assertUntil("i morgen Z", now), /tidspunkt/);
});
