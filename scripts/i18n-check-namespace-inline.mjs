#!/usr/bin/env node
// i18n namespace-inline guard — Refs #470.
//
// Verificér at hvert namespace brugt af `useTranslation(...)` på authenticated
// pages er INLINET som resource i frontend/src/i18n/index.js. Hvis ikke,
// fejler med exit-code 1 — namespacet ville ellers lazy-loades via HttpBackend
// efter first paint, og med `useSuspense: false` render komponenten med raw
// keys ("dashboard:stats.balance") indtil HTTP-load er færdig.
//
// Det er nøjagtigt symptomet brugeren ramte 2026-05-17 på Dashboard
// (dashboard + banners ns ikke inlinet) — se
// `.claude/learnings/2026-05-17-i18n-namespace-inline-missing.md`.
//
// Brug:
//   node scripts/i18n-check-namespace-inline.mjs
//
// CI: .github/workflows/i18n-check.yml

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SRC_DIR = join(ROOT, "frontend", "src");
const I18N_INDEX = join(SRC_DIR, "i18n", "index.js");

// Namespaces vi ikke kræver inlined — typisk fordi de KUN bruges af pages
// der naturligt allerede har en loading-state (admin-tools bag spinner) eller
// af komponenter der ikke render på first paint. Tilføj med begrundelse.
const INLINE_EXEMPT = new Set([
  // #2849 bølge 4: sjældent besøgte content-sider hvor namespacet lazy-loades
  // via HttpBackend og SELVE SIDEN gater render på useTranslation's `ready`-flag
  // bag PageLoader (ingen raw keys på first paint — kravet er opfyldt af gaten,
  // ikke af inlining). help.json alene var 121 KB raw pr. sprog (~29% af
  // index-chunkens rå vægt) — splittet er bundle-budgettets strukturelle fix.
  // Tilføjer du et namespace her, SKAL forbruger-siden have en ready-gate.
  "help", // kun HelpPage.jsx — ready-gate + PageLoader
  "rules", // kun RulesPage.jsx — ready-gate + PageLoader
  "patchnotes", // kun PatchNotesPage.jsx — ready indgår i eksisterende PageLoader-gate
  "privacy", // #4733/#413: kun PrivacyPolicyPage.jsx (begge ruter) — ready-gate + PageLoader

  // #3697: rod-årsagen bag 26 budget-hævninger. Alle namespaces herunder har
  // deres ENESTE forbrugere bag en lazy route (React.lazy i App.jsx) hvor
  // fladen gater render på `ready` bag PageLoader/skeleton. locale-JSON'en
  // ligger allerede statisk i dist/locales/, så det her fjerner ren JS-vægt
  // fra language-chunken uden at lægge ny payload på brugeren.
  // Tilføjer du et namespace her, SKAL forbruger-fladen have en ready-gate —
  // ellers renderer den rå nøgler på first paint (useSuspense: false).
  "board", // BoardPage (ready-gate) + DashboardPage (kort-niveau ready-gate)
  "founder", // FounderSupporterPage — ready-gate + PageLoader
  "planner", // SeasonPlannerPage (tab i PlanningHubPage) — ready-gate
  "profile", // ProfilePage — ready-gate
  "achievements", // ManagerProfilePage — ready-gate
  "seasonEnd", // SeasonEndPage + SeasonExperiencePreviewPage — ready-gate
  "seasonChange", // #9785 SeasonChangePage — I18nReadyGate i App.jsx
  "scouting", // ScoutingCentralPage — ready-gate
  "roadmap", // RoadmapPage — ready-gate
  "survey", // SurveyPage (#4943) — ready-gate
  "admin", // RacePointsAdminSection (AdminDataTab) — ready-gate
  "notifications", // NotificationsPage — ready-gate
  "activity", // ActivityPage (tab i NotificationsPage) — ready-gate
  "messages", // #3200 MessagesPanel (tab i NotificationsPage) + MessageManagerButton — I18nReadyGate
  "forum", // ForumPage + ForumPostPage — ready-gate
  "results", // ResultaterPage — ready-gate
  "calendar", // CalendarPage (tab i PlanningHubPage) — ready-gate
  "academyV2", // #8081 udgave A af AcademyPage (permanent siden #9235) — I18nReadyGate i AcademyPage
  "planning", // PlanningWorkbenchPage (#7535, bag kontakten planning_workbench) — ready-gate i App.jsx
  "pro", // ProUpgradePage — ready-gate
  "watchlist", // WatchlistPage — ready-gate
  "staffOverview", // StaffOverviewPage (tab i KlubPage) — ready-gate
  "dashboard", // #8709: protected game routes
  "training", // #8709: protected game routes
  "trainingR5", // #7947 R5 I dag-fanen (TodayR5) — I18nReadyGate i TrainingPage
  "standings",
  "sponsor", // SponsorsPage (I18nReadyGate i App.jsx), SponsorFinanceSummary + BoardPage: ready indgaar i deres loader
  "klub", // KlubPage + TeamClubTab: ready indgaar i deres loader
  "squad", // #5519 SquadPage (U23 team / Junior team): I18nReadyGate i App.jsx
  "pwa", // #6584 InstallPrompt: mountInstallPrompt venter paa loadNamespaces + ready-gate
  "raceFilm", // #7861 V6RaceFilm (Etape-fanens Historie paa RaceDetailPage) — I18nReadyGate
  "spoiler", // #7859 spoiler-skjoldet (bag kontakten spoiler_shield_7859): I18nReadyGate i components/spoiler/
  "academyLedger", // #8060 AcademyLedgerTab (fane i akademisiden udgave A) — ready-gate
  "tactics", // #8298 det faelles taktikpanel (wireframe v6c, kun loebssiden v6) — I18nReadyGate i RaceTacticsTab
  "teamLook", // #5115 TeamLookPage (bag kontakten team_identity_5115): I18nReadyGate i App.jsx
  "trainingXp", // #7627 TrainingReportXp (lazy, bag XP-kontakten/preview) — ready-gate + skelet

  // #4231: backendMessages var det tungeste tilbagevaerende inlinede namespace
  // (56 KB raw da+en, ~15 KB gzipped). Backend sender {code, params}; frontend
  // renderer via renderBackendMessage. Alle fem forbrugere er nu gated:
  //   FinancePage + BoardPage + NotificationsPage  -> <I18nReadyGate> i App.jsx
  //   FinanceForecastBadge paa dashboardet         -> kort-niveau gate,
  //                                                   fallback=null (intet badge
  //                                                   frem for en spinner)
  //   SeasonFinanceReportPanel                     -> kun inde i FinancePage
  "backendMessages", // RankingsHubPage + StandingsPage (tab) — ready-gate
]);

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, files);
    } else if (/\.(jsx?|tsx?)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

function extractUsedNamespaces(srcFiles) {
  // Patterns vi fanger:
  //   1. useTranslation("x")             — string literal, single ns
  //   2. useTranslation(["x", "y"])      — array of literals (multi-ns)
  //   3. t("ns:key") / t(`ns:${k}`)      — direkte namespace-prefix i kald
  //   4. <Trans i18nKey="ns:key">        — komponent-form (ikke brugt p.t. men fremtidssikring)
  //   5. i18next.t("ns:key")             — direkte instance-kald (ikke brugt p.t.)
  //
  // Patterns vi IKKE fanger (med vilje):
  //   • useTranslation(dynamicVar)       — dynamisk namespace fra prop/state.
  //     Hvis vi tilføjer dette i fremtiden: log warning så guarden ikke tier stille.
  //   • t("noNs") med default-ns fallback — bug-klassen kræver eksplicit ns:prefix
  //     ELLER useTranslation-deklaration, så denne sti er allerede dækket.
  const singleRe = /useTranslation\(\s*["']([\w-]+)["']\s*[,)]/g;
  const arrayRe = /useTranslation\(\s*\[([^\]]+)\]/g;
  const dynamicRe = /useTranslation\(\s*[a-zA-Z_$][\w$]*\s*[,)]/g;
  const tNsKeyRe = /\bt\(\s*[`"']([\w-]+):[^`"']+[`"']/g;
  const transRe = /<Trans\s[^>]*\bi18nKey\s*=\s*["'`]([\w-]+):/g;
  const i18nextTRe = /\b(?:i18next|i18n)\.t\(\s*[`"']([\w-]+):/g;

  const used = new Map(); // namespace -> Set of files
  const dynamicWarnings = [];

  for (const file of srcFiles) {
    const src = readFileSync(file, "utf8");
    const rel = relative(ROOT, file).replace(/\\/g, "/");

    let m;
    while ((m = singleRe.exec(src))) {
      addUsage(used, m[1], rel);
    }
    while ((m = arrayRe.exec(src))) {
      const inner = m[1];
      const nsMatches = [...inner.matchAll(/["']([\w-]+)["']/g)];
      for (const nm of nsMatches) addUsage(used, nm[1], rel);
    }
    while ((m = tNsKeyRe.exec(src))) {
      addUsage(used, m[1], rel);
    }
    while ((m = transRe.exec(src))) {
      addUsage(used, m[1], rel);
    }
    while ((m = i18nextTRe.exec(src))) {
      addUsage(used, m[1], rel);
    }
    while ((m = dynamicRe.exec(src))) {
      dynamicWarnings.push(rel);
    }
  }
  return { used, dynamicWarnings };
}

function addUsage(map, ns, file) {
  if (!map.has(ns)) map.set(ns, new Set());
  map.get(ns).add(file);
}

function extractInlinedNamespaces() {
  const src = readFileSync(I18N_INDEX, "utf8");
  // Find resources-blokken og udtræk keys per sprog. Vi tager unionen og
  // tjekker derefter at hver brugt namespace findes for MINDST ét sprog
  // (cross-language coverage er allerede dækket af i18n-check-keys.mjs).
  const resourcesMatch = src.match(/resources\s*:\s*\{([\s\S]*?)\n\s*\}/);
  if (!resourcesMatch) {
    throw new Error(`Could not locate 'resources:' block in ${relative(ROOT, I18N_INDEX)}`);
  }
  const block = resourcesMatch[1];
  // Hver linje ser ud som: `da: { common: commonDa, auth: authDa, ... }`
  const inlined = new Set();
  const lineRe = /\{([^}]+)\}/g;
  let m;
  while ((m = lineRe.exec(block))) {
    const props = m[1].split(",");
    for (const p of props) {
      const colon = p.indexOf(":");
      if (colon < 0) continue;
      const key = p.slice(0, colon).trim();
      if (/^[\w-]+$/.test(key)) inlined.add(key);
    }
  }
  return inlined;
}

// #5177: dansk ligger ikke længere i `resources` — det er én lazy chunk,
// frontend/src/i18n/messages.da.js, som LocaleBundleBackend henter FØR mount.
// Garantien "ingen rå nøgler på first paint" holder derfor kun hvis den fil
// dækker NØJAGTIG de samme namespaces som `resources.en`. Et namespace tilføjet
// til index.js men glemt i messages.da.js ville give raw keys for danske
// spillere alene — præcis den bug-klasse #470 findes for, bare sprog-asymmetrisk.
const DA_BUNDLE = join(SRC_DIR, "i18n", "messages.da.js");

function extractDaBundleNamespaces() {
  const src = readFileSync(DA_BUNDLE, "utf8");
  const block = src.match(/export default \{([\s\S]*?)\n\};/);
  if (!block) {
    throw new Error(
      `Could not locate 'export default { … }' in ${relative(ROOT, DA_BUNDLE)} (#5177)`
    );
  }
  const out = new Set();
  for (const line of block[1].split(",")) {
    const key = line.trim().split(":")[0].trim();
    if (/^[\w-]+$/.test(key)) out.add(key);
  }
  return out;
}

const srcFiles = walk(SRC_DIR);
const { used, dynamicWarnings } = extractUsedNamespaces(srcFiles);
const inlined = extractInlinedNamespaces();
const daBundled = extractDaBundleNamespaces();

let errorCount = 0;
const missing = [];

for (const [ns, files] of used) {
  if (INLINE_EXEMPT.has(ns)) continue;
  if (!inlined.has(ns)) {
    errorCount += 1;
    missing.push({ ns, files: [...files].slice(0, 5), total: files.size });
  }
}

// #3697 forward-guard: et exempt namespace UDEN ready-gate er præcis den bug
// exemptionen påstår er umulig (raw keys på first paint). Kræv derfor at hvert
// exempt namespace har mindst én gate i src/ — enten
//   <I18nReadyGate ns="x">          (route-/tab-niveau, components/I18nReadyGate.jsx)
// eller den ældre in-page-form
//   const { t, ready } = useTranslation("x")   /   useTranslation("x").ready
// Uden denne kontrol ville "tilføj til INLINE_EXEMPT" være en tavs måde at
// genindføre #470 på.
const gateless = [];
const sourceCode = srcFiles.map((file) => readFileSync(file, "utf8")).join("\n");
const gateNamespaceArrays = [...sourceCode.matchAll(/<I18nReadyGate[^>]*\bns\s*=\s*\{\s*\[([^\]]+)\]/g)]
  .flatMap(([, values]) => [...values.matchAll(/["']([\w-]+)["']/g)].map(([, ns]) => ns));

for (const ns of INLINE_EXEMPT) {
  if (gateNamespaceArrays.includes(ns)) continue;
  if (!used.has(ns)) continue; // ubrugt namespace kan ikke flashe
  const gateRe = new RegExp(
    `<I18nReadyGate[^>]*\\bns\\s*=\\s*["'\`]${ns}["'\`]` +
      `|\\{[^{}]*\\bready\\b[^{}]*\\}\\s*=\\s*useTranslation\\(\\s*(?:\\[[^\\]]*)?["'\`]${ns}["'\`]`
  );
  const hasGate = [...used.get(ns)].some((rel) =>
    gateRe.test(readFileSync(join(ROOT, rel), "utf8"))
  ) || srcFiles.some((f) => gateRe.test(readFileSync(f, "utf8")));
  if (!hasGate) gateless.push(ns);
}

if (gateless.length > 0) {
  errorCount += gateless.length;
  console.error(
    `✗ i18n ready-gate FAILED — ${gateless.length} exempt namespace(s) uden ready-gate: ${gateless.join(", ")}\n` +
      `  Et INLINE_EXEMPT-namespace lazy-loades via HttpBackend. Uden en gate\n` +
      `  render fladen rå nøgler på first paint (useSuspense: false, #470).\n` +
      `  Fix: wrap forbrugeren i <I18nReadyGate ns="…"> (frontend/src/components/I18nReadyGate.jsx)\n` +
      `  ELLER gate in-page på \`const { t, ready } = useTranslation("…")\`.\n`
  );
}

// #5177 forward-guard: sprog-symmetri mellem `resources.en` (index.js) og den
// lazy danske bundle (messages.da.js). Uden den ville et nyt namespace i
// index.js alene give rå nøgler for danske spillere på first paint.
const daMissing = [...inlined].filter((ns) => !daBundled.has(ns)).sort();
const daExtra = [...daBundled].filter((ns) => !inlined.has(ns)).sort();
if (daMissing.length > 0 || daExtra.length > 0) {
  errorCount += daMissing.length + daExtra.length;
  console.error(
    `✗ i18n sprog-symmetri FAILED — frontend/src/i18n/messages.da.js matcher ikke \`resources.en\`:\n` +
      (daMissing.length ? `  mangler i messages.da.js: ${daMissing.join(", ")}\n` : "") +
      (daExtra.length ? `  kun i messages.da.js: ${daExtra.join(", ")}\n` : "") +
      `  Begge lister er first-paint-sættet (#411/#412/#470). Er de ikke ens,\n` +
      `  renderer danske spillere rå nøgler på præcis de namespaces der mangler.\n` +
      `  Fix: tilføj/fjern samme namespace begge steder (#5177).\n`
  );
}

// Dynamic namespace = guarden kan ikke se den. Log warning så det er
// synligt at filer slipper gennem statisk analyse. Failer ikke buildet —
// runtime-fejl vil stadig manifestere som raw key i UI.
if (dynamicWarnings.length > 0) {
  console.warn(`⚠ ${dynamicWarnings.length} fil(er) bruger dynamic useTranslation(var) — guarden kan ikke verificere namespace-inline statisk:`);
  for (const f of dynamicWarnings) console.warn(`    - ${f}`);
}

if (errorCount === 0) {
  const inlineCount = used.size - [...used.keys()].filter((ns) => INLINE_EXEMPT.has(ns)).length;
  const gated = [...used.keys()].filter((ns) => INLINE_EXEMPT.has(ns)).sort();
  console.log(`✓ i18n namespace-inline OK — ${inlineCount} namespaces inlinet, ${gated.length} lazy bag ready-gate (${gated.join(", ")})`);
  process.exit(0);
}

if (missing.length === 0) process.exit(1);

console.error(`✗ i18n namespace-inline FAILED — ${missing.length} namespace(s) brugt men ikke inlinet:\n`);
for (const { ns, files, total } of missing) {
  console.error(`  • "${ns}" brugt i ${total} fil(er):`);
  for (const f of files) console.error(`      - ${f}`);
  if (total > files.length) console.error(`      - (+${total - files.length} flere)`);
}
console.error(`\nFix: importér ${missing.map(x => `${x.ns}.json`).join(" + ")} i ${relative(ROOT, I18N_INDEX).replace(/\\/g, "/")}`);
console.error(`     og tilføj til \`resources.da\` + \`resources.en\`.`);
console.error(`\nHvorfor: med \`useSuspense: false\` render komponenten FØR HttpBackend henter`);
console.error(`         lazy namespace → t() returnerer raw key i UI'et på first paint.`);
process.exit(1);
