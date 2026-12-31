import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Fælles data og handlinger for træningsfanerne.
const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, "TrainingPage.jsx"), "utf8");
const rosterSrc = readFileSync(join(__dirname, "../data/trainingData.ts"), "utf8"); // #8389: trup-opslaget bor i datalaget

test("#9173 F3: Dagens beslutning ser på det, rytteren træner i dag, som hans række gør", () => {
  assert.match(src, /condition: \(id\) => conditionToday\(condition\[id\] \?\? \{\}, choiceFor\(id\), forecastFor\(id\)\),/);
});

test("#9173 F3: en ændret træthedsgrænse henter dagens og ugens prognose igen, så ordet om skaderisiko følger den", () => {
  assert.match(src, /const reloadDays = useCallback\(\(\) => \{ reloadWeek\(\); reloadForecast\(\); \}, \[reloadWeek, reloadForecast\]\);/);
  assert.match(src, /useFatigueRules\(\{ onChanged: reloadDays \}\)/);
});

test("#1480.1 roster-query henter ryttertype-kolonnerne", () => {
  assert.match(
    rosterSrc,
    /\.select\(`id, firstname, lastname, birthdate, nationality_code, contract_end_season, primary_type, secondary_type, is_academy, squad, \$\{ABILITY_SELECT\}`\)/,
    "querien skal hente primary_type/secondary_type så typen kan vises, + is_academy (#3300)"
      + " + squad (#5763: U23/JR-mærket i træningstabellen, ALDRIG alder alene)"
      + " + evne-kolonnerne via det delte ABILITY_SELECT-embed (#3709 trin 1: kvitteringens 'nu'-tal)"
      + " + birthdate (#3721 Development-fanen, #3815 roster-tabellens alders-kolonne)"
      + " + contract_end_season (#3761: Status-cellens contractExpiring-badge)"
      + " + nationality_code (#7627: flaget i XP-rapportens navnecelle)",
  );
  // #3709 trin 1: evnerne skal fladtgøres med den DELTE helper, ikke håndrulles,
  // så embed-formen (array vs objekt) håndteres ét sted.
  assert.match(rosterSrc, /import \{ ABILITY_SELECT, flattenAbilities \} from "\.\.\/lib\/abilities\.js"/);
  assert.match(rosterSrc, /\.map\(flattenAbilities\)/);
});

test("#8389 en ændret gruppe eller et ændret program henter plan, dagens og ugens prognose igen", () => {
  assert.match(src, /const refreshPlan = useCallback\(async \(\) => \{ await refreshTraining\(\); reloadWeek\(\); \}/);
  assert.match(src, /useTrainingPrograms\(\{ onChanged: refreshPlan \}\)/);
  assert.match(src, /useTrainingGroups\(\{ onChanged: refreshPlan \}\)/);
  assert.match(src, /reloadForecast\(\); \}, \[[^\]]*training\.readAt\]/, "også når svaret har samme indhold som før");
});

