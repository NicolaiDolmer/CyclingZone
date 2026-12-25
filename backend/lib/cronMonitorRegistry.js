/**
 * Cycling Zone Manager — Cron-monitor-registry (#2892)
 * ======================================================
 * Checked-in SSOT for hvilke periodiske cron-jobs der SKAL have et Sentry
 * cron-monitor (ALL_CRON_MONITORS) og hvilke der bevidst er undtaget
 * (UNMONITORED_CRON_TICKS), med begrundelse pr. entry.
 *
 * Udtrukket fra backend/cron.js (#2892) så registret kan importeres direkte
 * — af cron.js selv OG af backend/cron.monitorCoverage.test.js — i stedet
 * for at leve som en uexporteret const midt i en 1500-linjers fil. Formålet
 * er at gøre "et nyt cron-job mangler et monitor" til en compile-time/
 * test-time fejl i stedet for noget der først opdages i produktion (se
 * #2892: 26 af 27 Sentry-monitorer var disabled i tre uger, uopdaget).
 *
 * VIGTIGT for bidragydere: tilføjer du et nyt periodisk job i cron.js'
 * startCron() (et nyt setInterval(trackedTick(...), ...)-kald), skal du
 * ENTEN
 *   (a) wrappe kaldet i monitorCron("dit-slug", fn, CRON_MONITOR_*) OG
 *       tilføje ["dit-slug", CRON_MONITOR_*] til ALL_CRON_MONITORS herunder,
 *   ELLER
 *   (b) eksplicit tilføje trackedTick-labellen til UNMONITORED_CRON_TICKS
 *       med en kommentar der forklarer hvorfor jobbet ikke skal heartbeate.
 * Glemmer du begge dele, fejler backend/cron.monitorCoverage.test.js.
 */

import { crontabFromWallClock } from "./wallClockScheduler.js";
import { GROWTH_SNAPSHOT_WALL_CLOCK } from "./growthSnapshotLifecycle.js";
import { SUNDAY_VALUE_FROM_HOUR } from "./economyConstants.js";

