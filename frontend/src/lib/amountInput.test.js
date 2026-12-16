import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_AMOUNT, parseAmountInput, parseDecimalInput, parseAdjustmentValue, shouldAdoptExternalValue } from "./amountInput.js";

// #3495: "150.000" (dansk tusindtalsseparator) blev til 150 — faktor 1000-fejl
// på rigtige penge. Denne suite dækker alle separator-varianter nævnt i
// issuet plus de tvetydige/edge-cases der skal AFVISES i stedet for gættes.

test("parseAmountInput — plain digits", () => {
  assert.deepEqual(parseAmountInput("150000"), { valid: true, value: 150000 });
  assert.deepEqual(parseAmountInput("0"), { valid: true, value: 0 });
  assert.deepEqual(parseAmountInput("5"), { valid: true, value: 5 });
});

test("parseAmountInput — dansk tusindtalsseparator (punktum) — den rapporterede bug", () => {
  assert.deepEqual(parseAmountInput("150.000"), { valid: true, value: 150000 });
  assert.deepEqual(parseAmountInput("1.680.000"), { valid: true, value: 1680000 });
  assert.deepEqual(parseAmountInput("1.234.567"), { valid: true, value: 1234567 });
});

test("parseAmountInput — komma som tusindtalsseparator", () => {
  assert.deepEqual(parseAmountInput("150,000"), { valid: true, value: 150000 });
  assert.deepEqual(parseAmountInput("1,234,567"), { valid: true, value: 1234567 });
});

test("parseAmountInput — mellemrum som tusindtalsseparator (inkl. nbsp)", () => {
  assert.deepEqual(parseAmountInput("150 000"), { valid: true, value: 150000 });
  assert.deepEqual(parseAmountInput("1 234 567"), { valid: true, value: 1234567 });
  assert.deepEqual(parseAmountInput("150 000"), { valid: true, value: 150000 });
});

test("parseAmountInput — blandet gruppering + decimal (europæisk/amerikansk stil)", () => {
  // Amerikansk: komma-gruppering + punktum-decimal, decimal er 0 → droppes
  assert.deepEqual(parseAmountInput("1,234,567.00"), { valid: true, value: 1234567 });
  // Europæisk: punktum-gruppering + komma-decimal, decimal er 0 → droppes
  assert.deepEqual(parseAmountInput("1.234.567,00"), { valid: true, value: 1234567 });
});

test("parseAmountInput — decimal med rene nuller er en harmløs heltalsnotation", () => {
  assert.deepEqual(parseAmountInput("150.00"), { valid: true, value: 150 });
  assert.deepEqual(parseAmountInput("150,00"), { valid: true, value: 150 });
  assert.deepEqual(parseAmountInput("150.0"), { valid: true, value: 150 });
});

test("parseAmountInput — tvetydig/reel decimal AFVISES, trunkeres ikke stiltiende", () => {
  assert.deepEqual(parseAmountInput("150.5"), { valid: false, value: null });
  assert.deepEqual(parseAmountInput("150,5"), { valid: false, value: null });
  assert.deepEqual(parseAmountInput("150.50"), { valid: false, value: null });
  // Blandet med en reel (ikke-nul) brøkdel skal også afvises
  assert.deepEqual(parseAmountInput("1,234,567.50"), { valid: false, value: null });
});

test("parseAmountInput — ugyldige grupperinger afvises frem for at gætte", () => {
  assert.deepEqual(parseAmountInput("150.00.0"), { valid: false, value: null }); // sidste gruppe ikke 3 cifre
  assert.deepEqual(parseAmountInput("1234.5678"), { valid: false, value: null }); // hverken gruppering eller ren decimal
  assert.deepEqual(parseAmountInput(".000"), { valid: false, value: null });
  assert.deepEqual(parseAmountInput("150."), { valid: false, value: null });
});

test("parseAmountInput — tomt/whitespace/null/undefined er ugyldigt", () => {
  assert.equal(parseAmountInput("").valid, false);
  assert.equal(parseAmountInput("   ").valid, false);
  assert.equal(parseAmountInput(null).valid, false);
  assert.equal(parseAmountInput(undefined).valid, false);
});

test("parseAmountInput — bogstaver, valutategn og fortegn afvises", () => {
  assert.equal(parseAmountInput("150k").valid, false);
  assert.equal(parseAmountInput("CZ$150000").valid, false);
  assert.equal(parseAmountInput("-150000").valid, false);
  assert.equal(parseAmountInput("+150000").valid, false);
  assert.equal(parseAmountInput("1e5").valid, false);
});

test("parseAmountInput — numerisk input (allerede parset) passerer kun hvis ikke-negativt heltal", () => {
  assert.deepEqual(parseAmountInput(150000), { valid: true, value: 150000 });
  assert.deepEqual(parseAmountInput(0), { valid: true, value: 0 });
  assert.equal(parseAmountInput(150.5).valid, false);
  assert.equal(parseAmountInput(-5).valid, false);
  assert.equal(parseAmountInput(NaN).valid, false);
});

