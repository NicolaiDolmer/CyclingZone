// #9435 pakke 0 · Hjaelp foelger daglig afregning kl. 24 (afledt flag training_midnight_settlement).
// Off = dagens tekster om kl. 20, on = "<blok>Midnight"-tvillingerne. Aldrig begge, og tvillingen
// staar lige efter sin blok, paa alle fem sprog, uden kl. 20 og uden em-dash.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { helpGateFlagKeys, isHelpBlockVisible } from "./helpFlagGates.js";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "HelpPage.jsx"), "utf8");
const localesDir = join(here, "..", "..", "public", "locales");
const LANGS = ["en", "da", "es", "fr", "nl"] as const;
const MIDNIGHT = "training_midnight_settlement";
const TICK = "training_tick_per_race_day";
const INSTANT = "training_train_now_instant";
const BASES = ["runDayNow", "trainNowBeta", "trainNowInstant", "formFatiguePerRaceDay", "weeklyRhythm"];

type Flags = Record<string, boolean> | null;
const visible = (id: string, flags: Flags) => isHelpBlockVisible("dailytraining", id, flags);
const help = (lng: string) => JSON.parse(readFileSync(join(localesDir, lng, "help.json"), "utf8")).sections.dailytraining;

test("#9435 kontakten er med i krydstjekket mod backendens svar", () => {
  assert.ok((helpGateFlagKeys() as readonly string[]).includes(MIDNIGHT));
});

test("#9435 off viser dagens tekst, on viser tvillingen, aldrig begge", () => {
  for (const instant of [false, true]) {
    const off = { [TICK]: true, [INSTANT]: instant, [MIDNIGHT]: false };
    const on = { ...off, [MIDNIGHT]: true };
    for (const base of BASES) {
      if (base === "trainNowBeta" && instant) continue;
      if (base === "trainNowInstant" && !instant) continue;
      assert.equal(visible(base, off), true, `${base} off`);
      assert.equal(visible(`${base}Midnight`, off), false, `${base}Midnight off`);
      assert.equal(visible(base, on), false, `${base} on`);
      assert.equal(visible(`${base}Midnight`, on), true, `${base}Midnight on`);
    }
  }
  const cases: Flags[] = [null, {}, { [TICK]: true }, { [TICK]: false, [MIDNIGHT]: true }];
  for (const flags of cases) {
    for (const base of BASES) {
      assert.ok(!(visible(base, flags) && visible(`${base}Midnight`, flags)), `${base} ${JSON.stringify(flags)}`);
    }
  }
  // Mens svaret hentes: ingen af dem.
  for (const base of BASES) assert.equal(visible(`${base}Midnight`, null), false);
});

test("#9435 hver tvilling staar lige efter sin blok i HelpPage", () => {
  const ids = [...source.matchAll(/\{ id: "(\w+)", kind: "text"/g)].map((m) => m[1]);
  for (const base of BASES) assert.equal(ids[ids.indexOf(base) + 1], `${base}Midnight`, base);
});

for (const lng of LANGS) {
  test(`#9435 [${lng}] tvillingerne findes, har samme titel og naevner ikke kl. 20`, () => {
    const d = help(lng);
    for (const base of BASES) {
      const twin = d[`${base}Midnight`];
      assert.ok(twin?.text, `${base}Midnight mangler`);
      assert.equal(twin.title, d[base].title);
      assert.doesNotMatch(twin.text, /20[:.]00|kl\. 20\b|—/, `${base}Midnight`);
    }
    // Ejerens nye saetning (valg A) staar kun i runDayNow-tvillingen.
    assert.match(d.runDayNowMidnight.text, /24/);
  });
}