// #2077 — Sentry cron-monitor-configs. Udebliver et tick (proces død/deploy-hang)
// fyrer Sentry en MISSED-alarm ud fra schedulen; hænger et tick over maxRuntime
// regnes det TIMEOUT. #2389/B5: udvidet fra kun auto-prize/stage-scheduler til ALLE
// periodiske jobs — en cron der tavst holder op med at ticke var ellers usynlig
// indtil en spiller opdagede symptomet. Margins er rundhåndede: en Railway-deploy
// genstarter processen og nulstiller alle setInterval-timere.
//
// #2395 — failureIssueThreshold=2 på sub-døgn-jobs: en Railway-deploy tager
// processen ned længe nok til at et 5-min-tick misser sit check-in, og med Sentrys
// default-tærskel (1) blev HVER deploy til en byge af "missed check-in"-outage-issues
// på tværs af alle korte crons (12/7: 2 deploys → 20 falske issues). En ægte død cron
// misser check-in FLERE gange i træk → 2 fanger den stadig (10-20 min forsinkelse),
// mens en enkelt deploy-afbrydelse ties. Påvirker KUN monitor-heartbeat-issuet;
// ægte exceptions fra cron-logikken captures uændret via trackedTick/captureException.
export const CRON_MONITOR_1MIN = {
  schedule: { type: "interval", value: 1, unit: "minute" },
  checkinMargin: 3,
  maxRuntime: 10,
  failureIssueThreshold: 2,
  timezone: "Etc/UTC",
};
// #2440: checkinMargin 5→10. #2395 (threshold=2) dæmpede ÉN redeploy, men en
// deploy-KLYNGE (6 genstarter på 30 min, 12/7+13/7) ramte ~12 forskellige jobs på
// denne cadence samtidigt — hver genstart alene nåede stadig at bekræfte 1 miss
// (slot ved +interval+margin=10min var for stramt relativt til gentagne
// genstarter tættere end det), og NÆSTE genstart nåede at bekræfte miss #2 FØR
// boot-primingen (se primeCronMonitorCheckIns i cron.js) nåede at nulstille
// streaken → alarm. Margin=10 (slot bekræftes først ved +15min) giver rigelig
// buffer til at boot-primingen altid når at resette streaken FØRST ved typiske
// Railway-genstarts-gaps (~5-10 min i en klynge), mens en ægte død cron stadig
// alarmerer inden for 2×5+10=20 min (dokumenteret+testet i cron.deployGrace.test.js).
export const CRON_MONITOR_5MIN = {
  schedule: { type: "interval", value: 5, unit: "minute" },
  checkinMargin: 10,
  maxRuntime: 15, // min før et in_progress-tick regnes TIMEOUT
  failureIssueThreshold: 2, // #2395: én deploy-miss alarmerer ikke; 2 i træk = ægte fejl
  timezone: "Etc/UTC",
};
export const CRON_MONITOR_10MIN = {
  schedule: { type: "interval", value: 10, unit: "minute" },
  checkinMargin: 10,
  maxRuntime: 20,
  failureIssueThreshold: 2,
  timezone: "Etc/UTC",
};
// #4147: 15-min-kadence til halv-finaliserings-vagten. Samme deploy-tolerance som
// 10MIN ovenfor — marginen skal kunne rumme en Railway-genstartsklynge uden at
// bekræfte to misses i træk, mens en reelt død vagt stadig alarmerer inden for
// 2×15+15 = 45 min.
export const CRON_MONITOR_15MIN = {
  schedule: { type: "interval", value: 15, unit: "minute" },
  checkinMargin: 15,
  maxRuntime: 25,
  failureIssueThreshold: 2,
  timezone: "Etc/UTC",
};
export const CRON_MONITOR_30MIN = {
  schedule: { type: "interval", value: 30, unit: "minute" },
  checkinMargin: 15,
  maxRuntime: 30,
  failureIssueThreshold: 2,
  timezone: "Etc/UTC",
};
export const CRON_MONITOR_60MIN = {
  schedule: { type: "interval", value: 60, unit: "minute" },
  checkinMargin: 30,
  maxRuntime: 60,
  failureIssueThreshold: 2,
  timezone: "Etc/UTC",
};
export const CRON_MONITOR_GROWTH_SNAPSHOT = {
  ...CRON_MONITOR_60MIN,
  wallClock: GROWTH_SNAPSHOT_WALL_CLOCK,
};
// 24h-ticks: margin 3 timer — setInterval-baseret døgn-rytme drifter med deploys,
// og en deploy-genstart + immediate-run checker ind længe før marginen rammes.
export const CRON_MONITOR_24H = {
  schedule: { type: "interval", value: 1, unit: "day" },
  checkinMargin: 180,
  maxRuntime: 60,
  timezone: "Etc/UTC",
};

