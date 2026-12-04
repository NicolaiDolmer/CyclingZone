// Wave A1 (#1441 Fase 3) — testbare handlers for klub-facilitets-/staff-routes.
// api.js-routes er tynde wrappers (requireAuth + team-resolve + res.status(...).json(...));
// al route-logik ligger her så den kan unit-testes (api.js selv er ikke unit-testbar —
// eksisterende konvention er source-contract-tests, se loanAmountValidation.routes.test.js).
// Ingen forretningslogik: delegerer til facilityService og mapper domænefejl → HTTP-status.
import { isConditionModelV2Enabled } from "./conditionModelV2Flag.js";
import { medicalBonus, medicalDisplayBonus } from "./medicalEffects.js";
import {
  FACILITIES_ENABLED,
  FACILITY_TRACKS,
  FACILITY_TIER_PRICE,
  FACILITY_TIER_UPKEEP,
  MAX_FACILITY_TIER,
  MAX_STAFF_SLOTS_PER_ROLE,
  TRACKS_WITHOUT_STAFF,
  isTrackEffectLive,
} from "./facilityConstants.js";
import { isAcademyIntakePullEnabled } from "./academyIntakePullFlag.ts";
import { candidatesForTier, tierRules } from "./academyIntakeProfile.ts";
import { getUpgradePrice, effectiveBonus, primaryStaff } from "./facilityEngine.js";
import { generateStaffCandidates } from "./staffCandidates.js";
import { deriveStaffAbilities } from "./staffAbilityDerivation.js";
import { normalizeLevelBands } from "./staffAbilityConstants.js";
import {
  purchaseFacilityUpgrade as defaultPurchase,
  hireStaff as defaultHire,
  fireStaff as defaultFire,
  releaseStaff as defaultRelease,
  loadFiredStaffNames,
  loadActiveStaffNames,
} from "./facilityService.js";

const DEFAULT_FLAGS = Object.freeze({ facilitiesEnabled: FACILITIES_ENABLED });

// Domænefejl → HTTP-status. facilities_disabled er altid 403; resten 400 med
// mindre ruten har en specifik override (409 role_occupied, 404 no_active_staff).
// #6261-#6264: insufficient_available_balance bærer det låste beløb, så UI'et kan vise det.
function lockedFields(result) {
  return result.locked != null ? { locked: result.locked, available: result.available } : {};
}

// #6666: akademi-sporets live-status følger academy_intake_pull_enabled. Kan injiceres
// via flags (tests/route); ellers læses app_config her (fail-safe: fejl → slukket).
export async function resolveTrackLiveFlags(flags, supabaseClient) {
  const academyIntakePullEnabled = typeof flags?.academyIntakePullEnabled === "boolean"
    ? flags.academyIntakePullEnabled
    : await isAcademyIntakePullEnabled(supabaseClient);
  // #6984: medicin følger condition_model_v2. En visning må aldrig vælte på en
  // flag-læsefejl: fejl = slukket (fail-safe), modsat motorens strikse læsning.
  let conditionModelV2 = false;
  if (typeof flags?.conditionModelV2 === "boolean") conditionModelV2 = flags.conditionModelV2;
  else {
    try { conditionModelV2 = await isConditionModelV2Enabled(supabaseClient); } catch {
      // best-effort: en visning viser sporet som slukket ved en flag-læsefejl i stedet for at fejle siden.
      conditionModelV2 = false;
    }
  }
  return { academyIntakePullEnabled, conditionModelV2 };
}

// #6666: akademiets effekt vises som kuldstørrelse pr. uge (optag 2.0), ikke den gamle
// slot-kurve. Øvrige spor: uændret facilityEngine.effectiveBonus.
export function displayTrackBonus(track, tier, staff) {
  if (track === "academy") return candidatesForTier(tier);
  // #6984 M1: klubben viser præcis den restitution motoren giver.
  if (track === "medical") return medicalDisplayBonus(medicalBonus(tier, staff));
  return effectiveBonus(track, tier, staff);
}

