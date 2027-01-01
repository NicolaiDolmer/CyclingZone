// backend/lib/academyIntake2View.ts
// #6666 Optag 2.0: GET /api/academy/me's ekstra lag, kun når pull-optaget er
// tændt (academy_intake_pull_enabled). Holdt ude af api.js, så ruten kun får
// én linje kobling.
//
//   • Pull-kandidater (ikke underskrevet): potentialet står "Learned through
//     training". Hverken bånd eller estimat forlader serveren (punkt 1).
//   • Akademirytterne: prognose-båndet vises på det kendskabs-niveau holdets
//     træningsløbsdage med rytteren har givet (punkt 2), ikke som fuldt kendt.
//   • Profil-blokken: niveau, låste felter, aktiv og ventende profil (punkt 4-5).
import { buildTypePrognosisBands } from "./scoutingReport.js";
import { displayPotentialBand } from "./potentialDisplayBand.js";
import { loadScout } from "./scoutAssignmentService.js";
import { loadTrainingStaffContext } from "./trainingStaffContext.js";
import { ageForSeason } from "./riderSeasonAge.js";
import { REGISTRY_ABILITY_KEYS } from "./abilityRegistry.js";
import { KNOWLEDGE_DAYS, knowledgeStage, learningSpeed, loadPullSignedRiderIds, loadTrainingDaysOnTeam } from "./academyProspectKnowledge.ts";
import type { KnowledgeStageKey } from "./academyProspectKnowledge.ts";
import { loadAcademyProfileState, profileOptions } from "./academyIntakeProfile.ts";
import type { ResolvedProfile } from "./academyIntakeProfile.ts";
import { loadEstimateDevelopmentXp } from "./potentialEstimateWriter.js";
import type { DevelopmentXpParams } from "./developmentXp.ts";

export const PULL_SOURCE = "pull";

// Supabase-klienten og de rå rækker er utypede i kernen (samme som resten af
// akademi-modulerne); kun de felter denne fil selv læser, er typede.
type Db = any;
type Row = Record<string, any>;
export type IntakeItem = Row & { source?: string | null };
export type RosterRider = Row & { id: string; birthdate?: string | null };
export type PotentialeRow = {
  id: string;
  potentiale: number | null;
  birthdate: string | null;
  primary_type: string | null;
  secondary_type: string | null;
};
export type RosterPrognosis = {
  stage: KnowledgeStageKey;
  daysOnTeam: number;
  nextStageDays: number | null;
  types?: Pick<ReturnType<typeof buildTypePrognosisBands>[number], "key" | "now" | "progLo" | "progHi">[];
  band: { role: string; lo: number; hi: number | null; bestRole?: true } | null;
};
export type Intake2View = {
  intake: IntakeItem[];
  roster: (RosterRider & { prognosis: Omit<RosterPrognosis, "types"> })[];
  profile: {
    tier: number;
    candidatesPerWeek: number;
    slots: { origins: number; types: number; extra: number };
    active: ResolvedProfile | null;
    pending: ResolvedProfile | null;
    options: ReturnType<typeof profileOptions>;
  };
};

/**
 * De viste evner fra en rider_derived_abilities-række, og KUN dem. Rækken bærer
 * også hidden_potential, ability_caps og ability_progress (potentiale-orakler),
 * så den sendes aldrig rå til klienten. null når rækken mangler.
 */
export function displaySafeAbilities(row: Row | null | undefined): Record<string, number | null> | null {
  if (!row) return null;
  const out: Record<string, number | null> = {};
  for (const key of REGISTRY_ABILITY_KEYS as readonly string[]) out[key] = row[key] ?? null;
  return out;
}

/**
 * Fjern alt potentiale fra en ikke-underskrevet pull-kandidat. `is_serious` er
 * generatorens potentiale-klassifikation (et "højt potentiale"-mærke), så den
 * lækker lige så meget som estimatet og båndet og skjules også.
 * Kandidatens NUVÆRENDE evner sendes med (display-safe, samme felter som
 * gradueringskortet), så holdet kan vurdere ham før underskrift (punkt 1).
 */
export function maskPullCandidate<T extends IntakeItem | null | undefined>(item: T, abilities?: Row | null): T {
  if (item?.source !== PULL_SOURCE) return item;
  return {
    ...item,
    is_serious: false,
    potentialEstimate: null,
    potentialBand: null,
    potentialLearned: true,
    rider_derived_abilities: displaySafeAbilities(abilities),
  };
}

