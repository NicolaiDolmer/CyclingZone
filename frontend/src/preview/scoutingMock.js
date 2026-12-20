// Statefuld preview-mock for Scouting-centralen (#2244 Fase 3 + #2644). Mønster:
// clubMock.js/plannerMock.js — muterer in-memory state så ejerens gennemklik er
// ægte (start mission fylder køen, annullér tømmer den). Routes /api/scouting/me,
// /api/scouting/central, POST /api/scouting/assignments[/:id/cancel] samt
// POST /api/riders/names (batch-navneopslag som siden bruger til kø/shortlist).
//
// /api/scouting/estimates håndteres IKKE her (returnér null → falder igennem til
// den generiske /api-blok, uændret adfærd). Playwright-fixtures går uden om dette
// modul (de bruger apiResponse direkte), så snapshots påvirkes ikke.
//
// jobConfig/kapacitet/fejl-nøgler spejler backend/lib/scoutEngine.js
// (SCOUT_JOB_CONFIG, DEFAULT_SCOUT, canStartAssignment) — co-SSOT som clubMock.
import { RIDERS, TEST_TEAM, RIVAL_TEAM, SEED_TEAM_ORDER_RIDERS, SEED_SCOUT_ESTIMATES } from "./seedData.js";
import { previewPotentialEstimateEnabled, previewScoutLevels } from "./potentialEstimateMock.ts";

const JOB_CONFIG = Object.freeze({
  targetEtaMinutes: 30,
  targetCostPerLevel: 1000,
  missionDays: 1, // #3652: 2→1 (co-SSOT med backend/lib/scoutEngine.js SCOUT_JOB_CONFIG)
  missionCost: 6000,
});

// Ingen hyret spejder i SEED_CLUB (scouting.staff = null) → default-spejderen,
// konsistent med Klub-fanen. Kapacitet 1 (overall < 80, jf. scoutCapacity).
const DEFAULT_SCOUT = Object.freeze({
  overall: 40,
  roleSkills: Object.freeze({ evaluation: 40, reach: 40 }),
  isDefault: true,
});
const CAPACITY = 1;
const MAX_LEVEL = 3;

// #3854: preview af "kapacitet pr. spejder" (kontakten scout_per_staff_3854).
// Tændes i preview med localStorage cz_preview_scout_per_staff = "1": to hyrede
// spejdere (85 → 2 pladser, 52 → 1 plads), nye opgaver til den stærkeste ledige.
const PER_STAFF_SCOUTS = Object.freeze([
  Object.freeze({ id: "mock-scout-top", name: "Karin Holm", tier: 5, overall: 85, isDefault: false, capacity: 2 }),
  Object.freeze({ id: "mock-scout-2", name: "Luca Bianchi", tier: 2, overall: 52, isDefault: false, capacity: 1 }),
]);
function perStaffPreview() {
  try { return globalThis.localStorage?.getItem("cz_preview_scout_per_staff") === "1"; } catch { return false; }
}
// Samme to hyrede spejdere med kontakten SLUKKET (værdien "0"): backend giver da
// den stærkeste hyrede spejder og dens kapacitet (85 → 2), ikke default-spejderen.
function hiredOffPreview() {
  try { return globalThis.localStorage?.getItem("cz_preview_scout_per_staff") === "0"; } catch { return false; }
}
function offScout() {
  return hiredOffPreview() ? { ...PER_STAFF_SCOUTS[0] } : { ...DEFAULT_SCOUT };
}
function offCapacity() {
  return hiredOffPreview() ? PER_STAFF_SCOUTS[0].capacity : CAPACITY;
}
function perStaffScouts() {
  // Opgaver uden spejder ligger hos den stærkeste (som backend).
  return PER_STAFF_SCOUTS.map((scout) => ({
    ...scout,
    activeCount: state.active.filter((a) => (/** @type {{ staff_id?: string }} */ (a).staff_id ?? PER_STAFF_SCOUTS[0].id) === scout.id).length,
  }));
}
function pickPerStaffScout() {
  return perStaffScouts().find((s) => s.activeCount < s.capacity) ?? null;
}

// Fiktive kontraktfrie ryttere til shortlist-feedet (#2644 del 2: status-labels).
// Egne ids (ikke i RIDERS) så seed-rosteret ikke røres; navne serveres via
// /api/riders/names-mocken nedenfor.
const FREE_AGENTS = Object.freeze({
  "scout-fa-1": "Jonas Vinter",
  "scout-fa-2": "Emil Nørgaard",
  "scout-fa-3": "Théo Lambert",
});

