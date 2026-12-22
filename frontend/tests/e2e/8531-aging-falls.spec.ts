import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, login, json } from "./fixtures.js";
import { RIDERS, SEED_DEVELOPMENT, TEST_TEAM } from "../../src/preview/seedData.js";

// #8531: et aldersfald, der er sket, vises i udviklingsloggen som "19 → 18 Climbing". Uden
// kvitteringer (kontakten slukket) er loggen uændret. Data er opdigtede.
const own = RIDERS.find(rider => rider.team_id === TEST_TEAM.id)!;
const fall = (ability: string, from: number, to: number) => ({ ability, from, to, season: 6 });
const [first, second, third, ...rest] = SEED_DEVELOPMENT;
const FALLEN = [
  first,
  { ...second, abilities: { ...second.abilities, climbing: 18 }, falls: [fall("climbing", 19, 18)] },
  { ...third, abilities: { ...third.abilities, climbing: 18, durability: 25 }, falls: [fall("durability", 26, 25)] },
  ...rest.map(row => ({ ...row, abilities: { ...row.abilities, climbing: 18, durability: 25 } })),
];

const LOG_TITLE = /^(Udviklingslog|Development log)$/;

for (const [name, history, chips] of [
  ["falls that have happened", FALLEN, ["26 → 25", "19 → 18"]],
  ["no falls", SEED_DEVELOPMENT, []],
] as const) {
  test(`#8531 development log: ${name}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile-webkit", "one desktop and one phone width are enough");
    await installNetworkMocks(page);
    await page.route("**/api/riders/*/development", route => json(route, history));
    await stabilizePage(page);
    await login(page);
    await page.goto(`/riders/${own.id}?tab=development`);
    const card = page.locator("div.bg-cz-card").filter({ has: page.getByRole("heading", { name: LOG_TITLE }) });
    await expect(card).toBeVisible();
    await expect(card.getByText(/\d+ → \d+/)).toHaveText(chips.map(chip => new RegExp(`^${chip} \\S+`)));
    await expect(card.getByText("+8", { exact: true })).toHaveCount(2); // the trained gains are still there
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}
