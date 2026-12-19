// #9447: Spejder-siden følger de godkendte designregler. Ingen løse rækker mellem
// faner og indhold (PAGE_TEMPLATES L27), mørk tekst på den aktive fane (guldtekst er
// kun til T3-faner under et hero-kort), og den kanoniske EmptyState, når der ingen
// opgaver er (PAGE_TEMPLATES L95, TASTE P6).
import type { Page, Route } from '@playwright/test';
import { test, expect } from './e2e-base.js';
import { installNetworkMocks, stabilizePage, login, json } from './fixtures.js';

const EMPTY_TITLE = /Send din spejder på en mission|Send your scout on a mission/;
// Ejer 17/12 (valg 2B): reglen om kapacitet står i Hjælp, ikke som forklaringslinje på siden.
const HINT_LOCKED = /chefspejder|chief scout/i;
const HINT_PER_STAFF = /Hver spejder kører sine egne opgaver|Each scout runs their own jobs/;

async function openScouting(page: Page, central: Record<string, unknown>) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route('**/api/feature-flags**', (route: Route) => json(route, { flags: { scouting_v2_9119: true } }));
  await page.route('**/api/scouting/me', (route: Route) => json(route, {
    teamId: 'team-mine', scoutSystemEnabled: true, slots: { total: 1, used: 0, remaining: 1 }, maxLevel: 3, levels: {},
  }));
  await page.route('**/api/scouting/estimates', (route: Route) => json(route, { maxLevel: 3, estimates: {} }));
  await page.route('**/rest/v1/riders?**', (route: Route) => json(route, []));
  await page.route('**/api/scouting/central', (route: Route) => json(route, {
    scout: { overall: 40, roleSkills: { evaluation: 40, reach: 40 }, isDefault: true },
    completed: [],
    teamHistory: [],
    capacity: 1,
    queueEnabled: true,
    queueMax: 5,
    queue: [],
    jobConfig: { targetEtaMinutes: 30, targetCostPerLevel: 1000, missionDays: 1, missionCost: 6000 },
    ...central,
  }));
  await login(page);
  await page.goto('/scouting');
  await expect(page.getByRole('tab', { name: /Opgaver|Jobs/ })).toBeVisible();
}

async function bottomOf(locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element has no box');
  return box.y + box.height;
}

test('#9447 no jobs: the Jobs tab shows the standard empty state with one action', async ({ page }) => {
  await openScouting(page, { active: [] });
  const jobs = page.getByTestId('scouting-jobs');

  // Titlen er en handling, beskrivelsen har prisen og ventetiden, og der er én knap.
  await expect(jobs.getByText(EMPTY_TITLE)).toBeVisible();
  await expect(jobs.getByText(/6[.,]000 CZ\$.*24/)).toBeVisible();
  await expect(jobs.getByRole('table')).toHaveCount(0);
  await expect(jobs.getByRole('button')).toHaveCount(1);

  // Den aktive fane har mørk tekst som på de andre sider, ikke guldtekst.
  const activeTab = page.getByRole('tab', { name: /Opgaver|Jobs/ });
  await expect(activeTab).toHaveClass(/text-cz-1/);
  await expect(activeTab).not.toHaveClass(/text-cz-accent-t/);

  // Intet står løst mellem fanerne og indholdet: spejderlinjerne står under den tomme tilstand.
  const tabsBottom = await bottomOf(page.getByRole('tablist'));
  const empty = jobs.getByText(EMPTY_TITLE).locator('xpath=ancestor::div[contains(@class,"border-dashed")]');
  const emptyBox = await empty.boundingBox();
  const summaryBox = await page.getByTestId('scouting-summary').boundingBox();
  expect(emptyBox && summaryBox).toBeTruthy();
  expect(emptyBox!.y - tabsBottom).toBeLessThan(24);
  expect(summaryBox!.y).toBeGreaterThanOrEqual(emptyBox!.y + emptyBox!.height);

  // Knappen fører derhen: den åbner missionsskemaet.
  // Standardspejderen: ingen forklaringslinje om en chefspejder omkring 80.
  await expect(page.getByTestId('scouting-summary')).toBeVisible();
  await expect(page.getByTestId('scouting-summary').getByText(HINT_LOCKED)).toHaveCount(0);

  await jobs.getByRole('button', { name: /Start mission/ }).click();
  await expect(page.getByTestId('mission-sheet')).toBeVisible();
});

test('#9447 with a job running: the table comes right after the tabs, the scouts line below it', async ({ page }) => {
  await openScouting(page, {
    perStaff: true,
    scouts: [{ id: 's-1', name: 'Test Scout', overall: 85, isDefault: false, capacity: 2, activeCount: 1 }],
    active: [{
      id: 'a1', kind: 'mission', status: 'active', ready_on: '2099-01-02', ready_at: '2099-01-02T09:00:00Z',
      mission_criteria: { scope: 'u23', targetPool: 'free_agents' },
    }],
  });
  const jobs = page.getByTestId('scouting-jobs');
  const table = jobs.getByRole('table');
  await expect(table).toBeVisible();
  await expect(jobs.getByText(EMPTY_TITLE)).toHaveCount(0);

  const tableBox = await table.boundingBox();
  const summaryBox = await page.getByTestId('scouting-summary').boundingBox();
  expect(tableBox && summaryBox).toBeTruthy();
  expect(tableBox!.y - await bottomOf(page.getByRole('tablist'))).toBeLessThan(24);
  expect(summaryBox!.y).toBeGreaterThanOrEqual(tableBox!.y + tableBox!.height);

  // Ansatte spejdere: spejderen står med navn, men uden forklaringslinjen om kapacitet.
  const summary = page.getByTestId('scouting-summary');
  await expect(summary.getByText('Test Scout')).toBeVisible();
  await expect(summary.getByText(HINT_PER_STAFF)).toHaveCount(0);
});
