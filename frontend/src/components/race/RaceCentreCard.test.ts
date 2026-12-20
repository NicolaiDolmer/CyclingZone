// #5636: Race Centre-kortets afmeldt-gren. Samme mønster som
// RaceStageProfileRow.contract.test.js: repoet kører node --test uden jsdom,
// så komponent-kontrakten pinnes på kilden i stedet for et RTL-render.
//
// Hvad der pinnes, og hvorfor:
//   1. Et afmeldt hold (selection.withdrawn) viser "Withdrawn", ALDRIG
//      "Line-up ready"/"incomplete" — afmeldt hold stiller ikke op (#4306),
//      og entries bevares ved afmelding, så uden denne gren så et afmeldt
//      hold stadig sit gamle "Line-up ready".
//   2. Den afmeldte gren tjekkes FØR complete/incomplete-forgreningen, så en
//      fremtidig omskrivning ikke ved et uheld lader lineupReady vinde.
//   3. `selection === null` (intet svar — limited/unauthorized) falder
//      stadig til lineupUnknown, uændret af denne fix.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "RaceCentreCard.jsx"), "utf8");

test("afmeldt hold viser withdrawn-nøglen, ikke lineupReady/Incomplete", () => {
  assert.match(source, /selection\.withdrawn\s*\n?\s*\?\s*t\("raceCentre\.card\.withdrawn"\)/);
});

test("withdrawn-tjekket står FØR complete/incomplete-forgreningen", () => {
  const selectionBlock = source.slice(
    source.indexOf("card.isOwn && ("),
    source.indexOf("card.isOwn && (") + 900,
  );
  const withdrawnAt = selectionBlock.indexOf("selection.withdrawn");
  const readyAt = selectionBlock.indexOf("raceCentre.card.lineupReady");
  assert.ok(withdrawnAt > 0, "withdrawn-tjekket skal findes i opstillings-linjen");
  assert.ok(readyAt > 0, "lineupReady-nøglen skal stadig findes");
  assert.ok(withdrawnAt < readyAt, "withdrawn skal afgøres før lineupReady/Incomplete");
});

test("intet svar (selection null) falder stadig til lineupUnknown", () => {
  assert.match(source, /:\s*t\("raceCentre\.card\.lineupUnknown"\)/);
});

test("opstillings-linjen er stadig scopet til egne løb (card.isOwn)", () => {
  assert.match(source, /\{card\.isOwn && \(/);
});

// #9447 (designgennemgang 17/12): kortet rettet ind efter godkendte regler.
// Pinnes på kilden af samme grund som ovenfor (ingen jsdom i node --test).

test("#9447: tilstandens mærke er kittets ene Badge, ikke StatusBadge", () => {
  assert.match(source, /import Badge from "\.\.\/ui\/Badge\.tsx"/);
  assert.match(source, /<Badge\s+tone=\{stateBadge\.tone\}/);
  assert.doesNotMatch(source, /StatusBadge/);
});

test("#9447: neutral er standarden; kun live bærer farve", () => {
  assert.match(source, /live: \{ tone: "danger"/);
  assert.match(source, /upcoming: \{ tone: "neutral"/);
  assert.match(source, /finished: \{ tone: "neutral"/);
});

test("#9447: hver lille label med versaler følger sentence case-kontakten", () => {
  const upperLines = source
    .split("\n")
    .filter((line) => /className=/.test(line) && /\buppercase\b/.test(line));
  // Løbsnavnet i display-fonten er ikke en lille label (PAGE_TEMPLATES: display-
  // fonten er ikke omfattet) og afventer ejerens valg.
  const smallLabels = upperLines.filter((line) => !/font-display/.test(line));
  assert.equal(upperLines.length - smallLabels.length, 1, "kun løbsnavnet står i display-fonten");
  assert.equal(smallLabels.length, 3, "metalinje, Din rytter og Din bedste");
  for (const line of smallLabels) {
    assert.match(line, /\$\{SENTENCE_CASE\}/, `mangler SENTENCE_CASE: ${line.trim()}`);
  }
});

test("#9447: divisionens navn vises uden lang tankestreg (divisionLabel)", () => {
  assert.match(source, /import \{ divisionLabel as formatDivisionLabel \} from "\.\.\/\.\.\/lib\/divisionLabel\.ts"/);
  assert.match(source, /\[stageLabel, formatDivisionLabel\(divisionLabel\), slotTime\(/);
});

test("#9447: kortets padding følger kort-opskriften (16 px på telefon, 20 px fra sm)", () => {
  assert.match(source, /<Card className="flex flex-col p-4 sm:p-5"/);
});

test("#9447 (ejer-valg 1A): kun det første egne livekort får guld", () => {
  const page = readFileSync(join(__dirname, "../../pages/RaceCentrePage.jsx"), "utf8");
  assert.match(
    page,
    /const primaryLiveCard = ownCards\.find\(\(card\) => card\.state === "live"\);/,
  );
  assert.match(page, /isPrimaryLive: card === primaryLiveCard/);
});

test("livekort bevarer deres link og bruger kun guld, når siden vælger dem", () => {
  assert.match(
    source,
    /<Link to=\{raceHref\} className=\{buttonClass\(\{ variant: isPrimaryLive \? "primary" : "secondary", size: "sm" \}\)\}>\s*<PlayIcon size=\{14\} aria-hidden="true" \/>\s*\{t\("raceCentre\.action\.watchLive"\)\}/,
  );
  assert.match(
    source,
    /<Link to=\{raceHref\} className=\{buttonClass\(\{ variant: "ghost", size: "sm" \}\)\}>\s*\{t\("raceCentre\.action\.viewRace"\)\}/,
  );
});

test("filmen på afsluttede kort bruger den almindelige knap", () => {
  assert.match(
    source,
    /variant: "secondary", size: "sm" \}\)\}>\s*<PlayIcon size=\{14\} aria-hidden="true" \/>\s*\{t\("raceCentre\.action\.watchFilm"\)\}/,
  );
});

test("livemærket har en dekorativ prik, der kun pulserer uden reduceret bevægelse", () => {
  assert.match(
    source,
    /icon=\{state === "live" \? \(\s*<span aria-hidden="true" className="[^"]*\bmotion-safe:animate-pulse\b[^"]*" \/>\s*\) : null\}/,
  );
});
