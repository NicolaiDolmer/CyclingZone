// #9119 (ejer 6/12): faner på /scouting og én tabel med alle spejderrapporter
// (missionsfund + enkelt-rytter-rapporter). Billederne er PR'ens før/efter-bevis.
import { test, expect } from './e2e-base.js';
import { installNetworkMocks, stabilizePage, login, json, evidenceShotPath } from './fixtures.js';

const RIDERS = [
  { id: 'r-a', firstname: 'Lars', lastname: 'Holm', nationality_code: 'dk', primary_type: 'climber', secondary_type: null, birthdate: '2007-03-02', team_id: null, is_retired: false, team: null },
  { id: 'r-b', firstname: 'Pieter', lastname: 'Vos', nationality_code: 'nl', primary_type: 'sprinter', secondary_type: null, birthdate: '2005-06-11', team_id: 'team-x', is_retired: false, team: { id: 'team-x', name: 'Team Rival' } },
  { id: 'r-c', firstname: 'Emil', lastname: 'Berg', nationality_code: 'no', primary_type: 'rouleur', secondary_type: null, birthdate: '2008-01-20', team_id: null, is_retired: false, team: null },
  { id: 'r-own', firstname: 'Ada', lastname: 'Pedersen', nationality_code: 'dk', primary_type: 'climber', secondary_type: null, birthdate: '2006-04-09', team_id: 'team-mine', is_retired: false, team: { id: 'team-mine', name: 'My Team' } },
  { id: 'r-gone', firstname: 'Old', lastname: 'Rider', nationality_code: 'be', primary_type: 'sprinter', secondary_type: null, birthdate: '1990-01-01', team_id: null, is_retired: true, team: null },
];
const ESTIMATES = {
  'r-a': { level: 2, prog: { lo: 68, hi: 74 }, ceil: { lo: 68, hi: 74 }, role: 'climber' },
  'r-b': { level: 3, prog: { lo: 66, hi: 68 }, ceil: { lo: 66, hi: 68 }, role: 'sprinter' },
  'r-c': { level: 1, prog: { lo: 55, hi: 69 }, ceil: { lo: 55, hi: 69 }, role: 'rouleur' },
};

test('#9119 scouting has Jobs and Reports tabs; reports is one table without retired riders', async ({ page }, testInfo) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route('**/api/feature-flags**', route => json(route, { flags: { scouting_v2_9119: true } }));
  await page.route('**/api/scouting/me', route => json(route, {
    teamId: 'team-mine', scoutSystemEnabled: true, slots: { total: 1, used: 0, remaining: 1 }, maxLevel: 3, levels: { 'r-a': 2, 'r-b': 3, 'r-c': 1 },
  }));
  await page.route('**/api/scouting/estimates', route => json(route, { maxLevel: 3, estimates: ESTIMATES }));
  await page.route('**/rest/v1/riders?**', route => json(route, RIDERS));
  await page.route('**/api/scouting/central', route => json(route, {
    scout: { overall: 40, roleSkills: { evaluation: 40, reach: 40 }, isDefault: true },
    active: [],
    completed: [{
      id: 'm1', kind: 'mission', status: 'completed', completed_at: '2026-12-07T08:00:00Z',
      mission_criteria: { scope: 'u23', targetPool: 'free_agents' },
      result: { shortlist: ['r-a', 'r-c', 'r-gone'], top_rider_id: 'r-a' }, riderStatus: {},
    }],
    teamHistory: [
      { id: 't1', kind: 'target', rider_id: 'r-b', target_level: 3, completed_at: '2026-12-05T10:00:00Z' },
      { id: 't2', kind: 'target', rider_id: 'r-own', target_level: 2, completed_at: '2026-12-04T10:00:00Z' },
    ],
    capacity: 1,
    jobConfig: { targetEtaMinutes: 30, targetCostPerLevel: 1000, missionDays: 1, missionCost: 6000 },
  }));
  await login(page);
  await page.goto('/scouting');
  await expect(page.getByRole('tab', { name: /Opgaver|Jobs/ })).toBeVisible();
  await page.screenshot({ path: evidenceShotPath(`pr-screens/9119/jobs-${testInfo.project.name}.png`), fullPage: true });

  await page.getByRole('tab', { name: /Rapporter|Reports/ }).click();
  await expect(page).toHaveURL(/tab=reports/);
  const table = page.getByRole('table');
  await expect(table.getByRole('link', { name: /Lars Holm/ })).toBeVisible();
  await expect(table.getByRole('link', { name: /Pieter Vos/ })).toBeVisible();
  // Holdet er ikke en standardkolonne paa telefon (kort navn + alder, potentiale, niveau).
  if (!testInfo.project.name.startsWith('mobile')) await expect(table.getByRole('link', { name: 'Team Rival' })).toBeVisible();
  await expect(table.getByText('Old Rider')).toHaveCount(0);
  // Fanens tal følger tabellen: den stoppede rytter tælles ikke med.
  await expect(page.getByRole('tab', { name: /\(3\)/ })).toBeVisible();
  await page.screenshot({ path: evidenceShotPath(`pr-screens/9119/reports-${testInfo.project.name}.png`), fullPage: true });

  // Ejer 8/12 (A/B 2): egne ryttere står ikke i standardvisningen, men under filteret "Your team".
  await expect(table.getByText(/Pedersen/)).toHaveCount(0);
  await page.getByRole('combobox', { name: /Ryttere|Riders/ }).first().selectOption('own');
  await expect(table.getByText(/Pedersen/).first()).toBeVisible();
  await expect(table.getByText(/Holm/)).toHaveCount(0);
});

// Ejer 7/12: alt nyt ligger bag kontakten. Slukket = siden som foer: ingen
// faner, missionsfundene og holdets historik som lister.
test('#9119 with the switch off, /scouting is the old page', async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route('**/api/feature-flags**', route => json(route, { flags: { scouting_v2_9119: false } }));
  await page.route('**/api/scouting/me', route => json(route, {
    scoutSystemEnabled: true, slots: { total: 1, used: 0, remaining: 1 }, maxLevel: 3, levels: { 'r-a': 1, 'r-b': 3 },
  }));
  await page.route('**/rest/v1/riders?**', route => json(route, RIDERS));
  await page.route('**/api/scouting/central', route => json(route, {
    scout: { overall: 40, roleSkills: { evaluation: 40, reach: 40 }, isDefault: true },
    active: [],
    completed: [{
      id: 'm1', kind: 'mission', status: 'completed', completed_at: '2026-12-07T08:00:00Z',
      mission_criteria: { scope: 'u23', targetPool: 'free_agents' },
      result: { shortlist: ['r-a'], top_rider_id: 'r-a' }, riderStatus: { 'r-a': { status: 'free_agent' } },
    }],
    teamHistory: [{ id: 't1', kind: 'target', rider_id: 'r-b', target_level: 3, completed_at: '2026-12-05T10:00:00Z' }],
    capacity: 1,
    jobConfig: { targetEtaMinutes: 30, targetCostPerLevel: 1000, missionDays: 1, missionCost: 6000 },
  }));
  await login(page);
  await page.goto('/scouting');
  await expect(page.getByRole('heading', { name: /Missions-shortlister|Mission shortlists/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Ryttere spejdet af dit hold|Riders scouted by your team/ })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
});
