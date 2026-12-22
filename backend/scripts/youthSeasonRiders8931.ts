// #8931: juniorerne til de computerhold, der får plads i en juniorgruppe i den nye sæson.
//
// Kun nye ryttere (ejer 22/12): de ledige juniorer bliver på markedet til managerne. De nye er på
// juniorernes aldersloft, går kun til computerhold og får samme niveaufordeling som managerholdenes
// ryttere på den alder (#6668).
//
// planYouthSeasonRiders er ren og deterministisk, også rytter-id'erne. Derfor kan
// writeYouthSeasonRiders køres igen efter en afbrydelse på et hvilket som helst sted: en rytter
// er færdig, når kontrakten er skrevet, og alt før det kan gentages uden at ændre udfaldet.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateAcademyCandidates } from "../lib/academyGenerator.js";
import { deriveForRiderIds } from "../lib/backfillCores.js";
import { computeContractEndSeason, computeFrozenSalary, pickStarterContractLength } from "../lib/contractSeed.js";
import { BIRTH_MODE_OWN_PRIORS, makeRng } from "../lib/fictionalRiderGenerator.js";
import { foldNameNordic } from "../lib/pcmRiderMatcher.js";
import { readAllIn, type PagedQuery } from "../lib/readAll.ts";
import { seasonReferenceYear } from "../lib/riderSeasonAge.js";
import { SQUAD_MAX_AGE } from "../lib/squads.js";
import { aiValueCapForTier, deriveTeamSeed } from "../lib/starterSquadAllocator.js";
import { chooseBirth, levelQuantile, rankBirthCandidates } from "./generateYouthSquadsS4.js";

const SEED = 8931;
const LEVEL_OFFSET = 6668;
const CONTRACT_OFFSET = 2894;
const BATCH = 100;
const CONCURRENCY = 20;
const KEY_PREFIX = "youth_season_8931";

export interface NewJunior {
  id: string; teamId: string; contractLength: number; contractEndSeason: number;
  payload: Record<string, unknown>;
  expected: { base_value: number | null; primary_type: string };
}
export interface YouthSeasonRiders { create: NewJunior[] }

