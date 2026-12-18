import type { Route } from '@playwright/test';
import { test, expect } from './e2e-base.js';
import { installNetworkMocks, login, json, stabilizePage, corsHeaders } from './fixtures.js';

// #9479 kontrol af d4382897 og 53618492: et 429 fra prognosen er ikke en fejl. Siden
// venter på apiFetch' vindue og spørger så igen selv, uden Prøv igen-knap. Forlades
// siden, mens et opslag er i gang, starter et sent 429 ingen ny timer. Ventetiden
// står i en fast, synlig statuslinje, der monteres tom (kontrol af bbc4df76 og 9d5ae95c).

const FORECAST = '**/api/me/finance-forecast*';

function tooMany(route: Route, retryAfterSeconds: number) {
  return route.fulfill({
    status: 429,
    headers: { ...corsHeaders(route.request()), 'content-type': 'application/json', 'retry-after': String(retryAfterSeconds) },
    body: JSON.stringify({ error: 'Too many requests', retryAfter: retryAfterSeconds }),
  });
}

test('#9479: et 429 viser ventetekst uden fejl og henter selv igen efter vinduet', async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  let calls = 0;
  let tooManySent = false;
  // Kontrol af 52799bae: alle svar efter 429'et holdes tilbage, til tjekket er gjort,
  // saa et svar ikke kan fjerne teksten midt i det.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(FORECAST, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    // Kontrol af bbc4df76: kun økonomisidens egne opslag (med antal sæsoner); dashboardets
    // opslag under login må ikke bruge testens første 429.
    if (!route.request().url().includes('seasonsAhead=')) return json(route, null);
    calls += 1;
    if (calls === 1) {
      await tooMany(route, 1);
      tooManySent = true;
      return;
    }
    await held;
    return json(route, { projected_net: 1000, forecasts: [], summary: null });
  });
  // Uden sæsonoverblik må kortet ikke forsvinde under ventetiden.
  await page.route('**/api/finance/season-switch-preview*', (route) => json(route, null));
  await login(page);
  await page.goto('/finance');
  const card = page.getByTestId('finance-ledger-card');
  await card.waitFor();
  // Vent på 429-svaret og på genforsøget, som siden selv sender efter vinduet (1 s).
  await expect.poll(() => tooManySent, { timeout: 10000 }).toBe(true);
  await expect.poll(() => calls, { timeout: 5000 }).toBe(2);
  // Denne sæson er aktiv (telefon: valgt i skifteren; computer: begge kolonner står).
  await expect(card.getByTestId('finance-ledger-current')).toBeVisible();
  const thisSeason = card.getByRole('button', { name: 'Denne sæson', exact: true });
  if (await thisSeason.isVisible()) await expect(thisSeason).toHaveAttribute('aria-pressed', 'true');
  // Flere sæsoner åbnes; det henter 2 sæsoner (tredje opslag, også holdt tilbage).
  await card.getByRole('button', { name: /^Flere sæsoner/ }).click();
  await expect.poll(() => calls, { timeout: 5000 }).toBe(3);
  // Den fælles statuslinje står uden for kolonnerne, er rigtigt synlig og er det eneste sted
  // med teksten, også med folden åben (den læses ikke op to gange).
  const status = card.getByTestId('finance-forecast-status');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toHaveText('Beregner prognosen…');
  await expect(status).toBeVisible();
  // Rigtigt synlig, ikke en sr-only-boks på 1 px (som toBeVisible også godtager).
  await expect(status).not.toHaveClass(/sr-only/);
  expect((await status.boundingBox())?.height ?? 0).toBeGreaterThan(16);
  await expect(card.getByText('Beregner prognosen…', { exact: true })).toHaveCount(1);
  await expect(card.getByTestId('finance-forecast-error')).toHaveCount(0);
  // Frigiv svarene: teksten forsvinder, og den tomme statuslinje fylder intet.
  release();
  await expect(status).toHaveText('');
  expect((await status.boundingBox())?.height ?? -1).toBe(0);
  await expect(card.getByTestId('finance-forecast-error')).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(calls).toBe(3);
});

test('#9479: et sent 429 efter at siden er forladt giver 0 ekstra kald', async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  let calls = 0;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(FORECAST, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    // Kun økonomisidens egne opslag (med antal sæsoner); dashboardet henter prognosen uden.
    if (!route.request().url().includes('seasonsAhead=')) return json(route, null);
    calls += 1;
    await held;
    return tooMany(route, 1);
  });
  await login(page);
  await page.goto('/finance');
  await expect.poll(() => calls, { timeout: 10000 }).toBe(1);
  // Forlad økonomisiden i appen (ingen genindlæsning), mens opslaget står og venter.
  await page.evaluate(() => {
    window.history.pushState({}, '', '/dashboard');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByTestId('finance-ledger-card')).toHaveCount(0);
  release();
  // Vinduet er 1 sekund; et genforsøg ville komme kort efter.
  await page.waitForTimeout(3000);
  expect(calls).toBe(1);
});