// #6666 (Klub retning D): hvad et akademi-niveau låser op i forhold til niveauet
// under. Kun en etiket — selve overvægten (share) forlader aldrig backend.
// "origin" = nationalitet/region, "type" = ryttertype, "extra" = ét ekstra felt,
// "stronger" = samme felter men stærkere overvægt, null = intet nyt.
export function academyTierUnlock(tier) {
  const cur = tierRules(tier);
  const prev = tierRules(tier - 1);
  if (cur.origins > prev.origins) return "origin";
  if (cur.types > prev.types) return "type";
  if (cur.extra > prev.extra) return "extra";
  if (cur.share > prev.share) return "stronger";
  return null;
}

// #6666 (Klub retning D): hele niveau-trappen for ét spor, så kortet kan vise hvad
// hvert niveau giver og koster. bonus = samme display-effekt som effectiveBonus/
// nextTierBonus (staff holdt konstant). Akademi får desuden niveauets oplåsning.
export function facilityLadder(track, staff) {
  return Array.from({ length: MAX_FACILITY_TIER }, (_, i) => {
    const tier = i + 1;
    return {
      tier,
      price: FACILITY_TIER_PRICE[tier],
      upkeep: FACILITY_TIER_UPKEEP[tier] ?? 0,
      bonus: displayTrackBonus(track, tier, staff),
      ...(track === "academy" ? { unlock: academyTierUnlock(tier) } : {}),
    };
  });
}

function statusForError(error, overrides = {}) {
  if (error === "facilities_disabled") return 403;
  return overrides[error] ?? 400;
}

// Aktiv sæson (id + nummer). Frisk DB / ingen aktiv sæson → { null, 1 }
// (samme fallback-idiom som resolveCurrentSeasonNumber i api.js).
export async function resolveActiveSeason(supabaseClient) {
  const { data, error } = await supabaseClient
    .from("seasons")
    .select("id, number")
    .eq("status", "active")
    .maybeSingle();
  if (error) throw new Error(`facilityRoutes: could not resolve active season: ${error.message}`);
  return { seasonId: data?.id ?? null, seasonNumber: data?.number ?? 1 };
}

