// #8389 / #9392: et genbesøg viser det sidst sete med det samme, venter med handlinger til det friske
// svar er her, siger det hvis det trækker ud, og viser fejl med "Prøv igen", hvis det udebliver.
import { SEED_TRAINING } from '../../src/preview/seedData.js';
import { test, expect } from './e2e-base.js';
import { installNetworkMocks, stabilizePage, login, json, evidenceShotPath } from './fixtures.js';
import type { Page, Route } from '@playwright/test';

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

async function leaveAndReturn(page: Page) {
  await page.evaluate(() => { history.pushState({}, '', '/help'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page).toHaveURL(/\/help/);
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
    await leaveAndReturn(page);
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
    await leaveAndReturn(page);
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(tabs).toHaveCount(0);
    training.state.mode = 'ok';
    await page.getByRole('alert').getByRole('button').click();
    await expect(tabs.first()).toBeVisible();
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
    await leaveAndReturn(page);
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('inert', '');
    await expect(page.getByTestId('refresh-slow')).toBeInViewport({ ratio: 1 });
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: evidenceShotPath(`pr-screens/8389/selection-slow-${width}.png`) });
    selection.state.release();
    await expect(panel).not.toHaveAttribute('inert', '');
    await expect(panel.getByRole('checkbox', { name: /Rider/, checked: true })).toHaveCount(2);

    selection.state.mode = 'fail';
    await leaveAndReturn(page);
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
