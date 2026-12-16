import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copenhagenDayKey } from "./raceCentre.js";
import {
  seasonReceiptState, seasonReceiptView,
  SEASON_RECEIPT_NOT_STARTED, SEASON_RECEIPT_RUNNING, SEASON_RECEIPT_UNKNOWN,
} from "./trainingReport.js";

// #4293 — useTrainingHistory er en React-hook, og repoet kører `node --test`
// uden DOM-renderer. Testene her er derfor todelt:
//   • ADFÆRD: hookens dato-akse (Europe/Copenhagen) + tilstandsafledningen
//     testes gennem de to rene funktioner hooken kalder, med de FAKTISKE
//     tidspunkter fejlen opstod på.
//   • STRUKTUR: kilden assertes, så en fremtidig refaktor ikke stille kan
//     droppe den tredje tilstand og lade "+0" komme tilbage.

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "useTrainingHistory.js"), "utf8");

// Prod 27/8 2026: sæson 3 stod som `active` med start_date 2026-08-28, altså
// dagen EFTER. Sæson 2 sluttede 23/8, så 24.-27/8 hørte til ingen sæson.
const S3_START = "2026-08-28";

test("#4293 aktiv sæson med start_date i morgen giver 'ikke begyndt' (prod 27/8 kl. 11)", () => {
  const today = copenhagenDayKey(Date.UTC(2026, 7, 27, 9, 0)); // 27/8 11:00 CEST
  assert.equal(today, "2026-08-27");
  assert.equal(seasonReceiptState(S3_START, today), SEASON_RECEIPT_NOT_STARTED);
});

test("#4293 sæsonen er i gang fra første minut af sin danske kalenderdag", () => {
  // 2026-08-27T22:00Z ER 28/8 kl. 00:00 i København. Med en UTC-baseret "i dag"
  // ville sæsonen stå som ikke-begyndt de første to timer af sin egen første
  // dag, mens træningen allerede kørte. Dato-aksen er kalenderdage i spillets
  // tidszone (docs/CALENDAR_RULES.md §0), ikke browserens og ikke UTC's.
  const today = copenhagenDayKey(Date.UTC(2026, 7, 27, 22, 0));
  assert.equal(today, "2026-08-28");
  assert.equal(seasonReceiptState(S3_START, today), SEASON_RECEIPT_RUNNING);
});

test("#4293 minuttet før midnat dansk tid er sæsonen stadig ikke begyndt", () => {
  const today = copenhagenDayKey(Date.UTC(2026, 7, 27, 21, 59));
  assert.equal(today, "2026-08-27");
  assert.equal(seasonReceiptState(S3_START, today), SEASON_RECEIPT_NOT_STARTED);
});

test("#4293 hooken eksponerer seasonState sammen med seasonStart", () => {
  assert.match(
    source,
    /return\s*\{[^}]*\bseasonState\b[^}]*\}/,
    "useTrainingHistory skal returnere seasonState — uden den kan fladerne ikke skelne 'ikke begyndt' fra 'i gang'",
  );
});