test("parseAmountInput — meget store tal forbliver sikre heltal", () => {
  assert.deepEqual(parseAmountInput("999.999.999"), { valid: true, value: 999999999 });
});

test("parseAmountInput — allowNegative: signeret delta (fx swap cash_adjustment)", () => {
  assert.deepEqual(parseAmountInput("-150.000", { allowNegative: true }), { valid: true, value: -150000 });
  assert.deepEqual(parseAmountInput("-500", { allowNegative: true }), { valid: true, value: -500 });
  assert.deepEqual(parseAmountInput("500", { allowNegative: true }), { valid: true, value: 500 });
  assert.deepEqual(parseAmountInput(-500, { allowNegative: true }), { valid: true, value: -500 });
  assert.equal(parseAmountInput("-", { allowNegative: true }).valid, false);
});

test("parseAmountInput — negativt tal afvises når allowNegative er false (default)", () => {
  assert.equal(parseAmountInput("-150000").valid, false);
  assert.equal(parseAmountInput(-500).valid, false);
});

test("parseDecimalInput — accepterer ægte decimaler (procent-brug)", () => {
  assert.deepEqual(parseDecimalInput("10.5"), { valid: true, value: 10.5 });
  assert.deepEqual(parseDecimalInput("10,5"), { valid: true, value: 10.5 });
  assert.deepEqual(parseDecimalInput("-25"), { valid: true, value: -25 });
  assert.deepEqual(parseDecimalInput("100"), { valid: true, value: 100 });
});

test("parseDecimalInput — afviser tomt/ugyldigt", () => {
  assert.equal(parseDecimalInput("").valid, false);
  assert.equal(parseDecimalInput("abc").valid, false);
  assert.equal(parseDecimalInput(null).valid, false);
});

test("parseAdjustmentValue — mode-bevidst: percent tillader decimal, amount/set kræver heltals-parsing", () => {
  assert.deepEqual(parseAdjustmentValue("10.5", "percent"), { valid: true, value: 10.5 });
  assert.deepEqual(parseAdjustmentValue("150.000", "set"), { valid: true, value: 150000 });
  assert.deepEqual(parseAdjustmentValue("150.000", "amount"), { valid: true, value: 150000 });
  assert.equal(parseAdjustmentValue("150.5", "set").valid, false);
  assert.equal(parseAdjustmentValue("150.5", "amount").valid, false);
});

test("parseAdjustmentValue — amount er en delta og må være negativ, set er absolut og må ikke", () => {
  assert.deepEqual(parseAdjustmentValue("-500", "amount"), { valid: true, value: -500 });
  assert.deepEqual(parseAdjustmentValue("-1.500", "amount"), { valid: true, value: -1500 });
  assert.equal(parseAdjustmentValue("-500", "set").valid, false);
  assert.deepEqual(parseAdjustmentValue("-25", "percent"), { valid: true, value: -25 });
});

// #9409 (Sentry CYCLINGZONE-BZ): et beløb over databasens grænse skal fanges i
// feltet, før det sendes. Serveren afviser det samme med amount_too_large.
test("parseAmountInput — beløb over MAX_AMOUNT afvises med reason too_large", () => {
  assert.equal(MAX_AMOUNT, 2_000_000_000);
  assert.deepEqual(parseAmountInput("2000000000"), { valid: true, value: MAX_AMOUNT });
  assert.deepEqual(parseAmountInput("2.000.000.000"), { valid: true, value: MAX_AMOUNT });
  for (const raw of ["5000000000", "5.000.000.000", "5 000 000 000", "2000000001", 5_000_000_000, "99999999999999999999999"]) {
    assert.deepEqual(parseAmountInput(raw), { valid: false, value: null, reason: "too_large" }, String(raw));
  }
  assert.deepEqual(parseAmountInput("-5000000000", { allowNegative: true }), { valid: false, value: null, reason: "too_large" });
  assert.deepEqual(parseAmountInput(-5_000_000_000, { allowNegative: true }), { valid: false, value: null, reason: "too_large" });
  assert.deepEqual(parseAmountInput("-2000000000", { allowNegative: true }), { valid: true, value: -MAX_AMOUNT });
});

test("parseAmountInput — formatfejl har ingen reason (kun for stort har)", () => {
  assert.deepEqual(parseAmountInput("150.5"), { valid: false, value: null });
  assert.deepEqual(parseAmountInput("abc"), { valid: false, value: null });
});

