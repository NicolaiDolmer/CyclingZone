// #8931: ryttere til de computerhold, der får plads i en ungdomsgruppe i den nye sæson uden at kunne
// stille op.
//
// Kun nye ryttere (ejer 22/12): de ledige bliver på markedet til managerne. De nye går kun til
// computerhold og får samme niveaufordeling som managerholdenes ryttere på samme alder (#6668).
// Juniorer er på juniorernes aldersloft; U23-ryttere fordeles over U23-truppens fødselsaldre.
//
// planYouthSeasonRiders er ren og deterministisk, også rytter-id'erne. Derfor kan
// writeYouthSeasonRiders køres igen efter en afbrydelse på et hvilket som helst sted: en rytter
// er færdig, når kontrakten er skrevet, og alt før det kan gentages uden at ændre udfaldet.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateAcademyCandidates } from "../lib/academyGenerator.js";
import { deriveForRiderIds } from "../lib/backfillCores.js";
import { cappedContractTerm, computeFrozenSalary, pickStarterContractLength } from "../lib/contractSeed.js";
import { BIRTH_MODE_OWN_PRIORS, makeRng } from "../lib/fictionalRiderGenerator.js";
import { U23_BIRTH_AGE_MAX, U23_BIRTH_AGE_MIN } from "../lib/riderBirthPriors.js";
import { foldNameNordic } from "../lib/pcmRiderMatcher.js";
import { readAllIn, type PagedQuery } from "../lib/readAll.ts";
import { ageForSeason, seasonReferenceYear } from "../lib/riderSeasonAge.js";
import { SQUAD_MAX_AGE } from "../lib/squads.js";
import { aiValueCapForTier, deriveTeamSeed } from "../lib/starterSquadAllocator.js";
import type { YouthSquad } from "../lib/youthSeasonGroups8931.ts";
import { chooseBirth, levelQuantile, mirrorDerive, rankBirthCandidates } from "./generateYouthSquadsS4.js";

const SEED = 8931;
const LEVEL_OFFSET = 6668;
const CONTRACT_OFFSET = 2894;
const BATCH = 100;
const CONCURRENCY = 20;
const KEY_PREFIX = "youth_season_8931";

/** Alderen nye ryttere får i den nye sæson, pr. trup. */
export const NEW_RIDER_AGES: Readonly<Record<YouthSquad, { min: number; max: number }>> = Object.freeze({
  junior: { min: SQUAD_MAX_AGE.junior, max: SQUAD_MAX_AGE.junior }, u23: { min: U23_BIRTH_AGE_MIN, max: U23_BIRTH_AGE_MAX },
});

export interface NewRider {
  id: string; teamId: string; squad: YouthSquad; contractLength: number; contractEndSeason: number;
  payload: Record<string, unknown>;
  expected: { base_value: number | null; primary_type: string };
}
export interface YouthSeasonRiders { create: NewRider[] }

