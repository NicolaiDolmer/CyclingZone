// #9953: board messages already in the inbox must read cleanly in every language, whatever params they were saved with.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import i18next from "i18next";
import ICU from "i18next-icu";
import { renderBackendMessage } from "./backendMessage.js";

const danish = { headline: "Et skuffende år", summary: "Bestyrelsen er utilfreds." };
const season = { ...danish, seasonsCompleted: 2, planDuration: 5, planLabelKey: "planLabel.5yr", satisfaction: 41 };
const OLD_ROWS: [string, Record<string, unknown>][] = [
  ["notif.boardPlanExpired.message", { ...danish, satisfaction: 38 }],
  ["notif.boardMidReview.message", { ...danish, satisfaction: 44, midMsgKey: "notif.boardMidMessage.good" }],
  ["notif.boardMidReview.message", { ...danish, satisfaction: 44, midMessageKey: "notif.boardMidMessage.good" }],
  ["notif.boardSeasonReport.messageGain", { ...season, delta: 4 }],
  ["notif.boardSeasonReport.messageLoss", { ...season, delta: -4 }],
  ["notif.boardChairmanReplaced.message", { chairmanLabel: "Resultatjægeren" }],
  ["notif.boardChairmanReplaced.messageWithName", { chairmanLabel: "Resultatjægeren", chairmanName: "Ada Prøve" }],
];

for (const language of ["en", "da", "es", "fr", "nl"]) {
  test(`#9953 ${language}: old board messages show no saved Danish text and no raw placeholder`, async () => {
    const resources = JSON.parse(readFileSync(new URL(`../../public/locales/${language}/backendMessages.json`, import.meta.url), "utf8"));
    const i18n = i18next.createInstance();
    await i18n.use(ICU).init({ lng: language, ns: ["backendMessages"], defaultNS: "backendMessages", resources: { [language]: { backendMessages: resources } } });
    for (const [code, params] of OLD_ROWS) {
      const text = renderBackendMessage({ code, params }, i18n.t as never);
      assert.doesNotMatch(text, /[{}]|skuffende år|utilfreds|Resultatjægeren|notif\./, `${code}: ${text}`);
    }
  });
}