test("#4293 hooken afleder tilstanden af seasonReceiptState, ikke af 'har vi en dato'", () => {
  assert.match(
    source,
    /seasonReceiptView\(seasonReceiptState\(/,
    "seasonState skal komme fra seasonReceiptState (dato) gennem seasonReceiptView (hentede dage)",
  );
  assert.match(source, /setSeasonState\(receiptState\(/, "seasonState skal sættes fra den fælles afledning");
});

test("#4293 tilstanden sættes EFTER dagene, så et opslag ikke kan tømme historikken", () => {
  // Rækkefølgen er selve fixet på det andet fund: sættes tilstanden før
  // hentningen, river en fejl i dato-opslaget både den daglige log,
  // 30-dages-trenden og hele kvitteringen med sig.
  const setRunsAt = source.indexOf("setRuns(rows.filter(");
  const setSeasonRunsAt = source.indexOf("setSeasonRuns(seasonRows)");
  const setStateAt = source.indexOf("setSeasonState(receiptState(activeStart, seasonRows))");
  assert.ok(setRunsAt > 0 && setSeasonRunsAt > 0 && setStateAt > 0, "alle tre kald skal findes");
  assert.ok(setStateAt > setRunsAt, "seasonState skal sættes efter setRuns");
  assert.ok(setStateAt > setSeasonRunsAt, "seasonState skal sættes efter setSeasonRuns");
});

test("#4293 en fejlet hentning bliver ikke til 'ingen træningsdage'", () => {
  // seasonReceiptView(…, null) → unknown for en kørende sæson: et manglende
  // svar er ikke et målt nul.
  assert.equal(seasonReceiptView(SEASON_RECEIPT_RUNNING, null), SEASON_RECEIPT_UNKNOWN);
  assert.match(source, /setSeasonState\(receiptState\(activeStart, null\)\)/, "fejl-grenen skal sende null videre");
});

test("#4293 hookens 'i dag' er en dansk kalenderdag, ikke en UTC-dag", () => {
  assert.match(
    source,
    /copenhagenDayKey\(/,
    "sammenligningsdatoen skal udledes i Europe/Copenhagen (samme akse som tick_date)",
  );
});

test("#6490 b1: kontakten vælger læsevej; slukket er den gamle SELECT med samme kolonner, filtre og rækkefølge", () => {
  // Kun et eksakt true fra /api/feature-flags tænder (serveren svarer false på "beta").
  assert.match(source, /\?\.\[TRAINING_HISTORY_FROM_TICKS_FLAG_KEY\] === true/);
  assert.match(source, /TRAINING_HISTORY_FROM_TICKS_FLAG_KEY = "training_history_from_ticks_6490"/);
  // Begge veje deler resten af kæden: samme kolonner, team-filter, dato-grænse og sortering.
  const chain = source.slice(source.indexOf("const data = await fetchAllRows("), source.indexOf(".order(\"id\", { ascending: true }));"));
  assert.match(chain, /rpcClient\.rpc\("training_history_runs", \{ p_team_id: myTeam\.id, p_since: since \}\)/);
  assert.match(chain, /: supabase\.from\("training_day_runs"\)\)/);
  assert.match(chain, /\.select\("id, season_id, squad, game_day, created_at, tick_date, executed_by, bonus_applied, report"\)/);
  assert.match(chain, /\.eq\("team_id", myTeam\.id\)[\s\S]*\.gte\("tick_date", since\)[\s\S]*\.order\("tick_date", \{ ascending: false \}\)[\s\S]*\.order\("game_day", \{ ascending: true \}\)/);
});

// #9056 — rytterprofilen hentede hele holdets historik (ca. 5 MB) ved hver åbning,
// også på faner der ikke viser den. Strukturtests (ingen DOM-renderer, se toppen).
test("#9056 hooken henter kun når enabled er sand, og er som standard tændt", () => {
  assert.match(source, /export function useTrainingHistory\(\{ enabled = true \} = \{\}\)/);
  // Første aktivering bliver hængende: effekten henter højst én gang pr. mount,
  // også når enabled skifter frem og tilbage (fane væk og tilbage).
  assert.match(source, /const started = useRef\(false\);/);
  assert.match(source, /if \(!enabled \|\| started\.current\) return;\s+started\.current = true;\s+refresh\(\);\s+\}, \[enabled, refresh\]\);/);
  // loading starter som true, så en ventende hook aldrig ligner et tomt svar.
  assert.match(source, /const \[loading, setLoading\] = useState\(true\);/);
});

test("#9056 rytterprofilen tænder kun historikken på de faner der viser den", () => {
  const page = readFileSync(join(__dirname, "..", "pages", "RiderStatsPage.jsx"), "utf8");
  assert.match(page, /const TRAINING_HISTORY_TABS = \["training", "development"\];/);
  assert.match(page, /useTrainingHistory\(\{ enabled: TRAINING_HISTORY_TABS\.includes\(String\(tab\)\) \}\)/);
  // Hver fane der får historikken, skal stå i listen, ellers venter den for evigt.
  const tabsWithHistory = [...page.matchAll(/\{tab === "(\w+)" && \(?\s*(?:<I18nReadyGate[^>]*>\s*)?<\w+[^>]*?trainingHistory=\{trainingHistory\}/gs)].map((m) => m[1]);
  assert.deepEqual(tabsWithHistory.sort(), ["development", "training"]);
});
