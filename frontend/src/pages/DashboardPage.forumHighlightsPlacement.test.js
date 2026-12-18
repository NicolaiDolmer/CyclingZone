import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Forum-synlighed (#3199, variant B) + dashboard-omlægningen 25/8 (docs/
// DASHBOARD_RULES.md §4, PR #4249): "From the forum"-kortet står i dag i
// to-kolonne-hovedgridet, parret med "Løb" — ikke længere fuldbredde i den
// øvre stak. Denne fil dækker BÅDE forum-kortets placering og de øvrige tre
// omlægnings-krav (advarsler øverst, de fire par, ingen forsvundne moduler),
// da de deler samme kilde-fil-parsing-tilgang.

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, "DashboardPage.jsx"), "utf8");

test("ForumHighlightsCard importeres som selv-hentende komponent", () => {
  assert.match(src, /import ForumHighlightsCard from "\.\.\/components\/ForumHighlightsCard";/);
});

test("kortet er gated bag isVisible(\"forumHighlights\") (customize-menu-mønster)", () => {
  assert.match(src, /\{isVisible\("forumHighlights"\) && <ForumHighlightsCard \/>\}/);
});

test("kortet står i hovedgridet, parret med \"Løb\" (docs/DASHBOARD_RULES.md §4)", () => {
  const mainGridIdx = src.indexOf("Main grid");
  const racesIdx = src.indexOf('isVisible("races")');
  const forumCardIdx = src.indexOf('isVisible("forumHighlights")');
  const divStandingsIdx = src.indexOf('isVisible("divStandings")');
  assert.ok(mainGridIdx !== -1 && racesIdx !== -1 && forumCardIdx !== -1 && divStandingsIdx !== -1);
  assert.ok(mainGridIdx < racesIdx, "hovedgridet skal starte FØR Løb-sektionen");
  assert.ok(racesIdx < forumCardIdx, "forum-kortet skal stå EFTER Løb-sektionen");
  assert.ok(forumCardIdx < divStandingsIdx, "forum-kortet skal stå FØR Stilling/pulje-sektionen (ingen andet modul imellem — parret)");
});

// #dashboard-layout-25/8 — advarsler (trup + kontrakt-fornyelse) flyttet til
// ALLERØVERST i indholdsflowet, over TodayStagesStrip (ejer-go 25/8, #3915
// justeret). #9447 (ejer 17/12): advarslerne står nu i "Næste træk"; boksene
// og linjen her er kun reserven, når kortet er skjult i Tilpas, og står stadig
// over dagens etaper.
test("advarsler (trup + kontrakt-fornyelse) står FØR TodayStagesStrip", () => {
  const squadWarningIdx = src.indexOf("squadWarning &&");
  const contractWarningIdx = src.indexOf("expiringContractCount > 0 &&");
  const todayStagesIdx = src.indexOf("<TodayStagesStrip");
  assert.ok(squadWarningIdx !== -1 && contractWarningIdx !== -1 && todayStagesIdx !== -1);
  assert.ok(squadWarningIdx < todayStagesIdx, "trup-advarslen skal stå FØR TodayStagesStrip");
  assert.ok(contractWarningIdx < todayStagesIdx, "kontrakt-advarslen skal stå FØR TodayStagesStrip");
});

// #3915s oprindelige kommentar må ikke lyve bagefter — ejer besluttede 25/8 at
// KUN advarsler må stå over dagens etaper (se docs/DASHBOARD_RULES.md §2).
test("#3915-kommentaren ved TodayStagesStrip nævner ejerens 25/8-beslutning", () => {
  const todayStagesIdx = src.indexOf("<TodayStagesStrip");
  const precedingComment = src.slice(Math.max(0, todayStagesIdx - 600), todayStagesIdx);
  assert.match(precedingComment, /25\/8/);
});

