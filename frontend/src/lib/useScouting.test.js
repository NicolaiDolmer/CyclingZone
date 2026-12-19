// #5242 — fokuseret regressionsværn for netværksfejl-grenen i startTargetJob()
// og scoutLegacy() (useScouting.js).
//
// Reviewer-bemærkning fra skive A (PR #5372, kommentar 18/9): grenen manglede
// en dedikeret test. Kontrakten (se kildens egne #5242-kommentarer) er strengt
// rækkefølge-afhængig: apiFetch KASTER ikke længere ved en transportfejl
// (#5322), og uden en eksplicit `if (res.networkError)`-gren FØR
// `sharedRequestCache.invalidate(...)` ville et tabt netværk stadig invalidere
// den delte scout-state-cache, selvom scout-handlingen aldrig nåede serveren —
// næste mount ville så tvinges til at hente på ny for INTET (samme klasse
// bug som #3619, men på cache-siden i stedet for på telemetri-siden).
//
// Hooket kan ikke køres uden React-runtime i node --test, så kontrakten testes
// på kilden — samme mønster som useBlockedAction.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(dir, "useScouting.js"), "utf8");

const HANDLERS = [
  {
    name: "startTargetJob",
    start: "const startTargetJob = useCallback(async (riderId) => {",
    end: "const scoutLegacy = useCallback(async (riderId) => {",
  },
  {
    name: "scoutLegacy",
    start: "const scoutLegacy = useCallback(async (riderId) => {",
    end: "const scout = useCallback((riderId) =>",
  },
];

for (const { name, start, end } of HANDLERS) {
  test(`${name}(): res.networkError returnerer { ok:false, error:'network' } FØR sharedRequestCache.invalidate()`, () => {
    const startIdx = src.indexOf(start);
    const endIdx = src.indexOf(end, startIdx);
    assert.ok(startIdx >= 0 && endIdx > startIdx, `fandt ikke ${name}()'s body`);
    const body = src.slice(startIdx, endIdx);

    const networkIdx = body.indexOf('if (res.networkError) return { ok: false, error: "network" };');
    const invalidateIdx = body.indexOf("sharedRequestCache.invalidate(SHARED_KEYS.scoutingMe)");
    assert.ok(networkIdx >= 0, `${name} skal tjekke res.networkError eksplicit`);
    assert.ok(invalidateIdx >= 0, `${name} skal invalidere den delte scout-cache ved et REELT svar`);
    assert.ok(
      networkIdx < invalidateIdx,
      `${name}: networkError-tjekket SKAL ligge før cache-invalideringen — et kald der aldrig nåede ` +
        "serveren må ikke tvinge næste mount til at hente forfra",
    );

    // Sikkerhedsnet: fejler apiFetch alligevel (uventet exception), skal
    // catch-grenen give samme fejlform, og finally skal altid rydde scoutingId
    // (ellers sidder rytteren fast i "scouter lige nu"-visningen).
    assert.match(body, /catch \{\s*return \{ ok: false, error: "network" \};\s*\}/);
    assert.match(body, /finally \{\s*setScoutingId\(null\);\s*(inFlightRef\.current\.delete\(riderId\);\s*)?\}/);
  });
}

test("scout()-dispatcheren vælger mellem de to uden selv at duplikere netværksfejl-håndtering", () => {
  assert.match(
    src,
    /const scout = useCallback\(\(riderId\) => \(\s*scoutSystemEnabled \? startTargetJob\(riderId\) : scoutLegacy\(riderId\)\s*\),/,
  );
});

// #9511 P1: profilhovedet læser prognosen fra den delte side-state (estimateFor), Scouting-fanen
// fra sin egen rapport. Henter fanen en nyere række end hovedet, skal hovedet få samme tal,
// ellers står to forskellige prognoser på samme side.
test("Scouting-fanens rapport giver profilhovedet samme prognose (én kilde pr. side)", () => {
  const tab = readFileSync(join(dir, "../components/rider/profile/RiderScoutingTab.jsx"), "utf8");
  assert.match(src, /adoptReport/, "hooket kan tage rapportens prognose ind i den delte state");
  assert.match(src, /const estimates = useMemo\(\(\) => mergeReportPrognoses\(fetchedEstimates, reportPrognoses\)/, "estimateFor læser skøn og rapport lagt sammen");
  assert.match(src, /setReportPrognoses\(\(prev\) => rememberReportPrognosis\(prev, riderId, report\)\)/, "rapporten huskes for sig, så et senere skøn ikke kasserer den");
  assert.match(tab, /adoptReport,\n {2}\} = scouting;/, "fanen tager adoptReport fra den delte state");
  assert.match(tab, /adoptReport\?\.\(riderId, /, "fanen giver rapporten videre, når den er hentet");
});

test("#8878 startTargetJob(): dobbelttryk giver ét kald, og vagten slippes altid igen", () => {
  const body = src.slice(src.indexOf(HANDLERS[0].start), src.indexOf(HANDLERS[0].end));
  const has = body.indexOf("if (inFlightRef.current.has(riderId)) return { ok: true };");
  const add = body.indexOf("inFlightRef.current.add(riderId);");
  assert.ok(has >= 0 && has < add, "vagten læses, før den sættes");
  assert.ok(add < body.indexOf("await "), "vagten sættes FØR første await, ellers når et dobbelttryk forbi");
  // Uden sletningen melder næste klik på samme rytter succes uden at kalde serveren.
  assert.match(body, /finally \{[^}]*inFlightRef\.current\.delete\(riderId\);\s*\}/);
  // Serverens "allerede i gang" er samme opgave: hent sandheden, før tælleren kan stige.
  const already = body.indexOf("if (data.alreadyActive) {");
  assert.ok(already > body.indexOf("sharedRequestCache.invalidate("), "cachen ryddes før genhentning");
  assert.match(body.slice(already), /^if \(data\.alreadyActive\) \{\s*await refresh\(\);\s*return \{ ok: true, assignment \};/);
  assert.ok(already < body.indexOf("setJobActiveCount("), "tælleren røres kun for en ny opgave");
});