// #9409: mange kald-steder gemmer `v ?? 0`. En ugyldig indtastning giver null,
// forælderen sender 0 tilbage, og feltet blev før overskrevet med "0", så
// fejlteksten forsvandt netop i modbud, nyt tilbud og direkte tilbud.
test("shouldAdoptExternalValue — forælderens 0-ekko overskriver ikke en ugyldig tekst", () => {
  // spilleren har tastet 5000000000: feltet meldte null, forælderen sender 0
  assert.equal(shouldAdoptExternalValue({ value: 0, lastExternalValue: null, userTextInvalid: true }), false);
  assert.equal(shouldAdoptExternalValue({ value: null, lastExternalValue: 250000, userTextInvalid: true }), false);
  assert.equal(shouldAdoptExternalValue({ value: "", lastExternalValue: 250000, userTextInvalid: true }), false);
});

test("shouldAdoptExternalValue — en rigtig værdi udefra slår igennem, også over en ugyldig tekst", () => {
  assert.equal(shouldAdoptExternalValue({ value: 300000, lastExternalValue: null, userTextInvalid: true }), true);
  assert.equal(shouldAdoptExternalValue({ value: 300000, lastExternalValue: 250000, userTextInvalid: false }), true);
});

test("shouldAdoptExternalValue — nulstilling efter afsendelse virker, når teksten var gyldig", () => {
  assert.equal(shouldAdoptExternalValue({ value: 0, lastExternalValue: 250000, userTextInvalid: false }), true);
  assert.equal(shouldAdoptExternalValue({ value: "", lastExternalValue: 250000, userTextInvalid: false }), true);
  assert.equal(shouldAdoptExternalValue({ value: null, lastExternalValue: 250000, userTextInvalid: false }), true);
});

test("shouldAdoptExternalValue — uændret værdi rører aldrig teksten", () => {
  assert.equal(shouldAdoptExternalValue({ value: 0, lastExternalValue: 0, userTextInvalid: false }), false);
  assert.equal(shouldAdoptExternalValue({ value: 250000, lastExternalValue: 250000, userTextInvalid: true }), false);
});

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("AmountInput bruger reglen og husker, om teksten er ugyldig (#9409)", () => {
  const component = source("../components/ui/AmountInput.jsx");
  assert.match(component, /shouldAdoptExternalValue\(\{/);
  assert.match(component, /userTextInvalid\.current = !nextIsEmpty && !nextParsed\.valid;/);
});

// #9409: i byttehandler er 0 et gyldigt beløb, så knappen var kun spærret af
// `loading`. Et ugyldigt felt blev til 0 og kunne sendes som et bytte uden kontant.
test("byttehandel: send-knapperne er spærret, mens kontantfeltet er ugyldigt (#9409)", () => {
  const transfers = source("../pages/TransfersPage.jsx");
  const sendButtons = transfers.match(/doAction\("counter", \{ counter_cash: counterCash \}\)\}\n\s+disabled=\{[^}]*\}/g) ?? [];
  assert.equal(sendButtons.length, 2, "begge modbud-knapper i SwapCard");
  for (const button of sendButtons) assert.match(button, /disabled=\{loading \|\| !counterCashValid\}/);
  assert.equal((transfers.match(/setCounterCashValid\(meta\.isValid\)/g) ?? []).length, 2, "begge kontantfelter melder gyldighed");

  const riderStats = source("../pages/RiderStatsPage.jsx");
  assert.match(riderStats, /setCashValid\(meta\.isValid\)/);
  assert.match(riderStats, /onClick=\{sendSwap\} disabled=\{loading \|\| !offeredId \|\| !cashValid\}/);
  assert.match(riderStats, /if \(!offeredId \|\| !cashValid\) return;/);
});

// #9409 (gennemgang af d48f4e24): tre steder, hvor feltet og det sendte beløb
// kunne være uenige, eller hvor grænsen ikke blev vist.
test("byttepaneler nulstiller gyldigheds-flaget, når panelet åbnes eller lukkes (#9409)", () => {
  assert.match(source("../pages/TransfersPage.jsx"), /useEffect\(\(\) => \{ setCounterCashValid\(true\); \}, \[mode\]\);/);
  assert.match(source("../pages/RiderStatsPage.jsx"), /useEffect\(\(\) => \{ setCashValid\(true\); \}, \[show\]\);/);
});

test("masseprisretning viser grænsen ved et for stort beløb (#9409)", () => {
  assert.deepEqual(parseAdjustmentValue("5000000000", "set"), { valid: false, value: null, reason: "too_large" });
  assert.deepEqual(parseAdjustmentValue("5000000000", "amount"), { valid: false, value: null, reason: "too_large" });
  assert.match(source("../pages/TransfersPage.jsx"), /parsedValue\.reason === "too_large"\s+\? t\("common:amountInput\.tooLarge", \{ max: formatNumber\(MAX_AMOUNT\) \}\)/);
});

