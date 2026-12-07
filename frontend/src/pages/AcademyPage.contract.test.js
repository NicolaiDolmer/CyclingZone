import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #2796 — Akademi-siden havde INGEN test (til forskel fra RidersPage's fire),
// så kolonne- og payload-kontrakten var ubeskyttet: et felt kunne falde ud af
// backend-selecten og efterlade tomme celler uden at noget fejlede.
//
// Testene her er kilde-tekst-assertions (samme mønster som TeamPage.fields.test.js
// og RidersPage.columns.test.js) — de kræver ingen React-render, men fanger
// præcis de regressioner der ellers kun ses med øjnene i prod.

const __dirname = dirname(fileURLToPath(import.meta.url));
const pageSource = readFileSync(join(__dirname, "AcademyPage.jsx"), "utf8");
// #8081/#9235: udgave A er den eneste side; opbygningen bor i AcademyV2.tsx.
const v2Source = readFileSync(join(__dirname, "..", "components", "academy-v2", "AcademyV2.tsx"), "utf8");
const apiSource = readFileSync(
  join(__dirname, "..", "..", "..", "backend", "routes", "api.js"),
  "utf8",
);

// Backend-selecten der føder akademi-rosteret. Isolér den ved at klippe
// /academy/me-handleren ud, så vi ikke matcher en tilfældig anden riders-select.
const academyMeBlock = (() => {
  const start = apiSource.indexOf('router.get("/academy/me"');
  assert.ok(start > 0, "kunne ikke finde GET /academy/me i backend/routes/api.js");
  const end = apiSource.indexOf('router.get("/academy/pnl"', start);
  assert.ok(end > start, "kunne ikke finde slutningen af /academy/me-handleren");
  return apiSource.slice(start, end);
})();

test("/academy/me's backend-select bærer rytterfelterne (#2796)", () => {
  // #6155: akademisidens egen rytterliste er væk, men /academy/me sender stadig
  // rosteret (useAcademy deles med rytterprofilens "Move squad"), så felterne
  // skal fortsat være med.
  for (const field of [
    "primary_type",
    "secondary_type",
    "market_value",
    "current_production_value",
    "contract_end_season",
    "nationality_code",
  ]) {
    assert.match(
      academyMeBlock,
      new RegExp(`\\b${field}\\b`),
      `/academy/me mangler '${field}' — akademi-rosteret renderer det`,
    );
  }
});