// GET /api/club/facilities — alle 5 spor med tier (manglende row = 0),
// upgrade-pris (null ved max), tier-upkeep, aktiv staff og effektiv bonus.
export async function getClubFacilitiesHandler({ teamId }, supabaseClient, { flags = DEFAULT_FLAGS } = {}) {
  if (!flags.facilitiesEnabled) return { status: 403, body: { error: "facilities_disabled" } };

  const { data: facilityRows, error: facilityError } = await supabaseClient
    .from("team_facilities")
    .select("track, tier")
    .eq("team_id", teamId);
  if (facilityError) throw new Error(`facilityRoutes: could not load facilities for ${teamId}: ${facilityError.message}`);

  const { data: staffRows, error: staffError } = await supabaseClient
    .from("team_staff")
    .select("id, name, role, tier, salary, slot")
    .eq("team_id", teamId)
    .eq("status", "active");
  if (staffError) throw new Error(`facilityRoutes: could not load staff for ${teamId}: ${staffError.message}`);

  const tierByTrack = new Map((facilityRows ?? []).map((r) => [r.track, r.tier]));
  // #3489: op til MAX_STAFF_SLOTS_PER_ROLE aktive rækker pr. rolle nu — gruppér
  // i lister (sorteret på slot) i stedet for at overskrive med den sidst sete.
  const staffByRole = new Map();
  for (const s of staffRows ?? []) {
    const list = staffByRole.get(s.role) ?? [];
    list.push(s);
    staffByRole.set(s.role, list);
  }
  for (const list of staffByRole.values()) list.sort((a, b) => (a.slot ?? 1) - (b.slot ?? 1));
  const liveFlags = await resolveTrackLiveFlags(flags, supabaseClient);

  const facilities = FACILITY_TRACKS.map((track) => {
    const tier = tierByTrack.get(track) ?? 0;
    const staffRowsForTrack = staffByRole.get(track) ?? [];
    const upgradePrice = getUpgradePrice(tier);
    // #2216 A4: overall afledes på læsning fra (role,tier,name) — deterministisk,
    // så vi ikke behøver et join for facilitets-oversigten (fuld profil = /club/staff/:id).
    const staffOutList = staffRowsForTrack.map((staff) => ({
      id: staff.id,
      name: staff.name,
      tier: staff.tier,
      salary: staff.salary,
      slot: staff.slot ?? 1,
      overall: deriveStaffAbilities({ role: staff.role, tier: staff.tier, name: staff.name }).overall,
    }));
    // #3489: motor-effekten (og dens preview) bruger den STÆRKESTE aktive staff i
    // rollen (samme "bedste-af-flere"-valg som trainingStaffContext.js/
    // scoutAssignmentService.loadScout — ét deterministisk "hvem tæller for
    // effekten"-svar på tværs af hele staff-laget). Ved 0 eller 1 aktiv er
    // adfærden UÆNDRET.
    const primaryStaffOut = primaryStaff(staffOutList);
    return {
      track,
      tier,
      upgradePrice,
      tierUpkeep: FACILITY_TIER_UPKEEP[tier] ?? 0,
      // Bagudkompatibel: primær (stærkeste) staff, som før #3489 (da der kun
      // kunne være 1). staffList (nedenfor) er den fulde liste, op til 2.
      staff: primaryStaffOut,
      staffList: staffOutList,
      staffSlotsUsed: staffOutList.length,
      // #6666: 0 for spor uden staff-effekt (akademi) — UI'et viser så ingen ansæt-knap.
      staffSlotsMax: TRACKS_WITHOUT_STAFF.includes(track) ? 0 : MAX_STAFF_SLOTS_PER_ROLE,
      // #2216 A4 (Task 6): display-magnitude = base × staffEffectFactor(staff) — ability-
      // drevet (overall), IKKE tier-skalaren. staffOut bærer overall (eller null = gulv).
      effectiveBonus: displayTrackBonus(track, tier, primaryStaffOut),
      effectLive: isTrackEffectLive(track, liveFlags),
      // #2311 (Slice 2): tier-preview før køb — hvad NÆSTE tier giver, samme staff
      // holdt konstant (spejler kilden effectiveBonus bruger). null ved max tier
      // (ingen "undefined"-preview i UI).
      nextTierBonus: tier >= MAX_FACILITY_TIER ? null : displayTrackBonus(track, tier + 1, primaryStaffOut),
      // #6666 (Klub retning D): alle 5 niveauer med pris, drift og effekt.
      ladder: facilityLadder(track, primaryStaffOut),
      // #3854: kun spejder-sporet. true = hver spejder kører sine egne opgaver.
      ...(track === "scouting" ? { scoutPerStaff: flags.scoutPerStaff === true } : {}),
    };
  });

  // #2220 A4b: sæson-omkostnings-resume til UI-headeren (upkeep + payroll vs. balance).
  const { data: teamRow, error: teamErr } = await supabaseClient
    .from("teams").select("balance").eq("id", teamId).maybeSingle();
  if (teamErr) throw new Error(`facilityRoutes: could not load balance for ${teamId}: ${teamErr.message}`);
  // #6936: med economy_no_upkeep_v1 on trækkes facilitets-upkeep ikke længere —
  // upkeepCharged=false får UI'et til at skjule drift-linjerne (og totalen er 0).
  const upkeepCharged = flags.noUpkeep !== true;
  const totalUpkeep = upkeepCharged ? facilities.reduce((sum, f) => sum + (f.tierUpkeep ?? 0), 0) : 0;
  const totalPayroll = (staffRows ?? []).reduce((sum, s) => sum + (s.salary ?? 0), 0);
  const seasonCost = { totalUpkeep, totalPayroll, balance: teamRow?.balance ?? 0, upkeepCharged };

  return { status: 200, body: { facilities, seasonCost } };
}

// #6666 + #6984: spor der kun findes bag et flag (akademi: optag 2.0; medicin:
// condition_model_v2) kan hverken købes eller bemandes, før de er live. Samme
// live-status som klubsiden viser, så et direkte API-kald ikke kan bruge penge eller
// binde løn på en afdeling uden effekt.
const FLAG_GATED_TRACKS = Object.freeze(["academy", "medical"]);
async function trackWriteBlocked(track, flags, supabaseClient) {
  if (!FLAG_GATED_TRACKS.includes(track)) return false;
  return !isTrackEffectLive(track, await resolveTrackLiveFlags(flags, supabaseClient));
}

