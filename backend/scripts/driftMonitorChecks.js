/**
 * Rene hjælpere til Loop A · Drift-monitor (driftMonitor.js), testbare uden netværk.
 *
 * #9289 (14/12): monitoren fejlede dagligt fra 9/12 på "løn over runaway-loft".
 * To fejl i selve vagten, ikke i data:
 *  1. Det gamle faste loft stammede fra G4 (sæson-sponsoratet), dengang lønnen
 *     fulgte market_value. Siden #3989 følger lønnen SALARY_RATE_PRODUCTION ×
 *     current_production_value, frosset ved signering, så en korrekt signeret
 *     top-rytter kunne ligge over det gamle loft. Loftet udledes nu af formlen.
 *  2. Rytter-forespørgslen ramte PostgRESTs rækkeloft, så vagten kun så en del
 *     af rytterne. Alle rækker hentes nu side for side.
 */
import { SALARY_RATE_PRODUCTION } from '../lib/economyConstants.js';
import { CLUB_RIDER_CAP, SQUAD_CAPS } from '../lib/squads.js';

// Runaway-backstop, ikke et balance-loft: fanger en løn, formlen ikke kan give
// (forkert sats, forkert enhed, market_value i stedet for produktionsværdi).
// Sat med god margin over realistiske produktionsværdier (samme konvention som
// stageScheduler's runaway-cap); kalibreringen ligger privat (AGENTS 17).
export const PRODUCTION_VALUE_RUNAWAY = 2_500_000;
export const SALARY_RUNAWAY_CEILING = Math.round(SALARY_RATE_PRODUCTION * PRODUCTION_VALUE_RUNAWAY);

export const PAGE_SIZE = 1000;

/**
 * Henter ALLE rækker side for side. `buildQuery()` skal returnere en frisk
 * PostgREST-query med en stabil ordning; `.range()` tilføjes her.
 * Kaster ved fejl, så en select-fejl larmer i stedet for at give nul fund.
 */
export async function fetchAllPages(buildQuery, { pageSize = PAGE_SIZE, maxPages = 100 } = {}) {
  const rows = [];
  // Offset rykker med det antal rækker, der faktisk kom: sætter serveren et lavere
  // max-rows end pageSize, springes intet over. Slut = en tom side.
  for (let page = 0, from = 0; page < maxPages; page += 1) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) throw new Error(error.message ?? String(error));
    if (!data || data.length === 0) return rows;
    rows.push(...data);
    from += data.length;
  }
  throw new Error(`fetchAllPages: over ${maxPages} sider; hæv maxPages bevidst`);
}

const riderName = (r) => `${r.firstname ?? ''} ${r.lastname ?? ''}`.trim();

/** #1309-invarianten (ejet = har løn) og runaway-backstoppen. */
export function findSalaryIssues(riders, ceiling = SALARY_RUNAWAY_CEILING) {
  const issues = [];
  for (const r of riders) {
    if (r.salary == null) {
      issues.push(`Salary Drift: Rider ${riderName(r)} (${r.id}) er manager-ejet men har salary=null (#1309-invariant)`);
    } else if (Number(r.salary) > ceiling) {
      issues.push(`Salary Drift: Rider ${riderName(r)} (${r.id}) har løn ${r.salary} > runaway-loft ${ceiling}`);
    }
  }
  return issues;
}

export function findOrphanIssues(riders, teamIds) {
  const known = new Set(teamIds);
  return riders
    .filter((r) => !known.has(r.team_id))
    .map((r) => `Orphan Rider: ${riderName(r)} (${r.id}) points to non-existent team ${r.team_id}`);
}

/**
 * Holdstørrelser (#9289): alarm kun ved det, reglerne forbyder. Over 30 i en trup
 * (senior, U23 eller junior) eller over 60 i klubben. Intet minimum (#8015) og ingen
 * forskel på divisioner. Ejer 16/12: alarm ved over 30. Lofterne importeres fra
 * squads.js, så vagten følger reglerne. Et udskudt holdskift tæller hos køberen
 * (pending_team_id), som i databasens eget loft (#8034). Automatisk oprykkede ryttere
 * giver ikke alarm (ejer 16/12, YOUTH_RULES): de løfter truppens grænse, så længe de
 * står på det hold og i den trup, de blev rykket op i. Klubbens 60 ændres ikke af det.
 *
 * @param {Array<{id: string}>} teams
 * @param {Array<{team_id: string|null, pending_team_id?: string|null, squad: string|null, is_retired: boolean|null}>} riders
 * @param {Array<{rider_id: string, team_id: string, to_squad: string}>} [promotions] automatiske oprykninger
 */
export function findSquadSizeIssues(teams, riders, promotions = []) {
  const promotedTo = new Set(promotions.map((p) => `${p.rider_id}|${p.team_id}|${p.to_squad}`));
  const counts = new Map(teams.map((t) => [t.id, { senior: 0, u23: 0, junior: 0, club: 0, promoted: { senior: 0, u23: 0, junior: 0 } }]));
  for (const r of riders) {
    const teamId = r.pending_team_id ?? r.team_id;
    const c = counts.get(teamId);
    if (!c || r.is_retired) continue;
    const squad = r.squad ?? 'senior';
    c[squad] += 1;
    if (promotedTo.has(`${r.id}|${teamId}|${squad}`)) c.promoted[squad] += 1;
    c.club += 1;
  }
  const issues = [];
  for (const [teamId, c] of counts) {
    for (const [squad, cap] of Object.entries(SQUAD_CAPS)) {
      if (c[squad] > cap + c.promoted[squad]) issues.push(`Squad Limit Violation: Team ${teamId} har ${c[squad]} ryttere i ${squad} (maks ${cap})`);
    }
    if (c.club > CLUB_RIDER_CAP) issues.push(`Squad Limit Violation: Team ${teamId} har ${c.club} ryttere i klubben (maks ${CLUB_RIDER_CAP})`);
  }
  return issues;
}