// #9119: Rapporter-tabellen henter rytterens række fra riders-tabellen; uden disse
// rækker faldt de kontraktfrie fund ud af preview-billedet (main viser dem).
export const SCOUT_FREE_AGENT_ROWS = Object.freeze([
  { id: "scout-fa-1", firstname: "Jonas", lastname: "Vinter", nationality_code: "dk", primary_type: "climber", secondary_type: null, birthdate: "2005-03-11", team_id: null, is_retired: false, team: null },
  { id: "scout-fa-2", firstname: "Emil", lastname: "Nørgaard", nationality_code: "dk", primary_type: "sprinter", secondary_type: null, birthdate: "2004-08-02", team_id: null, is_retired: false, team: null },
  { id: "scout-fa-3", firstname: "Théo", lastname: "Lambert", nationality_code: "fr", primary_type: "puncheur", secondary_type: null, birthdate: "2003-01-20", team_id: null, is_retired: false, team: null },
]);

// Én afsluttet mission i seed så shortlist-feedet (inkl. topFind-badge og
// #2644-status-labels: kontraktfri vs. holdnavn) kan verificeres uden klik.
// #2721: + én afsluttet enkelt-rytter-undersøgelse (kind:'target') så den
// holds-brede TeamScoutHistory-sektion (ScoutingCentralPage) har noget at vise
// uden klik — mission SKAL blive completed[0] (scoutingMock.test.js læser den
// via completed[0]), så target-entryen er tilføjet EFTER.
const SEED_COMPLETED = [
  {
    id: "scout-done-1",
    kind: "mission",
    mission_criteria: { scope: "country", value: "dk" },
    status: "completed",
    completed_at: "2026-07-16T09:00:00.000Z",
    result: {
      shortlist: ["scout-fa-1", "scout-fa-2", RIDERS[1].id],
      top_rider_id: "scout-fa-1",
    },
    riderStatus: {
      "scout-fa-1": { status: "free_agent" },
      "scout-fa-2": { status: "free_agent" },
      [RIDERS[1].id]: { status: "team", teamName: RIVAL_TEAM.name },
    },
  },
  {
    id: "scout-done-2",
    kind: "target",
    rider_id: RIDERS[0].id,
    target_level: 2,
    status: "completed",
    completed_at: "2026-07-22T08:30:00.000Z",
    result: { level: 2 },
    riderStatus: {},
  },
  // #6551: to tomme missioner, som serveren leverer dem efter synlighedsfilteret.
  // Én hvor alle fund er skjult siden (hiddenCount > 0) og én hvor spejderen
  // reelt intet fandt (hiddenCount 0). Begge skal stå i feedet med en kort note.
  {
    id: "scout-done-3",
    kind: "mission",
    mission_criteria: { scope: "u23", targetPool: "free_agents" },
    status: "completed",
    completed_at: "2026-07-24T10:00:00.000Z",
    result: { shortlist: [], top_rider_id: null },
    riderStatus: {},
    hiddenCount: 5,
  },
  {
    id: "scout-done-4",
    kind: "mission",
    mission_criteria: { scope: "nm", value: "is", targetPool: "free_agents" },
    status: "completed",
    completed_at: "2026-07-25T10:00:00.000Z",
    result: { shortlist: [], top_rider_id: null },
    riderStatus: {},
    hiddenCount: 0,
  },
];

// Deep-clone seed én gang pr. session (module-scope state, samme mønster som clubMock).
const state = {
  active: [],
  completed: JSON.parse(JSON.stringify(SEED_COMPLETED)),
  nextId: 1,
};