/** Fast id pr. kørsel, hold, trup og plads, så en gentaget indsættelse rammer samme række. */
export function newRiderId(runId: string, teamId: string, squad: YouthSquad, index: number): string {
  const h = createHash("sha256").update(`${KEY_PREFIX}:${runId}:${teamId}:${squad}:${index}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function planYouthSeasonRiders({ runId, needed, tierByTeam, targetSeason, existingNames, levelsByAge, ceilingByAge, valuationModel, productionValuationModel }: {
  /** Kørslens id indgår i lodtrækningen, så en ny plan efter en opgivet kørsel giver andre ryttere. */
  runId: string;
  needed: readonly { teamId: string; squad: YouthSquad; count: number }[];
  tierByTeam: ReadonlyMap<string, number>;
  targetSeason: number;
  existingNames: ReadonlySet<string>;
  /** Managerholdenes niveauer pr. alder, sorteret. Mangler en alder, er der for få til en fordeling. */
  levelsByAge: ReadonlyMap<number, readonly number[]>;
  /** Øverste niveau en ny rytter må få pr. alder (ejer 26/10, privat grænse). */
  ceilingByAge: ReadonlyMap<number, number>;
  valuationModel: object; productionValuationModel: object;
}): YouthSeasonRiders {
  const referenceYear = seasonReferenceYear(targetSeason) as number;
  const names = new Set(existingNames);
  const mirrorOpts = { seasonNumber: targetSeason, valuationModel, productionValuationModel };
  const create: NewRider[] = [];
  for (const { teamId, squad, count } of needed) {
    if (count === 0) continue;
    const tier = tierByTeam.get(teamId);
    if (tier === undefined) throw new Error("Et computerhold uden seniordivision kan ikke få nye ryttere");
    const valueCap = aiValueCapForTier(tier);
    const seedKey = `${runId}:${teamId}:${squad}`;
    const levelRng = makeRng(deriveTeamSeed(SEED + LEVEL_OFFSET, seedKey));
    const contractRng = makeRng(deriveTeamSeed(SEED + CONTRACT_OFFSET, seedKey));
    const candidates = generateAcademyCandidates({
      rng: makeRng(deriveTeamSeed(SEED, seedKey)), referenceYear, existingNames: names,
      countOverride: count, mode: BIRTH_MODE_OWN_PRIORS, ageBand: NEW_RIDER_AGES[squad],
    }) as unknown as { rider: { firstname: string; lastname: string; birthdate: string }; archetypeDraw: { primary: string; secondary: string; birth: { seed: number } } }[];
    candidates.forEach((c, i) => {
      const id = newRiderId(runId, teamId, squad, i);
      const age = ageForSeason(c.rider.birthdate, targetSeason) as number;
      const levelCeiling = ceilingByAge.get(age);
      if (levelCeiling === undefined) throw new Error(`Ingen managerryttere på ${age} år at måle de nye ryttere mod`);
      const draw = c.archetypeDraw;
      const payload = { ...c.rider, id, team_id: teamId, squad, is_academy: true, generation_tag: `s${targetSeason}`, archetype_draw: draw };
      const levels = levelsByAge.get(age);
      const target = levels ? levelQuantile(levels as number[], levelRng()) : null;
      const ranked = rankBirthCandidates({ row: payload, seed: draw.birth.seed, age, target });
      const pick = chooseBirth({ payload, candidates: ranked, valueCap, mirrorOpts, idHint: id, levelCeiling });
      if (!pick || pick.overValueCap) throw new Error("En ny rytter kan ikke holdes under lofterne for niveau og værdi; intet er skrevet");
      // Samme loft som alle andre nye kontrakter: højst til udgangen af næste sæson (#7138).
      const term: { contract_length: number; contract_end_season: number } = cappedContractTerm(targetSeason, pickStarterContractLength(contractRng));
      create.push({
        id, teamId, squad, contractLength: term.contract_length, contractEndSeason: term.contract_end_season,
        payload: { ...payload, archetype_draw: pick.draw },
        // rider-type-write-ok: kun forventningen, der efterprøves mod det, derive skriver.
        expected: { base_value: pick.mirror.base_value, primary_type: pick.mirror.primary_type },
      });
      names.add(foldNameNordic(`${c.rider.firstname} ${c.rider.lastname}`));
    });
  }
  return { create };
}

/** En rytter, en afbrudt kørsel nåede at indsætte uden kontrakt. */
export interface UnfinishedRider {
  id: string; team_id: string; squad: YouthSquad; birthdate: string; potentiale: number | null; valuation_type: string | null;
  height: number | null; weight: number | null; generation_tag: string; archetype_draw: { primary: string; secondary: string | null; birth: object };
}

/** Rækken rummer hele lodtrækningen, så rytteren kan gøres færdig som den, han var tænkt som. Kun kontraktens længde trækkes igen. */
export function planUnfinishedRider(row: UnfinishedRider, { targetSeason, valuationModel, productionValuationModel }: {
  targetSeason: number; valuationModel: object; productionValuationModel: object;
}): NewRider {
  const mirror = mirrorDerive(row, { seasonNumber: targetSeason, valuationModel, productionValuationModel });
  const term: { contract_length: number; contract_end_season: number } =
    cappedContractTerm(targetSeason, pickStarterContractLength(makeRng(deriveTeamSeed(SEED + CONTRACT_OFFSET, row.id))));
  return {
    id: row.id, teamId: row.team_id, squad: row.squad, contractLength: term.contract_length, contractEndSeason: term.contract_end_season,
    payload: { ...row },
    // rider-type-write-ok: kun forventningen, der efterprøves mod det, derive skriver.
    expected: { base_value: mirror.base_value, primary_type: mirror.primary_type },
  };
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
      throw new Error("En ny rytter fik en anden værdi eller type end planen. Kontrakterne er ikke skrevet, og grupperne er urørte");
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
