import { test } from "node:test";
import assert from "node:assert/strict";
import { statusBadgeClass, categoryTagClass, STATUS_TONE, badgeClass, BADGE_TONES } from "./badgeStyles.js";

test("status er broadcast: ingen pille-baggrund som default", () => {
  const c = statusBadgeClass("live");
  assert.ok(!c.includes("rounded-cz-pill"), "status maa ikke vaere en pille");
  assert.ok(c.includes("text-cz-info"), "live skal bruge info-tonen");
});

test("emphasis-status faar skarp tonet blok (ikke pille)", () => {
  const c = statusBadgeClass("closing", { emphasis: true });
  assert.ok(c.includes("rounded-cz"));
  assert.ok(c.includes("bg-cz-warning/10"));
});

test("category-tag er skarp data-tag; dense er borderless keyline", () => {
  assert.ok(categoryTagClass().includes("rounded-cz"));
  assert.ok(categoryTagClass().includes("border-cz-border"));
  const dense = categoryTagClass({ dense: true });
  assert.ok(dense.includes("border-l-2"), "dense = venstre guld-keyline");
  assert.ok(!dense.includes("border-cz-border"));
});

test("STATUS_TONE mapper kendte states", () => {
  assert.equal(STATUS_TONE.won, "success");
  assert.equal(STATUS_TONE.outbid, "danger");
});

// #9065: én badge-anatomi (ejer godkendt 01c 3/12).
test("Badge: 20 px, 5 px hjørner, hårstreg, 11 px, ingen versaler og ingen skygge i alle toner", () => {
  for (const tone of BADGE_TONES) {
    const c = badgeClass(tone);
    for (const cls of ["h-5", "rounded-cz", "border", "text-2xs", "font-semibold"]) {
      assert.ok(c.split(" ").includes(cls), `${tone} mangler ${cls}`);
    }
    assert.ok(!/\buppercase\b|tracking-|shadow|rounded-cz-pill/.test(c), `${tone} bryder anatomien`);
  }
});

test("Badge: neutral er standarden og har ingen baggrundsfarve", () => {
  assert.equal(badgeClass(), badgeClass("neutral"));
  assert.ok(!badgeClass().includes("bg-"));
  assert.equal(badgeClass("ukendt"), badgeClass("neutral"));
});
