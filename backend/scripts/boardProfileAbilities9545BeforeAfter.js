#!/usr/bin/env node
// #9545 · Før/efter for bestyrelsens holdprofil på 10 rigtige hold. KUN LÆSNING.
//
// Henter rytterne én gang med evne-joinen (som med kontakten tændt) og beregner profilen
// to gange med den ægte kode: "før" = rækken uden aliaset (som i dag), "efter" = med.
// Intet skrives til databasen. Output indeholder spillertal og må KUN ligge privat:
// scriptet nægter at skrive inden for repoet.
//
//   node scripts/boardProfileAbilities9545BeforeAfter.js --out "C:\...\private-handoffs\fil.md"
//
// Udvalg (deterministisk): ægte hold (samme diskriminator som bestyrelsen), op til 4 uden
// gamle tal, 3 blandede og 3 med kun gamle tal, de største trupper først; resten fyldes op.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY (service-role, kun SELECT bruges).

import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";

import {
  deriveTeamIdentityProfile,
  normalizeBoardRider,
  calculateTeamSpecializationScores,
  deriveDefaultFocusFromIdentity,
} from "../lib/boardIdentity.js";
import { computeU25StatSum } from "../lib/boardGoals.js";
import {
  BOARD_ABILITIES_ALIAS,
  LEGACY_STAT_TO_ABILITY,
  boardIdentityRiderSelectFor,
  readBoardAbilities,
  legacyStatsFromAbilities,
  isNearTie,
} from "../lib/boardProfileAbilities9545.js";
import { CALIBRATION } from "../lib/abilityDerivation.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "../lib/supabasePagination.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
dotenv.config({ path: join(__dirname, "../.env"), quiet: true });

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outPath = outIdx >= 0 ? args[outIdx + 1] : null;
if (!outPath) {
  console.error("Brug: --out <privat sti uden for repoet>");
  process.exit(1);
}
const rel = relative(REPO_ROOT, resolve(outPath));
if (!rel.startsWith("..") && !isAbsolute(rel)) {
  console.error("Afvist: output med spillertal må ikke ligge i repoet.");
  process.exit(1);
}

const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_KEY");
  process.exit(1);
}
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });

const STAT_KEYS = Object.keys(LEGACY_STAT_TO_ABILITY);
const hasLegacyStats = (r) => STAT_KEYS.some((k) => r[k] != null);
const fmt = (scores) => Object.entries(scores).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ");

function withoutAlias(rider) {
  const { [BOARD_ABILITIES_ALIAS]: _drop, ...rest } = rider;
  return rest;
}

