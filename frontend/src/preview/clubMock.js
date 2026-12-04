// Statefuld preview-mock for /api/club/* (#1441 A3). Muterer en in-memory kopi af
// SEED_CLUB så ejerens gennemklik er ægte (køb hæver tier, ansæt/fyr fylder/tømmer).
// Konstanterne er en 1:1-spejling af backend/lib/facilityConstants.js (parity-test
// i clubMock.parity.test.js sikrer de ikke driver fra hinanden — co-SSOT).
import { SEED_CLUB, TEST_TEAM, RIDERS } from "./seedData.js";

const PRICE = { 1: 12000, 2: 26000, 3: 50000, 4: 100000, 5: 240000 };
const UPKEEP = { 0: 0, 1: 1500, 2: 3500, 3: 8000, 4: 15000, 5: 30000 };
const SALARY = { 1: 100, 2: 250, 3: 600, 4: 1300, 5: 2600 };
const BASE_EFFECT = {
  training: { 0: 0, 1: 0.03, 2: 0.045, 3: 0.074, 4: 0.11, 5: 0.165 },
  scouting: { 0: 0, 1: 0.015, 2: 0.032, 3: 0.07, 4: 0.145, 5: 0.30 },
  medical: { 0: 0, 1: 0.06, 2: 0.09, 3: 0.148, 4: 0.22, 5: 0.33 },
  academy: { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 },
  commercial: { 0: 0, 1: 0.0006, 2: 0.0013, 3: 0.0027, 4: 0.0057, 5: 0.012 },
};
const TRACKS = ["training", "scouting", "medical", "academy", "commercial"];
// Plan B (#1441) + #2530: 1:1-spejling af backend/lib/facilityConstants.js'
// EFFECT_LIVE_BY_TRACK (co-SSOT, parity-testet i clubMock.parity.test.js) så
// ejerens preview ALDRIG viser en anden facilitets-status end prod.
const EFFECT_LIVE_BY_TRACK = { training: true, scouting: true, medical: false, academy: false, commercial: false };
const NAME_POOL = ["Marc Vandenbroucke", "Henrik Sørensen", "Luca Bertolini", "Íñigo Sarasola", "Tomas Nyholm", "Ruben De Waele"];

// #2220 A4b: preview-repræsentative evner. Overall-bånd pr. tier (spejler backendens
// TIER_OVERALL_BAND-midtpunkter groft) + rolle-akser (spejler lib/staffAbilities.js).
// Ikke backendens deterministiske derivation — kun plausible tal så profil-flowet kan
// klikkes igennem i preview. #3489: staff.id = `staff-<track>-<slot>` (op til 2
// samtidige aktive slots pr. spor, spejler backend/lib/facilityConstants.js'
// MAX_STAFF_SLOTS_PER_ROLE).
const MAX_STAFF_SLOTS_PER_ROLE = 2;
const OVERALL_BY_TIER = { 1: 36, 2: 52, 3: 63, 4: 74, 5: 82 };
const DIMENSIONS = ["physical", "mental", "technical"];
const LEVELS = ["u23", "senior"]; // #2529: youth+junior kollapset til u23
const ROLE_SKILLS = {
  training: [],
  scouting: ["evaluation", "reach"],
  medical: ["recovery", "injuryPrevention"],
  academy: ["intake", "growth"],
  commercial: ["negotiation", "marketing"],
};

// Deep-clone seed én gang pr. session (module-scope state).
const state = JSON.parse(JSON.stringify(SEED_CLUB));

function util(staffTier) { return staffTier == null ? 0.5 : 0.5 + 0.1 * staffTier; }

function hashish(str) { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0; return h; }
function clampAxis(v) { return Math.max(1, Math.min(99, Math.round(v))); }

// Evne-profil for preview: primær-kolonnens første akse boostes (+12) så
// specialiserings-headline er meningsfuld; niveauer ligger lidt lavere.
function abilitiesFor(role, tier, name) {
  const overall = OVERALL_BY_TIER[tier] ?? 40;
  const seed = hashish(`${role}:${tier}:${name}`);
  const val = (axis, base) => clampAxis(base + ((hashish(String(axis) + seed) % 11) - 5));
  const dimensions = {};
  const roleSkills = {};
  const levels = {};
  const primary = role === "training" ? DIMENSIONS : ROLE_SKILLS[role];
  const target = role === "training" ? dimensions : roleSkills;
  primary.forEach((k, i) => { target[k] = val(k, overall + (i === 0 ? 12 : 0)); });
  LEVELS.forEach((k) => { levels[k] = val(k, overall - 3); });
  return { overall, dimensions, levels, roleSkills };
}