/** Akademirytterens prognose på holdets nuværende kendskabs-niveau. */
export function rosterPrognosis({ rider, abilities, potRow, daysOnTeam, speed, seasonNumber, teamId, scout, developmentXp = null }: {
  rider: RosterRider;
  abilities: Row | null | undefined;
  potRow: PotentialeRow | null | undefined;
  daysOnTeam: number;
  speed: number;
  seasonNumber: number;
  teamId: string;
  scout?: unknown;
  /** #6110 F1: XP-params naar development_xp_model gaelder i dag; null = som foer. */
  developmentXp?: DevelopmentXpParams | null;
}): RosterPrognosis {
  const stage = knowledgeStage(daysOnTeam, speed);
  const out: RosterPrognosis = { stage: stage.stage, daysOnTeam, nextStageDays: stage.nextStageDays, band: null };
  if (stage.level == null || !abilities || !potRow?.primary_type) return out;
  const age = ageForSeason(potRow.birthdate ?? rider.birthdate, seasonNumber);
  if (age == null) return out;
  const bands = buildTypePrognosisBands({
    nowAbilities: abilities,
    age,
    primaryType: potRow.primary_type,
    secondaryType: potRow.secondary_type,
    potentiale: potRow.potentiale,
    level: stage.level,
    forPotential: true,
    riderId: rider.id,
    teamId,
    // scoutingReport.js er utypet JS: parametertypen er udledt af dens default
    // (DEFAULT_SCOUT). loadScout-rækken har samme form, så den gives videre uændret.
    scout: scout as Parameters<typeof buildTypePrognosisBands>[0]["scout"],
    // Samme grund: defaulten null giver parametertypen null; params gives videre uaendret.
    developmentXp: developmentXp as Parameters<typeof buildTypePrognosisBands>[0]["developmentXp"],
  });
  if (stage.stage === "final") {
    out.types = bands.map(({ key, now, progLo, progHi }) => ({ key, now, progLo, progHi }));
  }
  // #6853: samme rolle-regel som alle andre flader (potentialDisplayBand.js).
  const band = displayPotentialBand(bands, potRow.primary_type) as
    { key: string; progLo: number | null; progHi: number | null } | null;
  if (band && band.progLo != null) {
    out.band = { role: band.key, lo: band.progLo, hi: band.progHi, bestRole: true as const };
  }
  return out;
}

export async function buildIntake2View(supabase: Db, { teamId, roster, intake, seasonNumber, now = new Date() }: {
  teamId: string;
  roster: RosterRider[] | null | undefined;
  intake: IntakeItem[] | null | undefined;
  seasonNumber: number;
  now?: Date | string | number;
}): Promise<Intake2View> {
  const riderIds = (roster ?? []).map((r) => r.id).filter(Boolean);
  // Pull-kandidaternes nuværende evner hentes i samme forespørgsel som rosterets.
  const pullIds = (intake ?? [])
    .filter((item) => item?.source === PULL_SOURCE)
    .map((item) => item.riderId ?? item.rider?.id)
    .filter(Boolean) as string[];
  const abilityIds = [...new Set([...riderIds, ...pullIds])];
  const [profileState, staffCtx, scout, daysByRider, pulledIds, potRes, abRes, developmentXp] = await Promise.all([
    loadAcademyProfileState(supabase, { teamId, now }),
    loadTrainingStaffContext(supabase, teamId),
    riderIds.length > 0 ? loadScout(teamId, supabase) : null,
    loadTrainingDaysOnTeam(supabase, { teamId, riderIds }),
    loadPullSignedRiderIds(supabase, { teamId, riderIds }),
    riderIds.length > 0
      ? supabase.from("riders").select("id, potentiale, birthdate, primary_type, secondary_type").in("id", riderIds).limit(riderIds.length)
      : { data: [] },
    abilityIds.length > 0
      ? supabase.from("rider_derived_abilities").select("*").in("rider_id", abilityIds).limit(abilityIds.length)
      : { data: [] },
    riderIds.length > 0 ? loadEstimateDevelopmentXp(supabase, { now: new Date(now) }) : null,
  ]);
  if (potRes.error) throw new Error(`academy-view potentiale: ${potRes.error.message}`);
  if (abRes.error) throw new Error(`academy-view abilities: ${abRes.error.message}`);
  const potById = new Map<string, PotentialeRow>((potRes.data ?? []).map((r: PotentialeRow) => [r.id, r]));
  const abById = new Map<string, Row>((abRes.data ?? []).map((r: Row) => [r.rider_id, r]));
  const speed = learningSpeed(staffCtx);

  return {
    intake: (intake ?? []).map((item) => maskPullCandidate(item, abById.get(item?.riderId ?? item?.rider?.id))),
    roster: (roster ?? []).map((rider) => {
      const { stage, daysOnTeam, nextStageDays, band } = rosterPrognosis({
        rider,
        abilities: abById.get(rider.id),
        potRow: potById.get(rider.id),
        // #7195: ryttere holdet havde før Optag 2.0, er fuldt kendt (samme som den normale scoutrapport).
        daysOnTeam: pulledIds.has(rider.id) ? (daysByRider.get(rider.id) ?? 0) : Math.max(KNOWLEDGE_DAYS.final, daysByRider.get(rider.id) ?? 0),
        speed,
        seasonNumber,
        teamId,
        scout,
        developmentXp,
      });
      return { ...rider, prognosis: { stage, daysOnTeam, nextStageDays, band } };
    }),
    profile: {
      tier: profileState.tier,
      candidatesPerWeek: profileState.rules.candidates,
      slots: {
        origins: profileState.rules.origins,
        types: profileState.rules.types,
        extra: profileState.rules.extra,
      },
      active: profileState.active,
      pending: profileState.pending,
      options: profileOptions(),
    },
  };
}