test("intake-payloaden bærer pris og udløbsfrist (#2796)", () => {
  // Signér er et irreversibelt køb: prisen SKAL være kendt før klikket, og
  // tilbuddet udløber efter intakeOfferExpiryDaysFor(source) (#5844).
  assert.match(academyMeBlock, /signingFee/, "/academy/me sender ikke signingFee");
  assert.match(academyMeBlock, /expiresAt/, "/academy/me sender ikke expiresAt");
  assert.match(
    academyMeBlock,
    /intakeOfferExpiryDaysFor\(/,
    "udløbsdatoen skal udledes af intakeOfferExpiryDaysFor (SSOT i academyIntakeSource.js: 7 dage, bestyrelsens gave 14, #5844), ikke af et hardkodet tal",
  );
  assert.match(
    academyMeBlock,
    /ACADEMY\.SIGNING_FEE_RATE/,
    "signeringsprisen skal bruge ACADEMY.SIGNING_FEE_RATE — samme sats som selve debiteringen",
  );
});

test("#6155: intet akademihold, akademisiden peger på U23- og Juniorsiden med antal/plads", () => {
  // Ejer 4/10 + 9/11 (#7932): en rytter hører kun til senior, U23 eller junior.
  // Akademiets egen rytterliste (DataTable + Promovér/Fyr) er fjernet; flyt og
  // fyring sker på rytterprofilen som for alle andre ryttere.
  for (const gone of [/\bDataTable\b/, /useTableSort/, /rosterColumns/, /rosterPotentialSort/, /rosterHeading/,
    /emptyRoster/, /AcademyTransferConfirmModal/, /AcademyReleaseConfirmModal/, /AcademyPrognosisCell/]) {
    assert.doesNotMatch(pageSource, gone, `${gone} hører til den fjernede rytterliste`);
  }
  // Udgave A viser antal/plads pr. ungdomstrup i overblikket (squadCapRows), ikke en egen rytterliste.
  assert.match(v2Source, /squadCapRows\(squadCounts\)/);
  assert.match(v2Source, /t\("squadLinks\.count", \{ used: row\.used, max: row\.max \}\)/, "antal/plads pr. trup");
  for (const comp of ["NationCell", "RiderTypeBadge"]) {
    assert.match(
      pageSource,
      new RegExp(`\\b${comp}\\b`),
      `AcademyPage skal bruge den delte ${comp} i stedet for en hånd-rullet variant`,
    );
  }
});

test("AcademyPage formaterer beløb locale-bevidst (#2796)", () => {
  assert.doesNotMatch(
    pageSource,
    // Kun det egentlige kald — kommentaren ovenfor i AcademyPage.jsx forklarer
    // netop denne fejl og må gerne nævne den ved navn.
    /new\s+Intl\.NumberFormat\(\s*["']en-US["']/,
    'løn-kolonnen hardkodede en-US, så en dansk bruger så to talformater på samme skærm — brug formatNumber',
  );
  assert.match(pageSource, /formatNumber/, "beløb skal formateres med den locale-bevidste formatNumber");
});

test("AcademyPage skelner backend-fejl fra slukket flag (#2796)", () => {
  // En 500'er efterlod enabled=false og ramte "kommer snart"-grenen, så
  // spilleren fik at vide at akademiet ikke fandtes endnu.
  assert.match(pageSource, /if \(error\)/, "AcademyPage skal have en egen fejl-gren før !enabled-grenen");
  assert.ok(
    pageSource.indexOf("if (error)") < pageSource.indexOf("if (!enabled)"),
    "fejl-grenen skal komme FØR !enabled-grenen, ellers vises 'kommer snart' ved en backend-fejl",
  );
});

test("#6155: fuld juniortrup spærrer ikke, når U23 har plads; kortet siger hvor han kommer hen", () => {
  // #8605: the senior landing counts like the signing (reserved auction places), falling back to seniorCount.
  assert.match(pageSource, /const landing = academyLandingSquad\(targetSquad, ageForSeason\(rider\.birthdate, seasonYear\), squadCounts,\s*seniorLanding \?\? \{ used: seniorCount, max: seniorMax \}\);/);
  assert.match(pageSource, /const isFull = landing\.full \|\| clubFull;/, "spærringen afgøres af ALLE mulige trupper, ikke kun aldersplaceringen");
  // #8081/#7932: kortet siger altid hvilken trup han lander på (også U23, når juniortruppen er fuld).
  assert.match(pageSource, /\{!clubFull && landing\.squad && \(\s*<p[^>]*data-testid="intake-lands-on">/);
  assert.match(pageSource, /t\("academyV2:v2\.landsOn"/);
  assert.match(pageSource, /blockedBoth \? t\("fullNoteBoth"\)/);
});

test("intake-kandidat-navnet linker ALDRIG til rytterprofilen (#3142)", () => {
  // #3142: en 'offered' academy_intake-kandidat er bevidst skjult for den
  // almindelige rytter-DB via RLS (database/2026-06-22-hide-intake-riders-from-db.sql,
  // #1743) — is_offered_intake_rider() gør /riders/:id "rytter ikke fundet" for
  // NETOP denne rytter, uanset hvilket hold der klikker. Et RiderLink her ville
  // derfor altid være en dødsende. Isolér intake-kortet (renderIntakeCard) og
  // assertér at det ikke bruger RiderLink.
  const start = pageSource.indexOf("const renderIntakeCard");
  assert.ok(start > 0, "kunne ikke finde renderIntakeCard i AcademyPage.jsx");
  const end = pageSource.indexOf("<AcademyV2", start);
  assert.ok(end > start, "kunne ikke finde slutningen af intake-kortet");
  const intakeSection = pageSource.slice(start, end);
  assert.doesNotMatch(
    intakeSection,
    /<RiderLink\b/,
    "intake-kandidatkortet må ikke linke til /riders/:id — profilen er RLS-skjult for 'offered'-kandidater og giver altid 'rider not found'",
  );
});

// #4618-kortet ("Youth squads", Coming soon) og trup-linkene hørte til den gamle side og er
// fjernet med den (#9235). Udgave A har hverken kortet eller en egen rytterliste.
test("#9235: den gamle side er væk; AcademyPage renderer kun udgave A", () => {
  for (const gone of [/useAcademyPageV2Flag/, /pageV2/, /youthSquadPagesOn/, /youthSquads\./, /AcademyPnl/,
    /academy-squad-links/, /academy-squad-caps/, /landsOnU23/, /showLanding/]) {
    assert.doesNotMatch(pageSource, gone, `${gone} hørte til den gamle side`);
  }
  assert.match(pageSource, /return \(\s*\/\/[^\n]*\n[^\n]*\n\s*<I18nReadyGate ns="academyV2">\s*<AcademyV2\b/);
  // Fejl- og slukket-grenen står stadig foran udgave A.
  assert.ok(pageSource.indexOf("if (!enabled)") < pageSource.indexOf("<AcademyV2"));
});

// #5844 (ejer 28/9): potentiale vises som TAL i akademiet, aldrig som stjerner.
test("akademi-siden viser aldrig stjerner på intake-kort (#5844)", () => {
  assert.doesNotMatch(pageSource, /PotentialeStars/, "AcademyPage må ikke importere/rendere PotentialeStars");
  assert.match(pageSource, /potentialPending/, "manglende bånd skal vise en tekst, ikke et stjerne-fallback");
});

test("hent-knappen vises uanset åbne tilbud, og 'provisional value' kun på pull-kandidater (#6155)", () => {
  const cardIdx = v2Source.indexOf('t("intakePull.pullBtn")');
  assert.ok(cardIdx > 0, "hent-knappen findes");
  const before = v2Source.slice(Math.max(0, cardIdx - 900), cardIdx);
  assert.match(v2Source, /const pullOpen = intakePull\.enabled && !intakePull\.pulledThisWeek;/);
  assert.match(before, /\{pullOpen && \(/);
  assert.doesNotMatch(before, /regularIntake\.length === 0 && pullOpen/);
  assert.match(pageSource, /isPull \? t\("intakePull\.provisionalValue"\) : t\("colValue"\)/);
  assert.match(pageSource, /isPull && \(\s*<p[^>]*>\{t\("intakePull\.valuationNote"\)\}/);
});

// #6666 Optag 2.0 (ejer-beslutninger 15/10).
const localesDir = join(__dirname, "..", "..", "public", "locales");
const academyLocale = (lng) => JSON.parse(readFileSync(join(localesDir, lng, "academy.json"), "utf8"));
// #8081: udgave A's tekster ligger i det route-gatede navnerum academyV2 (perf-gaten: academy hentes ved første indlæsning).
const academyV2Locale = (lng) => JSON.parse(readFileSync(join(localesDir, lng, "academyV2.json"), "utf8"));

test("hent-knappen siger aldrig 'scout' (#6666 punkt 3)", () => {
  assert.equal(academyLocale("en").intakePull.pullBtn, "Bring in this week's intake");
  assert.equal(academyLocale("da").intakePull.pullBtn, "Hent ugens kandidater");
  for (const lng of ["en", "da"]) {
    const pull = JSON.stringify(academyLocale(lng).intakePull);
    assert.doesNotMatch(pull, /scout/i, `${lng}: intakePull-teksterne må ikke love scouting`);
  }
});

test("hentede kandidater viser 'Learned through training and racing', og backend maskerer båndet (#6666 punkt 1)", () => {
  assert.match(pageSource, /item\.potentialLearned && \(/);
  assert.match(pageSource, /t\("potentialLearned"\)/);
  assert.equal(academyLocale("en").potentialLearned, "Learned through training and racing");
  // Maskeringen sker i backend, bag samme flag som pull-optaget.
  assert.match(academyMeBlock, /intakePullEnabled\s*\?\s*await buildIntake2View\(/);
  assert.match(academyMeBlock, /intake: intake2\?\.intake \?\? intake/);
});

test("hentede kandidater viser nuværende evner, som SSOT og copy lover (#6666 punkt 1, Codex-fund)", () => {
  // Copy'en lover "age, nationality, type and current abilities"; kortet skal holde det.
  assert.match(academyLocale("en").intakePull.description, /current abilities/);
  assert.match(pageSource, /const abilitiesNow = isPull \? pullCandidateAbilities\(item\) : null;/);
  assert.match(pageSource, /data-testid="intake-abilities-now"/);
  assert.match(pageSource, /t\("intakePull\.abilitiesNow"\)/);
  assert.equal(academyLocale("en").intakePull.abilitiesNow, "Abilities now");
  assert.equal(academyLocale("da").intakePull.abilitiesNow, "Evner nu");
  // Tabulære tal på al numerik (TASTE).
  assert.match(pageSource, /font-data text-3xs tabular-nums/);
});

test("#6155: teksterne antyder ingen akademitrup; EN og DA har samme nye nøgler, ingen em-dash", () => {
  const en = academyLocale("en");
  const da = academyLocale("da");
  for (const [lng, json] of [["en", en], ["da", da]]) {
    for (const key of ["rosterHeading", "emptyRoster", "emptyRosterTitle"]) {
      assert.equal(json[key], undefined, `${lng}: ${key} hører til den fjernede rytterliste`);
    }
    // #9235: den gamle sides nøgler (pnl, landsOnU23, squadLinks-rækkerne, youthSquads) er fjernet med siden.
    for (const gone of ["pnl", "landsOnU23", "youthSquads", "slotsU23", "slotsJunior", "intakeHeading"]) {
      assert.equal(json[gone], undefined, `${lng}: ${gone} hørte til den gamle side`);
    }
    for (const text of [json.subtitle, json.fullNoteBoth, json.fullTooltipBoth, ...Object.values(json.squadLinks)]) {
      assert.equal(typeof text, "string", `${lng}: en ny tekst mangler`);
      assert.doesNotMatch(text, /—/, `${lng}: ingen em-dash ("${text}")`);
      assert.doesNotMatch(text, /academy roster|akademihold|in your academy|i akademiet|\bloft\b/i, `${lng}: "${text}" antyder en akademitrup`);
    }
  }
  assert.deepEqual(Object.keys(en.squadLinks), Object.keys(da.squadLinks));
});

test("profil-fanen vises kun med en profil og kortet har ingen guld-knap (#6666 punkt 4-5)", () => {
  assert.match(v2Source, /const showProfileTab = Boolean\(academyProfile\);/);
  const card = readFileSync(join(__dirname, "..", "components", "AcademyProfileCard.tsx"), "utf8");
  assert.doesNotMatch(card, /variant="primary"/, "sidens eneste guld er hent-knappen (TASTE: ét guld pr. view)");
  assert.match(apiSource, /router\.put\("\/academy\/profile"/);
});

// #8081 (ejervalg 16/11): udgave A. Permanent siden #9235 (ejer 7/12).
test("#8081: udgave A tegner kortet fra siden og har regnskabet som fane", () => {
  // Udgave A står bag en ready-gate for det lazy navnerum academyV2 (perf-gaten).
  assert.match(pageSource, /<I18nReadyGate ns="academyV2">\s*<AcademyV2\b/);
  assert.match(v2Source, /regularIntake\.map\(\(item\) => renderIntakeCard\(item\)\)/);
  assert.match(v2Source, /giftIntake\.map\(\(item\) => renderIntakeCard\(item\)\)/);
  // #8060 (ejervalg 16/11, godkendt 17/11): regnskabet er en fane; det gamle AcademyPnl er fjernet (#9235).
  assert.match(v2Source, /<Tab value="ledger">/);
  assert.match(v2Source, /<TabPanel value="ledger">\s*<AcademyLedgerTab \/>/);
  assert.doesNotMatch(v2Source, /footer/);
});

test("#8081: udgave A har ét guld, ingen saldo i sidehovedet (A2) og de rigtige trupgrænser", () => {
  assert.equal((v2Source.match(/variant="primary"/g) || []).length, 1, "kun hent-knappen er guld");
  assert.doesNotMatch(v2Source, /t\("balance"/, "A2: saldoen står allerede i sidebjælken");
  assert.match(v2Source, /squadCapRows\(squadCounts\)/, "#7932: lofterne fra squadCaps.ts (spejl af backend SQUAD_CAPS)");
  assert.doesNotMatch(v2Source, /\b30\b|\b60\b/, "ingen 30/30/30 eller 60 (ikke besluttet bygget)");
  assert.doesNotMatch(v2Source, /text-cz-3/, "A3/A4: hjælpelinjer i --text-2");
});

// #8081 opfølgning 16/11 aften: skitse A's "Kom via", fordelingen pr. alder og to TASTE-rettelser.
const v2Dir = join(__dirname, "..", "components", "academy-v2");
const talentSource = readFileSync(join(v2Dir, "TalentTable.tsx"), "utf8");
const ageFieldSource = readFileSync(join(v2Dir, "AgeFocusField.tsx"), "utf8");
const originsSource = readFileSync(join(v2Dir, "useTalentOrigins.ts"), "utf8");
const dataTableSource = readFileSync(join(__dirname, "..", "components", "ui", "DataTable.jsx"), "utf8");

test("#8081: en fuld trup står i neutral tekst med ordet Fuld, ingen advarselsfarve (TASTE: ét guld/én farve)", () => {
  assert.doesNotMatch(v2Source, /text-cz-warning|text-cz-accent|text-cz-gold/, "overblikkets tal står neutralt");
  assert.match(v2Source, /row\.full && <span className="[^"]*text-cz-2[^"]*">\{t\("academyV2:v2\.stats\.full"\)\}/);
  assert.equal(academyV2Locale("en").v2.stats.full, "Full");
  assert.equal(academyV2Locale("da").v2.stats.full, "Fuld");
});

test("#8081: talenttabellens mobil-chips er firkantede (5px), kun på akademiet", () => {
  // Kun akademiets wrapper gør pillerne firkantede; den delte DataTable er uændret (første indlæsning).
  assert.match(talentSource, /data-testid="academy-v2-talents" className="\[&_\.rounded-cz-pill\]:rounded-cz"/);
  assert.doesNotMatch(dataTableSource, /squareChips/);
  assert.match(dataTableSource, /rounded-cz-pill/);
});

test("#8081 (ejer 16/11): Dine talenter viser kun egen avl; oprindelsen læses read-only og pagineret", () => {
  // Listen filtreres til akademi-tilbud, så "Kom via" (altid samme ord) er fjernet fra tabellen.
  assert.doesNotMatch(talentSource, /key: "via"|colVia|_via/);
  assert.match(v2Source, /useTalentOrigins\(/);
  assert.match(v2Source, /ownAcademyTalents\(roster, origins\)/);
  assert.match(v2Source, /<TalentTable roster=\{ownTalents\}/);
  assert.equal((originsSource.match(/fetchAllRows\(/g) || []).length, 2, "begge hentninger er pagineret");
  assert.equal((originsSource.match(/\.order\("id"\)\) as Promise/g) || []).length, 2, "stabil orden pr. side");
  assert.match(originsSource, /\.from\("academy_intake"\)[\s\S]*?\.eq\("status", "signed"\)/);
  assert.match(originsSource, /\.from\("auctions"\)[\s\S]*?\.eq\("is_youth", true\)[\s\S]*?\.eq\("current_bidder_id", teamId\)/);
  assert.doesNotMatch(originsSource, /\.(insert|update|upsert|delete|rpc)\(/, "kun læsning");
  assert.equal(academyV2Locale("da").v2.talents.colVia, undefined);
});

test("#6944: viser det virksomme aldersvalg uden en skønnet fordeling", () => {
  assert.match(v2Source, /ageFocus\.state\?\.unlocked/);
  assert.match(v2Source, /v2\.tabs\.profileAndAge/);
  assert.match(ageFieldSource, /<Segmented/);
  assert.doesNotMatch(ageFieldSource, /ageFocusDistribution|distributionLabel/);
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    assert.ok(academyV2Locale(lng).v2.age.intro);
    assert.doesNotMatch(academyV2Locale(lng).v2.age.intro, /\d|%|—/);
  }
});

test("#8081 (Codex-fund): en fejlet genhentning efter et gemt valg viser ikke 'intet blev ændret'", () => {
  const hook = readFileSync(join(v2Dir, "useAcademyAgeFocus.ts"), "utf8");
  assert.match(hook, /const refreshed = await load\(\{ keepOnFailure: true \}\);/);
  assert.match(hook, /\} else if \(!keepOnFailure\) \{\s*setError\(true\);/);
});

test("#8081: v2-teksterne findes på alle fem sprog med samme nøgler og uden em-dash", () => {
  const flat = (obj, prefix = "") => Object.entries(obj).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]]));
  const en = flat(academyV2Locale("en").v2).map(([k]) => k).sort();
  for (const lng of ["da", "es", "fr", "nl"]) {
    assert.deepEqual(flat(academyV2Locale(lng).v2).map(([k]) => k).sort(), en, `${lng}: v2-nøglerne afviger fra en`);
  }
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    for (const [key, text] of flat(academyV2Locale(lng).v2)) assert.doesNotMatch(String(text), /—/, `${lng}: em-dash i v2.${key}`);
  }
  assert.equal(academyV2Locale("en").v2.tabs.talents, "Your talents");
  assert.equal(academyV2Locale("da").v2.tabs.profile, "Profil");
  assert.equal(academyV2Locale("en").v2.tabs.profile, "Profile");
  for (const [lng, label] of Object.entries({
    da: "Nationalitet", en: "Nationality", es: "Nacionalidad", fr: "Nationalité", nl: "Nationaliteit",
  })) {
    assert.equal(academyV2Locale(lng).v2.talents.colNation, label);
  }
  // academy.json må ikke længere bære v2 (det ville igen veje på første indlæsning).
  for (const lng of ["en", "da", "es", "fr", "nl"]) assert.equal(academyLocale(lng).v2, undefined, `${lng}: v2 ligger stadig i academy.json`);
});

// #8543: intake-kortet viser potentialView (tal + sikkerhedsord) når kontakten er tændt; intervallet kun uden.
test("intake-kortet læser potentialView og viser intervallet kun uden (#8543)", () => {
  assert.match(pageSource, /potentialViewOf\(item\)/);
  assert.match(pageSource, /<PotentialEstimate view=\{potentialView\} \/>/);
  assert.match(pageSource, /!item\.potentialLearned && potentialView && \(/);
  assert.match(pageSource, /!item\.potentialLearned && !potentialView && \(item\.potentialBand \|\| potential\)/);
});