// Højest-scorende akse (spejler frontendens topStaffAxis) → akse-nøgle | null.
function topAxisKey(ab) {
  const entries = [
    ...Object.entries(ab.dimensions || {}),
    ...Object.entries(ab.levels || {}),
    ...Object.entries(ab.roleSkills || {}),
  ];
  if (!entries.length) return null;
  entries.sort((a, b) => b[1] - a[1]);
  return entries[0][0];
}

// #3489: alle besatte slots for ét spor, som {id, name, tier, salary, slot, overall}
// — samme shape som facilityRoutesHandlers.getClubFacilitiesHandler's staffList.
function staffListFor(track) {
  return state.facilities[track].staffSlots
    .map((s, i) => (s ? { id: `staff-${track}-${i + 1}`, name: s.name, tier: s.tier, salary: SALARY[s.tier], slot: i + 1, overall: OVERALL_BY_TIER[s.tier] } : null))
    .filter(Boolean);
}

function facilitiesPayload() {
  const facilities = TRACKS.map((track) => {
    const f = state.facilities[track];
    const upgradePrice = f.tier >= 5 ? null : PRICE[f.tier + 1];
    const staffList = staffListFor(track);
    // #3489: den STÆRKESTE (højeste overall) af op til 2 aktive staff driver
    // motor-effekten — spejler backend "bedste-af-flere"-valget (facilityRoutesHandlers.js/
    // trainingStaffContext.js/scoutAssignmentService.loadScout).
    const primaryStaff = staffList.length ? staffList.reduce((best, s) => (s.overall > best.overall ? s : best)) : null;
    const staffTier = primaryStaff?.tier ?? null;
    // #2311 (Slice 2): tier-preview før køb — samme formel som backend (base[tier+1] × util),
    // null ved max tier (co-SSOT med facilityRoutesHandlers.js, dækket af parity-test).
    const nextTierBonus = f.tier >= 5 ? null : (BASE_EFFECT[track][f.tier + 1] || 0) * util(staffTier);
    return {
      track, tier: f.tier, upgradePrice, tierUpkeep: UPKEEP[f.tier],
      // #2220 A4b: staff bærer nu id (dyb-link) + overall (rating-cirkel/sammenligning).
      // #3489: staff = den primære (stærkeste); staffList = den fulde liste (op til 2).
      staff: primaryStaff,
      staffList,
      staffSlotsUsed: staffList.length,
      staffSlotsMax: MAX_STAFF_SLOTS_PER_ROLE,
      effectiveBonus: (BASE_EFFECT[track][f.tier] || 0) * util(staffTier),
      nextTierBonus,
      // Plan B (#1441) + #2530: training + scouting er wired i deres respektive
      // motorer → live. Spejler backend/lib/facilityConstants.js EFFECT_LIVE_BY_TRACK
      // (co-SSOT, dækket af clubMock.parity.test.js) så ejerens preview ALDRIG
      // viser en anden facilitets-status end prod.
      effectLive: EFFECT_LIVE_BY_TRACK[track] ?? false,
      // #3854: spejder-sporet fortæller dialogen, om kapacitet pr. spejder er tændt
      // (preview: localStorage cz_preview_scout_per_staff = "1", som scoutingMock).
      ...(track === "scouting" ? { scoutPerStaff: previewScoutPerStaff() } : {}),
      // #6666 (Klub retning D): hele niveau-trappen, samme shape som
      // facilityRoutesHandlers.facilityLadder (pris, drift, effekt pr. niveau).
      ladder: [1, 2, 3, 4, 5].map((t) => ({
        tier: t, price: PRICE[t], upkeep: UPKEEP[t], bonus: (BASE_EFFECT[track][t] || 0) * util(staffTier),
      })),
    };
  });
  // #2220 A4b: sæson-omkostnings-resume (upkeep + payroll vs. saldo).
  const totalUpkeep = facilities.reduce((s, fac) => s + (fac.tierUpkeep || 0), 0);
  const totalPayroll = facilities.reduce((s, fac) => s + fac.staffList.reduce((sum, st) => sum + st.salary, 0), 0);
  return { facilities, seasonCost: { totalUpkeep, totalPayroll, balance: 500000 } };
}

