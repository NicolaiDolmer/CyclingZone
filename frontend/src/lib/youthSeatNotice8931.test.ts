// #8931: beskeden "du har fået din plads" er ens i indbakken, i push og i serverens engelske reserve,
// på alle fem sprog, og den fører til truppens side.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import i18n from "i18next";
import ICU from "i18next-icu";
import { renderBackendMessage } from "./backendMessage.js";
import { resolveNotificationLink } from "./notificationLink.js";
import { translate } from "../../../backend/lib/i18nServer.js";
import { buildYouthSeatNotice } from "../../../backend/lib/youthSeatNoticeText.ts";

const LANGUAGES = ["en", "da", "es", "fr", "nl"];
const resources = Object.fromEntries(LANGUAGES.map((lng) => [lng, {
  backendMessages: JSON.parse(readFileSync(new URL(`../../public/locales/${lng}/backendMessages.json`, import.meta.url), "utf8")),
}]));
const notice = (squad: "junior" | "u23", race: { name: string; date: string } | null) => buildYouthSeatNotice({ squad, group: "B", race });
const RACE = { name: "L'Enfer du Nord", date: "2027-01-08" };

test("samme tekst i indbakke og push på alle sprog, uden koder, rå datoer eller dobbelt punktum", async () => {
  await i18n.use(new ICU()).init({ lng: "en", fallbackLng: false, resources, ns: ["backendMessages"], defaultNS: "backendMessages" });
  for (const lng of LANGUAGES) {
    await i18n.changeLanguage(lng);
    const t = i18n.getFixedT(lng, "backendMessages");
    for (const n of [notice("junior", RACE), notice("u23", RACE), notice("junior", null)]) {
      const m = n.metadata;
      for (const [code, params] of [[m.titleCode, m.titleParams], [m.messageCode, m.messageParams]] as const) {
        const shown = renderBackendMessage({ code, params }, t as never);
        assert.equal(shown, translate(code, params, { language: lng }), `${lng} ${code}`);
        assert.doesNotMatch(shown, /[{}]|notif\.|2027|\.\./, `${lng} ${code}`);
      }
    }
  }
});

test("ordlyden på engelsk og dansk, og reserven er den engelske tekst", () => {
  const n = notice("junior", RACE), m = n.metadata;
  const say = (language: string) => [translate(m.titleCode, m.titleParams, { language }), translate(m.messageCode, m.messageParams, { language })];
  assert.deepEqual(say("en"), ["You're in junior group B", "The next race in your group is L'Enfer du Nord on Fri 8 Jan."]);
  assert.deepEqual(say("da"), ["Du er med i juniorgruppe B", "Næste løb i din gruppe er L'Enfer du Nord fre. 8. jan."]);
  assert.deepEqual([n.title, n.message], say("en"));
});

test("beskeden fører til truppens side", () => {
  for (const squad of ["junior", "u23"] as const) assert.equal(resolveNotificationLink({ ...notice(squad, RACE) }, null), `/squads/${squad}`);
  assert.equal(resolveNotificationLink({ type: "admin_notice", metadata: { youthSquad: "../x" } }, null), null);
});