// POST /api/club/facilities/upgrade — body { track }.
export async function postFacilityUpgradeHandler(
  { teamId, track, seasonId, seasonNumber },
  supabaseClient,
  { flags = DEFAULT_FLAGS, purchaseFacilityUpgrade = defaultPurchase } = {}
) {
  // #6666/#6984: køb og effekt samtidig.
  if (await trackWriteBlocked(track, flags, supabaseClient)) {
    return { status: 403, body: { error: "facility_track_unavailable" } };
  }
  const result = await purchaseFacilityUpgrade({ teamId, track, seasonId, seasonNumber }, supabaseClient, flags);
  if (!result.ok) return { status: statusForError(result.error), body: { error: result.error, ...lockedFields(result) } };
  return { status: 200, body: result };
}

// GET /api/club/staff/candidates?role=... — deterministiske kandidater for
// holdets NUVÆRENDE facilitets-tier på sporet.
export async function getStaffCandidatesHandler(
  { teamId, role, seasonNumber },
  supabaseClient,
  { flags = DEFAULT_FLAGS } = {}
) {
  if (!flags.facilitiesEnabled) return { status: 403, body: { error: "facilities_disabled" } };
  if (!FACILITY_TRACKS.includes(role)) return { status: 400, body: { error: "invalid_role" } };
  if (TRACKS_WITHOUT_STAFF.includes(role)) return { status: 400, body: { error: "staff_role_unavailable" } };
  if (await trackWriteBlocked(role, flags, supabaseClient)) return { status: 403, body: { error: "facility_track_unavailable" } };

  const { data, error } = await supabaseClient
    .from("team_facilities")
    .select("tier")
    .eq("team_id", teamId)
    .eq("track", role)
    .maybeSingle();
  if (error) throw new Error(`facilityRoutes: could not load facility tier for ${teamId}/${role}: ${error.message}`);
  const facilityTier = data?.tier ?? 0;

  // #2887: udelukker holdets egne tidligere fyrede staff i denne rolle, så UI'et
  // aldrig viser den samme fyrede kandidat igen (rehire-loop-guard, samme filter
  // som hireStaff bruger til at validere candidateName). #3489 kandidatflow-
  // stramning: udelukker OGSÅ holdets NUVÆRENDE aktive staff i rollen (begge
  // slots), så en allerede ansat kandidat forsvinder fra listen i stedet for at
  // vises uden en fungerende Hire-knap — SAMME excludeNames-sammensætning som
  // hireStaff bruger til at validere candidateName, så listen der vises og listen
  // der valideres imod altid er enige. generateStaffCandidates' while-loop fylder
  // automatisk puljen op til 3 igen når et navn udelukkes.
  const [firedNames, activeNames] = await Promise.all([
    loadFiredStaffNames(teamId, role, supabaseClient),
    loadActiveStaffNames(teamId, role, supabaseClient),
  ]);
  const excludeNames = new Set([...firedNames, ...activeNames]);
  const candidates = generateStaffCandidates({ teamId, seasonNumber, role, facilityTier, excludeNames });
  return { status: 200, body: { role, facilityTier, candidates } };
}

// POST /api/club/staff/hire — body { role, candidateName }. role_occupied → 409.
// #3489: candidate_already_hired → 409 også (samme "konflikt med nuværende
// tilstand"-semantik som role_occupied — kandidaten er allerede taget af den
// anden slot, ikke en ugyldig request).
export async function postStaffHireHandler(
  { teamId, role, candidateName, seasonId, seasonNumber },
  supabaseClient,
  { flags = DEFAULT_FLAGS, hireStaff = defaultHire } = {}
) {
  // #6666: en akademichef har ingen effekt i optag 2.0 — ingen løn for ingenting.
  if (TRACKS_WITHOUT_STAFF.includes(role)) return { status: 400, body: { error: "staff_role_unavailable" } };
  if (await trackWriteBlocked(role, flags, supabaseClient)) return { status: 403, body: { error: "facility_track_unavailable" } };
  const result = await hireStaff({ teamId, role, candidateName, seasonId, seasonNumber }, supabaseClient, flags);
  if (!result.ok) {
    return {
      status: statusForError(result.error, { role_occupied: 409, candidate_already_hired: 409 }),
      body: { error: result.error, ...lockedFields(result) },
    };
  }
  return { status: 200, body: result };
}

