// #4948 · GET /api/feature-flags: det lette, globale svar paa "er denne
// funktion taendt for MIG?" for de flag en spillerflade maa spoerge om.
//
// ── HVORFOR ET EGET ENDPOINT ────────────────────────────────────────────────
// Hjaelp-siden havde tre flag-gatede dele og tre forskellige mekanismer:
// mandatet spurgte GET /board/room, "raceDay" var hardkodet skjult fordi
// race_engine_v4 kun var spiller-synligt paa et per-loeb-endpoint, og
// traenings-blokkene var hardkodet til den gamle model. Dette endpoint er den
// ene mekanisme, saa en flade kan foelge flaget i stedet for en kodelinje der
// skal flippes i haanden samme dag som flaget.
//
// ── HVAD DET ALDRIG GOER ───────────────────────────────────────────────────
// Det laeser KUN noeglerne i PLAYER_VISIBLE_FLAG_KEYS (stageFlagCatalog.js),
// aldrig "alle app_config-raekker": app_config rummer ogsaa tal, tidsstempler
// og ops-kontakter der ikke er spillerens. Svaret er booleans, aldrig det raa
// stadie, saa "beta" og vaerdien i databasen ikke laekker til en spiller der
// ikke er beta-tester.
//
// ── HVEM SPOERGER ──────────────────────────────────────────────────────────
// /help er offentlig (#2042), saa endpointet kraever IKKE login:
//   - uden Authorization-header: evalueret som en anonym spiller (on = true,
//     beta og off = false).
//   - med header: den kanoniske requireAuth (et ugyldigt token faar 401 som
//     alle andre ruter), og derefter samme laese-gate som /board/room:
//     admin/beta-tester ser ogsaa beta-stadiet.
// Flag evalueres med den relevante serverregel for den samme viewer.
import { isMarketTransportEnabled2176 } from "../lib/marketBeta2176.ts";
import express from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { logRateLimited } from "../lib/rateLimitLog.ts";
import { evaluateFlagStage } from "../lib/featureStage.js";
import { TRAIN_NOW_BONUS_FLAG_KEY } from "../lib/trainNowBonus7737.ts";
import { evaluateTrainNowInstantFlag, TRAIN_NOW_INSTANT_FLAG_KEY } from "../lib/trainNowFlagStages.js";
import { ADMIN_STAGE_FLAG_KEYS, PLAYER_VISIBLE_BINARY_FLAG_KEYS, PLAYER_VISIBLE_FLAG_KEYS, isAdminStage } from "../lib/stageFlagCatalog.js";
import { isMidnightSettledDate, parseTrainingMidnightFrom, TRAINING_MIDNIGHT_FROM_KEY } from "../lib/trainingMidnight.js";
import { DEVELOPMENT_CURVE_B_FLAG_KEY, readDevelopmentCurveBParams } from "../lib/developmentCurveBFlag.ts";
import { DEVELOPMENT_XP_FLAG_KEY, loadDevelopmentXp } from "../lib/developmentXpFlag.ts";
import { copenhagenDateString } from "../lib/copenhagenTime.js";
import { isConditionModelV2Enabled, RACE_DATE_TRAINING_DAY_FLAG_KEY } from "../lib/conditionModelV2Flag.js";
import { DAY_WORDS_7725_FLAG_KEY, evaluateDayWords7725Flag } from "../lib/dayWords7725Flag.js";
import { FATIGUE_NOW_7801_FLAG_KEY, evaluateFatigueNow7801Flag } from "../lib/riderFatigueNowFlag.js";

/** Udfaldet af en læsning, der er sat i gang. Den afviser aldrig, så flere kan køre samtidig og meldes i fast rækkefølge. */
const settle = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));

async function readFlagRows(supabase, keys) {
  // #9435: training_midnight_from laeses i samme opslag; kun det afledte ja/nej forlader serveren.
  const { data, error } = await supabase.from("app_config").select("key,value").in("key", [...keys, TRAINING_MIDNIGHT_FROM_KEY]);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("feature flags: invalid app_config response");
  return new Map(data.map(({ key, value }) => [key, value]));
}

/**
 * { <noegle>: boolean } for hver noegle i allowlisten. En fejlet batch lukker
 * alle flag; manglende eller ukendte værdier lukker det enkelte flag.
 *
 * #6103: hent allowlisten i ét opslag. Ingen delt cache: ejerens flag-flips
 * ses ved næste request. Databasefejl lukker alle flag og rapporteres særskilt
 * fra et bevidst off; en manglende række er stadig off.
 *
 * #5319: `onDegraded` kaldes når batchen fejlede, så endpointet kan sige at
 * svaret er "ukendt", ikke "slukket". Værdierne er de samme (alt off).
 *
 * #9329: `isBetaTester` må være et løfte. Så læses beta-status og kontakterne samtidig, og bagefter
 * læses de afledte forudsætninger samtidig. Svar og fejlmeldinger er de samme som én ad gangen.
 */