// #9119/#9160: køen er tændt på preview som i prod (cz_mock_scout_v2, sat i betaAccessMock);
// ?scoutV2=off slukker den. Kø-demoen (alle spejdere optaget, to opgaver i kø) vises kun
// med ?scoutV2=on.
function scoutV2Off() {
  try { return globalThis.localStorage?.getItem("cz_mock_scout_v2") === "0"; } catch { return false; }
}
function scoutV2QueueDemo() {
  try { return globalThis.localStorage?.getItem("cz_mock_scout_v2") === "1"; } catch { return false; }
}
let queueSeeded = false;
function seedQueueOnce() {
  if (queueSeeded || !scoutV2QueueDemo()) return;
  queueSeeded = true;
  // En kø findes kun, når alle spejdere er optaget: fyld alle pladser først.
  if (state.active.length === 0) {
    const jobs = [
      { kind: "mission", mission_criteria: { scope: "u23", targetPool: "free_agents" }, ready_on: isoDatePlusDays(JOB_CONFIG.missionDays), ready_at: missionReadyAtIso() },
      { kind: "target", rider_id: "scout-fa-1", ready_on: isoDatePlusDays(0), ready_at: targetReadyAtIso() },
      { kind: "mission", mission_criteria: { scope: "type", value: "climber", targetPool: "other_teams" }, ready_on: isoDatePlusDays(JOB_CONFIG.missionDays), ready_at: missionReadyAtIso() },
    ];
    const slots = perStaffPreview()
      ? PER_STAFF_SCOUTS.flatMap((sc) => Array.from({ length: sc.capacity }, () => sc.id))
      : Array.from({ length: offCapacity() }, () => null);
    slots.forEach((staffId, i) => {
      /** @type {any[]} */ (state.active).push({ id: `scout-mock-${state.nextId++}`, status: "active", ...jobs[i % jobs.length], ...(staffId ? { staff_id: staffId } : {}) });
    });
  }
  state.queue = [
    { id: "scout-queue-1", kind: "mission", rider_id: null, mission_criteria: { scope: "country", value: "no", targetPool: "free_agents" }, position: 1, waiting_reason: null },
    { id: "scout-queue-2", kind: "target", rider_id: "scout-fa-2", mission_criteria: null, position: 2, waiting_reason: null },
  ];
}
/** @returns {any} Koe-felterne er valgfrie; svaret skal forblive frit typet som foer. */
function queueFields() {
  seedQueueOnce();
  return scoutV2Off() ? {} : { queueEnabled: true, queueMax: 5, queue: state.queue ?? [] };
}
function removeQueuedMock(id) {
  const idx = (state.queue ?? []).findIndex((q) => q.id === id);
  if (idx === -1) return { status: 404, body: { ok: false, error: "not_found" } };
  const [item] = state.queue.splice(idx, 1);
  state.queue.forEach((q, i) => { q.position = i + 1; });
  return { status: 200, body: { ok: true, item } };
}

function isoDatePlusDays(days) {
  const d = new Date(Date.now() + days * 86400000);
  return d.toISOString().slice(0, 10);
}

// #3548: serveren sender ready_at (created_at + targetEtaMinutes) på aktive
// målrettede opgaver, så nedtællingen har noget at tælle ned til. Mocken spejler
// det ved at lægge ETA'en til NU, så preview-gennemklikket starter på ~30 min og
// faktisk tikker nedad.
function targetReadyAtIso(startedAtMs = Date.now()) {
  return new Date(startedAtMs + JOB_CONFIG.targetEtaMinutes * 60_000).toISOString();
}

// #3997: samme princip for missioner — serveren sender nu ready_at (created_at
// + missionDays×24t) i stedet for kun den dags-granulære ready_on, så
// ScoutingCentralPage kan vise et forventet klokkeslæt (i dag/i morgen).
function missionReadyAtIso(startedAtMs = Date.now()) {
  return new Date(startedAtMs + JOB_CONFIG.missionDays * 86_400_000).toISOString();
}

// #2721: `teamHistory` spejler backend's loadTeamScoutHistory — egen target-only
// visning, afkoblet fra `completed`'s mission-delte cap (se scoutAssignmentService.js).
// I mocken er der ingen reel cap-kollision (seed er lille), men feltet skal
// stadig eksistere så ScoutingCentralPage/useScoutingCentral-kontrakten holder
// i preview, ikke kun mod det rigtige API.
function teamHistoryPayload() {
  return state.completed.filter((c) => c.kind === "target");
}

function centralPayload() {
  if (perStaffPreview()) {
    return {
      teamId: TEST_TEAM.id,
      scout: { ...PER_STAFF_SCOUTS[0] },
      scouts: perStaffScouts(),
      perStaff: true,
      active: state.active,
      completed: state.completed,
      teamHistory: teamHistoryPayload(),
      capacity: PER_STAFF_SCOUTS.reduce((sum, s) => sum + s.capacity, 0),
      jobConfig: { ...JOB_CONFIG },
      ...queueFields(),
    };
  }
  return {
    teamId: TEST_TEAM.id,
    scout: offScout(),
    active: state.active,
    completed: state.completed,
    teamHistory: teamHistoryPayload(),
    capacity: offCapacity(),
    jobConfig: { ...JOB_CONFIG },
    ...queueFields(),
  };
}