// #dashboard-layout-25/8 — de to øvre kollaps-bevidste par (docs/
// DASHBOARD_RULES.md §4): [MyLatestResultCard|NextActionsCard] og
// [TeamSelectionCtaCard|Sæsonstatus-banneret], begge FØR onboarding-kortet
// (#8024 fjernede det døde DevTransitionCard, som før var ankeret).
test("[MyLatestResultCard|NextActionsCard]-parret står FØR onboarding-kortet, og MyLatestResultCard renderer KUN i normaltilstand der", () => {
  const pairedIdx = src.indexOf("myLatestResultPaired &&");
  const nextActionsCardIdx = src.indexOf("<NextActionsCard");
  const anchorIdx = src.indexOf('data-dashboard-card="onboardingProgress"');
  assert.ok(pairedIdx !== -1 && nextActionsCardIdx !== -1 && anchorIdx !== -1);
  assert.ok(pairedIdx < anchorIdx, "parret skal stå FØR onboarding-kortet");
  assert.ok(nextActionsCardIdx < anchorIdx, "NextActionsCard skal stå FØR onboarding-kortet");
  // myLatestResultPaired er defineret som !firstRaceMomentActive && ..., dvs.
  // udelukker sig selv fra parringen under #3310s første-løbs-øjeblik.
  assert.match(src, /const myLatestResultPaired = !firstRaceMomentActive && myLatestResultVisible && !myLatestResultEmptyHidden;/);
});

test("[TeamSelectionCtaCard|Sæsonstatus]-parret står FØR onboarding-kortet og kollapser til fuld bredde når ét kort er skjult", () => {
  const teamSelectionCtaIdx = src.indexOf("<TeamSelectionCtaCard");
  const anchorIdx = src.indexOf('data-dashboard-card="onboardingProgress"');
  assert.ok(teamSelectionCtaIdx !== -1 && anchorIdx !== -1);
  assert.ok(teamSelectionCtaIdx < anchorIdx, "TeamSelectionCtaCard skal stå FØR onboarding-kortet");
  // Kollaps-mønster: hver halvdel af parret får lg:col-span-2 når partneren mangler.
  assert.match(src, /className=\{nextActionsVisible \? undefined : "lg:col-span-2"\}/);
  // #9447: "Næste træk" står kun først på smalle skærme; fra lg følger DOM'en det synlige (ingen CSS-order).
  assert.match(src, /className=\{myLatestResultPaired \? undefined : "lg:col-span-2"\}/);
  assert.doesNotMatch(src, /lg:order-last/);
  assert.match(src, /className=\{seasonInfo \? undefined : "lg:col-span-2"\}/);
  // #9181: sæsonkortet deler række med kortet eller dets reserverede skelet.
  assert.match(src, /className=\{teamSelectionSlot \? undefined : "lg:col-span-2"\}/);
});

// #3310 — første-løbs-øjeblikket ejer toppen ALENE og deltager ikke i parringen.
test("MyLatestResultCards første-løbs-variant (#3310) renderer alene, ikke parret", () => {
  const firstRaceBlockIdx = src.indexOf("{firstRaceMomentActive && (");
  const pairedBlockIdx = src.indexOf("myLatestResultPaired ||");
  assert.ok(firstRaceBlockIdx !== -1 && pairedBlockIdx !== -1);
  assert.ok(firstRaceBlockIdx < pairedBlockIdx, "første-løbs-varianten skal stå FØR det parrede blok");
  const firstRaceBlock = src.slice(firstRaceBlockIdx, pairedBlockIdx);
  // Den betingede gren for første-løbs-momentet må ikke selv indeholde NextActionsCard.
  assert.ok(!firstRaceBlock.includes("<NextActionsCard"), "NextActionsCard må ikke stå i første-løbs-grenen");
});

// #dashboard-layout-25/8 — hovedgridets dokumenterede rækkefølge (docs/
// DASHBOARD_RULES.md §4): [Auktioner|Transfers] · [Løb|From the forum] ·
// [Stilling/pulje|Økonomi-prognose] · [Seneste resultater|Rytter-rangliste] ·
// [Bestyrelse|Global Rank]. Board mistede sin lg:col-span-2.
test("hovedgridets rækkefølge matcher docs/DASHBOARD_RULES.md §4", () => {
  // Søger fremad fra "Main grid"-markøren (progressivt cursor), så variabel-
  // deklarationer længere oppe i filen (fx `const recentResultsVisible =
  // isVisible("recentResults")` nær toppen) ikke fejlagtigt matcher FØR den
  // rigtige JSX-brug i selve gridet.
  const order = [
    'isVisible("auctions")',
    'isVisible("transfers")',
    'isVisible("races")',
    'isVisible("forumHighlights")',
    'isVisible("divStandings")',
    'isVisible("forecast")',
    'isVisible("recentResults")',
    'isVisible("riderRanking")',
    'isVisible("board")',
    'isVisible("globalRank")',
  ];
  let cursor = src.indexOf("Main grid");
  assert.ok(cursor !== -1, "Main grid-markøren mangler");
  for (const marker of order) {
    const idx = src.indexOf(marker, cursor);
    assert.ok(idx !== -1, `marker mangler EFTER forrige i rækkefølgen: ${marker}`);
    cursor = idx + marker.length;
  }
});

