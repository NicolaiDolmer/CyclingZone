// MUST be first import (#2186): kører dotenv + Sentry.init FØR express (og alt der
// transitivt loader express) importeres. ESM evaluerer imports i kilde-rækkefølge, så
// en tidligere `import express` ville ellers loade Express uinstrumenteret medmindre
// processen startes med `node --import ./instrument.mjs`. Denne side-effect-import gør
// instrumenteringen robust uanset Railways start-command (som ikke bruger --import →
// "[Sentry] express is not instrumented", 1× pr. deploy). instrument.mjs er idempotent
// (initSentry() har en enabled-guard), så dobbelt-load via --import er harmløst.
import "./instrument.mjs";

import { fileURLToPath } from "url";
import { dirname, join } from "path";
import dotenv from "dotenv";

// Load .env FIRST before any other imports use process.env
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
dotenv.config({ path: join(__dirname, ".env"), quiet: true });

import { setupSentryExpressErrorHandler } from "./lib/sentry.js";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetchWithRetry } from "./lib/supabaseFetchRetry.js";
import { isAllowedOrigin } from "./lib/corsOrigin.js";
import { createHealthRouter } from "./lib/healthRoutes.ts";
import { errorMiddleware, shouldReportToSentry } from "./lib/errorMiddleware.js";
import { normalizeRequestBody } from "./lib/normalizeRequestBody.js";
import apiRoutes from "./routes/api.js";
import { createComebackRouter } from "./routes/comeback.js"; // #5643
import { createBoardVerdictRouter } from "./routes/boardVerdict.js"; // #5753
import { createPublicStageRouteRouter } from "./routes/publicStageRoute.js"; // #6574
import { createTeamNameCheckRouter } from "./routes/teamNameCheck.ts";
import { startCron, awaitCronsIdle, getCronInFlight, stopCronScheduling } from "./cron.js";
import { createActionTimingMiddleware, flushActionTimingOnShutdown } from "./lib/actionTimingMonitor8101.js"; // #8101
import { flushRateLimitLog } from "./lib/rateLimitLog.ts";
import { createRequestLogMiddleware9086 } from "./lib/requestLog9086.js"; // #9086
import { startDirectDbProbe, stopDirectDbProbe, closeDirectDbLine } from "./lib/directDbProbe.ts"; // #8143
import { startConfigCacheSwitch, stopConfigCacheSwitch } from "./lib/configCache8143.js"; // #8143 (H)

const app = express();
// Express 5 default; laast eksplicit 11/9 (#4565): ingen nestede/array-query-noegler
// i repoet, simple er sikrere end qs. Aendr kun sammen med en test der viser behovet.
app.set("query parser", "simple");
const PORT = process.env.PORT || 3001;

// Railway/Vercel terminate TLS upstream; trust the first proxy hop so req.ip
// reflects the real client (X-Forwarded-For) for rate-limit key fallback.
app.set("trust proxy", 1);
// #8101: svartid for de ti vigtigste handlinger. Først, så hele serverens tid tæller.
app.use(createActionTimingMiddleware());
// #9086: et referencenummer pr. kald (loglinje, svarhovedet X-Request-Id, Sentry-tag).
// Før helmet/cors/parsere, så også afviste kald og defekt JSON får et nummer.
app.use(createRequestLogMiddleware9086());

// Security-hardening (2026-06-20): eksplicit HSTS bag Railway/Vercel-TLS. Defense-in-depth
// — instruerer browsere til at tvinge HTTPS i 1 år (inkl. subdomæner) selv hvis et
// proxy-led skulle fejle. maxAge i sekunder (31536000 = 365 dage).
app.use(helmet({ hsts: { maxAge: 31536000, includeSubDomains: true } }));
const ALLOWED_ORIGINS = [
  // cyclingzone.org = primary siden 11/6 (#1296); apex er canonical, www redirecter.
  "https://cyclingzone.org",
  "https://www.cyclingzone.org",
  // Legacy beta-URL — redirecter til .org på Vercel-niveau, men beholdes i CORS
  // som sikkerhedsnet for cachede SPA-bundles der stadig kalder API'et direkte.
  "https://cycling-zone.vercel.app",
  process.env.FRONTEND_URL,
  "http://localhost:5173",
  "http://localhost:4173",
].filter(Boolean);
app.use(cors({ origin: (origin, cb) => cb(null, isAllowedOrigin(origin, ALLOWED_ORIGINS)), credentials: true }));
// Webhooks skal have rå body (signatur/verifikation) → undtag fra JSON-parseren.
// #4565 (Express 5 / body-parser 2): mekanismen bag undtagelsen er skiftet. I
// body-parser 1 satte rå-parseren `req._body`, og json-parseren tjekkede netop
// det flag. body-parser 2 har ingen `_body` længere — den springer i stedet over
// når `onFinished.isFinished(req)` er sand, hvilket den er efter at rå-parseren
// har læst hele request-streamen. Nettoeffekten er uændret (verificeret: rå
// Buffer overlever den globale express.json()), men kommentaren ville ellers
// pege på et flag der ikke findes.
app.use("/api/billing/alunta-webhook", express.raw({ type: "*/*" }));
// #2853: Resend-webhooken signeres med Svix-skemaet — HMAC over de RÅ bytes,
// se backend/lib/resendWebhook.js. Samme undtagelse fra JSON-parseren.
app.use("/api/email/resend-webhook", express.raw({ type: "*/*" }));
app.use(express.json({ limit: "10mb" }));
// #4565 — Express 5's body-parser lader `req.body` være undefined når intet
// parses; her sættes Express 4's `{}`-default tilbage. Fuld begrundelse +
// webhook-analyse i lib/normalizeRequestBody.js. Skal stå EFTER alle parsere.
app.use(normalizeRequestBody);

