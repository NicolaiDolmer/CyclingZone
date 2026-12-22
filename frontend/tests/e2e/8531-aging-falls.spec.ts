import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, login, json } from "./fixtures.js";
import { RIDERS, SEED_DEVELOPMENT, TEST_TEAM } from "../../src/preview/seedData.js";

// #8531: et aldersfald, der er sket, vises i udviklingsloggen som "Climbing -1" i samme form som
// gevinsterne (ejer 22/12), på alle fem sprog. Uden kvitteringer (kontakten slukket) er loggen
// uændret. Data er opdigtede.
const own = RIDERS.find(rider => rider.team_id === TEST_TEAM.id)!;
const fall = (ability: string, from: number, to: number) => ({ ability, from, to, season: 6 });
const [first, second, third, ...rest] = SEED_DEVELOPMENT;
const FALLEN = [
  first,
  { ...second, abilities: { ...second.abilities, climbing: 18 }, falls: [fall("climbing", 19, 18)] },
  { ...third, abilities: { ...third.abilities, climbing: 18, durability: 25 }, falls: [fall("durability", 26, 25)] },
  ...rest.map(row => ({ ...row, abilities: { ...row.abilities, climbing: 18, durability: 25 } })),
];

const LOG = {
  da: ["Udviklingslog", "Klatring", "Modstandskraft"],
  en: ["Development log", "Climbing", "Durability"],
  es: ["Registro de desarrollo", "Escalada", "Durabilidad"],
  fr: ["Journal de progression", "Grimpe", "Durabilité"],
  nl: ["Ontwikkelingslog", "Klimmen", "Weerbaarheid"],
};

for (const [lang, [title, ...fallen]] of Object.entries(LOG)) {
  for (const [name, history, abilities] of [["falls that have happened", FALLEN, fallen], ["no falls", SEED_DEVELOPMENT, []]] as const) {
    test(`#8531 development log (${lang}): ${name}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name === "mobile-webkit", "one desktop and one phone width are enough");
      await installNetworkMocks(page);
      await page.route("**/api/riders/*/development", route => json(route, history));
      await stabilizePage(page);
      await login(page); // the login helper reads the Danish page; the language is chosen afterwards
      await page.evaluate(code => window.sessionStorage.setItem("e2e_lang", code), lang);
      await page.goto(`/riders/${own.id}?tab=development`);
      const card = page.locator("div.bg-cz-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
      await expect(card).toBeVisible();
      const chips = card.locator("span.rounded-full").filter({ hasText: /-\d+$/ });
      await expect(chips).toHaveText(abilities.map(ability => `${ability}-1`));
      await expect(card.getByText(/→ \d/)).toHaveCount(0);
      await expect(card.getByText("+8", { exact: true })).toHaveCount(2); // the trained gains are still there
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  }
}