// ─── Faste tidspunkter i dansk tid (#6858) ─────────────────────────────────
// Job med et fast vaegur-tidspunkt planlaegges af lib/wallClockScheduler.js (ikke
// et setInterval, der taeller fra proces-start). Skemaet bor HER sammen med
// monitoren, saa cron.js' planlaegning, Sentrys crontab og heartbeat-vagten
// (cronHeartbeat.js) altid laeser samme tidspunkt. Tidspunkterne er de ejer-
// vedtagne; kun praecisionen er ny. Hver time-konstant har en paritetstest mod
// modulets egen gate i backend/cron.monitorCoverage.test.js.
//
// repeatHourly: modulernes gate er "fra kl. X" med genforsoeg; det gamle times-
// interval gav et forsoeg i timen til midnat, og det bevares, nu paa hele
// klokkeslaet. Sentry-monitoren vogter kun det faste tidspunkt.
export const SUNDAY_VALUE_WALL_CLOCK = Object.freeze({ weekdays: ["sun"], hour: SUNDAY_VALUE_FROM_HOUR, minute: 0, repeatHourly: true }); // #5842, ejer 18/10: 14:00
export const SUNDAY_START_WALL_CLOCK = Object.freeze({ weekdays: ["sun"], hour: 0, minute: 0, repeatHourly: true }); // "hver soendag", ingen time-gate
export const EMAIL_HEALTH_WALL_CLOCK = Object.freeze({ hour: 8, minute: 0, repeatHourly: true }); // EMAIL_HEALTH_HOUR_COPENHAGEN
export const EMAIL_RACE_DIGEST_WALL_CLOCK = Object.freeze({ hour: 19, minute: 0, repeatHourly: true }); // DIGEST_HOUR_COPENHAGEN
export const DISCORD_RACE_DIGEST_WALL_CLOCK = Object.freeze({ hour: 20, minute: 0, repeatHourly: true }); // DISCORD_DIGEST_HOUR_COPENHAGEN
export const ACADEMY_REMINDER_WALL_CLOCK = Object.freeze({ weekdays: ["sun", "sat"], hour: 10, minute: 0, repeatHourly: true }); // #7177: REMINDER_READY_HOUR; loerdagens kl. 18 er modulets egen gate
export const SEASON_TRANSITION_REMINDER_WALL_CLOCK = Object.freeze({ hour: 10, minute: 0, repeatHourly: true }); // #7250: REMINDER_FROM_HOUR; aftengrænsen er modulets egen gate
export const POTENTIAL_ESTIMATE_SUNDAY_WALL_CLOCK = Object.freeze({ weekdays: ["sun"], hour: SUNDAY_VALUE_FROM_HOUR, minute: 30, repeatHourly: true }); // #7685: efter vaerdierne, ikke oven i dem
export const RIDER_HISTORY_CHECK_WALL_CLOCK = Object.freeze({ hour: 6, minute: 10 }); // #2490: efter nattens træning (senest kl. 06) og prognoserne kl. 05

// Sentry-crontab-monitor for et vaegur-skema. Udebliver det faste tidspunkt, fyrer
// Sentry MISSED efter checkinMargin (ejer-krav #6858: lille margin, 15 min).
// failureIssueThreshold er Sentrys default (1): et tidspunkt der sker en gang i
// doegnet eller ugen, er en reel fejl foerste gang det udebliver. `wallClock` er
// vores eget felt (Sentry-SDK'et sender kun sine kendte felter videre); heartbeat-
// vagten bruger det til at regne fristen fra naeste faste tidspunkt.
export function wallClockMonitorConfig(wallClock, { checkinMargin = 15, maxRuntime = 60 } = {}) {
  return Object.freeze({
    schedule: { type: "crontab", value: crontabFromWallClock(wallClock) },
    checkinMargin,
    maxRuntime,
    timezone: "Europe/Copenhagen",
    wallClock,
  });
}

export const CRON_MONITOR_SUNDAY_VALUE = wallClockMonitorConfig(SUNDAY_VALUE_WALL_CLOCK); // "0 14 * * 0"
export const CRON_MONITOR_SUNDAY_START = wallClockMonitorConfig(SUNDAY_START_WALL_CLOCK); // "0 0 * * 0"
export const CRON_MONITOR_EMAIL_HEALTH = wallClockMonitorConfig(EMAIL_HEALTH_WALL_CLOCK); // "0 8 * * *"
export const CRON_MONITOR_EMAIL_RACE_DIGEST = wallClockMonitorConfig(EMAIL_RACE_DIGEST_WALL_CLOCK); // "0 19 * * *"
export const CRON_MONITOR_DISCORD_RACE_DIGEST = wallClockMonitorConfig(DISCORD_RACE_DIGEST_WALL_CLOCK); // "0 20 * * *"
export const CRON_MONITOR_ACADEMY_REMINDER = wallClockMonitorConfig(ACADEMY_REMINDER_WALL_CLOCK); // "0 10 * * 0,6", kun skema (ingen Sentry-monitor, se UNMONITORED_CRON_TICKS)
export const CRON_MONITOR_SEASON_TRANSITION_REMINDER = wallClockMonitorConfig(SEASON_TRANSITION_REMINDER_WALL_CLOCK); // kun skema (ingen Sentry-monitor, se UNMONITORED_CRON_TICKS)
export const CRON_MONITOR_POTENTIAL_ESTIMATE_SUNDAY = wallClockMonitorConfig(POTENTIAL_ESTIMATE_SUNDAY_WALL_CLOCK); // kun skema (ingen Sentry-monitor, se UNMONITORED_CRON_TICKS)
export const CRON_MONITOR_RIDER_HISTORY_CHECK = wallClockMonitorConfig(RIDER_HISTORY_CHECK_WALL_CLOCK); // kun skema (ingen Sentry-monitor, se UNMONITORED_CRON_TICKS)

