import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #2288 D — "Næste træk" udvides med 3 nye items (squad selection / training /
// board plan), prioriteret ØVERST (mest presserende: deadline-følsom
// holdudtagelse → dagligt trænings-vindue → langsigtet bestyrelsesplan uden
// deadline). Source-scan-mønster (samme som Onboarding.noEmoji.test.js) —
// ingen jsdom-harness i dette repo for komponent-render-tests.

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "NextActionsCard.jsx"), "utf8");

test("NextActionsCard accepterer de 3 nye #2288 D-props", () => {
  assert.match(source, /squadSelectionMissingRace\s*=\s*null/);
  assert.match(source, /notTrainedToday\s*=\s*false/);
  assert.match(source, /boardPlanMissing\s*=\s*false/);
});

test("NextActionsCard: squadSelection-item linker til #selection-anchoret (#2288 F)", () => {
  assert.match(source, /`\/races\/\$\{squadSelectionMissingRace\.id\}#selection`/);
});

test("NextActionsCard: de 3 nye items pushes FØR de eksisterende transfer/swap/loan/auction-items (mest presserende øverst)", () => {
  const squadIdx = source.indexOf('key: "squadSelection"');
  const trainingIdx = source.indexOf('key: "training"');
  const boardIdx = source.indexOf('key: "boardPlan"');
  const transfersIdx = source.indexOf('key: "transfers"');
  assert.ok(squadIdx !== -1 && trainingIdx !== -1 && boardIdx !== -1 && transfersIdx !== -1);
  assert.ok(squadIdx < trainingIdx, "squadSelection skal komme før training");
  assert.ok(trainingIdx < boardIdx, "training skal komme før boardPlan");
  assert.ok(boardIdx < transfersIdx, "de 3 nye items skal komme før de eksisterende transfer-items");
});

// #9447 (ejer 17/12): trup- og seniorstart-advarsler er røde rækker allerøverst,
// kontraktfristen en neutral række allernederst.
test("#9447 blockingRows står øverst og røde, contractRow nederst og neutral, begge uden for pladsholderen", () => {
  const blockingList = source.indexOf('data-testid="next-actions-blocking"');
  const region = source.indexOf('data-loading-region="nextActions"');
  const skeleton = source.indexOf("{busy ? (");
  const contractList = source.indexOf("renderRow(contractItem");
  const footer = source.indexOf("{!busy && (seasonCopy");
  assert.ok(blockingList !== -1 && blockingList < region, "røde rækker står over den ventende region");
  assert.ok(skeleton < contractList && contractList < footer, "kontraktrækken står efter pladsholderen og før fodnoten");
  assert.doesNotMatch(source.slice(skeleton, source.indexOf(") : allClear")), /renderRow/, "pladsholderen rummer ingen advarsler");
  assert.match(source, /tone: "danger"/);
  assert.match(source, /bg-cz-danger-bg border-cz-danger\/30/);
  assert.match(source, /data-dashboard-card=\{item\.card\}/);
  assert.match(source, /min-h-11/, "rækkerne er 44 px trykflader på telefon");
  assert.doesNotMatch(source, /middleRows \* ROW_HEIGHT/, "ingen reserveret plads over kontraktrækken (kontrol 17/12)");
  assert.match(source, /className="sr-only">\{t\("cards\.transfers\.needsAction"\)\}/, "rød status har tekst til skærmlæser");
});

// #9447 (ejer 17/12, 2A): tælleren er kittets neutrale, kantede Badge, ikke en guld-pille.
test("#9447 tælleren i Næste træk er den neutrale Badge", () => {
  assert.match(source, /import Badge from "\.\/ui\/Badge\.tsx"/);
  assert.match(source, /<Badge data-testid="next-actions-count">\{count\}<\/Badge>/);
  assert.doesNotMatch(source, /bg-cz-accent\/15/, "ingen guld-baggrund på tælleren");
  assert.doesNotMatch(source, /rounded-full/, "tælleren er kantet, ikke rund");
});

// #9447 kontrol af 901a33c2: står den røde advarsel som boks over kortene, siger kortet ikke
// "Intet kræver din handling lige nu". Kontraktrækken har forklaring og en separat knap.
test("#9447 kortet siger ikke 'alt klart', mens en rød boks står over det", () => {
  assert.match(source, /const allClear = !busy && count === 0 && !blockingShownAbove;/);
  assert.match(source, /\{item\.hint && <span className="block text-\[13px\] text-cz-2">\{item\.hint\}<\/span>\}/);
  const rowEnd = source.indexOf("</Link>", source.indexOf("const renderRow"));
  const button = source.indexOf('data-testid="contract-let-expire"');
  assert.ok(rowEnd !== -1 && button > rowEnd, "knappen står uden for linket");
  // renderRow tager et andet argument (knappen); .map(renderRow) ville give indekset videre som tekst.
  assert.doesNotMatch(source, /\.map\(renderRow\)/);
});
