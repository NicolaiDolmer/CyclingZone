import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #2888 + #2906 — Mit Hold-løftet. Begge issues handler om SAMME tabel:
//   #2888: potentiale-teksten væk, rating som tal, ryttertype over to linjer,
//          og vandret scroll må ikke kræve at man først scroller ned.
//   #2906: alle 15 evner synlige samtidig, rating-kolonne, lavere rækker.
// node --test har ingen DOM → kildekode-strukturelle guards (samme mønster som
// TeamPage.fields/ownAuctions/emptySquadCta-testene).

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, "TeamPage.jsx"), "utf8");
const localesDir = join(__dirname, "..", "..", "public", "locales");

test("truppen bruger den KANONISKE DataTable, ikke sin egen tabel-markup (#2888)", () => {
  // #9074: EngineDataTable vælger mellem DataTable og TanStack-tabellen (samme props).
  assert.match(src, /<EngineDataTable\b/, "trup-tabellen skal renderes af den delte tabel (EngineDataTable)");
  assert.doesNotMatch(
    src,
    /<table\b/,
    "holdsiden må ikke have sin egen <table> længere — kolonnevalg/fold/densitet skal ligge i DataTable, så Ryttere/Rangliste/Ønskeliste arver det (#2888 accept)",
  );
});

test("rækkeklik navigerer stadig til rytterprofilen via rowProps (#1796)", () => {
  assert.match(
    src,
    /rowProps=\{\(r\) => \(\{ onClick: \(\) => navigate\(`\/riders\/\$\{r\.id\}`\)/,
    "hele rækken skal fortsat være klikbar — det var fixet for døde klik på værdi-/potentiale-cellen",
  );
});

test("trup-tabellen er dense — lavere rækker (#2906 punkt 3)", () => {
  assert.match(src, /<EngineDataTable[\s\S]{0,400}?\bdense\b/, "tabellen skal få dense-flaget");
});

test("rating vises som TAL og kan sorteres (#2906 punkt 2 / #2888 punkt 2)", () => {
  assert.match(src, /_ovr: riderOverallRating\(r\)/, "ratingen skal dekoreres fra den DELTE riderOverallRating (1-99), ikke genberegnes lokalt");
  assert.match(src, /key: "rating"[\s\S]{0,240}?sortKey: "_ovr"/, "rating-kolonnen skal være sorterbar på _ovr");
  assert.match(src, /key: "rating"[\s\S]{0,300}?numeric: true/, "rating er numerik → højrestillet tabular (tdClass numeric)");
});

// Ejer 25/7: ratingen SKAL have farve, og den skal se ud som på rytterprofilen.
// At skalaen hælder mod gråt indtil #2890 er løst er en accepteret afvejning —
// fixet sker så ét sted (statColor), ikke i en lokal kopi her.
test("rating rendres som farveplade via den DELTE statPlateStyle (ejer 25/7)", () => {
  const ratingBlock = src.match(/key: "rating",[\s\S]{0,900}?\n {2}\};/);
  assert.ok(ratingBlock, "rating-kolonnen skal findes");
  assert.match(
    ratingBlock[0],
    /style=\{statPlateStyle\(r\._ovr\)\}/,
    "rating skal bruge samme plade-helper som rytterprofilens hero, ikke et lokalt farveudtryk",
  );
  assert.match(ratingBlock[0], /rounded-cz/, "pladen bruger systemets 5px-radius");
});

test("statPlateStyle er ÉN delt helper, ikke kopieret hex-alpha pr. flade", () => {
  const statColorSrc = readFileSync(join(__dirname, "..", "lib", "statColor.js"), "utf8");
  assert.match(statColorSrc, /export function statPlateStyle/);
  for (const rel of [
    ["..", "components", "rider", "profile", "RiderProfileHero.jsx"],
    ["..", "components", "staff", "profile", "StaffProfileHero.jsx"],
  ]) {
    const heroSrc = readFileSync(join(__dirname, ...rel), "utf8");
    assert.match(heroSrc, /statPlateStyle\(/, `${rel.at(-1)} skal bruge den delte plade-helper`);
    assert.doesNotMatch(
      heroSrc.replace(/\/\*[\s\S]*?\*\//g, ""),
      /backgroundColor: `\$\{statColor\(/,
      `${rel.at(-1)} må ikke have sin egen kopi af 16%-alpha-udtrykket`,
    );
  }
});

test("evne-tilstanden viser alle 15 evner + rating, uden de beskrivende kolonner (#2906 punkt 1)", () => {
  assert.match(src, /const abilityColumns = STATS\.map\(/, "evne-kolonnerne skal bygges af den delte STATS-liste (alle 15)");
  assert.match(
    src,
    /const abilityModeColumns = \[nationColumn, nameColumn, ratingColumn, bestRoleColumn, typeColumn, \.\.\.abilityColumns\]/,
    "evne-tilstanden = navn + rating + de to roller + de 15 evner; værdi/løn/status/kontrakt/handling er byttet ud",
  );
  assert.match(src, /tableMode === "abilities" \? abilityModeColumns\n\s+: isMobile \? overviewColumns\.map\(\(col\) => \(col\.sticky \|\| col\.fold \? col : \{ \.\.\.col, tight: true \}\)\)\n/);
});

test("Overblik på computer har smallere luft, så Kontrakt og handling kan ses på 1440 px (#9447, ejer 17/12)", () => {
  assert.match(src, /const OVERVIEW_EDGE_COLUMNS = new Set\(\["name", "action"\]\);/);
  assert.match(
    src,
    /: overviewColumns\.filter\(\(col\) => col !== nationColumn\)\.map\(\(col\) => \(OVERVIEW_EDGE_COLUMNS\.has\(col\.key\) \? \{ \.\.\.col, compact: true \} : \{ \.\.\.col, tight: true \}\)\)/,
    "smallere luft, og nationen er flaget ved navnet (ejer 17/12); ingen anden kolonne skjules",
  );
  assert.match(src, /\{flagAtName && <NationCell code=\{r\.nationality_code\} flagOnly/);
  assert.match(src, /const flagAtName = tableMode === "overview" && !isMobile && !standard;/);
});

test("evne-matricen bruger den strammeste gutter (ejer 25/7: 'for langt fra hinanden')", () => {
  const abilityBlock = src.match(/const abilityColumns = STATS\.map[\s\S]{0,900}?\n {2}\}\)\);/);
  assert.ok(abilityBlock, "abilityColumns skal findes");
  // TASTE-tabel (ejer 4/12): evnerne står endnu tættere, i matrix-trinnet (px-0.5).
  assert.match(abilityBlock[0], /tight: "matrix"/, "de 15 evne-kolonner skal bruge matrix-gutteren, ikke compact (px-2)");
  assert.doesNotMatch(abilityBlock[0], /compact: true/);
});

test("Rating er kun tallet, og de to roller står i hver sin kolonne (#9447, ejer 17/12)", () => {
  assert.doesNotMatch(src, /WithBestRole/, "ingen rolletekst i Rating");
  assert.match(src, /overviewColumns = \[\n {4}nationColumn,\n {4}nameColumn,\n {4}ratingColumn,\n {4}bestRoleColumn,\n {4}\.\.\.\(estimateOn \? \[potentialColumn,[^\n]*\n {4}typeColumn,/,
    "Bedste rolle nu lige efter Rating, Naturlig rolle efter Potentiale");
  assert.match(src, /header: tTypes\("bestRole\.label"\)/);
});

test("Omdømme viser kun ordet og sorterer efter tallet (#9447, ejer 17/12)", () => {
  const fn = (src.match(/function ReputationValue\([\s\S]*?\n\}/) ?? [""])[0];
  assert.match(fn, /if \(bandKey\) return <span className="text-cz-2 whitespace-nowrap">\{t\(`squad\.\$\{bandKey\}`\)\}<\/span>;/);
  assert.doesNotMatch(fn, /uppercase/);
  assert.match(src, /sortKey: reputationOn \? "reputation" : "popularity"/);
});

test("forklaringen til Omdømme taler ikke om et tal, når kun ordet vises (#9447)", () => {
  assert.match(src, /"squad\.headers\.reputationWordTitle"/);
  const words = { en: /number/i, da: /tal/i, es: /número/i, fr: /chiffre/i, nl: /getal/i };
  for (const [lng, numberWord] of Object.entries(words)) {
    const team = JSON.parse(readFileSync(join(localesDir, lng, "team.json"), "utf8"));
    const title = team.squad.headers.reputationWordTitle;
    assert.ok(title, `${lng} mangler reputationWordTitle`);
    assert.doesNotMatch(title, numberWord, `${lng}: ${title}`);
  }
});

test("de naturlige roller står på én linje, når der er plads, ellers under hinanden (#9447, ejer 17/12)", () => {
  assert.match(
    src,
    /<RiderTypeBadge primaryType=\{r\.primary_type\} secondaryType=\{r\.secondary_type\} appearance="line" className="sm:whitespace-nowrap" \/>/,
    "almindelig tekst, begge roller på samme linje",
  );
  assert.match(src, /group-data-\[roles=stacked\]\/squad:inline group-data-\[two-lines\]\/table:inline">\s*<RiderTypeBadge [^>]*appearance="text" twoLines=\{standard\} className=\{`group-data-\[wrap=tight\]\/squad:whitespace-normal! /);
  // Er pladsen stadig knap (es, fr, nl ved 1440 px), bryder rollerne og kontrakten mellem ordene.
  assert.match(src, /const WRAP_WHEN_TIGHT = "sm:whitespace-nowrap group-data-\[wrap=tight\]\/squad:whitespace-normal";/);
  assert.match(src, /<span data-best-role="" className=\{`text-cz-2 \$\{WRAP_WHEN_TIGHT\}`\}>/);
  assert.match((src.match(/key: "contract",[\s\S]{0,1200}?\n {4}\},/) ?? [""])[0], /\$\{WRAP_WHEN_TIGHT\}/);
  assert.match((src.match(/key: "action",[\s\S]{0,1200}?\n {4}\},/) ?? [""])[0], /whitespace-normal \$\{WRAP_WHEN_TIGHT\}/, "knappen bryder også, før tabellen ruller");
  assert.match(src, /<div ref=\{rolesRef\} className="group\/squad">/);
});

// Ejer 25/7: "navnet er helligt" — typen hører hjemme i sin egen kolonne, som den
// gør alle andre steder i appen, ikke som en underlinje i navnecellen.
test("ryttertypen har sin EGEN kolonne i BEGGE tilstande (ejer 25/7)", () => {
  assert.match(src, /const typeColumn = \{[\s\S]{0,500}?key: "type"/, "typen skal være ÉN delt kolonne-definition");
  assert.match(src, /overviewColumns = \[[\s\S]*?\n {4}typeColumn,/, "overblik bruger samme definition");
});

test("potentiale vises uden kvalitativ TEKST-label nogen steder på holdsiden (#2888 punkt 1)", () => {
  const calls = [...src.matchAll(/<ScoutablePotentiale[^>]*>/g)].map((m) => m[0]);
  assert.ok(calls.length >= 2, "både trup-tabellen og handlings-modalen viser potentiale");
  for (const call of calls) {
    assert.match(
      call,
      /labelAsTitle/,
      `potentiale-teksten skal ligge i tooltip'en, ikke som synlig tekst: ${call}`,
    );
  }
});

// #4381 supersederer #2888 punkt 4 (den korte "S4"-form): ejeren oprettede
// issuet efter spillerfeedback om at Mit hold og Akademiet formulerer den
// SAMME kontraktlængde forskelligt ("Until season 5" ét sted, bart "S5" et
// andet). Akademiets ordlyd er referencen, og nøglen har samme tekst som
// academy.contractUntil, så de to flader ikke kan drive fra hinanden igen.
test("kontrakt-cellen skriver den fulde saeson-form som Akademiet (#4381)", () => {
  assert.match(src, /squad\.headers\.contractUntil/, "cellen skal skrive 'Until season 4' — samme ordlyd som Akademiet");
  assert.doesNotMatch(src, /squad\.headers\.contractShort/, "den korte S4-form er afloest");
});

// Ejer 25/7: navnecellen skal være ren, og mobil-folden reduceret til det der
// allerede er accepteret andre steder i appen. /riders folder nation + alder.
test("navnecellen har INGEN subline — heller ikke i evne-tilstanden", () => {
  const nameBlock = src.match(/const nameColumn = \{[\s\S]*?\n {2}\};/);
  assert.ok(nameBlock, "nameColumn skal findes");
  // Kommentarer strippes — "INGEN subline" i en kommentar er ikke en subline.
  const code = nameBlock[0].replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /subline/, "ryttertypen (eller andet støj) må ikke ligge under navnet");
});

test("telefonens linje 2 er flag, alder og Bedste rolle nu (#9447, ejer 17/12)", () => {
  const nation = (src.match(/const nationColumn = \{[\s\S]*?\n {2}\};/) ?? [""])[0];
  assert.match(nation, /fold: true/);
  assert.match(nation, /<SquadPhoneLine key="nation" code=\{r\.nationality_code\} age=\{getRiderAge\(r\.birthdate, seasonYear\)\} role=\{riderBestRole\(r\)\.role\} \/>/);
  // Alderen foldes ikke: så kan den vælges til, står i Fuld tabel og har gennemsnittet i sumlinjen.
  const age = (src.match(/key: "age",[\s\S]*?\n {4}\},/) ?? [""])[0];
  assert.doesNotMatch(age, /fold: true/);
  assert.match(age, /<span data-age=""/);

  // Rollen må ikke stå to steder: kolonnens celler bærer mærket, linjen skjuler sin rolle efter det.
  const line = readFileSync(new URL("../components/team/SquadPhoneLine.tsx", import.meta.url), "utf8");
  assert.match(src, /<span data-best-role=""/);
  assert.match(line, /group-has-\[\[data-best-role\]\]\/squad:hidden/);
  assert.match(line, /group-has-\[\[data-age\]\]\/squad:hidden/, "alderen må heller ikke stå to steder");
  assert.match(line, /riderTypes:types\.\$\{role\}/, "hele ordet, aldrig riderTypes.short");
  const contractBlock = src.match(/key: "contract",[\s\S]{0,1200}?\n {4}\},/);
  assert.ok(contractBlock, "kontrakt-kolonnen skal findes");
  assert.doesNotMatch(
    contractBlock[0],
    /fold: true/,
    "kontrakt foldes IKKE ind under navnet — den bliver i sin egen kolonne (ejer 25/7)",
  );
});

// #3097: squad-risiko-spærren (#2748) blokerer salg hvis kontraktudløb + pensions-
// risiko ved næste sæsonskifte tæller holdet under 8 sikre ryttere, men truppen
// viste ingen badge for hverken mekanisme — kun auktionskort/rytterprofil gjorde.
// Genbruger de EKSISTERENDE badge-helpers (retirementRiskBadgeKey allerede brugt
// der) + den nye contractExpiringBadgeKey, i stedet for at opfinde nyt badge-design.
test("badge-kolonnen viser retireRisk + contractExpiring — de to mekanismer squad-risk-spærren tæller (#3097)", () => {
  assert.match(src, /retirementRiskBadgeKey\(r, seasonYear\)/, "retireRisk-badget skal genbruges her, ikke kun på auktionskort/rytterprofil");
  assert.match(src, /contractExpiringBadgeKey\(r, activeSeasonNumber\)/, "kontrakt-udløb-badget skal vises, så manageren kan se HVEM der tæller mod de sikre 8");
  assert.match(src, /!r\.is_academy && retirementRiskBadgeKey/, "akademiryttere tæller ikke i guarden (is_academy=false-filter) — badget må ikke vises for dem");
  assert.match(src, /!r\.is_academy && contractExpiringBadgeKey/, "samme is_academy-udelukkelse for kontrakt-udløb-badget");
});

test("activeSeasonNumber udledes af seasonYear uden en ekstra fetch (#3097)", () => {
  assert.match(src, /seasonNumberFromReferenceYear\(seasonYear\)/, "sæson-nummeret til kontrakt-sammenligning skal udledes af det allerede-hentede referenceår");
});

test("rider.json har de nye badge-nøgler i BÅDE en og da (#3097)", () => {
  for (const lng of ["en", "da"]) {
    const riderJson = JSON.parse(readFileSync(join(localesDir, lng, "rider.json"), "utf8"));
    assert.equal(typeof riderJson?.badges?.contractExpiring, "string", `${lng}: badges.contractExpiring mangler`);
    assert.equal(typeof riderJson?.badges?.label?.contractExpiring, "string", `${lng}: badges.label.contractExpiring mangler`);
  }
});

test("team.json har de nye nøgler i BÅDE en og da", () => {
  for (const lng of ["en", "da"]) {
    const teamJson = JSON.parse(readFileSync(join(localesDir, lng, "team.json"), "utf8"));
    assert.equal(typeof teamJson?.squad?.headers?.rating, "string", `${lng}: squad.headers.rating mangler`);
    assert.equal(typeof teamJson?.squad?.headers?.ratingTitle, "string", `${lng}: squad.headers.ratingTitle mangler`);
    assert.equal(typeof teamJson?.squad?.headers?.contractUntil, "string", `${lng}: squad.headers.contractUntil mangler`);
    assert.equal(typeof teamJson?.squad?.mode?.overview, "string", `${lng}: squad.mode.overview mangler`);
    assert.equal(typeof teamJson?.squad?.mode?.abilities, "string", `${lng}: squad.mode.abilities mangler`);
    assert.equal(typeof teamJson?.squad?.count, "string", `${lng}: squad.count mangler`);
  }
});


test("kompakt trup-overblik viser Rating, Værdi og Status som standard (#7233)", () => {
  assert.match(src, /const mobileDefaults = tableMode === "abilities"\s*\?[^\r\n]*\s*:\s*\["rating", "value", "badges"\]/);
  assert.match(src, /key: "badges",[\s\S]{0,750}squadBadgeKey\(r\.squad\)/);
});

// #9447 (ejer 18/12): tal og enhed i sumlinjen står på én linje; kun i nødtrinnet
// data-sums="split" (useRolesFit) må enheden falde ned under tallet.
test("sumlinjen holder tal og enhed sammen og bryder kun i nødtrinnet", () => {
  assert.equal((src.match(/summaryKeep: true/g) ?? []).length, 3, "alder, værdi og løn");
  assert.match(src, /const SUM_ONE_LINE = "whitespace-nowrap group-data-\[sums=split\]\/squad:whitespace-normal";/);
  const fit = readFileSync(new URL("../components/team/useRolesFit.ts", import.meta.url), "utf8");
  assert.match(fit, /if \(box\.dataset\.wrap && tooWide\(\)\) box\.dataset\.sums = "split";/);
});