// ─── ALL_CRON_MONITORS ─────────────────────────────────────────────────────
// Deploy-grace: boot-priming af cron-monitors (#2440). Rod-årsag: hver Railway-
// redeploy genstarter processen midt i en cron-cyklus. Ved en deploy-KLYNGE
// (flere redeploys på kort tid — 6 på 30 min 12/7, gentaget 13/7) ramte hver
// genstart ALLE periodiske monitors samtidig, og #2395's
// failureIssueThreshold=2 dæmpede kun ÉN isoleret redeploy — to redeploys tæt
// nok på hinanden nåede stadig at bekræfte 2 misses i træk for de ~12 jobs på
// CRON_MONITOR_5MIN, før den næste genstart nåede at gøre noget.
//
// Fix: send et eksplicit "ok" check-in til Sentry for ALLE monitor-configs
// med det samme processen booter — FØR nogen setInterval er sat op (se
// primeCronMonitorCheckIns i cron.js). Det nulstiller Sentrys
// consecutive-miss-streak for hver monitor til 0 ved HVER genstart, så en
// deploy-klynge aldrig ophober nok sammenhængende misses til at nå threshold,
// uanset hvor mange genstarter der sker. En REELT død cron (processen kører
// videre, men jobbet holder op med at ticke) rammes ikke af dette — der sker
// ingen ny boot/priming, så det normale schedule (interval + checkinMargin ×
// threshold) gælder uændret. Matematisk verificeret i cron.deployGrace.test.js.
//
// #2892: dette array er nu den ENESTE plads et periodisk job kan registrere et
// monitor-slug. Hvert slug her SKAL matche et monitorCron("slug", ...)-kald i
// cron.js — backend/cron.monitorCoverage.test.js fejler i begge retninger
// (manglende entry ELLER dødt entry uden opkald).
export const ALL_CRON_MONITORS = [
  ["auctions", CRON_MONITOR_1MIN],
  ["squad-enforcement", CRON_MONITOR_5MIN],
  ["selection-warning", CRON_MONITOR_5MIN],
  ["senior-start-reminder", CRON_MONITOR_5MIN],
  ["debt-warnings", CRON_MONITOR_24H],
  ["board-auto-accept", CRON_MONITOR_30MIN],
  ["board-mandate-auto-accept", CRON_MONITOR_30MIN],
  ["board-mid-season", CRON_MONITOR_30MIN],
  ["daily-season-count-check", CRON_MONITOR_24H],
  ["discord-bot-token-check", CRON_MONITOR_24H],
  ["discord-role-sync", CRON_MONITOR_24H],
  ["discord-dm-outbox-drain", CRON_MONITOR_5MIN],
  ["discord-webhook-outbox-drain", CRON_MONITOR_5MIN],
  // #3624 — afsenderen af den udgående notify-kø. Tikker hvert minut: hele
  // pointen er at resultat-beskeden kommer hurtigt EFTER siden i stedet for at
  // holde etape-køen tilbage FØR den. Et dødt tick betyder tavse resultat-
  // kanaler mens spillet i øvrigt ser sundt ud — derfor monitoreret.
  ["race-notify-outbox-drain", CRON_MONITOR_1MIN],
  ["training-sweep", CRON_MONITOR_5MIN],
  // #4847: samlet daglig traening naar dagens loebsdage lukker. Tikker hvert 5. minut
  // hele doegnet og returnerer normalt (ran:false, skipped:"flag_off"/"before_window"/
  // "awaiting_finalization") uden for vinduet — praecis samme "aerlig check-in hele
  // doegnet"-moenster som sunday-value-refresh, saa 5MIN ikke false-positiver.
  ["training-day-close", CRON_MONITOR_5MIN],
  ["ai-recovery-sweep", CRON_MONITOR_5MIN],
  ["scout-sweep", CRON_MONITOR_5MIN],
  ["wage-deduction-sweep", CRON_MONITOR_5MIN],
  ["starter-squad-heal", CRON_MONITOR_5MIN],
  ["academy-heal", CRON_MONITOR_5MIN],
  ["rider-derive-heal", CRON_MONITOR_5MIN],
  ["ai-trim-heal", CRON_MONITOR_60MIN],
  ["deferred-transfer-heal", CRON_MONITOR_5MIN],
  ["auto-prize", CRON_MONITOR_5MIN],
  ["stage-scheduler", CRON_MONITOR_5MIN],
  // #4147 — halv-finaliserings-vagt. Read-only; ikke gated bag et flag (en vagt der
  // som default er slukket er præcis den fejl den findes for at fange).
  ["race-finalize-watch", CRON_MONITOR_15MIN],
  ["ranking-matview-refresh", CRON_MONITOR_1MIN],
  ["global-rank-weekly-snapshot", CRON_MONITOR_24H],
  ["stall-watchdog", CRON_MONITOR_30MIN],
  ["traffic-retention", CRON_MONITOR_24H],
  ["identity-events-retention", CRON_MONITOR_24H],
  ["balance-drift-watch", CRON_MONITOR_24H],
  ["growth-snapshot", CRON_MONITOR_GROWTH_SNAPSHOT],
  ["entry-generator", CRON_MONITOR_60MIN],
  ["ownership-invariant-watch", CRON_MONITOR_24H],
  ["rider-double-booking-watch", CRON_MONITOR_24H],
  // #6489: trup-port-vagt — daglig READ-ONLY tælling af startliste-rækker i
  // ikke-startede løb som rytteren ikke må køre (anden trup, andet hold,
  // pensioneret). DB-triggeren holder tallet på 0; vagten beviser det.
  ["squad-entry-gate-watch", CRON_MONITOR_24H],
  // #3639: trænings-slot-vagt — daglig tælling af træningsfokus uden hovedrum.
  ["training-slot-health-watch", CRON_MONITOR_24H],
  // #8914: varsel for morgendagens træningsdato (read-only dry-run), hver time.
  ["training-date-forecast", CRON_MONITOR_60MIN],
  ["intake-offer-expiry", CRON_MONITOR_24H],
  ["email-welcome", CRON_MONITOR_5MIN],
  ["email-day1", CRON_MONITOR_60MIN],
  ["email-race-digest", CRON_MONITOR_EMAIL_RACE_DIGEST],
  // #3600: retry-drain for e-mails der fejlede med en retryable Resend-fejl —
  // samme kadence som discord-dm-outbox-drain/discord-webhook-outbox-drain.
  ["email-retry-drain", CRON_MONITOR_5MIN],
  // #2853: daglig mail-sundhedsrapport kl. 08 dansk tid. #6858: vægur-planlagt
  // (08:00 + genforsøg hver hele time til midnat); dags-dedupen i sweepen holder
  // den på én rapport pr. døgn. Crontab-monitoren vogter kl. 08.
  ["email-health-report", CRON_MONITOR_EMAIL_HEALTH],
  // #6858: e-mail-digest kl. 19 (ovenfor) og Discord-digest kl. 20 dansk tid,
  // vægur-planlagt som mail-sundhedsrapporten (crontab-monitor på tidspunktet).
  ["discord-race-digest", CRON_MONITOR_DISCORD_RACE_DIGEST],
  // #5130: Discord-velkomstbesked, samme kadence som email-welcome.
  ["discord-welcome", CRON_MONITOR_5MIN],
  // #7792: besked til dem der stemte hoejt paa et leveret roadmap-punkt.
  ["roadmap-delivered", CRON_MONITOR_5MIN],
  ["alunta-subscription-reconcile", CRON_MONITOR_60MIN],
  // #4514 — forfalds-vagt. Ikke gated bag et flag: en vagt der er slukket som
  // default er præcis den fejl den findes for at fange. Den skriver intet.
  ["alunta-overdue-watch", CRON_MONITOR_24H],
  // #4555 — periode-rul-vagt. Read-only, samme rationale som overdue-watch.
  ["alunta-period-roll-watch", CRON_MONITOR_24H],
  // #3402: sæsondokumentar-sweep — polleren der fylder season_documentaries op
  // for de seneste completed sæsoner (60 min-kadence, samme som entry-generator/
  // discord-race-digest). Idempotent no-op når intet mangler.
  ["season-documentary", CRON_MONITOR_60MIN],
  ["fairplay-scoring", CRON_MONITOR_24H],
  // #3449/#3750: niveau-korrektionens søndags-gate-måling. #6858: vægur-planlagt
  // søndag 00:00 dansk tid (+ hver hele time søndagen ud; målings-claimet holder
  // den på én pr. søndag), crontab-monitor "0 0 * * 0". Boot-run'et i cron.js
  // sender også check-in på andre dage; Sentry forventer så næste søndag 00:00.
  ["market-value-level-correction-gate", CRON_MONITOR_SUNDAY_START],
  // #2892: egen cron-heartbeat-vagt (backup for Sentrys kvote-begrænsede
  // monitorer). Wrappet i monitorCron ligesom alle andre jobs herover, så den
  // selv får et check-in i cron_checkins — ren ensartethed, ikke fordi Sentry-
  // kvoten reelt tillader flere aktive monitorer. Vagten overvåger IKKE sig
  // selv (dør hele cron-processen, fyrer ingen tick — samme blinde vinkel som
  // stall-watchdog'en har for sin egen død).
  ["cron-heartbeat-sweep", CRON_MONITOR_5MIN],
  ["action-timing-flush", CRON_MONITOR_15MIN], // #8101 svartids-loft
  // #4419: søndagens værdi-pipeline (værdi-refresh; markedsblendet fjernet i #6642).
  // #6858: præcis søndag kl. 14:00 dansk tid (SUNDAY_VALUE_FROM_HOUR, ejer 18/10),
  // crontab-monitor "0 14 * * 0" i Europe/Copenhagen med 15 min margin: udebliver
  // kørslen, fyrer Sentry MISSED kl. 14:15. Genforsøg hver hele time til midnat.
  ["sunday-value-refresh", CRON_MONITOR_SUNDAY_VALUE],
];

