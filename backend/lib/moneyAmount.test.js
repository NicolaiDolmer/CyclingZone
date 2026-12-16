// #9409 (Sentry CYCLINGZONE-BZ): faelles beloebsvalidering.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  AMOUNT_TOO_LARGE_CODE,
  MAX_MONEY_AMOUNT,
  amountTooLargeBody,
  isMoneyAmountTooLarge,
  parseMoneyAmount,
  readMoneyAmount,
} from "./moneyAmount.js";
import { getListingPriceUpdateIssue } from "./transferExecution.js";

const INT4_MAX = 2_147_483_647;
const INVALID = { error: "Invalid amount", errorCode: "invalid_offer_amount" };

test("graensen ligger under int4-maks", () => {
  assert.ok(MAX_MONEY_AMOUNT < INT4_MAX);
  assert.ok(MAX_MONEY_AMOUNT >= 1_000_000_000, "graensen maa ikke ramme rigtige handler");
});

test("parseMoneyAmount accepterer heltal og cifferstrenge fra 1 til graensen", () => {
  assert.deepEqual(parseMoneyAmount(1), { ok: true, value: 1 });
  assert.deepEqual(parseMoneyAmount(250_000), { ok: true, value: 250_000 });
  assert.deepEqual(parseMoneyAmount("250000"), { ok: true, value: 250_000 });
  assert.deepEqual(parseMoneyAmount(" 42 "), { ok: true, value: 42 });
  assert.deepEqual(parseMoneyAmount(MAX_MONEY_AMOUNT), { ok: true, value: MAX_MONEY_AMOUNT });
});

test("parseMoneyAmount afviser beloebet fra Sentry-fejlen og alt andet over graensen", () => {
  for (const big of [5_000_000_000, "5000000000", MAX_MONEY_AMOUNT + 1, INT4_MAX, INT4_MAX + 1, 1e30, "9".repeat(40)]) {
    assert.deepEqual(parseMoneyAmount(big), { ok: false, code: "too_large" }, `${big} skal vaere for stort`);
  }
});

test("parseMoneyAmount afviser ugyldige vaerdier uden at afkorte dem", () => {
  for (const bad of [0, -1, 1.5, "1.5", "12abc", "abc", "", "  ", null, undefined, NaN, Infinity, -Infinity, true, false, [], [5], {}, "1e3", "0x10", "+5"]) {
    assert.deepEqual(parseMoneyAmount(bad), { ok: false, code: "invalid" }, `${JSON.stringify(bad)} skal vaere ugyldig`);
  }
});

test("parseMoneyAmount med negativt min: kontantdel med fortegn, graense i begge retninger", () => {
  const opts = { min: -MAX_MONEY_AMOUNT };
  assert.deepEqual(parseMoneyAmount(0, opts), { ok: true, value: 0 });
  assert.deepEqual(parseMoneyAmount(-50_000, opts), { ok: true, value: -50_000 });
  assert.deepEqual(parseMoneyAmount("-50000", opts), { ok: true, value: -50_000 });
  assert.deepEqual(parseMoneyAmount(-MAX_MONEY_AMOUNT, opts), { ok: true, value: -MAX_MONEY_AMOUNT });
  assert.deepEqual(parseMoneyAmount(-5_000_000_000, opts), { ok: false, code: "too_large" });
  assert.deepEqual(parseMoneyAmount(5_000_000_000, opts), { ok: false, code: "too_large" });
  assert.deepEqual(parseMoneyAmount(-1.5, opts), { ok: false, code: "invalid" });
});

test("isMoneyAmountTooLarge: kun endelige tal uden for graensen", () => {
  assert.equal(isMoneyAmountTooLarge(5_000_000_000), true);
  assert.equal(isMoneyAmountTooLarge(-5_000_000_000), true);
  assert.equal(isMoneyAmountTooLarge(MAX_MONEY_AMOUNT), false);
  assert.equal(isMoneyAmountTooLarge(NaN), false);
  assert.equal(isMoneyAmountTooLarge(undefined), false);
  assert.equal(isMoneyAmountTooLarge("5000000000"), false, "kaldes med et allerede konverteret tal");
});

test("readMoneyAmount giver beloebet eller et faerdigt 400-svar", () => {
  assert.deepEqual(readMoneyAmount("1000", { invalidBody: INVALID }), { value: 1000, issue: null });

  const tooLarge = readMoneyAmount(5_000_000_000, { invalidBody: INVALID });
  assert.equal(tooLarge.value, null);
  assert.equal(tooLarge.issue.status, 400);
  assert.equal(tooLarge.issue.body.errorCode, AMOUNT_TOO_LARGE_CODE);
  assert.deepEqual(tooLarge.issue.body.errorParams, { max: MAX_MONEY_AMOUNT });
  assert.match(tooLarge.issue.body.error, /2,000,000,000 CZ\$/);

  const invalid = readMoneyAmount("abc", { invalidBody: INVALID });
  assert.deepEqual(invalid, { value: null, issue: { status: 400, body: INVALID } });
});

test("amountTooLargeBody har engelsk tekst, kode og graensen som parameter", () => {
  assert.deepEqual(amountTooLargeBody(), {
    error: "The amount is too large. The maximum is 2,000,000,000 CZ$",
    errorCode: "amount_too_large",
    errorParams: { max: MAX_MONEY_AMOUNT },
  });
});

test("getListingPriceUpdateIssue afviser en listepris over graensen med egen kode", () => {
  const listing = { seller_team_id: "T1", status: "open" };
  assert.equal(getListingPriceUpdateIssue(listing, { teamId: "T1", askingPrice: MAX_MONEY_AMOUNT }), null);
  assert.equal(getListingPriceUpdateIssue(listing, { teamId: "T1", askingPrice: 5_000_000_000 })?.code, "price_too_large");
  // ejerskab og status vinder stadig over prisen
  assert.equal(getListingPriceUpdateIssue({ ...listing, seller_team_id: "T2" }, { teamId: "T1", askingPrice: 5_000_000_000 })?.code, "not_owner");
});

test("frontend-feltets graense er den samme som serverens", () => {
  const source = readFileSync(new URL("../../frontend/src/lib/amountInput.js", import.meta.url), "utf8");
  const match = source.match(/export const MAX_AMOUNT = ([\d_]+);/);
  assert.ok(match, "MAX_AMOUNT findes ikke i frontend/src/lib/amountInput.js");
  assert.equal(Number(match[1].replaceAll("_", "")), MAX_MONEY_AMOUNT);
});

test("teksten til amount_too_large og feltfejlen findes paa alle sprog", () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const errors = JSON.parse(readFileSync(new URL(`../../frontend/public/locales/${lng}/errors.json`, import.meta.url), "utf8"));
    const common = JSON.parse(readFileSync(new URL(`../../frontend/public/locales/${lng}/common.json`, import.meta.url), "utf8"));
    assert.match(errors.api.amount_too_large, /\{max\}/, `${lng}: errors:api.amount_too_large`);
    assert.match(common.amountInput.tooLarge, /\{max\}/, `${lng}: common:amountInput.tooLarge`);
  }
});
