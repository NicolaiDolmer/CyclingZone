// #8389 / #9392: et genbesøg viser det sidst sete med det samme, venter med handlinger til det friske
// svar er her, siger det hvis det trækker ud, og viser fejl med "Prøv igen", hvis det udebliver.
import { SEED_TRAINING } from '../../src/preview/seedData.js';
import { test, expect } from './e2e-base.js';
import { installNetworkMocks, stabilizePage, login, json, evidenceShotPath, RIDERS, TEST_TEAM } from './fixtures.js';
import type { Locator, Page, Route } from '@playwright/test';

const RACE_ID = '00000000-0000-4000-8000-000000001307';
const RACE = { id: RACE_ID, name: 'E2E Classic', race_type: 'single', race_class: 'ProSeries', stages: 1, edition_year: 2026, status: 'scheduled', season: { id: 'season-e2e', number: 1 }, pool_race: null };

/** Svarene styres af prøven: normalt, holdt tilbage eller fejl. */
function gate(answer: (route: Route) => Promise<unknown>) {
  const state = { mode: 'ok' as 'ok' | 'hold' | 'fail', reads: 0, release: () => {} };
  const handle = async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    state.reads += 1;
    if (state.mode === 'fail') return json(route, { error: 'nede' }, 500);
    if (state.mode === 'hold') await new Promise<void>((done) => { state.release = done; });
    return answer(route);
  };
  return { state, handle };
}