// #5643: POST /api/season/comeback (parkeret hold tilbage efter Global Rank). Egen
// route-fil, monteret FØR apiRoutes, fordi routes/api.js er låst af en anden bølge.
app.use("/api/season/comeback", createComebackRouter({
  supabase: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
    global: { fetch: createSupabaseFetchWithRetry() }, // #7917
  }),
}));
// #5753: GET /api/board/verdict/:seasonId (bestyrelsens dom i saesonrecappen). Samme
// begrundelse som comeback-routeren ovenfor: egen fil, monteret FOER apiRoutes.
app.use("/api/board/verdict", createBoardVerdictRouter({
  supabase: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
    global: { fetch: createSupabaseFetchWithRetry() }, // #7917
  }),
}));
// #6574: GET /api/public/stage-route/:stageId (etapens rute til road book-billedet).
// Offentlig og read-only, whitelistet udsnit. Samme mønster: egen fil, FØR apiRoutes.
app.use("/api/public/stage-route", createPublicStageRouteRouter({
  supabase: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
    global: { fetch: createSupabaseFetchWithRetry() }, // #7917
  }),
}));
// GET /api/public/team-name (er holdnavnet optaget?). Oprettelsen spørger før login. Samme mønster.
app.use("/api/public/team-name", createTeamNameCheckRouter({
  supabase: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
    global: { fetch: createSupabaseFetchWithRetry() }, // #7917
  }),
}));
app.use("/api", apiRoutes);
// POST /api/admin/sync-uci fjernet 2026-06-12 (#1207, ejer-Option A): UCI-sync er
// pensioneret efter relaunch til fiktive ryttere — uci_points er frossen, og
// sheetsSync.js + verify-scriptet er slettet (git-historik er revert-stien).
// Routes må ikke genopstå her i server.js — backend/routes/api.js ejer admin-routes.

// #5905: Railway uses DB-independent /health for deployment liveness, so a
// recovery hotfix can deploy during a DB outage. /health/ready retains the
// bounded DB check for deployment smoke and monitoring (never cached).
const healthSupabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false },
});
app.use(createHealthRouter({ supabase: healthSupabase }));

// #5144: Sentry ser fejlen FØR vores handler (den kalder next(err) videre).
// `shouldHandleError` deler status-udledning med errorMiddleware, så en 4xx
// aldrig capturees som driftshændelse, og de to kan ikke drifte fra hinanden.
setupSentryExpressErrorHandler(app, { shouldHandleError: shouldReportToSentry });
app.use(errorMiddleware);

const server = app.listen(PORT, () => {
  console.log(`🚴 Cycling Zone Manager API — port ${PORT}`);
  startCron();
  // #8143: måleprøven for den direkte linje. Uden DIRECT_DB_URL sker der intet.
  startDirectDbProbe({ supabase: healthSupabase });
  startConfigCacheSwitch({ supabase: healthSupabase }); // #8143 (H): config_cache_8143, slukket = som før
});

// Graceful shutdown — Railway sender SIGTERM før dyno-kill ved deploy. Uden
// denne handler kunne en cron-tick midt i en sæson-transition afbrydes (cron.js
// håndhæver idempotens per fase, men shutdown bør stadig vente).
//
// #4150: 30s var kosmetik. Railways drainingSeconds havde default 0 — SIGTERM
// blev fulgt af SIGKILL uden ophold, så ventetiden herunder nåede aldrig at
// betyde noget (deployment e230f2c3, jf. #4147). Begge halvdele er nu hævet:
// backend/railway.json sætter drainingSeconds=150, og vinduet her er 120s, så
// et løb (90-110s at afslutte) kan nå at blive færdigt. De 30s luft mellem de
// to tal sikrer at processens eget process.exit(0) altid vinder over SIGKILL,
// så "[shutdown] alle cron-ticks afsluttet" faktisk når i deploy-loggen.
// backend/railway.deployConfig.test.js håndhæver at de to tal følges ad.
const SHUTDOWN_TIMEOUT_MS = 120_000;
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} received — stopper accept af nye requests`);
  server.close(() => console.log("[shutdown] HTTP server lukket"));
  // #4150: stop planlægning af NYE cron-ticks før vi venter. Den gamle og den
  // nye proces kører side om side i hele drain-vinduet, og uden dette ville
  // den gamle blive ved med at fyre ticks parallelt med den nye i op til 150s.
  stopCronScheduling();
  stopDirectDbProbe(); // #8143
  stopConfigCacheSwitch(); // #8143 (H)
  const inFlight = getCronInFlight();
  if (inFlight > 0) {
    console.log(`[shutdown] venter på ${inFlight} cron-tick(s) (timeout ${SHUTDOWN_TIMEOUT_MS}ms)`);
  }
  const idle = await awaitCronsIdle(SHUTDOWN_TIMEOUT_MS);
  if (!idle) {
    console.warn(`[shutdown] timeout — ${getCronInFlight()} cron-tick(s) stadig in-flight ved exit`);
  } else {
    console.log("[shutdown] alle cron-ticks afsluttet");
  }
  flushRateLimitLog(); // #9369: skriv det sidste minuts afviste kald
  await flushActionTimingOnShutdown(); // #8101: gem det igangværende kvarters svartider
  // #8143: den direkte linjes pulje lukkes pænt, efter baggrundsjobbene.
  await closeDirectDbLine();
  process.exit(0);
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