// ─── UNMONITORED_CRON_TICKS ────────────────────────────────────────────────
// Periodiske registreringer (setInterval / startClockAlignedInterval /
// startWallClockSchedule med trackedTick("label", ...)) i
// cron.js's startCron() der BEVIDST ikke er monitorCron-wrappet. Labellen her
// SKAL matche trackedTick's første argument præcist.
// backend/cron.monitorCoverage.test.js kræver at ethvert periodisk job enten
// er monitorCron-wrappet eller står i denne liste — så en fremtidig
// udvikler der glemmer BEGGE dele får en rød test i stedet for et tavst hul.
export const UNMONITORED_CRON_TICKS = [
  // Sunday-intake-drip er bevidst søndags-gated + claim-idempotent (#2064 S0).
  // #6858: vægur-planlagt søndag 00:00 (+ hver hele time søndagen ud). Den kunne
  // nu få en crontab-monitor (CRON_MONITOR_SUNDAY_START), men en ny Sentry-monitor
  // er en ny løbende udgift, og pull-mekanikken (#3550) skal afløse drippet.
  "sunday-intake-drip",
  // #6590: web push-sweepen er bag app_config.push_enabled (startstadie off) og
  // no-op'er uden VAPID-noegler. En ny Sentry-cron-monitor er en ny loebende
  // udgift; fejl naar stadig Sentry via trackedTick + captureException i sweepen.
  // Tilfoej monitorCron(...) naar push er "on" og der er budget til monitoren.
  "push sweep",
  // #6854: udfalds-vagten prober PostgREST hvert 15. sekund. En Sentry-check-in
  // pr. probe er en ny loebende udgift og stoej, og vagtens eget formaal er at
  // alarmere naar databasen er nede (cron_checkins ligger i databasen). Dens
  // daekning udefra er databasevagten (scripts/ops/db-watchdog.mjs).
  "outage monitor",
  // #7177: akademi-påmindelserne er flag-gated (startstadie off) og dedupet pr.
  // uge. En ny Sentry-cron-monitor er en ny løbende udgift; fejl når Sentry via
  // trackedTick + captureException i cron-funktionen.
  "academy-pull-reminder",
  // #7250: påmindelsen før sæsonskiftet er flag-gated (startstadie off) og
  // databasen sikrer højst én pr. hold, sæson og trin. Samme begrundelse; jobbet
  // advarer selv driften, hvis 7-dages-trinnet mangler 6 dage før skiftet.
  "season-transition-reminder",
  // #7824: mestertitlerne er flag-gated (startstadie off) og idempotente pr. sæson.
  // Samme begrundelse; fejl når Sentry via captureException i tick-funktionen.
  "champion-titles",
  // #8931: køen til ungdomspladser er flag-gated (startstadie off) og idempotent; fejl når Sentry pr. tilmelding og via trackedTick.
  "youth-seat-queue",
  // #7685: skrivningen af potentiale-skøn er flag-gated (startstadie off) og
  // idempotent. Samme begrundelse som ovenfor; fejl når Sentry via trackedTick og
  // det samlede event i modulernes tick-funktioner.
  "potential-estimate-sunday",
  "potential-estimate-team-change",
  // #8604: trend-prognosen er flag-gated og idempotent; fejl når Sentry via tick-funktionen.
  "prognosis-trend",
  // #7879: talentmærkerne er flag-gated (startstadie off) og idempotente pr. dato.
  // Samme begrundelse; fejl når Sentry via captureException i tick-funktionen.
  "talent-marks-daily",
  // #8931: vagten over ledige ungdomspladser læser kun og er dedupet pr. trup og grænse. En ny
  // Sentry-cron-monitor er en ny løbende udgift; fejl når Sentry via trackedTick.
  "youth-places-watch",
  // #9081: kerne-rejse-milepaelene er ren analytics, idempotente via
  // user_milestones. En ny Sentry-cron-monitor er en ny loebende udgift; fejl naar
  // Sentry via sweepens egen captureException.
  "journey-milestones",
  // #9435: saesonskiftet er flag-gated, og en ny Sentry-cron-monitor er en ny loebende
  // udgift. Jobbet sender selv status kl. 16.45 og 16.55 og alarm, naar det venter.
  "season cutover",
  // #8531: aldringens fald er flag-gated (startstadie off) og idempotent; mistede nætter
  // indhentes. Samme begrundelse; fejl når Sentry via trackedTick, og jobbet alarmerer selv, når
  // et point er mere end et døgn over tiden.
  "gradual aging",
  // #2490: kontrollen af rytterens gemte historie er flag-gated (startstadie off) og idempotent; en
  // mistet dag indhentes af den næste. Samme begrundelse; fejl og fundne huller når Sentry.
  "rider history check",
];