/** Fast id pr. kørsel, hold og plads, så en gentaget indsættelse rammer samme række. */
export function newJuniorId(runId: string, teamId: string, index: number): string {
  const h = createHash("sha256").update(`${KEY_PREFIX}:${runId}:${teamId}:${index}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function planYouthSeasonRiders({ runId, needed, tierByTeam, targetSeason, existingNames, levels, levelCeiling, valuationModel, productionValuationModel }: {
  /** Kørslens id indgår i lodtrækningen, så en ny plan efter en opgivet kørsel giver andre ryttere. */
  runId: string;
  needed: readonly { teamId: string; count: number }[];
  tierByTeam: ReadonlyMap<string, number>;
  targetSeason: number;
  existingNames: ReadonlySet<string>;
  /** Managerholdenes niveauer på aldersloftet, sorteret. null = for få til en fordeling. */
  levels: readonly number[] | null;
  /** Øverste niveau en ny junior må få (ejer 26/10, privat grænse). */
  levelCeiling: number;
  valuationModel: object; productionValuationModel: object;
}): YouthSeasonRiders {
  const age = SQUAD_MAX_AGE.junior;
  const referenceYear = seasonReferenceYear(targetSeason) as number;
  const names = new Set(existingNames);
  const mirrorOpts = { seasonNumber: targetSeason, valuationModel, productionValuationModel };
  const create: NewJunior[] = [];
  for (const { teamId, count } of needed) {
    if (count === 0) continue;
    const tier = tierByTeam.get(teamId);
    if (tier === undefined) throw new Error("Et computerhold uden seniordivision kan ikke få nye juniorer");
    const valueCap = aiValueCapForTier(tier);
    const seedKey = `${runId}:${teamId}`;
    const levelRng = makeRng(deriveTeamSeed(SEED + LEVEL_OFFSET, seedKey));
    const contractRng = makeRng(deriveTeamSeed(SEED + CONTRACT_OFFSET, seedKey));
    const candidates = generateAcademyCandidates({
      rng: makeRng(deriveTeamSeed(SEED, seedKey)), referenceYear, existingNames: names,
      countOverride: count, mode: BIRTH_MODE_OWN_PRIORS, ageBand: { min: age, max: age },
    }) as unknown as { rider: { firstname: string; lastname: string }; archetypeDraw: { primary: string; secondary: string; birth: { seed: number } } }[];
    candidates.forEach((c, i) => {
      const id = newJuniorId(runId, teamId, i);
      const draw = c.archetypeDraw;
      const payload = { ...c.rider, id, team_id: teamId, squad: "junior", is_academy: true, generation_tag: `s${targetSeason}`, archetype_draw: draw };
      const target = levels ? levelQuantile(levels as number[], levelRng()) : null;
      const ranked = rankBirthCandidates({ row: payload, seed: draw.birth.seed, age, target });
      const pick = chooseBirth({ payload, candidates: ranked, valueCap, mirrorOpts, idHint: id, levelCeiling });
      if (!pick || pick.overValueCap) throw new Error("En ny junior kan ikke holdes under lofterne for niveau og værdi; intet er skrevet");
      const contractLength: number = pickStarterContractLength(contractRng);
      create.push({
        id, teamId, contractLength, contractEndSeason: computeContractEndSeason(targetSeason, contractLength),
        payload: { ...payload, archetype_draw: pick.draw },
        // rider-type-write-ok: kun forventningen, der efterprøves mod det, derive skriver.
        expected: { base_value: pick.mirror.base_value, primary_type: pick.mirror.primary_type },
      });
      names.add(foldNameNordic(`${c.rider.firstname} ${c.rider.lastname}`));
    });
  }
  return { create };
}

export interface RiderWriteResult { created: number }

interface StoredRider {
  id: string; team_id: string | null; firstname: string; lastname: string; base_value: number | null;
  primary_type: string | null; current_production_value: number | null; contract_end_season: number | null;
}

/** Skriv planen. Kan gentages: færdige ryttere springes over, halvfærdige gøres færdige. */
export async function writeYouthSeasonRiders(supabase: SupabaseClient, plan: YouthSeasonRiders, { targetSeason, acquiredAt, valuationModel, productionValuationModel, derive = deriveForRiderIds }: {
  targetSeason: number; acquiredAt: string; valuationModel: object; productionValuationModel: object; derive?: typeof deriveForRiderIds;
}): Promise<RiderWriteResult> {
  const read = (ids: string[]) => readAllIn<StoredRider>(ids, "id", () => supabase.from("riders")
    .select("id, team_id, firstname, lastname, base_value, primary_type, current_production_value, contract_end_season") as unknown as PagedQuery);

  // Indsæt det, der mangler, giv evner og værdi, og skriv kontrakten til sidst.
  const ids = plan.create.map((c) => c.id);
  const existing = new Set((await read(ids)).map((r) => r.id));
  const missing = plan.create.filter((c) => !existing.has(c.id));
  for (let i = 0; i < missing.length; i += BATCH) {
    const { error } = await supabase.from("riders").upsert(missing.slice(i, i + BATCH).map((c) => c.payload), { onConflict: "id", ignoreDuplicates: true });
    if (error) throw new Error(`riders insert: ${error.message}`);
  }
  const unfinished = new Set((await read(ids)).filter((r) => r.contract_end_season === null).map((r) => r.id));
  if (unfinished.size) await derive(supabase, [...unfinished], { dryRun: false, valuationModel, productionValuationModel, seasonNumber: targetSeason });
  const byId = new Map((await read(ids)).map((r) => [r.id, r]));
  const todo = plan.create.filter((c) => unfinished.has(c.id));
  for (const c of todo) {
    const got = byId.get(c.id);
    if (!got || got.base_value !== c.expected.base_value || got.primary_type !== c.expected.primary_type) {
      throw new Error("En ny junior fik en anden værdi eller type end planen. Kontrakterne er ikke skrevet, og grupperne er urørte");
    }
  }
  for (let i = 0; i < todo.length; i += CONCURRENCY) {
    await Promise.all(todo.slice(i, i + CONCURRENCY).map(async (c) => {
      const rider = byId.get(c.id) as StoredRider;
      const { error } = await supabase.from("riders").update({
        salary: computeFrozenSalary({ current_production_value: rider.current_production_value }),
        contract_length: c.contractLength, contract_end_season: c.contractEndSeason,
      }).eq("id", c.id).is("contract_end_season", null);
      if (error) throw new Error(`riders contract: ${error.message}`);
    }));
  }
  return { created: ids.length };
}
