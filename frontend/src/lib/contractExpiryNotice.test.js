import test from "node:test";
import assert from "node:assert/strict";
import {
  ridersExpiringAtTransition,
  contractExpiryDismissKey,
  shouldShowContractExpiryNotice,
} from "./contractExpiryNotice.js";

test("contractExpiryDismissKey: keyed on both team-id and season number", () => {
  assert.equal(contractExpiryDismissKey("t1", 3), "cz-dashboard-contract-expiry-dismissed-t1-3");
  assert.equal(contractExpiryDismissKey("t1", 4), "cz-dashboard-contract-expiry-dismissed-t1-4");
  assert.equal(contractExpiryDismissKey("t2", 3), "cz-dashboard-contract-expiry-dismissed-t2-3");
});

test("shouldShowContractExpiryNotice: never dismissed -> show", () => {
  assert.equal(shouldShowContractExpiryNotice(["r1", "r2"], null), true);
});

test("shouldShowContractExpiryNotice: dismissed with the same rider set -> stay hidden", () => {
  assert.equal(shouldShowContractExpiryNotice(["r1", "r2"], ["r1", "r2"]), false);
  // rækkefølge er ligegyldig
  assert.equal(shouldShowContractExpiryNotice(["r2", "r1"], ["r1", "r2"]), false);
});

test("shouldShowContractExpiryNotice: a rider dropped out of the window since dismiss -> stay hidden", () => {
  // r2 forlængede/blev solgt og er ikke længere i udløbsvinduet — ingen ny risiko, ingen grund til at spamme.
  assert.equal(shouldShowContractExpiryNotice(["r1"], ["r1", "r2"]), false);
});

test("shouldShowContractExpiryNotice: a new rider entered the window since dismiss -> show again", () => {
  // #4387 acceptance-krav 2: r3 kom ind i vinduet efter lukning (fx akademi-graduering).
  assert.equal(shouldShowContractExpiryNotice(["r1", "r2", "r3"], ["r1", "r2"]), true);
});

test("shouldShowContractExpiryNotice: id-typer (number vs string) sammenlignes ens", () => {
  assert.equal(shouldShowContractExpiryNotice([1, 2], ["1", "2"]), false);
});

test("shouldShowContractExpiryNotice: empty current list -> nothing to show", () => {
  assert.equal(shouldShowContractExpiryNotice([], ["r1"]), false);
  assert.equal(shouldShowContractExpiryNotice(null, ["r1"]), false);
});

test("#9785: alle trupper tæller, for skiftet slipper også U23, juniorer og akademiryttere fri", () => {
  const rider = (id, over = {}) => ({ id, squad: "senior", is_academy: false, pending_team_id: null, contract_end_season: 6, ...over });
  const roster = [
    rider("senior"), rider("u23", { squad: "u23", is_academy: true }), rider("junior", { squad: "junior", is_academy: true }),
    rider("sprang en sæson over", { contract_end_season: 5 }),
    rider("lang", { contract_end_season: 7 }), rider("uden kontrakt", { contract_end_season: null }),
    rider("solgt, venter på levering", { pending_team_id: "køber" }),
  ];
  assert.deepEqual(ridersExpiringAtTransition(roster, 6).map((r) => r.id), ["senior", "u23", "junior", "sprang en sæson over"]);
  assert.deepEqual(ridersExpiringAtTransition(roster, undefined), [], "før sæsonen er hentet, vises intet tal");
});