async function main() {
  const teams = await fetchAllRows(() => supabase
    .from("teams")
    .select("id, name, division")
    .eq("is_ai", false).eq("is_bank", false).eq("is_frozen", false).eq("is_test_account", false)
    .not("user_id", "is", null)
    .order("id", { ascending: true }));
  if (!teams.length) throw new Error("Ingen ægte hold fundet");

  const select = boardIdentityRiderSelectFor(true, { prefix: "team_id" });
  const riders = await fetchAllRowsChunkedIn(teams.map((t) => t.id), (chunk) => supabase
    .from("riders").select(select).in("team_id", chunk).order("id", { ascending: true }));

  const byTeam = new Map(teams.map((t) => [t.id, []]));
  for (const r of riders) byTeam.get(r.team_id)?.push(r);

  const summary = teams
    .map((t) => {
      const rs = byTeam.get(t.id) || [];
      const noLegacy = rs.filter((r) => !hasLegacyStats(r)).length;
      const noAbilities = rs.filter((r) => !readBoardAbilities(r)).length;
      const kind = rs.length === 0 ? "tom" : noLegacy === rs.length ? "uden gamle tal" : noLegacy === 0 ? "kun gamle tal" : "blandet";
      return { team: t, riders: rs, noLegacy, noAbilities, kind };
    })
    .filter((s) => s.riders.length > 0)
    .sort((a, b) => b.riders.length - a.riders.length || String(a.team.id).localeCompare(String(b.team.id)));

  const pick = [];
  for (const [kind, n] of [["uden gamle tal", 4], ["blandet", 3], ["kun gamle tal", 3]]) {
    pick.push(...summary.filter((s) => s.kind === kind).slice(0, n));
  }
  for (const s of summary) {
    if (pick.length >= 10) break;
    if (!pick.includes(s)) pick.push(s);
  }

  const totals = { uden: 0, blandet: 0, kun: 0 };
  for (const s of summary) {
    if (s.kind === "uden gamle tal") totals.uden += 1;
    else if (s.kind === "blandet") totals.blandet += 1;
    else if (s.kind === "kun gamle tal") totals.kun += 1;
  }
  let changedAll = 0;
  const byKind = {};
  for (const s of summary) {
    const b = deriveTeamIdentityProfile({ team: { ...s.team, riders: s.riders.map(withoutAlias) } });
    const a = deriveTeamIdentityProfile({ team: { ...s.team, riders: s.riders } });
    const k = (byKind[s.kind] ??= { teams: 0, primary: 0, secondary: 0, focus: 0, balanced: 0 });
    k.teams += 1;
    if (b.primary_specialization !== a.primary_specialization) { changedAll += 1; k.primary += 1; }
    if (b.secondary_specialization !== a.secondary_specialization) k.secondary += 1;
    // 1A: næsten lige grupper på hold med udfyldte tal kaldes balanceret.
    if (a.primary_specialization === "balanced" && b.primary_specialization !== "balanced") k.balanced += 1;
    // Sæsonskiftets standard-fokus (auto-accept) følger profilen; tæl hvor det skifter.
    const fb = deriveDefaultFocusFromIdentity({ ...b, youth_level: b.youth_level });
    const fa = deriveDefaultFocusFromIdentity({ ...a, youth_level: a.youth_level });
    if (fb !== fa) k.focus += 1;
  }

  // Drift-tjek: ryttere med BÅDE gamle tal og evner. Forskel pr. felt mellem det gamle tal
  // (clampet til afledningens spænd) og runtime-omregningen af evnen (samme funktion som
  // profilen bruger, med rytterens id og holdbarhed). Kun diagnostik: profilen beholder de
  // gamle tal. 0 = ingen skalafejl; resten er udvikling siden de gamle tal blev frosset.
  const fieldDelta = {};
  let bothCount = 0;
  for (const r of riders) {
    const ab = readBoardAbilities(r);
    if (!ab || !STAT_KEYS.every((k) => r[k] != null)) continue;
    bothCount += 1;
    const strippedRow = { ...r };
    for (const k of STAT_KEYS) strippedRow[k] = null;
    const fromAbilities = legacyStatsFromAbilities(strippedRow);
    for (const statKey of STAT_KEYS) {
      const stat = Math.min(Math.max(Number(r[statKey]), CALIBRATION.pcmFloor), CALIBRATION.pcmCeil);
      fieldDelta[statKey] = (fieldDelta[statKey] || 0) + (fromAbilities[statKey] - stat);
    }
  }

  // Hvor tæt de to bedste grupper ligger efter tænding (afgør hvor følsom profilen er).
  const nearTie = {};
  for (const s of summary) {
    const normalized = s.riders.map(normalizeBoardRider);
    const u25Share = normalized.filter((r) => r.is_u25).length / Math.max(normalized.length, 1);
    const sorted = Object.values(calculateTeamSpecializationScores(normalized, u25Share)).sort((a, b) => b - a);
    const k = (nearTie[s.kind] ??= { teams: 0, within: 0 });
    k.teams += 1;
    if (sorted.length > 1 && isNearTie(sorted[0], sorted[1])) k.within += 1;
  }

  const lines = [];
  lines.push(`# #9545 før/efter: bestyrelsens holdprofil (PRIVAT, spillertal)`);
  lines.push("");
  lines.push(`Kørt ${new Date().toISOString()} mod prod, kun læsning. "Før" = i dag (stat_*, NULL→0). "Efter" = kontakten tændt (gamle tal bevares; kun manglende felter udfyldes ved at regne evnen baglæns gennem afledningen).`);
  lines.push("");
  lines.push("Følsomhed efter tænding: hold hvor de to bedste grupper ligger inden for grænsen i CALIBRATION.boardProfileNearTieMargin (profilen afgøres af små forskelle):");
  lines.push("");
  lines.push(Object.entries(nearTie).map(([kind, k]) => `${kind} ${k.within}/${k.teams}`).join(" · "));
  lines.push("");
  lines.push(`Alle ægte hold med ryttere: ${summary.length} (uden gamle tal ${totals.uden}, blandet ${totals.blandet}, kun gamle tal ${totals.kun}). Primær profil skifter på ${changedAll} af dem.`);
  lines.push("");
  lines.push("| Type | Hold | Primær skifter | heraf til balanceret | Sekundær skifter | Standard-fokus skifter |");
  lines.push("|---|---|---|---|---|---|");
  for (const [kind, k] of Object.entries(byKind)) {
    lines.push(`| ${kind} | ${k.teams} | ${k.primary} | ${k.balanced} | ${k.secondary} | ${k.focus} |`);
  }
  lines.push("");
  lines.push(`Drift, ${bothCount} ryttere med både gamle tal og evner. Gennemsnitlig forskel (evne regnet baglæns − gammelt tal). Bruges IKKE af profilen, der beholder de gamle tal; vises kun for at se, hvor meget evnerne er drevet:`);
  lines.push("");
  lines.push(Object.entries(fieldDelta).map(([k, v]) => `${k} ${(v / Math.max(bothCount, 1)).toFixed(1)}`).join(" · "));
  lines.push("");
  lines.push("| Hold | Div | Ryttere | Uden gamle tal | Uden evner | Type | Før | Efter | Skifter |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  const details = [];
  for (const s of pick) {
    const beforeRiders = s.riders.map(withoutAlias);
    const before = deriveTeamIdentityProfile({ team: { ...s.team, riders: beforeRiders } });
    const after = deriveTeamIdentityProfile({ team: { ...s.team, riders: s.riders } });
    const u25Share = before.u25_share_pct / 100;
    const scoresBefore = calculateTeamSpecializationScores(beforeRiders.map(normalizeBoardRider), u25Share);
    const scoresAfter = calculateTeamSpecializationScores(s.riders.map(normalizeBoardRider), u25Share);
    const changed = before.primary_specialization !== after.primary_specialization
      || before.secondary_specialization !== after.secondary_specialization;
    lines.push(`| ${s.team.name} | ${s.team.division ?? "-"} | ${s.riders.length} | ${s.noLegacy} | ${s.noAbilities} | ${s.kind} | ${before.primary_specialization} / ${before.secondary_specialization} | ${after.primary_specialization} / ${after.secondary_specialization} | ${changed ? "ja" : "nej"} |`);
    details.push(`## ${s.team.name}`);
    details.push(`- Før: ${before.summary}`);
    details.push(`- Efter: ${after.summary}`);
    details.push(`- Scorer før: ${fmt(scoresBefore)}`);
    details.push(`- Scorer efter: ${fmt(scoresAfter)}`);
    details.push(`- U25-sum uden evne-join (bestyrelsessiden): før ${computeU25StatSum(beforeRiders)}, efter ${computeU25StatSum(s.riders)}`);
    details.push("");
  }
  lines.push("");
  lines.push(...details);

  writeFileSync(outPath, `${lines.join("\n")}\n`, "utf8");
  console.log(`Skrev ${pick.length} hold til den private fil.`);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(1);
});