// `today` (dansk dato) injiceres i tests (AGENTS.md regel 16); i drift er det dagens dato i Koebenhavn.
export async function readPlayerFeatureFlags(supabase, { isBetaTester = false, isAdmin = async () => false, reportError = () => {}, onDegraded = () => {}, today = copenhagenDateString, now = Date.now } = {}) {
  const keys = PLAYER_VISIBLE_FLAG_KEYS;
  const readingRows = settle(readFlagRows(supabase, keys));
  const viewerIsBeta = await isBetaTester;
  const rows = await readingRows;
  const stages = rows.value ?? new Map();
  if (rows.error) {
    onDegraded();
    reportError(rows.error, { tags: { route: "/feature-flags", read: "app_config" } });
  }
  // #3564: et binaert flag evalueres som for en anonym viewer (kun "on" er true).
  const flags = Object.fromEntries(keys.map((key) => {
    const stage = stages.get(key);
    // #8959: follow the strict stages enforced by the Train now database guards.
    const enabled = key === TRAIN_NOW_INSTANT_FLAG_KEY || key === TRAIN_NOW_BONUS_FLAG_KEY
      ? evaluateTrainNowInstantFlag(stage, { isBetaTester: viewerIsBeta })
      : evaluateFlagStage(stage, {
        isBetaTester: PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes(key) ? false : viewerIsBeta,
      });
    return [key, enabled];
  }));
  // #9465: trinnet "admin" er kun tændt for admin. Rollen slås kun op, når en kontakt står dér, og en fejl er off.
  const adminOnly = ADMIN_STAGE_FLAG_KEYS.filter((key) => isAdminStage(key, stages.get(key)));
  if (adminOnly.length > 0) {
    const admin = await settle(isAdmin());
    if (admin.error) reportError(admin.error, { tags: { route: "/feature-flags", read: "admin_role" } });
    for (const key of adminOnly) flags[key] = admin.value === true;
  }
  // Kun en tændt kontakt koster et opslag. `condition_model_v2` bruges af to kontakter og læses én gang.
  const fatigueOn = flags[FATIGUE_NOW_7801_FLAG_KEY] && evaluateFatigueNow7801Flag(stages.get(FATIGUE_NOW_7801_FLAG_KEY));
  const start = (needed, read) => (needed ? settle(read()) : null);
  const [curveB, xp, conditionV2, market] = await Promise.all([
    start(flags[DEVELOPMENT_CURVE_B_FLAG_KEY], () => readDevelopmentCurveBParams({ supabase, now })),
    start(flags[DEVELOPMENT_XP_FLAG_KEY], async () => loadDevelopmentXp({ supabase, now, tickDate: today(), log: { warn() {}, error() {} } })),
    start(flags[RACE_DATE_TRAINING_DAY_FLAG_KEY] || fatigueOn, () => isConditionModelV2Enabled(supabase)),
    start(flags.auto_accept_enabled, () => isMarketTransportEnabled2176(supabase)),
  ]);
  /** Kontakten følger sin forudsætning. En fejlet læsning er off og meldes. */
  const follow = (key, outcome, read) => {
    flags[key] = Boolean(outcome.value);
    if (outcome.error) reportError(outcome.error, { tags: { route: "/feature-flags", read } });
  };
  // Codex #7192: kurve B er kun reelt taendt, naar motoren ogsaa har gyldige params
  // (loadDevelopmentCurveB falder ellers tilbage til dagens model). Hjaelp foelger
  // motoren, saa teksten aldrig beskriver en kurve der ikke koerer.
  // #7390: params laeses kun fra private_config, ikke-strict og cachet 60 s;
  // kun et ja/nej forlader serveren, aldrig tallene.
  if (curveB) {
    if (curveB.error) throw curveB.error;
    flags[DEVELOPMENT_CURVE_B_FLAG_KEY] = Boolean(curveB.value);
  }
  // Codex P2 #8376: XP er kun reelt taendt, naar motoren faar en model for dagens dato
  // (startdatoen naaet + gyldige params i private_config). Hjaelp foelger motoren, saa
  // XP-teksten aldrig vises foer XP koerer. Kun et ja/nej forlader serveren; loggen er
  // tavs her (motoren logger selv hoejlydt ved tick), og en fejl er off.
  if (xp) follow(DEVELOPMENT_XP_FLAG_KEY, xp, "development_xp");
  // #7536: motoren bruger kun reglen under condition_model_v2 (og dens forudsaetninger),
  // saa Hjaelp-blokken foelger samme kaede. En fejlet eller ugyldig kaede er off.
  if (flags[RACE_DATE_TRAINING_DAY_FLAG_KEY]) follow(RACE_DATE_TRAINING_DAY_FLAG_KEY, conditionV2, "condition_model_v2");
  // #7725: motoren tager kun den eksakte streng "on" (ikke boolean true fra det gamle
  // skema), og Hjaelp foelger motoren, saa teksten aldrig beskriver ord der ikke kommer.
  if (flags[DAY_WORDS_7725_FLAG_KEY] && !evaluateDayWords7725Flag(stages.get(DAY_WORDS_7725_FLAG_KEY))) {
    flags[DAY_WORDS_7725_FLAG_KEY] = false;
  }
  // #7801: motoren tager kun den eksakte streng "on", og live-tallet er kun et andet tal end
  // åbningen under condition_model_v2. Hjaelp foelger samme kaede, saa teksten aldrig
  // beskriver et tal, der ikke vises. En fejlet kaede er off.
  if (fatigueOn) follow(FATIGUE_NOW_7801_FLAG_KEY, conditionV2, "condition_model_v2");
  else flags[FATIGUE_NOW_7801_FLAG_KEY] = false;
  // #9435 pakke 0: Hjaelp beskriver afregningen kl. 24 fra og med tændingsdatoen, samme regel som
  // afregningen selv (isMidnightSettledDate). En ugyldig værdi er off og meldes; datoen sendes aldrig.
  try {
    flags.training_midnight_settlement = isMidnightSettledDate(today(), parseTrainingMidnightFrom(stages.get(TRAINING_MIDNIGHT_FROM_KEY) ?? null));
  } catch (error) {
    flags.training_midnight_settlement = false;
    reportError(error, { tags: { route: "/feature-flags", read: TRAINING_MIDNIGHT_FROM_KEY } });
  }
  if (market) follow("auto_accept_enabled", market, "market_commitment_6181");
  return flags;
}

