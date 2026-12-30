# ARCHITECTURE — Teknisk Reference

## Stack

#6061 (infrastruktur live, read-only verificeret 6/10):
`database/2026-10-05-6061-compensation-ledger.sql` indeholder
`training_compensation_receipts` og service-only RPC
`apply_training_compensation_6061`. En særskilt kvittering pr. rytter/sæson/løbsdag
beskytter gentagne reparationer og afviser almindelig træning på samme slot.
Kildekontrol, korte tabel-låse og compare-before-write beskytter atomisk
evnekompensation; historiske rapporter/condition-afregninger rekonstrueres ikke.
Den aktuelle writer og kilde-hashes ligger i
`database/2026-10-05-6129-compensation-slim-source.sql`; begge migrationer er
registreret i prod. En konkret kompensationskørsel kræver separat ejer-go.

| Lag | Teknologi | Deploy |
|-----|-----------|--------|
| Frontend | React 18 + Vite + Tailwind CSS | Vercel; production build selection: [VERCEL_BUILD_RULES.md](VERCEL_BUILD_RULES.md) |
| Backend | Node.js + Express (ES modules) | Railway |
| Database / Auth | Supabase (PostgreSQL + RLS) | Supabase cloud |
| Error tracking | Sentry (`@sentry/node`, `@sentry/react`) | Railway + Vercel |
| Realtime sync | Cron (backend/cron.js, 60s interval) | Railway (via backend-processen) |
| UCI sync (automatisk) | GitHub Actions cron (onsdag 06:17 UTC) → scripts/uci_scraper.py → ProCyclingStats → Google Sheets + Supabase | GitHub Actions |
| UCI stale-data monitor | Daglig `backend/cron.js` safety-net → `rider_uci_history.synced_at` freshness alert (>8 dage) | Railway (via backend-processen) |
| UCI sync (manuel) | Fjernet 2026-06-12 (#1207): sync-uci-endpoint + sheetsSync.js slettet — uci_points er frossen | — |
| Stats sync (dyn_cyclist) | Fjernet 2026-06-12 (#1180 pkt 4): endpoint + dynCyclistSync.js slettet — spillet ejer selv stats efter #677 | — |

`recharts` er installeret i frontend og bruges til rytterens `Udvikling`-tab.

---

## Frontend PWA contract (#6584)

`frontend/public/sw.js` serves navigation responses from the network, using navigation preload when available and falling through to the original request if preload rejects. Network failure returns only the standalone offline document. The worker never caches app HTML, bundles or API/Supabase data. Its versioned cache contains only EN/DA offline documents and their favicon; only the exact same-origin favicon image has a network-first cache fallback. Activation removes older caches with the worker's own prefix. Authentication and release-update behavior remain with their existing owners.

The offline retry button follows PAGE_TEMPLATES/TASTE P16's mobile/coarse-pointer target floor. Installation remains a progressive enhancement through the existing stable manifest, icons and browser-controlled consent. No offline game data or write queue is provided.

The offline document probes its original same-origin route with an uncached HEAD request. A visible tab resumes probing after `visibilitychange`, `pageshow` or `online`, subject to the retry backoff. One request can be in flight. A successful response stops the listeners and timer before reloading. A tab-local timestamp spaces out further automatic reloads when the following navigation still fails. The manual retry button remains available.

For an emergency rollback, deploy a no-op worker at the existing `/sw.js` URL so installed clients can update to it. Its install handler calls `skipWaiting()`. Its activate handler removes only `cz-sw-` caches and unregisters that registration. The no-op worker has no fetch handler and leaves open tabs to reload normally. Keep serving the replacement while existing clients can still check for it.

## Frontend server data

The incremental TanStack Query migration is specified in [FRONTEND_DATA_RULES.md](FRONTEND_DATA_RULES.md). Market hooks own migrated server data; other routes retain their existing owners until migrated.

## Frontend Routes

```
/login                → LoginPage
/dashboard            → DashboardPage
/riders               → RidersPage
/riders/:id           → RiderStatsPage
/auctions             → AuctionsPage
/auctions/history     → AuctionHistoryPage
/transfers            → TransfersPage
/team                 → TeamPage
/teams                → TeamsPage
/teams/:id            → TeamProfilePage
/standings            → StandingsPage
/board                → BoardPage
/notifications        → NotificationsPage
/compare              → RiderComparePage
/profile              → ProfileRedirect → /managers/:ownTeamId
/managers/:teamId     → ManagerProfilePage
/activity             → ActivityPage
/activity-feed        → redirect til /notifications
/watchlist            → WatchlistPage
/finance              → FinancePage
/help                 → HelpPage
/hall-of-fame         → HallOfFamePage
/season-preview       → SeasonPreviewPage
/season-end           → SeasonEndPage
/head-to-head         → HeadToHeadPage
/patch-notes          → PatchNotesPage
/races                → RacesPage (hub: tabs Kalender · Bibliotek · Point & præmier · Indberét · Godkend [admin]; ?tab= styrer initial tab)
/resultater           → ResultaterPage
/rider-rankings       → RiderRankingsPage
/race-archive         → redirect → /resultater?tab=archive
/race-archive/:raceSlug → RaceHistoryPage
/race-points          → RacePointsPage (alias for /races?tab=points)
/admin                → AdminLayout (tabs: season · economy · users · data · system — pages/admin/*)
```

---

## Backend API Endpoints (primært `backend/routes/api.js`)

### Ranking refresh events (#5692, staging verification 6/10)
`ranking_refresh_work_state` records relevant source changes transactionally.
Backend polling drains captured versions through service-only claim, renewal,
token-fenced concurrent refresh and atomic completion RPCs. Clean ticks perform
no full refresh; result publication schedules background work. SQL must be
applied before the backend change. Contract and staging evidence:
[GAME_INVARIANTS.md](GAME_INVARIANTS.md#durable-ranking-events-5692-ejer-210--prioritet-610).

M1 shadow maintenance (#6765, design PR #6849) adds a race-grain contribution
table, append-only queue and four keyed summaries alongside the legacy views.
Successful passes and clean cron ticks process bounded shadow batches behind
  ranking_shadow_enabled (seed off, fail closed; source triggers skip off writes,
  with one collapsed rebuild marker and mandatory repair on later enable); the
existing five matviews remain the reader/heartbeat contract. Quiescent parity
checks compare both EXCEPT ALL directions and report drift to Sentry, daily per
backend client outside 19-22 Europe/Copenhagen. The staging every-pass override
also respects the peak window. Every invocation logs queue length/pass duration;
queue >10,000 or pass >20s alarms in Sentry. No reader swap is included.
M1.5 recomputes rider transfers from contribution rows only, bounds each claim
to p_max_items, drains up to 20 batches/8s per pass and alarms on a queue head
older than 30 minutes while enabled. A leased pass first drains every queue item
of its claimed version (watermark read after the claim; hard caps 100 batches/45s),
and a rebuild expands into durable per-race items plus one per-season sweep per
batch (Codex P1/P2, 31/10).

### Spillersynlige feature-flags (#4948, #6103)
GET `/api/feature-flags` læser kun `PLAYER_VISIBLE_FLAG_KEYS` som `key,value`
i ét `app_config`-opslag. Svaret evalueres pr. viewer gennem `evaluateFlagStage`:
`on` er synligt, `beta` kræver beta/admin, og manglende/ukendte værdier er `off`.
En fejlet batch lukker alle flag og rapporteres til drift; rå værdier returneres
aldrig. Ingen delt cache og `Cache-Control: no-store` bevarer flag-flips ved næste
request. Endpointet kræver ikke login, men en sendt token skal verificeres først.

### Brugte løbsdage (#5860)
`race_day_participation` bevarer faktisk deltagelse pr. rytter/sæson/løbsdag efter holdskifte og snapshot-retries. Private claims optages før etaperesultater og start-snapshots. `find_spent_race_days` er en service-only RPC med scalar JSON, så feltets størrelse ikke rammer PostgRESTs tabel-loft. `raceSpentDays.js` bruger eksisterende resultater/snapshots i backend-før-migration-vinduet. Historisk, ejer-godkendt genopretning i `recover_transferred_race_loads` bevarer immutable snapshots; `training_race_loads.duplicate_of_race_id/duplicate_of_stage_number` refererer det oprindelige bidrag. Tilstanden tæller kun originale belastninger, mens det atomiske afregningsbevis omfatter alle rækker. SSOT: [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md), [TRAINING_RULES](TRAINING_RULES.md).

### Rankings (#5176)
`backend/routes/rankings.ts` monteres af api.js bag den eksisterende auth- og
rate-limit-kæde. GET `/api/rankings/global` (valgfri team_id), `/riders`
(season_id, valgfri rider_ids eller top=5), `/standings` (season_id),
`/race-points` (season_id eller race_ids), `/race-count` (team_id) og
`/honours` (season_id). Matview-aggregater læses med service_role; honours
anvender desuden brugerens RLS på rider/team-display før top-5.
Kontrakt og release-status: [SUPABASE_SECURITY_ADVISORS.md](SUPABASE_SECURITY_ADVISORS.md).

### Riders
```
GET  /api/riders                  q, team_id, free_agent, u25, min_uci, max_uci, sort, order, page (skjuler is_retired)
GET  /api/riders/:id
GET  /api/riders/:id/watchlist-count
POST /api/riders/:id/view
```

### Auctions
```
GET  /api/auctions
POST /api/auctions                 { rider_id, starting_price, requested_start }
POST /api/auctions/:id/bid         { amount }
PATCH /api/auctions/:id/proxy      { max_amount }
DELETE /api/auctions/:id/proxy
POST /api/auctions/:id/finalize
```

### Transfers
```
GET    /api/transfers
POST   /api/transfers              { rider_id, asking_price }
DELETE /api/transfers/:id
POST   /api/transfers/offer        { listing_id, offer_amount }
POST   /api/transfers/:id/offer    { offer_amount }
GET    /api/transfers/my-offers
PATCH  /api/transfers/offers/:id   { action: accept|reject|counter, counter_amount }
GET    /api/transfers/swaps
POST   /api/transfers/swaps        { offered_rider_id, requested_rider_id, cash_adjustment }
PATCH  /api/transfers/swaps/:id    { action: accept|reject|counter|withdraw, counter_cash }
```

### Rider Loans
```
GET   /api/loans
POST  /api/loans                  { rider_id, from_team_id, loan_fee, end_season, buy_option_price }
PATCH /api/loans/:id              { action: accept|reject }
```

### Finance Loans
```
GET   /api/finance/loans
POST  /api/finance/loans          { loan_type, amount }
POST  /api/finance/loans/:id/repay { amount }
```

### Teams & Managers
```
PUT /api/teams/my                { name, manager_name }
GET /api/teams/:id
GET /api/managers/:teamId
```
- `GET /api/teams/my` er fjernet (#1264) — den var død kode (skygget af `GET /api/teams/:id`, `:id="my"` → 404)

### Notifications
```
GET   /api/notifications
PATCH /api/notifications/:id/read
PATCH /api/notifications/read-all
```
- Frontend læser og markerer i praksis notifikationer direkte mod Supabase-tabellen under RLS; backend-routes findes stadig til samme domæne

### Board
```
GET  /api/board/status            → { board, outlook, personality, identity_profile, standing, riders, snapshots,
                                       request_status, request_options, team_members, team_dna, dna_suggestions,
                                       active_consequences, bonus_offer, board_feed, auto_accept, identity_basis }
POST /api/board/proposal          { plan_type, focus }
POST /api/board/sign              { plan_type, focus, negotiations? }
POST /api/board/request           { request_type }
POST /api/board/renew
GET  /api/board/dna-suggestions   → { suggestions: [{ dna_key, ... }] } | { already_chosen } (S-02f)
POST /api/board/dna-choose        { dna_key }                              (S-02f)
POST /api/board/bonus-offer/accept  { offer_id }                           (S-02e)
POST /api/board/bonus-offer/decline { offer_id }                           (S-02e)
```

### Misc
```
POST /api/presence
POST /api/login-streak
GET  /api/online-count
GET  /api/achievements
POST /api/achievements/check
GET  /health                            → proces-liveness, ingen DB
GET  /health/ready                      → DB-readiness, 200/503, 3s deadline
```

Health-kontrakten (#5905): begge svar er `Cache-Control: no-store`. Railway bruger
`/health`, så et hotfix kan deployes under DB-pres. Deploy-smoke/overvågning skal
bruge `/health/ready`; den laver HEAD på højst én `app_config`-række uden exact-count.
CI og `verify-deploy.ps1` deler `backend/scripts/checkBackendReadiness.ts`: højst
seks forsøg, 5s request-timeout og 5s pause (maks. 55s); kun HTTP 200 med
`status=ok, db=ok` består. Dette kontrollerer DB-forbindelsen, ikke alle spilflows.

### Transfer Window
```
GET  /api/transfer-window                 → { open, status, season_id }
```

### Admin
```
POST /api/admin/seasons                   { number, race_days_total }
POST /api/admin/races                     { season_id, name, race_type, stages, edition_year?, race_class? }
PUT  /api/admin/races/:raceId             { name?, race_type?, race_class?, stages?, edition_year? }
GET  /api/race-pool                       public katalog af alle tilgængelige løb (Slice 09)
POST /api/admin/race-pool/import-csv      multipart-CSV → seed/opdatér `race_pool` (idempotent via external_id)
GET  /api/admin/seasons/:id/race-selection/preview
POST /api/admin/seasons/:id/race-selection  { pool_race_ids[], replace?: bool } — bind pool-løb til sæson
GET  /api/races                           q, season, class, status (søgbar liste på tværs af sæsoner)
POST /api/admin/seasons/:id/start
POST /api/admin/seasons/:id/end
POST /api/admin/seasons/:id/rebuild-standings
POST /api/admin/override-rider
POST /api/admin/approve-results
POST /api/admin/finalize-expired-auctions
PATCH /api/admin/loan-config
POST /api/admin/adjust-balance
GET  /api/admin/season-end-preview/:seasonId
POST /api/admin/transfer-window/open      { season_id } → { riders_processed }
POST /api/admin/transfer-window/close     → { success }
POST /api/admin/beta/cancel-market
POST /api/admin/beta/reset-rosters
POST /api/admin/beta/reset-balances       { clear_transactions? }
POST /api/admin/beta/reset-divisions
POST /api/admin/beta/reset-board
POST /api/admin/beta/reset-calendar
POST /api/admin/beta/reset-seasons
POST /api/admin/beta/reset-manager-progress
POST /api/admin/beta/reset-achievements
POST /api/admin/beta/full-reset           { clear_transactions?, reset_mode? }
```

Season flow notes:
- `POST /api/admin/approve-results` og race-motoren deler samme result-write path via `backend/lib/raceResultsEngine.js` (Excel-/Sheets-import + dyn_cyclist-/UCI-sync fjernet 2026-06-12, #1179/#1180/#1207; PCM-importen fjernet 2026-10-24, #7082)
- Result-finalisering skriver `race_results`, bogfører prize-transaktioner med gyldig finance-type og recalculerer derefter `season_standings` fra persisted data
- `POST /api/admin/seasons/:id/end` stopper hvis der stadig findes `pending_race_results` for løb i sæsonen
- `POST /api/admin/seasons/:id/rebuild-standings` er repair-pathen for aktive/afsluttede sæsoner, hvis standings skal genopbygges fra persisted `race_results`
- `backend/routes/api.js` er nu den kanoniske ejer af ALLE admin-routes; `backend/server.js` monterer kun routeren og health-checks (sync-uci fjernet 2026-06-12, #1207)
- Beta-reset endpoints delegerer til `backend/lib/betaResetService.js`, så del-reset og fuld reset bruger samme scope: aktive manager-hold (`is_ai=false`, `is_bank=false`, `is_frozen=false`) og aldrig AI-/bank-/frosne hold

---

## Canonical Runtime Paths

### Auktioner
- UI læser aktive auktioner direkte fra Supabase (`auctions`) og placerer manuelle bud via `POST /api/auctions/:id/bid`; autobud går via `PATCH /api/auctions/:id/proxy`, som placerer minimumsbuddet når manageren ikke allerede fører
- Manuel afslutning (`POST /api/auctions/:id/finalize`), admin-bulkfinalisering (`POST /api/admin/finalize-expired-auctions`) og cron (`backend/cron.js`) delegérer alle til `backend/lib/auctionFinalization.js`
- Finalisering skriver til `auctions`, `riders`, `teams`, `finance_transactions`, `notifications` og `activity_feed`
- `seller_team_id` kan blive nulstillet ved afslutning af ikke-ejede auktionsflows for at undgå falsk historik
- Transfer window og squad limit håndhæves ved finalisering, ikke kun ved oprettelse eller bud

### Sæsonflow
- Admin starter flowet via `POST /api/admin/seasons`, `POST /api/admin/races`, `POST /api/admin/seasons/:id/start`, derefter race-motoren (`POST /api/admin/simulate-race`) eller `POST /api/admin/approve-results`, og til sidst `POST /api/admin/seasons/:id/end`
- De admin-entrypoints ejes nu kun af `backend/routes/api.js`, så season-flowets guardrails ikke kan drive mellem router og bootstrap-server
- Den kanoniske season engine ligger i `backend/lib/economyEngine.js`
- `race_results` er persisted sandhed for standings; `season_standings` recalculeres derfra og persisterer også `rank_in_division`
- `backend/lib/sponsorEngine.js` er delt sponsor-kontrakt: sæson 1 bruger fast intro-sponsor, sæson 2+ beregner 200K base + 0-150K variabel sponsor fra forrige sæsons `season_standings.total_points`/`rank_in_division`; `processSeasonStart`, `buildTransitionPlan` og `/api/me/finance-forecast` skal bruge samme helper
- `backend/lib/raceResultsEngine.js` er shared execution path for result-finalisering, prize-write og standings-recalculation
- `backend/lib/adminImportResultsHandler.js` binder den direkte xlsx-import til samme shared result-engine som pending-approval flowet
- Transfer-window-state er del af season-flowets runtime-kontrakt

### Board
- Board wizard-preview, signering og kontraktfornyelse går gennem `/api/board/*` og den delte `backend/lib/boardEngine.js`
- Første proposal/sign efter sæson-1-basis kræver valgt Club DNA; ellers returnerer API `409 BOARD_DNA_REQUIRED`.
- Frontend vælger mellem server-genererede board-forslag og forhandlingsvarianter i stedet for selv at konstruere de endelige mål
- `GET /api/board/status` er den kanoniske read-path for board-state; både Dashboard og Board-siden læser herfra i stedet for egne board-queries
- Proposal- og request-logik tuner nu mål efter divisionens squad-limits, nuværende standings og en afledt holdprofil baseret på rytternes stats/U25-mix
- Mid-season board requests går gennem `POST /api/board/request`, som både afgør approved/partial/rejected/tradeoff og persisterer svaret i `board_request_log`
- `buildBoardOutlook` leverer personality, identity_profile, feedback og category breakdown til UI, mens `evaluateBoardSeason` bruger samme vægtede runtime-path ved sæsonslut
- `processSeasonEnd` bruger samme board-engine til sæsonevaluering, så sign-flow, status-read og season-end deler board-sandhed

### Notifications
- Backend-genererede notifikationer går gennem `backend/lib/notificationService.js`
- API-routes, cron, economy-engine og loan-engine deler samme notification-writer i stedet for rå `notifications`-inserts
- Shared writer deduplikerer nylige identiske payloads (`user_id`, `type`, `title`, `message`, `related_id`) for at undgå spam ved cron/retries

### Managerprofil / hold-bootstrap
- Signup og Min Profil skriver holdnavn/managernavn via `PUT /api/teams/my` i stedet for direkte browser-writes til `teams`
- `backend/lib/teamProfileEngine.js` er den delte write-path for create/update af managerens eget hold og håndterer også bootstrap af manglende `board_profiles`
- Denne path findes for at holde `teams`-writes bag backend/service-role, fordi runtimeen ikke må være afhængig af direkte klient-writes mod RLS-beskyttede tabeller

### Lån og markedsdomæner
- Rider-lån bruger `loan_agreements` og `/api/loans`
- Finance-lån bruger `loans` + `loan_config` og `/api/finance/loans`
- Rider-lån kan aftales mens transfervinduet er lukket: `loan_fee`/buyout betales ved aftale, mens `window_pending` aktiveres/registreres ved næste åbning
- Fortsatte rider-lån opkræver `loan_fee` ved sæsonstart for hver dækket sæson efter aktivering
- `backend/lib/marketUtils.js` er shared market-state for squad-limit checks og tæller current riders, `pending_team_id` og aktive/`window_pending` `loan_agreements` for lånerholdet
- Transfer- og swap-bekræftelse går gennem `backend/lib/transferExecution.js`, som re-checker ejerskab, saldo og squad-limit ved commit-tid
- Auktionsfinalisering bruger samme shared market-state ved squad-limit-vurdering, så cron/admin/API følger samme holdstørrelses-sandhed
- Gennemførte markeds-handler rydder relaterede `transfer_listings`, `transfer_offers` og `swap_offers` op for de involverede ryttere
- Domænerne må ikke dele route-path eller execution path

### Deploy og live-verifikation
- Se `docs/DEPLOYMENT.md` for aktuelle live-URLs, release-path og standard smoke checks
- Sentry initialiseres i `backend/lib/sentry.js` og `frontend/src/lib/sentry.jsx`. Backend captures unhandled runtime exceptions og route-context for known catch blocks; frontend wraps appen i `Sentry.ErrorBoundary`.
- `scripts/agent-doctor.ps1 -Json` er canonical machine-readable quality cockpit for AI-start og Quality Inbox workflow.

### UCI scraper safety
- `scripts/uci_scraper.py` skal bruge PCS form-route `rankings.php?p=me&s=uci-individual&offset=...`; pretty URL med `?offset=...` returnerer top 1-100 igen.
- Default dry-run skal vise `pages=30`, `total=3000`, `rank_min=1`, `rank_max=3000`, `duplicate_ranks=0` før writes godkendes.
- `--dry-run` må aldrig skrive Google Sheets eller Supabase.
- Supabase-write skal logge safety report med `matched`, `not_found`, `updates`, `restored_from_minimum` og `minimum_downgrades`.
- High-value ryttere må ikke auto-nedskrives til `MIN_UCI_POINTS` ved manglende match eller upstream matched-zero (`points <= MIN_UCI_POINTS`), medmindre rytteren er eksplicit allowlisted i `UCI_FORCE_MINIMUM`.
- Mass-nedskrivning til `MIN_UCI_POINTS` kræver manuel audit og må ikke accepteres som normal sync.

### Backend rate limiting (#328)
- Implementering: `backend/lib/rateLimiters.js` bygger på `express-rate-limit` v7 med **in-process memory store** (day-1, single-instance Railway). Multi-instance scaling kræver shared store (Redis eller Supabase-backed) — opret follow-up issue inden anden backend-instans starter.
- Mount-rækkefølge: `requireAuth/requireAdmin` FØR limiter, så `req.user.id` er sat og bucket'en er per-bruger (én bad actor evicterer ikke andre på samme egress-IP).
- `req.user?.id` har forrang over `req.ip` — server.js sætter `app.set("trust proxy", 1)` så `req.ip` reflekterer Railway-clientens første hop ved fallback.
- Tærskler (alle 60s windows):

  | Limiter | Limit | Routes |
  |---------|-------|--------|
  | `bidLimiter` | 60/min | `POST /api/auctions/:id/bid`, `PATCH /api/auctions/:id/proxy` |
  | `apiBackgroundLimiter` / `apiNonActionLimiter` / `apiBaselineLimiter` | se `backend/lib/apiQuotaShares.ts` | hele `/api`, pr. IP, før login. Baggrundskald og hentninger har hvert sit loft inden for den samlede grænse, så de ikke kan bruge pladsen til handlinger og de opslag, handlinger kræver (#9369). Undtagelse: prisen for at forlænge hentes af sig selv i hver fane med en egen rytter |
  | `trainingWriteLimiter` | se koden | træningsvalg: celler, programmer, grupper, træthedsregler, ugeplaner |
  | `pageLimiter` | se koden | det, den viste side selv skal bruge |
  | `actionLookupLimiter` | se koden | opslag, en handling kræver (pris før forlæng, løb ved flytning), og notifikation læst |
  | `forumActionLimiter` | se koden | private forumkontakter: kategori til/fra, markér alt læst |
  | `marketWriteLimiter` | 30/min | auctions create, transfers (create/cancel/offer/swaps), loans, finance/loans, team profile, discord-DM-toggle |
  | `boardWriteLimiter` | 15/min | board proposal/sign/request/renew/dna-choose, bonus accept/decline |
  | `adminWriteLimiter` | 120/min | alle `/api/admin/*` writes inkl. season-start/end, beta-reset |
  | `presencePulseLimiter` | 120/min | kald, siden selv laver: presence, login-streak, achievements/check, rider/:id/view, seen-markers, påmindelser |

- **Ny rute, der kun henter, men er POST, eller som siden kalder af sig selv:** skriv den ind i `apiQuotaShares.ts`. Ellers tæller den som handling og bruger den plads, der er holdt fri til spilleren.
- **Log:** alle grænser logger via `backend/lib/rateLimitLog.ts`, én linje pr. minut pr. grænse, metode og rutemønster. Aldrig token, IP, bruger-id eller rigtige id'er.
- 429-response: JSON `{ error, code:"rate_limited", limiter, retry_after_seconds }` + `Retry-After` header. Frontend skal vise `error`-strengen som toast.
- Cron/internal flows kalder lib-funktioner direkte (`auctionFinalization.js`, `prizePayoutEngine.js`, etc.) — de rammer IKKE HTTP-routes og blokeres derfor IKKE af limiters.
- Proxy auto-bidding resolveres in-process via `resolveProxyBids` — også uden for limiter-pathen.
- **Break-glass:** sæt env var `RATE_LIMIT_DISABLED=1` på Railway og redeploy. Slår alle limiters fra ved katastrofescenarier (false-positive flood, legitim spike, debug). Skal være OFF i normal drift.
- Tests: `backend/lib/rateLimiters.test.js` — happy-path, limit-path, user-scoping og kontrakt-asserts mod api.js/server.js.

---

## Backend Lib-moduler

| Fil | Eksporterede funktioner |
|-----|------------------------|
| `auctionEngine.js` | `calculateAuctionEnd`, `checkBidExtension`, `isAuctionExpired`, `formatAuctionEnd` |
| `boardEngine.js` | Facade — re-eksporterer alt fra boardConstants, boardIdentity, boardGoals, boardRequests, boardEvaluation, boardSequentialNegotiation. Ingen egne funktioner. |
| `boardConstants.js` | Alle board-konstanter og exported configs (`BOARD_IDENTITY_RIDER_SELECT`, `VALID_BOARD_*`, `BOARD_REQUEST_DEFINITIONS`, `GOAL_METADATA_BY_TYPE`, m.fl.) |
| `boardIdentity.js` | `deriveTeamIdentityProfile`, `deriveBoardPersonality`, `getDivisionSquadLimits`, `normalizeBoardRider`, `hasStrongNationalCore`, `hasStrongStarProfile`, `computeSeasonOneIdentity`, `deriveDefaultFocusFromIdentity`, `annotateGoalWithIdentityBasis` |
| `boardGoals.js` | `getPlanDuration`, `parseBoardGoals`, `generateBoardGoals`, `buildNegotiatedGoal`, `buildBoardProposal`, `createInitialBoardProfile`, `finalizeBoardGoals`, `evaluateGoal`, `countGoalsMet`, `evaluateGoalProgress`, `buildGoalLabel`, `generate1YrFromLongerPlans`, `computeU25StatSum`, `applyTradeoffTighteningToGoals`, `applyDnaWeightingToGoals` |
| `boardGoalContext.js` | `loadGoalContextForBoard` — shared DB-loader for cumulative stats brugt af processSeasonEnd + /api/board/status (S-02d) |
| `boardRequests.js` | `isValidBoardFocus`, `isValidBoardPlanType`, `isValidBoardRequestType`, `getBoardRequestDefinition`, `buildBoardRequestOptions`, `resolveBoardRequest`, `getBoardRequestAvailability`, `isMajorPivotRequest` |
| `boardEvaluation.js` | `buildBoardOutlook`, `calculateBoardSatisfaction`, `satisfactionToModifier`, `evaluateBoardSeason`, `calculateBoardPerformance` |
| `boardUtils.js` | `clamp`, `clampSatisfaction`, `roundNumber`, `safeJsonParse`, `averageNumbers`, `averageTopScores`, `clampToStep`, `scoreHigherBetter`, `scoreLowerBetter`, `scoreDebtGoal` |
| `boardSequentialNegotiation.js` | `startSequentialNegotiation` — S-02a/S-02b: sletter baseline-rows, persisterer `season_1_identity_basis` og åbner pending_5yr-window. Board-members tildeles først i DNA-valg/auto-accept. |
| `boardArchetypes.js` | 9 arketyper (Sponsoraten, Traditionalisten, Talentspejderen, Resultatjægeren, Pragmatikeren, Ungdoms-idealisten, Nationalist-purist, Klassiker-purist, GC-elsker) — 30 reactions/arketype = 270 templates (S-02c) |
| `boardMembers.js` | `selectBoardMembers`, `assignBoardMembersForTeam`, `regenerateBoardMembersForTeam`, `repairBoardMembersAfterDna`, `selectDominantMember`, `sampleReactionForFeedback`, `sampleReactionForGoal`, `processReplacementTrigger` (S-02c) |
| `boardClubDna.js` | 5 DNA-arketyper + `computeDnaSuggestions`, `buildDnaTraditionGoal`, `applyDnaWeightingToGoals` (S-02f) |
| `boardConsequences.js` | `evaluateAndApplyConsequences`, `assertSigningAllowed`, `getActiveSponsorPulloutFactor`, `expireSeasonScopedConsequences`, `acceptBonusOffer`, `declineBonusOffer`, `getActiveConsequencesForTeam` (S-02e) |
| `boardAutoAccept.js` | `processBoardAutoAcceptCron` — T-3/T-1/auto-sign ved race_days_completed (S-02b) |
| `boardMidSeason.js` | `processMidSeasonReviewCron`, `evaluateMidSeasonTrigger` — mid-season banner + tradeoff-låsninger (S-02g) |
| `notificationService.js` | `notifyUser`, `notifyTeamOwner` |
| `auctionFinalization.js` | `finalizeAuctionById`, `finalizeExpiredAuctions`, `sellerOwnsAuctionRider` |
| `economyEngine.js` | `processSeasonStart`, `processSeasonEnd`, `updateStandings` |
| `loanEngine.js` | `getLoanConfig`, `getTotalDebt`, `createLoan`, `repayLoan`, `processLoanInterest` |
| `marketUtils.js` | `getTeamMarketState`, `getIncomingSquadViolation`, `getOutgoingSquadViolation`, `getTransferWindowOpen` |
| `raceResultsEngine.js` | `buildRacePrizeLookup`, `buildRaceResultsFromPending`, `applyRaceResults` |
| `teamProfileEngine.js` | `upsertOwnTeamProfile` |
| `transferExecution.js` | `confirmTransferOffer`, `confirmSwapOffer`, `getTransferExecutionIssue`, `getSwapExecutionIssue` |
| `discordNotifier.js` | `notifySeasonEvent` |

---

## Database-tabeller

Træningens datoafregning (#5928) bruger `training_race_loads` til uforanderlig
løbsbelastning og `training_condition_settlements` til afsluttede rytterdatoer.
`race_simulation_runs.condition_load_snapshot` fastholder startere og indsats ved
genforsøg. Service-role-RPC'erne `record_training_race_load` og
`commit_training_date_tick` deler datolåse; `bootstrap_training_condition_date`
er den særskilt ejer-godkendte overgang for en dato med allerede afviklede løb.
Kontrakt og flag: [TRAINING_RULES.md](TRAINING_RULES.md). Ingen direkte
klientskrivning eller automatisk aktivering.

`training_rider_ticks` bærer idempotens pr. rytter og løbsdag, mens
`training_date_work` fastholder dato, roster og åbningsbevis på tværs af genstart.
`training_condition_timeout_outbox` gemmer alarmer om efterregulering.
`training_condition_activation_date` i `app_config` sættes af bootstrap og
afgrænser opdagelse af manglende datoarbejde. Historisk genopretning er beskrevet i
[`recoverRecordedRaceLoads.md`](../backend/scripts/recoverRecordedRaceLoads.md).

```
rider_uci_history   id(uuid), rider_id(→riders), uci_points(int), synced_at(timestamptz)
                    INDEX: (rider_id, synced_at DESC)
                    Populeres af: scripts/uci_scraper.py (automatisk ugentlig — pensions-kandidat efter relaunch; sheetsSync.js slettet 2026-06-12, #1207)

rider_stat_history  id(uuid), rider_id(→riders), synced_at(timestamptz),
                    stat_fl, stat_bj, stat_kb, stat_bk, stat_tt, stat_prl,
                    stat_bro, stat_sp, stat_acc, stat_ned, stat_udh, stat_mod,
                    stat_res, stat_ftr, height, weight, popularity
                    INDEX: (rider_id, synced_at DESC)
                    Populeres af: dynCyclistSync.js (manuel sync fra WorldDB/dyn_cyclist ark)

users            id(uuid), email, username, role(admin|manager), created_at
teams            id, user_id, name, is_ai, division(1-3), balance, sponsor_income,
                 is_frozen, is_bank, manager_name, created_at
riders           id, pcm_id, firstname, lastname, full_name(gen), birthdate,
                 nationality_code, height, weight, popularity, uci_points,
                 price(gen), salary, team_id, pending_team_id, ai_team_id, is_u25,
                 is_retired, is_academy(bool, default false),
                 stat_fl, stat_bj, stat_kb, stat_bk, stat_tt, stat_prl,
                 stat_bro, stat_sp, stat_acc, stat_ned, stat_udh, stat_mod,
                 stat_res, stat_ftr
seasons          id, number, status(upcoming|active|completed), start_date,
                 end_date, race_days_total, race_days_completed
races            id, season_id, name, race_type(single|stage_race), race_class,
                 stages, edition_year(2000-2099, nullable), pool_race_id(FK race_pool, nullable),
                 status(scheduled|active|completed)
                 — CONSTRAINT races_no_season_zero (season_id != all-zero uuid)
                 — NOTE: ingen start_date/prize_pool på races; løbsdato vises via
                   pool_race.date_text (tekst, kalender-baseret), præmiepenge ligger
                   pr. resultat i race_results.prize_money (BIGINT)
race_pool        id, external_id(unique), name, race_class(9 klasser jvf frontend
                 uciRaceClasses.js), race_type, stages, date_text, country
                 — public-readable RLS, service_role write
race_results     id, race_id, stage_number, result_type(stage|gc|points|mountain|
                 young|team|leader|mountain_day|points_day|young_day),
                 rank, rider_id, rider_name, team_id, team_name, finish_time,
                 points_earned, prize_money(BIGINT)
auctions         id, rider_id, seller_team_id, starting_price, current_price,
                 current_bidder_id, min_increment, requested_start, calculated_end,
                 actual_end, status(active|extended|completed|cancelled),
                 extension_count, is_guaranteed_sale, guaranteed_price
auction_bids     id, auction_id, team_id, amount, bid_time, triggered_extension, is_proxy
auction_proxy_bids id, auction_id, team_id, max_amount, created_at
transfer_listings  id, rider_id, seller_team_id, asking_price,
                    status(open|negotiating|sold|withdrawn)
 transfer_offers    id, listing_id, rider_id, seller_team_id, buyer_team_id,
                    offer_amount, round, message,
                    status(pending|accepted|rejected|countered|awaiting_confirmation),
                    counter_amount, buyer_confirmed, seller_confirmed
swap_offers        id, offered_rider_id, requested_rider_id, proposing_team_id,
                   receiving_team_id, cash_adjustment, counter_cash,
                   status(pending|countered|awaiting_confirmation|accepted|rejected|withdrawn),
                   proposing_confirmed, receiving_confirmed
loan_agreements    id, rider_id, from_team_id, to_team_id, loan_fee, start_season,
                   end_season, buy_option_price,
                   status(pending|active|window_pending|completed|rejected|cancelled|buyout)
academy_intake     id(uuid), team_id(→teams), season_id(→seasons), rider_id(→riders),
                   status(pending|signed|rejected), signing_fee, created_at
                   — genereret pr. menneske-hold ved sæsonstart (max 2 per hold per sæson)
                   — UNIQUE(team_id, rider_id, season_id); gated bag academy_enabled-flag
board_profiles     id, team_id, plan_type(1yr|3yr|5yr|baseline), UNIQUE(team_id, plan_type),
                   focus(youth_development|star_signing|balanced), satisfaction(0-100),
                   budget_modifier, current_goals(JSONB), season_id,
                   negotiation_status(pending|completed), plan_start_season_number,
                   plan_end_season_number, seasons_completed,
                   cumulative_stage_wins, cumulative_gc_wins,
                   plan_start_balance, plan_start_sponsor_income,
                   is_baseline(bool), tradeoff_active_until_season_id(FK seasons),
                   tradeoff_payload(JSONB), major_pivot_used_at(timestamptz)
board_plan_snapshots  id, team_id, board_id, season_id, season_number,
                      season_within_plan, stage_wins, gc_wins, division_rank,
                      satisfaction_delta, goals_met, goals_total,
                      u25_stat_sum(bigint), u25_count(int)         (S-02d)
board_request_log  id, team_id, board_id, season_id, season_number,
                   request_type, outcome, title, summary, tradeoff_summary,
                   request_payload(JSONB), board_changes(JSONB)
team_board_members id, team_id, archetype_key, archetype_label, is_chairman,
                   alignment_score, assigned_at                    (S-02c)
board_consequences id, team_id, layer(2-6), status(active|accepted|declined|expired|fulfilled),
                   severity, payload(JSONB), source_board_id(FK), expires_at_season_id(FK),
                   UNIQUE active index on (team_id, layer)         (S-02e)
team_dna           key(PK), label, emoji, short_description, long_description,
                   policy_axes(JSONB), national_affinity(array), specialization_affinity(array),
                   member_alignment_bonus(JSONB), goal_weighting(JSONB), tradition_goal(JSONB)
                   — 5 rows seedet inline i migrationen                (S-02f)
teams              (udvidet): season_1_identity_basis(JSONB), team_dna_key(FK team_dna),
                   team_dna_chosen_at(timestamptz),
                   consecutive_low_satisfaction_expirations(int)    (S-02b/S-02c/S-02f)
transfer_windows   (udvidet): board_negotiation_state(locked|pending_5yr|pending_3yr|pending_1yr|complete)  (S-02a)
finance_transactions  id, team_id, type(sponsor|prize|salary|transfer_in|transfer_out|
                      interest|bonus|starting_budget|academy_signing|academy_drift),
                      amount, description, season_id, race_id
                      — academy_signing: éngangs-signeringsgebyr ved akademi-indskrivning
                      — academy_drift: løbende akademi-driftsomkostning pr. slot pr. sæson
season_standings   id, season_id, team_id, division, rank_in_division, total_points,
                   races_completed, stage_wins, gc_wins  (unique: season_id + team_id)
notifications      id, user_id, type(...), title, message, is_read, related_id
import_log         id, import_type, filename, rows_processed, rows_updated,
                   rows_inserted, errors(JSONB), imported_by
```

---

## Hardcoded Konstanter

```js
// Squad limits per division (#838: max=30; 2026-06-05: roster-floor fjernet, min=0)
MARKET_SQUAD_LIMITS = { 1: {min:0, max:30}, 2: {min:0, max:30}, 3: {min:0, max:30} }
// DIVISION_SQUAD_LIMITS (board-intern, frivilligt min_riders-mål) bevarer 20/14/8 + max 30/20/10
MIN_RIDERS_FOR_RACE = 8 // ubrugt/ikke-håndhævet (afventer race-engine #676)

// Salary = 10% af rider market_value, min 1 CZ$
// Interest på negativ balance = 10% per sæson
PROMOTION_SLOTS = 2  RELEGATION_SLOTS = 2

// XP awards
bid_placed:2  auction_won:15  auction_sold:10
transfer_offer_sent:3  transfer_accepted:10
level = min(50, floor(xp/100)+1)

// Auktionsvindue (lokal tid)
Mon–Thu: 17–21  Fri: 17–22  Sat: 09–22  Sun: 09–21
AUCTION_DURATION = 4h  EXTENSION = 10 min (hvis bud inden 10 min af slut)

// Satisfaction → budget_modifier
≥80:×1.20  60–79:×1.10  40–59:×1.00  20–39:×0.90  <20:×0.80
```