test("bud og autobud er spærret, mens feltets tekst er ugyldig (#9409)", () => {
  const hook = source("./useAuctionBidding.js");
  assert.match(hook, /: bidTextIssue\s+\? textIssueReason\(bidTextIssue\)/);
  assert.match(hook, /: proxyTextIssue\s+\? textIssueReason\(proxyTextIssue\)/);
  assert.match(hook, /setBidTextIssue\(textIssue\(meta\)\);/);
  assert.match(hook, /setProxyTextIssue\(textIssue\(meta\)\);/);
  // Beskeden står kun ét sted (ejer 16/12): feltet viser den, noten udelades, og
  // knappens beskrivelse peger på feltets besked.
  assert.match(source("./useBlockedAction.js"), /blockedProps: \{ "aria-disabled": true, "aria-describedby": fieldMessageId \},/);
  assert.match(hook, /blockedByField\(useBlockedAction\(bidBlockedReason\), !timeExpired && bidTextIssue && bidFieldMessageId\)/);
  assert.match(hook, /blockedByField\(useBlockedAction\(proxyBlockedReason\), !timeExpired && proxyTextIssue && proxyFieldMessageId\)/);
  assert.match(source("../components/ui/AmountInput.jsx"), /<p id=\{feedbackId\}/);
  // Alle fem felter giver deres besked det id, knappen peger på.
  const fields = source("../pages/AuctionsPage.jsx") + source("../pages/RiderStatsPage.jsx");
  assert.equal((fields.match(/feedbackId=\{bidFieldMessageId\}/g) ?? []).length, 3);
  assert.equal((fields.match(/feedbackId=\{proxyFieldMessageId\}/g) ?? []).length, 2);
  assert.match(source("../components/ui/AmountInput.jsx"), /reason: nextIsEmpty \? undefined : nextParsed\.reason,/);
  // Feltet melder, når det forsvinder (ark dækket af en bekræftelse, fuld trup), og meldingen om ugyldig tekst glemmes.
  assert.match(source("../components/ui/AmountInput.jsx"), /useEffect\(\(\) => \(\) => onTextDiscardedRef\.current\?\.\(\), \[\]\);/);
  assert.equal((fields.match(/onTextDiscarded=\{resetBidText\}/g) ?? []).length, 3);
  assert.equal((fields.match(/onTextDiscarded=\{resetProxyText\}/g) ?? []).length, 2);
  // Alle fem felter sender feltets melding med, ellers kan flaget aldrig sættes.
  const calls = source("../pages/AuctionsPage.jsx") + source("../pages/RiderStatsPage.jsx");
  assert.equal((calls.match(/onValueChange=\{\(v, meta\) => setBidAmount\(v \?\? 0, meta\)\}/g) ?? []).length, 3);
  assert.equal((calls.match(/onValueChange=\{\(v, meta\) => setProxyInput\(v \?\? 0, meta\)\}/g) ?? []).length, 2);
  assert.doesNotMatch(calls, /onValueChange=\{v => set(BidAmount|ProxyInput)\(/);
});

// #9409 (dom på 4c759274e): andre beløbsfelter havde samme dobbelte besked.
test("felter med egen regel under knappen viser kun feltets besked, når teksten er ugyldig (#9409)", () => {
  const transfers = source("../pages/TransfersPage.jsx");
  // Ret listepris og tilbudsform (ark + inline): noten udelades, knappen peger på feltets besked.
  assert.match(transfers, /!busy && priceField\.invalid && priceField\.feedbackId/);
  assert.match(transfers, /!loading && offerField\.invalid && offerField\.feedbackId/);
  assert.equal((transfers.match(/feedbackId=\{offerField\.feedbackId\}/g) ?? []).length, 2);
  assert.equal((transfers.match(/onTextDiscarded=\{offerField\.reset\}/g) ?? []).length, 2);
  assert.doesNotMatch(transfers, /\{(price|offer)Block\.blocked && \(/);
  // Startpris på ryttersiden og holdsiden, og køberkortet: egen besked skjules.
  assert.match(source("../pages/RiderStatsPage.jsx"), /\{priceError && !priceField\.invalid && \(/);
  assert.match(source("../pages/TeamPage.jsx"), /\{auctionPriceError && !auctionPriceField\.invalid && \(/);
  const buyerCard = source("../components/transfers/buyerCard8016/BuyerCard8016.tsx");
  assert.match(buyerCard, /!!check\.issue && !amountField\.invalid &&/);
  // Feltets beskrivelse peger paa den besked, der faktisk vises: feltets egen, mens teksten er ugyldig.
  assert.match(buyerCard, /feedbackId=\{amountField\.feedbackId\}/);
  assert.match(buyerCard, /aria-describedby=\{amountField\.invalid \? amountField\.feedbackId : `\$\{id\}-check`\}/);
});