async function leaveAndReturn(page: Page, onPage: Locator) {
  await page.evaluate(() => { history.pushState({}, '', '/help'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page).toHaveURL(/\/help/);
  // Siden er forladt, når dens indhold er væk; adressen skifter før indholdet.
  await expect(onPage).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.goBack();
}

for (const width of [1440, 390]) {
  test(`Træning: genbesøg ${width}px`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'egne bredder');
    await page.setViewportSize({ width, height: 900 });
    await installNetworkMocks(page);
    await stabilizePage(page);
    const training = gate((route) => json(route, { ...SEED_TRAINING, todayRun: null, todayRuns: [] }));
    await page.route('**/api/training/me', training.handle);
    await login(page);
    await page.goto('/training');
    const tabs = page.getByRole('tab');
    await expect(tabs.first()).toBeVisible();
    const panel = page.getByRole('tabpanel');
    await expect(panel).toBeVisible();

    training.state.mode = 'hold';
    const before = training.state.reads;
    await leaveAndReturn(page, page.getByRole('tab', { name: /^(Report|Rapport)$/ }));
    // Det sidst sete er her, mens svaret stadig er holdt tilbage; intet i fanen kan trykkes.
    await expect(tabs.first()).toBeVisible();
    await expect.poll(() => training.state.reads).toBe(before + 1);
    await expect(page.locator('[inert] [role=tabpanel]')).toHaveCount(1);
    // Fanerne virker, og efter et sekund kan ventetiden ses uden at noget flytter sig.
    const place = await tabs.first().boundingBox();
    await expect(page.getByTestId('refresh-slow')).toBeInViewport({ ratio: 1 });
    expect(await tabs.first().boundingBox()).toEqual(place);
    await page.screenshot({ path: evidenceShotPath(`pr-screens/8389/training-slow-${width}.png`) });
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await tabs.first().click();
    training.state.release();
    await expect(page.locator('[inert] [role=tabpanel]')).toHaveCount(0);
    await expect(page.getByTestId('refresh-slow')).toHaveCount(0);

    // Fejler det friske, siger siden det som ved en fejlet første læsning, og "Prøv igen" virker.
    training.state.mode = 'fail';
    await leaveAndReturn(page, page.getByRole('tab', { name: /^(Report|Rapport)$/ }));
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(tabs).toHaveCount(0);
    // Knappen viser, at et nyt forsøg er i gang.
    training.state.mode = 'hold';
    const retry = page.getByRole('alert').getByRole('button');
    await retry.click();
    await expect(retry).toBeDisabled();
    await expect(retry).toHaveAttribute('aria-busy', 'true');
    training.state.release();
    await expect(tabs.first()).toBeVisible();
  });

  test(`Træning: linjen om løb skubber ikke fanerne ned ved genbesøg ${width}px`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'egne bredder');
    await page.setViewportSize({ width, height: 900 });
    await installNetworkMocks(page);
    await stabilizePage(page);
    const own = RIDERS.filter((rider: { team_id?: string }) => rider.team_id === TEST_TEAM.id);
    await page.route('**/api/training/me', (route) => json(route, { ...SEED_TRAINING, todayRun: null, todayRuns: [] }));
    await page.route('**/api/training/programs', (route) => json(route, { enabled: true, cellsEnabled: true, catalog: [], assigned: {} }));
    let raced = true;
    const forecast = gate((route) => json(route, {
      available: true, tickDate: '2026-12-26', raceSessionSettle: { fatigueNow: true },
      riders: Object.fromEntries(own.map((rider: { id: string }) => [rider.id, { fatigue: 35, band: 'ok', raceSlots: [1], ranSlots: raced ? [1] : [] }])),
    }));
    await page.route('**/api/training/programs/forecast', forecast.handle);
    await login(page);
    await page.goto('/training');
    const tabs = page.getByRole('tab');
    const note = page.getByTestId('training-race-session-note');
    await expect(note).toBeVisible();
    const place = await tabs.first().boundingBox();

    forecast.state.mode = 'hold';
    const before = forecast.state.reads;
    await leaveAndReturn(page, page.getByRole('tab', { name: /^(Report|Rapport)$/ }));
    await expect(tabs.first()).toBeVisible();
    await expect.poll(() => forecast.state.reads).toBeGreaterThan(before);
    await expect(note).toBeVisible();
    expect(await tabs.first().boundingBox()).toEqual(place);
    // Besøgets eget svar bestemmer: gælder linjen ikke mere, forsvinder den.
    raced = false;
    forecast.state.mode = 'ok';
    forecast.state.release();
    await expect(note).toHaveCount(0);
  });

  test(`Træning: Træn nu venter ikke på rytterlisten ${width}px`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'egne bredder');
    await page.setViewportSize({ width, height: 900 });
    await installNetworkMocks(page);
    await stabilizePage(page);
    await page.route('**/api/training/me', (route) => json(route, { ...SEED_TRAINING, todayRun: null, todayRuns: [] }));
    let presses = 0;
    await page.route('**/api/training/train-now**', (route) => {
      if (route.request().method() === 'POST') { presses += 1; return json(route, { error: 'training_in_progress' }, 409); }
      return json(route, { enabled: true, available: true, locked: false, settled: false, reason: null, tickDate: '2026-12-27', todayRaces: [], shortRaces: [] });
    });
    const roster = gate((route) => json(route, RIDERS.filter((rider: { team_id?: string }) => rider.team_id === TEST_TEAM.id)));
    await page.route((url) => url.pathname.endsWith('/rest/v1/riders') && (url.searchParams.get('select') ?? '').includes('contract_end_season')
      && url.searchParams.get('order') === 'lastname.asc', roster.handle);
    await login(page);

    // Første besøg med langsom liste: som i dag er siden åben, og knappen kan trykkes.
    roster.state.mode = 'hold';
    await page.goto('/training');
    const button = page.getByTestId('training-primary');
    await expect(button).toBeEnabled();
    await expect.poll(() => roster.state.reads).toBeGreaterThan(0);
    await expect(page.locator('[inert] [data-testid=training-primary]')).toHaveCount(0);
    roster.state.release();

    // Genbesøg: fanen med ryttere venter på den friske liste, knappen og Rapport gør ikke.
    roster.state.mode = 'ok';
    await expect(page.locator('[inert] [role=tabpanel]')).toHaveCount(0);
    await expect(page.locator('[role=tabpanel]').getByText(RIDERS.find((rider: { team_id?: string }) => rider.team_id === TEST_TEAM.id)!.lastname).first()).toBeVisible();
    roster.state.mode = 'hold';
    const before = roster.state.reads;
    await leaveAndReturn(page, page.getByRole('tab', { name: /^(Report|Rapport)$/ }));
    await expect.poll(() => roster.state.reads).toBe(before + 1);
    await expect(page.locator('[inert] [role=tabpanel]')).toHaveCount(1);
    await expect(page.locator('[inert] [data-testid=training-primary]')).toHaveCount(0);
    await page.getByRole('tab', { name: /^(Report|Rapport)$/ }).click();
    await expect(page.locator('[inert] [role=tabpanel]')).toHaveCount(0);
    await page.getByRole('tab').first().click();
    roster.state.release();
    await expect(page.locator('[inert] [role=tabpanel]')).toHaveCount(0);

    // Fejler listen, siger fanen det selv. Knappen står der stadig og virker.
    roster.state.mode = 'fail';
    await leaveAndReturn(page, page.getByRole('tab', { name: /^(Report|Rapport)$/ }));
    await expect(page.getByRole('tabpanel').getByRole('alert')).toBeVisible();
    await page.screenshot({ path: evidenceShotPath(`pr-screens/8389/training-roster-failed-${width}.png`) });
    await button.click();
    await expect.poll(() => presses).toBe(1);
    roster.state.mode = 'ok';
    await page.getByRole('tabpanel').getByRole('alert').getByRole('button').click();
    await expect(page.getByRole('tabpanel').getByRole('alert')).toHaveCount(0);
  });

  test(`Udtagelse: genbesøg ${width}px`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'egne bredder');
    await page.setViewportSize({ width, height: 900 });
    await installNetworkMocks(page);
    await stabilizePage(page);
    await page.route('**/rest/v1/races**', (route) => json(route, (route.request().headers().accept || '').includes('vnd.pgrst.object') ? RACE : [RACE]));
    await page.route('**/rest/v1/race_results**', (route) => json(route, []));
    let picked = ['sel-r0'];
    const selection = gate((route) => json(route, {
      enabled: true, race: { id: RACE_ID, name: RACE.name, status: 'scheduled', race_type: 'single' }, size: { min: 6, max: 7 },
      riders: Array.from({ length: 9 }, (_, i) => ({ id: `sel-r${i}`, name: `Rider ${i}`, suitability: 70 - i, form: 55, fatigue: 10, injured: false })),
      selection: { rider_ids: picked, captain_id: null, sprint_captain_id: null, hunter_id: null },
    }));
    await page.route(`**/api/races/${RACE_ID}/selection`, selection.handle);
    await login(page);
    await page.goto(`/races/${RACE_ID}?tab=team`);
    const panel = page.getByTestId('race-selection-panel');
    await expect(panel).toBeVisible();
    await expect(panel).not.toHaveAttribute('inert', '');
    await expect(panel.getByRole('checkbox', { name: /Rider/, checked: true })).toHaveCount(1);

    selection.state.mode = 'hold';
    picked = ['sel-r0', 'sel-r1'];
    await leaveAndReturn(page, panel);
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('inert', '');
    await expect(page.getByTestId('refresh-slow')).toBeInViewport({ ratio: 1 });
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: evidenceShotPath(`pr-screens/8389/selection-slow-${width}.png`) });
    selection.state.release();
    await expect(panel).not.toHaveAttribute('inert', '');
    await expect(panel.getByRole('checkbox', { name: /Rider/, checked: true })).toHaveCount(2);

    selection.state.mode = 'fail';
    await leaveAndReturn(page, panel);
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(panel).toHaveCount(0);
    await alert.scrollIntoViewIfNeeded();
    await page.screenshot({ path: evidenceShotPath(`pr-screens/8389/selection-failed-${width}.png`) });
    selection.state.mode = 'ok';
    await alert.getByRole('button').click();
    await expect(panel).toBeVisible();
    await expect(panel).not.toHaveAttribute('inert', '');
  });
}