// #3489 kandidatflow-stramning (ejer-godkendt 17/8, PR #3851): udelukker
// holdets NUVÆRENDE aktive staff-navne i rollen (begge slots) — spejler
// backend/lib/facilityRoutesHandlers.js's getStaffCandidatesHandler, som nu
// gør det samme (excludeNames = fired ∪ active). Uden filteret viste preview'et
// den samme faste NAME_POOL uanset hvem der lige var ansat (dubletten synlig i
// pr-screens/3489-desktop-staffpanel-scouting-after-hire1.png) — NAME_POOL har
// 6 navne, så filtrering af op til 2 aktive stadig efterlader >= 4 til slice(0,3),
// puljen fyldes altid op igen.
function candidatesFor(role) {
  const facTier = Math.max(1, state.facilities[role]?.tier || 0);
  const activeNames = new Set((state.facilities[role]?.staffSlots || []).filter(Boolean).map((s) => s.name));
  const available = NAME_POOL.filter((name) => !activeNames.has(name));
  return available.slice(0, 3).map((name, i) => {
    const tier = 1 + (i % facTier);
    // #2220 A4b: kandidater bærer overall + topSpecialization til sammenligning.
    const ab = abilitiesFor(role, tier, name);
    return { name, role, tier, salary: SALARY[tier], overall: ab.overall, topSpecialization: topAxisKey(ab) };
  });
}

// #2450: personale-oversigt på tværs af hold. Preview har kun ét "rigtigt" team
// (ejerens egen klub-state) — de øvrige rækker er en statisk, plausibel andre-
// hold-pulje så oversigt + public-profil-fallback kan klikkes igennem uden en
// ægte flerklub-backend. Egen staff (id `staff-<track>`) rammer stadig FØRST
// /api/club/staff/:id (fuld matrix); disse `other-staff-N`-id'er 404'er der og
// falder korrekt tilbage til /api/staff/:id/public (samme flow som prod).
const OTHER_TEAMS = [
  { id: "team-other-1", name: "Rocourt Cycling", division: 2 },
  { id: "team-other-2", name: "Nordkyst Racing", division: 1 },
  { id: "team-other-3", name: "Sud-Ouest CC", division: 3 },
];
const OTHER_STAFF_SEED = [
  { team: OTHER_TEAMS[0], role: "training", tier: 4, name: "Elena Sarti" },
  { team: OTHER_TEAMS[0], role: "medical", tier: 2, name: "Karel Novotny" },
  { team: OTHER_TEAMS[1], role: "scouting", tier: 5, name: "Aldo Terranova" },
  { team: OTHER_TEAMS[2], role: "commercial", tier: 3, name: "Ingrid Solheim" },
];

function directoryPayload() {
  // #3489: op til 2 besatte slots pr. spor nu — flatMap over staffListFor i
  // stedet for ét felt pr. track, ellers forsvinder den 2. staff fra oversigten.
  const own = TRACKS.flatMap((track) => staffListFor(track).map((s) => {
    const ab = abilitiesFor(track, s.tier, s.name);
    return {
      id: s.id, name: s.name, role: track, tier: s.tier, salary: s.salary,
      overall: ab.overall, topSpecialization: topAxisKey(ab),
      // #2649-verifikationsfund: brugte tidligere en fiktiv "own-team"-streng
      // der ALDRIG matchede den ægte TEST_TEAM.id — så StaffOverviewPage's
      // isMine-sammenligning (row.teamId === myTeamId) var altid falsk i preview,
      // og hverken "Mit"-badget eller Release-knappen kunne nogensinde vises/
      // klikkes igennem. TEST_TEAM.id er samme kilde som fixtures/øvrig preview-state.
      teamId: TEST_TEAM.id, teamName: "Dit hold", division: 2, isAiTeam: false,
    };
  }));
  const others = OTHER_STAFF_SEED.map((s, i) => {
    const ab = abilitiesFor(s.role, s.tier, s.name);
    return {
      id: `other-staff-${i}`, name: s.name, role: s.role, tier: s.tier, salary: SALARY[s.tier],
      overall: ab.overall, topSpecialization: topAxisKey(ab),
      teamId: s.team.id, teamName: s.team.name, division: s.team.division, isAiTeam: false,
    };
  });
  return { staff: [...own, ...others] };
}