test("Bestyrelses-sektionen har ikke længere lg:col-span-2 (halv bredde, #4249)", () => {
  const boardIdx = src.indexOf('isVisible("board") && board && (');
  const snippet = src.slice(boardIdx, boardIdx + 200);
  assert.ok(!snippet.includes("lg:col-span-2"), "Board-sektionen skal være halv bredde, ikke fuld");
});

// Ingen af de 23 moduler må være forsvundet fra render-træet under
// omlægningen — kun placering/bredde måtte ændres (opgave-krav).
test("ingen modul-komponent er forsvundet fra render-træet", () => {
  const mustContain = [
    "<TodayStagesStrip",
    "<MyLatestResultCard",
    "<OnboardingProgressCard",
    "<SeasonWrapNudgeCard",
    "<SeasonStartGuideCard",
    "<OnboardingCompletionCard",
    "<NextActionsCard",
    "<TeamSelectionCtaCard",
    "<ForumHighlightsCard",
    "<MaidenWinMomentCard",
    "<HeroAgonyCard",
    "<GlobalRankWidget",
    'isVisible("auctions")',
    'isVisible("transfers")',
    'isVisible("races")',
    'isVisible("divStandings")',
    'isVisible("board")',
    'isVisible("recentResults")',
    'isVisible("riderRanking")',
    'isVisible("forecast")',
    "squadWarning &&",
    "expiringContractCount > 0 &&",
    "seasonInfo.number", // sæsonstatus-banneret
    "showDiscordNudgeBanner &&",
  ];
  for (const marker of mustContain) {
    assert.ok(src.includes(marker), `modul-markør mangler fra render-træet: ${marker}`);
  }
});