function startAssignment(body) {
  // Spejler canStartAssignment-guarden (kapacitet før alt andet) med samme
  // fejl-nøgle som frontendens error.capacity-oversættelse forventer.
  const perStaffScout = perStaffPreview() ? pickPerStaffScout() : null;
  if (perStaffPreview() ? !perStaffScout : state.active.length >= offCapacity()) {
    return { status: 409, body: { ok: false, error: "capacity" } };
  }

  const kind = body?.kind;
  let assignment;
  if (kind === "target") {
    if (!body?.riderId) return { status: 400, body: { ok: false, error: "failed" } };
    assignment = {
      id: `scout-mock-${state.nextId++}`,
      kind: "target",
      rider_id: body.riderId,
      status: "active",
      ready_on: isoDatePlusDays(0),
      ready_at: targetReadyAtIso(),
    };
  } else if (kind === "mission") {
    if (!body?.criteria?.scope) return { status: 400, body: { ok: false, error: "failed" } };
    assignment = {
      id: `scout-mock-${state.nextId++}`,
      kind: "mission",
      mission_criteria: { ...body.criteria, targetPool: body.criteria.targetPool ?? "free_agents" },
      status: "active",
      ready_on: isoDatePlusDays(JOB_CONFIG.missionDays),
      ready_at: missionReadyAtIso(),
    };
  } else {
    return { status: 400, body: { ok: false, error: "failed" } };
  }

  if (perStaffScout) assignment.staff_id = perStaffScout.id;
  state.active.push(assignment);
  // POST har sin egen svarform. GET /central og /me læser fortsat den aktive række.
  const levels = kind === "target" && previewPotentialEstimateEnabled() ? previewScoutLevels(SEED_SCOUT_ESTIMATES) : null;
  const started = {
    id: assignment.id,
    kind: assignment.kind,
    startedOn: isoDatePlusDays(0),
    readyOn: assignment.ready_on,
    readyAt: assignment.ready_at,
    ...(kind === "target"
      ? {
          riderId: body.riderId,
          targetLevel: Math.min((levels?.[body.riderId] ?? 0) + 1, MAX_LEVEL),
          travelCost: JOB_CONFIG.targetCostPerLevel,
        }
      : { criteria: assignment.mission_criteria, travelCost: JOB_CONFIG.missionCost }),
  };
  return { status: 200, body: { ok: true, assignment: started } };
}

function removeMockAssignment(assignmentId) {
  const idx = state.active.findIndex((a) => a.id === assignmentId);
  if (idx === -1) return { status: 404, body: { ok: false, error: "failed" } };
  state.active.splice(idx, 1);
  return { status: 200, body: { ok: true } };
}

function riderNames(body) {
  const ids = Array.isArray(body?.ids) ? body.ids : [];
  const riders = ids
    .map((id) => {
      if (FREE_AGENTS[id]) return { id, name: FREE_AGENTS[id] };
      const r = RIDERS.find((rider) => rider.id === id);
      if (r) return { id, name: [r.firstname, r.lastname].filter(Boolean).join(" ") || null };
      // #4246: taktik-kortets trup. Ryttere der kun findes i team-orders-seedet
      // (holdkammerater uden en fuld RIDERS-post) ville ellers falde ud her og
      // blive vist med kortets navne-fallback.
      const teamOrderRider = SEED_TEAM_ORDER_RIDERS.find((rider) => rider.rider_id === id);
      if (teamOrderRider) return { id, name: teamOrderRider.name };
      return null;
    })
    .filter(Boolean);
  return { status: 200, body: { riders } };
}

// Router — returnér null for alt vi ikke håndterer (fx /api/scouting/estimates),
// så kaldet falder videre til de generiske /api-blokke i installPreviewMock.
export function scoutingMockRoute(method, pathname, body) {
  if (method === "GET" && pathname.endsWith("/api/scouting/me")) {
    // Gamle slots-felter bevaret (spejler det ægte endpoints spread af slots-state)
    // + scoutSystemEnabled: true, så useScoutingCentral åbner siden i preview.
    //
    // #3548: jobModel spejler nu det ægte endpoint (getScoutState-formen), så
    // useScouting kan se en aktiv målrettet opgave. Uden det viste rytterprofilens
    // "Spejderen arbejder"-tilstand sig aldrig i preview, og nedtællingen dér
    // kunne ikke gennemklikkes.
    return {
      status: 200,
      body: {
        slots: { total: 3, used: 0, remaining: 3 },
        maxLevel: MAX_LEVEL,
        levels: {},
        teamId: TEST_TEAM.id,
        scoutSystemEnabled: true,
        jobModel: {
          scout: offScout(),
          active: state.active,
          completed: state.completed,
          capacity: offCapacity(),
          jobConfig: { ...JOB_CONFIG },
        },
      },
    };
  }
  if (method === "GET" && pathname.endsWith("/api/scouting/central")) {
    return { status: 200, body: centralPayload() };
  }
  if (method === "POST" && pathname.endsWith("/api/scouting/assignments")) {
    return startAssignment(body);
  }
  if (method === "POST" && /\/api\/scouting\/assignments\/[^/]+\/cancel$/.test(pathname)) {
    const id = pathname.split("/").slice(-2)[0];
    return removeMockAssignment(id);
  }
  if (method === "POST" && /\/api\/scouting\/queue\/[^/]+\/remove$/.test(pathname)) {
    return removeQueuedMock(pathname.split("/").slice(-2)[0]);
  }
  if (method === "POST" && pathname.endsWith("/api/riders/names")) {
    return riderNames(body);
  }
  return null;
}