// POST /api/club/staff/fire — body { role, staffId? }. no_active_staff → 404.
// #3489: staffId er valgfri — udelades den, fyres slot 1 (bagudkompatibelt).
// Angives den, målrettes netop DEN aktive staff i rollen (fx en bestemt slot
// ud af 2). fireStaff selv håndhæver at staffId (hvis givet) tilhører teamId+role.
export async function postStaffFireHandler(
  { teamId, role, staffId, seasonId, seasonNumber },
  supabaseClient,
  { flags = DEFAULT_FLAGS, fireStaff = defaultFire } = {}
) {
  const result = await fireStaff({ teamId, role, staffId, seasonId, seasonNumber }, supabaseClient, flags);
  if (!result.ok) return { status: statusForError(result.error, { no_active_staff: 404 }), body: { error: result.error } };
  return { status: 200, body: result };
}

// POST /api/club/staff/:id/release — opsig EGET staff mod severance (4×ugentlig
// løn, #2649). staff_not_found → 404 (ukendt ELLER et andet holds staff — samme
// fejl, ingen oplysningslæk); already_released → 409 (dobbelt-klik-guard,
// releaseStaff har allerede sat status='fired'); insufficient_funds → 400 med
// severance+balance i body så UI kan vise det klare beløb.
export async function postStaffReleaseHandler(
  { teamId, staffId, seasonId, seasonNumber },
  supabaseClient,
  { flags = DEFAULT_FLAGS, releaseStaff: releaseStaffFn = defaultRelease } = {}
) {
  const result = await releaseStaffFn({ teamId, staffId, seasonId, seasonNumber }, supabaseClient, flags);
  if (!result.ok) {
    return {
      status: statusForError(result.error, { staff_not_found: 404, already_released: 409 }),
      body: {
        error: result.error,
        ...lockedFields(result),
        ...(result.severance != null ? { severance: result.severance } : {}),
        ...(result.balance != null ? { balance: result.balance } : {}),
      },
    };
  }
  return { status: 200, body: result };
}

// GET /api/club/staff/:id — fuld evne-profil for en EJET staff.
// Ejerskab håndhæves ved at kræve staff.team_id === teamId (teamId er allerede
// resolvet fra req.team.id). Ukendt/ikke-ejet → 404. Ability-row mangler
// (fx staff ansat før A4) → afledes on-the-fly (self-heal, deterministisk).
export async function getStaffProfileHandler({ teamId, staffId }, supabaseClient, { flags = DEFAULT_FLAGS } = {}) {
  if (!flags.facilitiesEnabled) return { status: 403, body: { error: "facilities_disabled" } };

  const { data: staff, error: staffError } = await supabaseClient
    .from("team_staff")
    .select("id, team_id, role, tier, salary, name")
    .eq("id", staffId)
    .eq("team_id", teamId)
    .maybeSingle();
  if (staffError) throw new Error(`facilityRoutes: could not load staff ${staffId}: ${staffError.message}`);
  if (!staff) return { status: 404, body: { error: "staff_not_found" } };

  const { data: abilityRow, error: abilityError } = await supabaseClient
    .from("staff_derived_abilities")
    .select("overall, dimensions, levels, role_skills")
    .eq("staff_id", staffId)
    .maybeSingle();
  if (abilityError) throw new Error(`facilityRoutes: could not load abilities for ${staffId}: ${abilityError.message}`);

  const abilities = abilityRow
    ? {
        overall: abilityRow.overall,
        dimensions: abilityRow.dimensions ?? {},
        // #2529: DB-rækker fra FØR u23-migrationen kan stadig have youth/junior-nøgler
        // i vinduet mellem merge og ejer-apply — normalisér ved læsning (graceful).
        levels: normalizeLevelBands(abilityRow.levels ?? {}),
        roleSkills: abilityRow.role_skills ?? {},
      }
    : (() => {
        const p = deriveStaffAbilities({ role: staff.role, tier: staff.tier, name: staff.name });
        return { overall: p.overall, dimensions: p.dimensions, levels: p.levels, roleSkills: p.roleSkills };
      })();

  return {
    status: 200,
    body: { role: staff.role, tier: staff.tier, salary: staff.salary, name: staff.name, abilities },
  };
}