/**
 * @param {object} deps
 * @param {object} deps.supabase             service-klienten (samme som api.js)
 * @param {Function} deps.requireAuth        api.js' kanoniske auth-middleware
 * @param {Function} deps.isViewerBetaTester (req) => Promise<boolean>, api.js' laese-gate
 * @param {Function} [deps.isViewerAdmin]    (req) => Promise<boolean>, api.js' admin-tjek (#9465)
 * @param {Function} [deps.reportError]      (error, context) — captureException i prod
 */
export function createFeatureFlagsRouter({ supabase, requireAuth, isViewerBetaTester, isViewerAdmin = async () => false, reportError = () => {}, today = copenhagenDateString, now = Date.now }) {
  const router = express.Router();

  // Offentligt endpoint → et direkte rateLimit()-kald (ikke buildLimiter-
  // factory'en), saa CodeQL js/missing-rate-limiting kan spore det; samme valg
  // som collectLimiter i api.js. Siden spoerger én gang pr. visning, saa
  // loftet er rigeligt for flere spillere bag samme NAT.
  const featureFlagsLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req) => `feature-flags:${ipKeyGenerator(req.ip)}`,
    skip: () => process.env.RATE_LIMIT_DISABLED === "1",
    handler: (req, res) => {
      logRateLimited("feature-flags", req);
      res.set("Retry-After", "60");
      res.status(429).json({
        error: "Too many requests in a short time. Wait a moment.",
        errorCode: "rate_request",
        code: "rate_limited",
        limiter: "feature-flags",
        retry_after_seconds: 60,
      });
    },
  });

  function fail(error, req, res) {
    reportError(error, { tags: { route: "/feature-flags", method: req.method } });
    if (!res.headersSent) res.status(500).json({ error: "Could not read feature flags" });
  }

  async function sendFlags(req, res, { authenticated }) {
    try {
      const isBetaTester = authenticated && isViewerBetaTester(req).then((beta) => beta === true);
      let degraded = false;
      const flags = await readPlayerFeatureFlags(supabase, { isBetaTester, isAdmin: async () => authenticated && isViewerAdmin(req), reportError, onDegraded: () => { degraded = true; }, today, now });
      // Svaret afhaenger af viewerens beta-status og af et flag ejeren kan
      // flippe naar som helst: ingen cache, heller ikke i browseren.
      res.set("Cache-Control", "no-store");
      // #5319: `degraded` = DB-laesningen fejlede; klienten behandler svaret som
      // ukendt (samme alt-off), saa en aaben fane ikke skifter katalog paa en fejl.
      res.json(degraded ? { flags, degraded: true } : { flags });
    } catch (error) {
      fail(error, req, res);
    }
  }

  router.get("/", featureFlagsLimiter, async (req, res) => {
    if (!req.headers.authorization) return sendFlags(req, res, { authenticated: false });
    try {
      await requireAuth(req, res, () => sendFlags(req, res, { authenticated: true }));
    } catch (error) {
      fail(error, req, res);
    }
  });

  return router;
}