// #3203: statisk historik-seed for chefspejderen (staff-scouting) — så ejeren
// kan se den nye History-fane MED eksempel-rækker i preview uden en fuld
// "fuldfør target-opgave"-mock-mutation (findes ikke i scoutingMock.js i dag,
// kun missioner har et statisk afsluttet seed-eksempel, se SEED_COMPLETED
// der). Andre roller har (endnu) ingen rolle-specifik historik at vise.
const SEED_SCOUT_HISTORY = [
  { id: "scout-hist-1", rider_id: RIDERS[0].id, target_level: 3, completed_at: "2026-07-28T10:00:00.000Z" },
  { id: "scout-hist-2", rider_id: RIDERS[1].id, target_level: 2, completed_at: "2026-07-20T09:00:00.000Z" },
  { id: "scout-hist-3", rider_id: RIDERS[0].id, target_level: 1, completed_at: "2026-07-05T14:00:00.000Z" },
];

// Router: (method, pathname, search, body) → { status, body }.
export function clubMockRoute(method, pathname, search, body) {
  if (pathname.endsWith("/api/staff/directory") && method === "GET") return { status: 200, body: directoryPayload() };
  if (/\/api\/staff\/([^/]+)\/public$/.test(pathname) && method === "GET") {
    const id = pathname.match(/\/api\/staff\/([^/]+)\/public$/)[1];
    const row = directoryPayload().staff.find((s) => s.id === id);
    if (!row) return { status: 404, body: { error: "staff_not_found" } };
    return { status: 200, body: row };
  }
  if (pathname.endsWith("/api/club/facilities") && method === "GET") return { status: 200, body: facilitiesPayload() };
  if (pathname.endsWith("/api/club/facilities/upgrade") && method === "POST") {
    const track = body?.track;
    const f = state.facilities[track];
    if (!f) return { status: 400, body: { error: "invalid_track" } };
    if (f.tier >= 5) return { status: 400, body: { error: "max_tier" } };
    f.tier += 1;
    return { status: 200, body: { ok: true, track, tier: f.tier, price: PRICE[f.tier] } };
  }
  if (pathname.endsWith("/api/club/staff/candidates") && method === "GET") {
    const role = new URLSearchParams(search).get("role");
    if (!TRACKS.includes(role)) return { status: 400, body: { error: "invalid_role" } };
    return { status: 200, body: { role, facilityTier: state.facilities[role].tier, candidates: candidatesFor(role) } };
  }
  // #3489: role_occupied kun når BEGGE slots er besat; ny ansættelse lander i
  // den frie (parses ud fra det returnerede staff-array — se staffListFor).
  if (pathname.endsWith("/api/club/staff/hire") && method === "POST") {
    const { role, candidateName } = body || {};
    const f = state.facilities[role];
    if (!f) return { status: 400, body: { error: "invalid_role" } };
    const freeSlot = f.staffSlots.findIndex((s) => s == null);
    if (freeSlot === -1) return { status: 409, body: { error: "role_occupied" } };
    // #3489 kandidatflow-stramning: eksplicit guard mod at ansætte den samme
    // kandidat ind i begge slots — spejler backend/lib/facilityService.js hireStaff.
    if (f.staffSlots.some((s) => s?.name === candidateName)) return { status: 409, body: { error: "candidate_already_hired" } };
    const cand = candidatesFor(role).find((c) => c.name === candidateName);
    if (!cand) return { status: 400, body: { error: "invalid_candidate" } };
    if (cand.tier > f.tier) return { status: 400, body: { error: "staff_tier_exceeds_facility" } };
    f.staffSlots[freeSlot] = { name: cand.name, tier: cand.tier };
    return { status: 200, body: { ok: true, staff: { ...cand, salary: SALARY[cand.tier] } } };
  }
  // #3489: staffId er valgfri — udelades den, fyres slot 1 (bagudkompatibelt).
  // id-format `staff-<track>-<slot>` (samme konvention som staffListFor).
  if (pathname.endsWith("/api/club/staff/fire") && method === "POST") {
    const { role, staffId } = body || {};
    const f = state.facilities[role];
    if (!f) return { status: 404, body: { error: "no_active_staff" } };
    const slotIdx = staffId
      ? Number(staffId.match(/-(\d+)$/)?.[1] ?? 0) - 1
      : f.staffSlots.findIndex((s) => s != null);
    const target = slotIdx >= 0 ? f.staffSlots[slotIdx] : null;
    if (!target) return { status: 404, body: { error: "no_active_staff" } };
    const severance = Math.round(SALARY[target.tier] * 0.5);
    f.staffSlots[slotIdx] = null;
    return { status: 200, body: { ok: true, severance } };
  }
  // #2649: POST /api/club/staff/:id/release — severance = 4 × ugentlig løn
  // (samme formel som backend/lib/facilityConstants.js staffReleaseSeverance,
  // 11 = sæson-uger). id = `staff-<track>-<slot>` (#3489, samme preview-id-
  // konvention som resten af filen). Kun EGEN staff kan matches her —
  // `other-staff-N`-id'er rammer ikke `state.facilities` og giver korrekt
  // staff_not_found.
  if (/\/api\/club\/staff\/([^/]+)\/release$/.test(pathname) && method === "POST") {
    const id = pathname.match(/\/api\/club\/staff\/([^/]+)\/release$/)[1];
    const m = id.match(/^staff-([a-z]+)-(\d+)$/);
    const track = m?.[1];
    const slotIdx = m ? Number(m[2]) - 1 : -1;
    const f = track ? state.facilities[track] : null;
    const target = f?.staffSlots?.[slotIdx];
    if (!target) return { status: 404, body: { error: "staff_not_found" } };
    const weeklyWage = Math.round(SALARY[target.tier] / 11);
    const severance = weeklyWage * 4;
    const role = track;
    const name = target.name;
    f.staffSlots[slotIdx] = null;
    return { status: 200, body: { ok: true, severance, role, name } };
  }
  // #2220 A4b: GET /api/club/staff/:id — fuld evne-profil (id = `staff-<track>-<slot>`, #3489).
  // Efter candidates-tjekket ovenfor, så /candidates ikke fanges her.
  if (/\/api\/club\/staff\/[^/]+$/.test(pathname) && !pathname.endsWith("/candidates") && method === "GET") {
    const id = pathname.split("/").pop();
    const m = id.match(/^staff-([a-z]+)-(\d+)$/);
    const track = m?.[1];
    const slotIdx = m ? Number(m[2]) - 1 : -1;
    const f = track ? state.facilities[track] : null;
    const target = f?.staffSlots?.[slotIdx];
    if (!target) return { status: 404, body: { error: "staff_not_found" } };
    const abilities = abilitiesFor(track, target.tier, target.name);
    return { status: 200, body: { role: track, tier: target.tier, salary: SALARY[target.tier], name: target.name, abilities } };
  }
  // #3203: GET /api/club/staff/:id/scouting-history — kun den FØRSTE hyrede
  // chefspejder (staff-scouting-1) har et seed; øvrige id'er/roller giver en
  // ægte tom liste (matcher backendens adfærd for en spejder uden fuldførte
  // opgaver).
  if (/\/api\/club\/staff\/([^/]+)\/scouting-history$/.test(pathname) && method === "GET") {
    const id = pathname.match(/\/api\/club\/staff\/([^/]+)\/scouting-history$/)[1];
    const history = id === "staff-scouting-1" && state.facilities.scouting.staffSlots[0] ? SEED_SCOUT_HISTORY : [];
    return { status: 200, body: { history, maxLevel: 3 } };
  }
  return null; // ikke en club-route
}

export const __constants = { PRICE, UPKEEP, SALARY, BASE_EFFECT, EFFECT_LIVE_BY_TRACK };

function previewScoutPerStaff() {
  try { return globalThis.localStorage?.getItem("cz_preview_scout_per_staff") === "1"; } catch { return false; }
}