// Beskeder i stedet for panelet er lige så gamle som en trup: fejler det friske svar, siges det også her.
for (const [name, testId, state] of [
  ['forkert pulje', 'race-selection-wrong-pool', { eligible: false }],
  ['stillede ikke op', 'race-selection-did-not-start', { did_not_start: true }],
  ['afmeldt og låst', 'race-selection-withdrawn', { withdrawn: true, lineup_locked: true }],
] as const) {
  test(`Udtagelse: et fejlet genbesøg siger det også ved "${name}"`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'samme regel i alle browsere');
    await installNetworkMocks(page);
    await stabilizePage(page);
    await page.route('**/rest/v1/races**', (route) => json(route, (route.request().headers().accept || '').includes('vnd.pgrst.object') ? RACE : [RACE]));
    await page.route('**/rest/v1/race_results**', (route) => json(route, []));
    const selection = gate((route) => json(route, {
      enabled: true, race: { id: RACE_ID, name: RACE.name, status: 'scheduled', race_type: 'single' }, size: { min: 6, max: 7 },
      riders: [{ id: 'sel-r0', name: 'Rider 0', suitability: 70, form: 55, fatigue: 10, injured: false }],
      selection: { rider_ids: ['sel-r0'], captain_id: null, sprint_captain_id: null, hunter_id: null }, ...state,
    }));
    await page.route(`**/api/races/${RACE_ID}/selection`, selection.handle);
    await login(page);
    await page.goto(`/races/${RACE_ID}?tab=team`);
    const message = page.getByTestId(testId);
    await expect(message).toBeVisible();

    selection.state.mode = 'fail';
    await leaveAndReturn(page, message);
    const retry = page.getByRole('alert').getByRole('button');
    await expect(retry).toBeVisible();
    await expect(message).toHaveCount(0);
    selection.state.mode = 'hold';
    await retry.click();
    await expect(retry).toHaveAttribute('aria-busy', 'true');
    selection.state.release();
    await expect(message).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}
