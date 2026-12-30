// #6836: i18nServer flertal efter sprogets regler.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMessage, translate } from "./i18nServer.js";

test("#6836: flertal følger sprogets regler (fransk 'one' dækker 0)", () => {
  const tpl = "{count, plural, one {# coureur} other {# coureurs}}";
  assert.equal(formatMessage(tpl, { count: 0 }, null, "fr"), "0 coureur");
  assert.equal(formatMessage(tpl, { count: 2 }, null, "fr"), "2 coureurs");
  assert.equal(formatMessage("{count, plural, one {# rider} other {# riders}}", { count: 0 }, null, "en"), "0 riders");
  assert.equal(formatMessage("{count, plural, one {# rider} other {# riders}}", { count: 0 }), "0 riders");
});

test("#9953: en nøgle i en param står på modtagerens sprog i push og DM, aldrig som {pladsholder}", () => {
  const role = { chairmanName: "Ada Prøve", chairmanLabelKey: "notif.boardArchetype.resultatjaegeren" };
  const code = "notif.boardChairmanReplaced.messageWithRole";
  assert.match(translate(code, role, { language: "da" }), /Ada Prøve \(Resultatjægeren\) overtager/);
  assert.match(translate(code, role, { language: "nl" }), /Ada Prøve \(De Resultatenjager\) neemt het over/);
  const offer = { satisfaction: 80, goalsMet: 3, goalsTotal: 3, bonusAmount: 1, goalLabelKey: "consequence.bonusGoal.monumentPodium" };
  for (const language of ["en", "da", "es", "fr", "nl"]) {
    assert.doesNotMatch(translate("notif.boardBonusOffer.message", offer, { language }), /[{}]/);
  }
});
