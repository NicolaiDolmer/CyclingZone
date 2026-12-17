// #7250: indbakken (i18next + ICU) og backendens egen renderer (push, fallback)
// skal skrive samme påmindelse på alle fem sprog.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import i18n from "i18next";
import ICU from "i18next-icu";
import { renderBackendMessage } from "./backendMessage.js";
import { translate } from "../../../backend/lib/i18nServer.js";

const LANGUAGES = ["en", "da", "es", "fr", "nl"];
const resources = Object.fromEntries(LANGUAGES.map((lng) => [lng, {
  backendMessages: JSON.parse(readFileSync(new URL(`../../public/locales/${lng}/backendMessages.json`, import.meta.url), "utf8")),
}]));

test("season change reminder reads the same in the inbox and in push, in every language", async () => {
  await i18n.use(new ICU()).init({ lng: "en", fallbackLng: false, resources, ns: ["backendMessages"], defaultNS: "backendMessages" });
  const base = { changeDate: "2026-12-26", expiringNames: "Rider A, Rider B", retiringNames: "Rider C", contractRiders: [{ rider: "Rider A", squad: "u23", value: 1200 }] };
  for (const lng of LANGUAGES) {
    await i18n.changeLanguage(lng);
    const t = i18n.getFixedT(lng, "backendMessages");
    for (const counts of [
      { expiringCount: 1, expiringMore: 0, retiringCount: 1, retiringMore: 0 },
      { expiringCount: 12, expiringMore: 7, retiringCount: 6, retiringMore: 1 },
    ]) {
      for (const key of ["reminderTitle", "lastReminderTitle", "reminderExpiring", "reminderRetiring", "reminderBoth"]) {
        const code = `notif.seasonTransitionRisk.${key}`;
        const params = { ...base, ...counts, count: counts.expiringCount };
        const shown = renderBackendMessage({ code, params }, t as never);
        assert.equal(shown, translate(code, params, { language: lng }), `${lng} ${key}`);
        assert.doesNotMatch(shown, /[{}]|notif\.|2026/);
      }
    }
  }
});