// #9447 (ejer 17/12): advarslerne er samlet i "Næste træk". Trup og seniorstart er
// røde rækker øverst, kontraktfristen en neutral række nederst. På telefon står
// kortet før resultatkortet i DOM'en, KUN når der er en rød række.
test("#9447 advarslerne er rækker i Næste træk, og kortet står først ved en rød række", () => {
  assert.match(src, /blockingRows=\{warningsInNextActions && !lateBlockingBoxes \? blockingRows : \[\]\}/);
  assert.match(src, /contractRow=\{warningsInNextActions \? contractRow : null\}/);
  // Kontrol 17/12: rækkefølgen afgøres ved første visning for holdet, så kortet ikke flytter op.
  assert.match(src, /const nextActionsFirstNow = !loading && blockingRows\.length > 0;/);
  assert.match(src, /const nextActionsFirstLatched = latchNextActionsFirst\(nextActionsFirstLatch, team\?\.id \?\? null, nextActionsFirstNow\);/);
  assert.match(src, /if \(nextActionsFirstLatched !== nextActionsFirstLatch\) setNextActionsFirstLatch\(nextActionsFirstLatched\);/);
  // Kontrol af 901a33c2: under "første løb"-øjeblikket står advarslen som boksen.
  assert.match(src, /const nextActionsFirst = warningsInNextActions && !pairedSideBySide && nextActionsFirstLatched\.first && !firstRaceMomentActive;/);
  // Kontrol af cd4dfc74, punkt 3: kun en rød boks over kortene undertrykker "Intet kræver
  // din handling". Tilmeldingskortets egen fejl står ikke som en række og gør det ikke.
  assert.match(src, /actionShownAbove=\{lateBlockingBoxes\}/);
  assert.doesNotMatch(src, /seasonSignupError|onErrorChange/);
  // Anden kontrol 17/12: en sen rød række står som rød boks øverst på telefon, aldrig skjult.
  assert.match(src, /const lateBlockingBoxes = warningsInNextActions && !pairedSideBySide && !nextActionsFirst && blockingRows\.length > 0;/);
  assert.match(src, /const pairedSideBySide = useMediaQuery\("\(min-width: 1024px\)"\);/);
  const firstIdx = src.indexOf("{nextActionsFirst && nextActionsSlot}");
  const resultIdx = src.indexOf('data-dashboard-card="myLatestResult"', firstIdx);
  const lastIdx = src.indexOf("{!nextActionsFirst && nextActionsSlot}");
  assert.ok(firstIdx !== -1 && firstIdx < resultIdx && resultIdx < lastIdx);
  // Boksene står, når kortet er skjult, eller når en rød advarsel kom sent; linjen under
  // holdnavnet kun, når kortet er skjult.
  assert.match(src, /\{\(!warningsInNextActions \|\| lateBlockingBoxes\) && seniorStartWarning && \(/);
  assert.match(src, /\{\(!warningsInNextActions \|\| lateBlockingBoxes\) && squadWarning && \(/);
  // Kontrol af b976a32a: skjult kort = kontraktboksen ved trupadvarslerne, ingen linje i sidehovedet.
  assert.match(src, /\{!warningsInNextActions && contractRow && \(/);
  assert.doesNotMatch(src, /!warningsInNextActions && expiringContractCount > 0/);
  assert.ok(src.indexOf("lateBlockingBoxes) && squadWarning") < src.indexOf("{!warningsInNextActions && contractRow && ("));
  assert.ok(src.indexOf("{!warningsInNextActions && contractRow && (") < src.indexOf('data-dashboard-card="todayStages"'));
  // Samme tekst og virkning som mains boks; X-knappen kommer ikke igen.
  const boxSrc = src.slice(src.indexOf("{!warningsInNextActions && contractRow && ("), src.indexOf('data-dashboard-card="todayStages"'));
  assert.ok(boxSrc.includes('t("dashboard:contractWarning.message", { count: expiringContractCount })'));
  assert.ok(boxSrc.includes('t("dashboard:contractWarning.cta")'));
  assert.ok(boxSrc.includes("onClick={contractRow.onLetExpire}"));
  assert.ok(!boxSrc.includes("dismissAria") && !boxSrc.includes("contractRow.hint"));
  // Boksene står før dagens etaper og kortene, altså øverst.
  assert.ok(src.indexOf("lateBlockingBoxes) && seniorStartWarning") < src.indexOf('data-dashboard-card="todayStages"'));
});

// Anden kontrol 17/12: låsen afgøres én gang pr. hold. At holdet først bliver kendt, ændrer
// intet; et skift til et andet hold afgør det på ny.
test("#9447 latchNextActionsFirst låser pr. hold", () => {
  const fnSrc = src.slice(src.indexOf("function latchNextActionsFirst("), src.indexOf("export default function DashboardPage()"));
  const latch = new Function(`${fnSrc}; return latchNextActionsFirst;`)();
  const a = latch(null, null, false);
  assert.deepEqual(a, { team: null, first: false });
  // Truppen kommer sent med en rød række: samme hold, låsen holder.
  const b = latch(a, "t1", true);
  assert.deepEqual(b, { team: "t1", first: false });
  assert.equal(latch(b, "t1", true), b);
  // Andet hold: afgøres på ny.
  assert.deepEqual(latch(b, "t2", true), { team: "t2", first: true });
  // Holdet forsvinder et øjeblik (fx under skift): låsen holder.
  assert.equal(latch(b, null, true), b);
});

// Ejer 17/12 aften: kontraktrækken kan lukkes for sæsonen med "Forstået, lad dem udløbe",
// samme virkning som main (#4387, contractExpiryDismissKey). Lukningen læses straks
// (ingen effekt), så rækken ikke blinker frem ved genindlæsning.
test("#9447 kontraktrækken kan lukkes for sæsonen som på main", () => {
  assert.match(src, /readContractExpiryDismissed, writeContractExpiryDismissed, shouldShowContractExpiryNotice,/);
  assert.match(src, /useMemo\(\s*\(\) => readContractExpiryDismissed\(team\?\.id, seasonInfo\?\.number\),\s*\[team\?\.id, seasonInfo\?\.number\],\s*\)/);
  assert.match(src, /writeContractExpiryDismissed\(team\?\.id, seasonInfo\?\.number, ids\);/);
  assert.match(src, /const contractRow = expiringContractCount > 0 && showContractExpiryNotice/);
  assert.match(src, /hint: t\("dashboard:contractRow\.hint", \{ count: expiringContractCount \}\)/);
  assert.match(src, /letExpireLabel: t\("dashboard:contractRow\.letExpire", \{ count: expiringContractCount \}\)/);
  assert.match(src, /onLetExpire: dismissContractExpiryNotice,/);
});