// #3300/#3761: akademi-status, kontraktudløb og pensionsrisiko vises via den
// delte RiderBadges-recipe (samme nøgler som TeamPage), ikke håndrullet markup.
// Akademiryttere undtages fra de to risiko-badges (squad-risk-spærren #2748
// tæller kun senior-ryttere). #6030: D-047-roster-rækkens Status-kolonne er
// slettet med flaget training_mobile_table; badgerne står i rytterkortet.
test("#3300/#3761 rytterkortet viser akademi, kontraktudløb og pensionsrisiko via de delte helpers", () => {
  assert.match(src, /import RiderBadges from "\.\.\/components\/rider\/RiderBadges\.jsx"/);
  assert.match(
    src,
    /import \{ ageForSeason, retirementRiskBadgeKey, contractExpiringBadgeKey, seasonNumberFromReferenceYear \} from "\.\.\/lib\/riderAge\.js"/,
    "badge-nøglerne skal komme fra den delte riderAge.js, ikke genberegnes lokalt",
  );
  assert.match(
    src,
    /const activeSeasonNumber = seasonNumberFromReferenceYear\(seasonYear\);/,
    "contract_end_season er et sæson-NUMMER — nummeret udledes af det allerede hentede referenceår, ingen ekstra kald",
  );
  assert.match(
    src,
    /<RiderBadges badges=\{\[\s*rider\.is_academy && "academy",\s*!rider\.is_academy && retirementRiskBadgeKey\(rider, seasonYear\),\s*!rider\.is_academy && contractExpiringBadgeKey\(rider, activeSeasonNumber\),/,
  );
});

test("#1480.1 rytterens type vises fra primary_type/secondary_type", () => {
  assert.match(src, /function riderTypeLine\(rider\) \{/);
  assert.match(src, /tTypes\(`types\.\$\{rider\.primary_type\}`\)/);
});

// #1894 variant 1: hint under fokus-dropdown for ryttere UDEN plan — viser hvilket
// fokus assistenten rent faktisk træner dem med (backend-leveret smartDefaultFocus,
// ingen frontend-dublet af type→fokus-reglen).
// #3721: fokus-knappen (og dermed hint-betingelsen) er ekstraheret til den
// delte FocusOpenButton-komponent (genbrugt af Development-fanen) — betingelsen
// bruger nu den generiske `smartFocus`-prop i stedet for det inlinede
// `smartDefaultFocus[rider.id]`-udtryk, men VÆRDIEN kommer stadig UÆNDRET fra
// smartDefaultFocus ved kaldestedet (samme guard, kun flyttet).
test("#1894.1 smart-fokus-hint vises for ryttere uden plan, kun fra backend-leveret data", () => {
  assert.match(src, /smartDefaultFocus/, "skal bruge useTraining's smartDefaultFocus-map");
  assert.match(src, /t\("smartFocusHint"/);
  assert.match(src, /!plan\?\.focus\s*&&\s*smartFocus/, "hint kun uden aktiv plan (FocusOpenButton-props)");
  assert.match(src, /smartFocus=\{smartDefaultFocus\[rider\.id\]\}/, "roster-rækken skal sende smartDefaultFocus[rider.id] uændret ind i FocusOpenButton");
});

test("#9173 ID-43 og ID-45: rytterkortet og Udvikling følger samme regel som rækken på I dag", () => {
  assert.match(src, /onChangeDay=\{todayOff\(riderId\) \? null : /, "slukket: ingen knap på kortet");
  assert.match(src, /onOpen=\{todayOff\(rider\.id\) \? null : /, "slukket: ingen knap under Udvikling");
  assert.match(src, /<DevelopmentXpSwitch [^>]*focusOff=\{todayOff\}/, "slukket: heller ingen knap på Udvikling med XP");
  assert.match(src, /const todayOff = \(riderId\) => onProgram\(riderId\) && \(todayChoices\.enabled === false \|\| runGate\.trainedToday\);/, "trænet i dag er også slukket");
  assert.match(src, /changeDisabled=\{[^}]*todayWaits\(riderId\)/, "knappen venter, til siden ved, om valget kan gemmes");
  assert.match(src, /onSave=\{handleFocusPanelSave\}/, "valgpanelet gemmer gennem samme vej");
});

// ── #3709 trin 1: kvitteringen pr. evne ───────────────────────────────────────
test("#3709 kvitteringen viser fremgang pr. evne i fokusset via den delte helper", () => {
  assert.match(src, /focusAbilityReceipt\(dayPlanFor\(riderId\)\?\.focus, \{/, "rækkerne skal komme fra den delte helper, for den dag rytteren faktisk træner (#9173)");
  assert.match(src, /seasonAbilityGains\(history\.seasonRuns, r\.id, history\.seasonStart\)/,
    "sæson-point skal filtreres på den AKTIVE sæsons start, ikke bare 30 dage");
});

// De tre loft-tekster er slettet: de lovede spilleren at en evne aldrig steg
// igen. Det var sandt under den gamle model og bliver usandt under den nye
// (#3649/#3659 spec §5.3). Guarden holder dem ude af begge flader.
test("#3709 de tre loft-tekster er væk fra trænings-fladen", () => {
  for (const key of ["focusOptionCapped", "focusCappedTitle", "focusPartiallyCappedTitle", "focusCapped", "focusPartiallyCapped"]) {
    assert.doesNotMatch(src, new RegExp(`t\\("${key}"`), `${key} skal være slettet, ikke bare skjult`);
  }
});

// ── #4699: assistent-panelets to accept-stier ────────────────────────────────
// Begge stier skrev gennem smart-bulk, som springer ryttere med managerens egen
// plan over server-side. Panelet tilbød dem alligevel, så et fuldt planlagt hold
// fik "Updated 0 riders" på både enkelt-markering og "Accept all". Guarden
// pinner at BEGGE stier går gennem det acceptable sæt fra den delte helper.
test("#4699 begge accept-stier sender kun de ryttere serveren kan skrive", () => {
  assert.match(
    src,
    /import \{[^}]*acceptableSuggestionIds[^}]*acceptableSelectionIds[^}]*\} from "\.\.\/lib\/assistantTrainingSuggestions\.js"/,
    "begge accept-helpers skal komme fra den delte, unit-testede lib-fil",
  );
  assert.match(
    src,
    /assistantAcceptableIds = useMemo\(\s*\(\) => new Set\(acceptableSuggestionIds\(assistantVisibleRows\)\)/,
    "det acceptable sæt skal udledes af de SYNLIGE rækker",
  );
  // "Accept all" må ikke længere sende hele visningen.
  assert.match(src, /applyAssistantSuggestions\(\[\.\.\.assistantAcceptableIds\]\)/,
    "'Accept all' skal sende det acceptable sæt");
  assert.doesNotMatch(src, /applyAssistantSuggestions\(assistantVisibleRows\.map\(/,
    "'Accept all' må ikke sende hele visningen igen");
  // Enkelt-markeringen beskæres af samme kilde.
  assert.match(src, /applyAssistantSuggestions\(acceptableSelectionIds\(assistantSelected, assistantVisibleRows\)\)/,
    "'Accept selected' skal beskæres til det acceptable");
  assert.doesNotMatch(src, /applyAssistantSuggestions\(\[\.\.\.assistantSelected\]\)/,
    "'Accept selected' må ikke sende et ubeskåret valg igen");
  // En række serveren springer over må ikke kunne markeres.
  assert.match(src, /if \(!assistantAcceptableIds\.has\(riderId\)\) return;/,
    "toggleAssistantSelect skal afvise en uacceptabel rytter");
  assert.match(src, /acceptableCount=\{assistantAcceptableIds\.size\}/,
    "panelet skal kende antallet, så knappen kan slås fra i stedet for at skrive 0 rækker");
});
