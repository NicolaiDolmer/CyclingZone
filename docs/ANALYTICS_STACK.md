# ANALYTICS_STACK: måling og værktøjer (SSOT)

> Kilde til sandhed for hvordan Cycling Zone måler: hvilket værktøj der ejer hvilket tal, hvad samtykket dækker, hvilke events der findes, og hvad ord som "aktiv" og "D7" betyder.
> Oprettet 2026-09-08 ([#5048](https://github.com/NicolaiDolmer/CyclingZone/issues/5048)) på grundlag af `docs/audits/business-layer-ssot-research-2026-09-08.md` og ejer-beslutningerne 8/9. **Læs denne FØR du bygger et nyt event, citerer et tal eller konkluderer noget ud fra et dashboard.**
>
> Verifikationsniveau er markeret pr. påstand: ✅ målt mod live-system · 📄 fra kode/dokumentation · ❓ uverificeret.

## 1. Princippet: Postgres er sandheden, browser-værktøjerne er stikprøver

**Postgres ejer tragten, attributionen, retentionen og pengene.** ✅ Databasen ser 100 % af brugerne, uanset hvad de svarede på cookie-banneret, fordi de transaktionelle kilder (`users.last_seen`, `auction_bids`, `race_entries`, `xp_log`, `subscriptions`, `signup_attribution`) skrives server-side som en del af selve spillet og ikke er adfærdsmåling.

**Browser-værktøjerne ser kun de samtykkende.** ✅ Målt 8/9: 263 brugere, 241 har svaret på banneret, **170 har sagt ja til `analytics`**. GA4, Clarity, Vercel Web Analytics og `player_events` dækker altså cirka to tredjedele af brugerbasen. Et tal fra dem er en stikprøve, aldrig en total.

> **Regel:** er spørgsmålet "hvor mange", "hvem" eller "hvor mange penge", så er svaret en SQL mod Postgres. Er spørgsmålet "hvorfor gik de i stå her", så er svaret et browser-værktøj.

### 1a. Ét ansvar pr. værktøj

Hvert værktøj ejer ÉT tal. Er to værktøjer uenige om "det samme", så slå op her hvilket der er sandheden for netop den metrik. Arven fra `docs/seo/2026-06-21-seo-ownership.md` §1, med to rettelser: **Morningscore og betalt Ahrefs findes ikke** (ejer 8/9) og er skrevet ud.

| Værktøj | Ejer sandheden om | Ejer IKKE | Status |
|---|---|---|---|
| **Postgres (Supabase)** | Tragt, aktivitet, retention, attribution, abonnementer, alle absolutte tal | Hvorfor en flade er svær at bruge | ✅ i drift |
| **PostHog** | Kerne-rejsen som funnel (signup → `team_created` → `first_bid` → `first_auction_won` → `first_lineup_set` → `first_race_with_own_squad` → `first_training`), D1/D7-retention på `$pageview` for identificerede brugere, ad hoc-spørgsmål via MCP | Penge (Alunta/Postgres ejer dem); absolutte bruger- og signup-tal (Postgres); session-optagelser (Clarity, ejer 6/10) | 📄 variant A (ejer 6/10, [#4321](https://github.com/NicolaiDolmer/CyclingZone/issues/4321)): `posthog-js-lite`, EU-cloud via `/ingest`, **cookieløs** (`persistence: "memory"`), kører for alle undtagen aktivt afviste, identify på intern UUID efter login. ✅ **Modtager events i prod** (målt 7/12 via MCP): `$lib=js` fra `cyclingzone.org` gennem `/ingest`, og `$lib=cyclingzone-backend` fra Railway. `VITE_POSTHOG_KEY` (Vercel) og `POSTHOG_PROJECT_KEY` (Railway) er altså sat ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)) |
| **GA4** | Adfærd efter landing, sessions, engagement, koblingen til Search Console | Ranking-position; absolutte brugertal | 📄 i drift, beholdes ved siden af PostHog (ejer 8/9). SPA-pageviews afhænger af en admin-toggle, se §6 |
| **Google Search Console** | Søgning: impressions, klik, CTR, gennemsnitsposition, query-liste, indeksdækning | Adfærd efter landing; konvertering | 📄 property DNS-verificeret 30/6. Programmatisk adgang: service-konto planlagt, `scripts/gsc-report.mjs` klar, se §7 |
| **Microsoft Clarity** | Kvalitativ friktion: replay, heatmaps, dead clicks, rage clicks, JS-fejl | Bruger- og sessionstal (se §6) | 📄 i drift. **Revurderes efter fire ugers PostHog-drift** ([#4321](https://github.com/NicolaiDolmer/CyclingZone/issues/4321)) |
| **Vercel Web Analytics** | Sidevisninger og samtykkebaserede trøjejagtvalg, cookie-frit | Alt andet | ❓ ejer siger tændt; MCP-API'et svarer 404 "Web Analytics not found" (målt 27/8, 30/8 og 8/9). Årsag ukendt |
| **Sentry** | Fejl og exceptions i frontend og backend | Adfærd; trafik | 📄 i drift. **Ikke samtykke-gatet** (fejl er drift, ikke adfærd), bærer kun UUID |
| **Traffic beacon** | Anonym engagement på offentlige sider (`traffic_events`) | Indloggede brugere; identitet | 📄 i drift, cookie-fri og storage-less, ikke samtykke-gatet |
| **Lighthouse-CI** | LAB Core Web Vitals + bundle-budget som CI-gate | Field-CWV; trafik; ranking | 📄 i drift |
| **web-vitals til GA4** | FIELD Core Web Vitals fra rigtige brugere (LCP/INP/CLS/FCP/TTFB) | Lab-scores | 📄 i drift, gratis erstatning for betalt Speed Insights |
| **web-vitals anonymt til PostHog** | FIELD LCP/INP/CLS pr. rute-skabelon og enhedstype (`web_vital_sample`) | Person, session, cookie, Referer, fuld adresse | 📄 #9020, samme samtykke som GA4-strømmen, tjekket ved hver afsendelse |
| **Ahrefs (gratis)** | Backlinks + uafhængig teknisk site-audit | Keyword-volumen (betalt-only), GSC-data | ❓ MCP'en svarer "Insufficient plan" på keywords-explorer og GSC-værktøjerne |
| **Alunta** | MRR, ARPU, churn, fakturaer | Spilleradfærd | ✅ i drift, se `docs/BILLING_STACK.md` |

**PostHog, variant A i detaljer** (ejer 6/10, `docs/superpowers/specs/2026-10-06-ejer-beslutninger-stabilitet-10x.md` #2+#3) 📄:

- **Cookieløs før login.** `frontend/src/lib/posthogClient.js` bygger klienten med `persistence: "memory"` og en underklasse (`memoryOnlyClass`) der også springer lite's localStorage/sessionStorage-support-probe over. SDK'et skriver altså hverken cookies, localStorage eller sessionStorage; anonym id, opt-out og event-kø dør med fanen. Vagtet runtime mod den ægte pakke i `posthogIntegration.test.js`.
- **Ny anonym id pr. page load.** Derfor kalder `posthogIntegration.jsx` `identify(<intern UUID>)` ved HVER page load efter login (aldrig e-mail/navn), og `reset()` ved logout. Identify venter til brugerens profil er hentet, så en afvisning gemt i `users.consent_preferences` fra en anden enhed gælder før vi kobler noget til personen.
- **Attribution ved identify.** Kaster opslaget af sessionsmetadata, bruges UUID'et fra den indlæste brugerprofil uden kampagnedata. Samtykkegaten og effektens oprydning gælder også i fallbacken.
- **Bruger-events venter på identify.** `logEvent`-spejlingen bærer bruger-id'et; kommer eventet før identify, holdes det i hukommelsen (maks 50) og sendes efter identify, så det lander på personen og ikke på en anonym id. Opt-out/reset smider køen væk.
- **Kerne-rejsen.** `signup` og `first_bid` fandtes. Nye: `team_created` (første dashboard-load med et hold under 7 dage gammelt, kædet efter signup-flushen så rækkefølgen holder) og `first_training` (afledt i `logEvent()` af første trænings-handling, se §3). `first_race_with_own_squad` sendes **server-side** fra backend med env `POSTHOG_PROJECT_KEY` ([#6278](https://github.com/NicolaiDolmer/CyclingZone/issues/6278)), ikke fra klienten. "Tilbage dag 2/7" kræver ingen kode: det er PostHog-retention på `$pageview` for identificerede personer.
- **Kampagne-attribution i SPA'en.** `signup`, `team_created` og `first_training` spejler kontooprettelsens first-touch-`utm_source`, `utm_medium`, `utm_campaign` og `utm_content` som event-properties og `$set_once`-person-properties under variant A. Auth-metadata fra oprettelsen holder dem adskilt fra den nuværende URL og fra en anden brugers lokale snapshot. `signup_attribution` er fortsat den autoritative kilde. Et UTM-mærket `$pageview` beskriver sidebesøget, og anonyme ID'er overlever ikke en fuld navigation mellem dokumenter.
- **Tæl first_* som unikke personer i PostHog, ikke som rå events.** Dedup-flaget `cz_first_event_v1:*` i localStorage skrives kun med analytics-ja (uændret). For en bruger der ikke har svaret på banneret skriver vi bevidst intet, så et `first_*`-event kan nå PostHog én gang pr. page load. `signup` er undtaget: dens eksisterende markør skifter værdi til `posthog_sent`, så den kun sendes én gang.
- **Dashboard D1/D7** bygges i PostHog (data flyder, se §3a). Det er et supplement; gate-D7 er stadig Postgres-kohorte-tallet i §4b.

Tommelfingerregler ved konflikt:

- "Hvor mange så os i Google?" er **GSC** (impressions). "Hvor mange kom ind?" er **GSC klik**; hvad der derefter skete er **GA4**. De to matcher aldrig 1:1 (forskellige målemetoder, bots, samtykke-gate). Det er forventet, ikke en fejl.
- "Hvor mange spillere er aktive?" er **Postgres** (§4), aldrig Clarity og aldrig `player_events` alene.
- "Hvor mange penge?" er **Alunta** (MRR) eller **Postgres** (`subscriptions`), aldrig LTV-kolonnen i admin før [#5051](https://github.com/NicolaiDolmer/CyclingZone/issues/5051) er lukket.

### 1b. Hvem kan læse hvad (MCP-adgang)

| Kilde | MCP virker | Bemærkning |
|---|---|---|
| Supabase | ✅ ja, read-only SQL | Den vigtigste. Slå kolonner op i `database/schema-snapshot.json` FØR ad hoc-SQL ([#3769](https://github.com/NicolaiDolmer/CyclingZone/issues/3769)) |
| PostHog | ✅ ja (`read-data-schema`, `execute-sql`) | Data flyder fra klient og server (målt 7/12). Tal derfra er privat og skrives aldrig på GitHub |
| Microsoft Clarity | ✅ ja | Dashboard-tal + session-recordings. Læs §6 om oppustningen før du citerer et tal |
| Alunta | ✅ ja, skrivebeskyttet | Se `docs/BILLING_STACK.md` §7 |
| Sentry | ✅ ja, plus `scripts/sentry-issues.mjs` | Scriptet er fallback når MCP'en er slået fra |
| Ahrefs | ⚠️ kun gratis-omfanget | "Insufficient plan" på keywords og GSC |
| Vercel Web Analytics | ❌ 404 | Se §6 |
| GA4 | ❌ ingen MCP | Kun ejerens browser. Derfor er GA4 aldrig en kilde Claude kan verificere en påstand imod |
| Google Search Console | ❌ ingen MCP i dag | `scripts/gsc-report.mjs` lukker hullet så snart service-kontoen findes (§7) |

**Trøjejagtvalg i v6c ([#9032](https://github.com/NicolaiDolmer/CyclingZone/issues/9032)).** `jersey_hunt_order_selected` sendes via Vercel Web Analytics ved et nyt, gyldigt valg i Race eller Planning og kun med analytics-samtykke. Appens eneste eventfelt er `task` med en af de tre tilladte ordrevarianter. Den aktuelle URL begrænses til sit origin for custom events fra de to flader. Gem, genindlæsning og spærrede valg udløser ingen event. Modtagelse i Vercels dashboard er ikke verificeret.

## 2. Samtykke: hvad der er gatet, og hvad der ikke er

### 2a. Kategorier og lagring 📄

Fire kategorier i `frontend/src/lib/consent.jsx`: `necessary`, `analytics`, `marketing`, `email_marketing`. **Default er nej til alt undtagen `necessary`** (`DEFAULT_DENIED`), og banneret vises til enhver der ikke har svaret.

Valget gemmes to steder: `localStorage["cz_consent_v1"]` og `users.consent_preferences`. **DB'en vinder.** Findes der en fjern-værdi, overskriver den den lokale ved næste load; findes kun en lokal, skubbes den op i DB'en. Der er **ingen teardown ved tilbagekaldelse**: et vendor-SDK der allerede er loadet, kører videre til næste page load. Det er bevidst (hverken gtag, Clarity eller `web-vitals` har en ren stop-funktion) og står i koden.

✅ Målt 8/9: 241 af 263 brugere har svaret, 170 har `analytics: true`, 168 har `email_marketing: true`.

### 2b. Hvad hver vendor kræver 📄

| Vendor | Gate | Fil |
|---|---|---|
| GA4 (gtag) | `hasConsent("analytics")` og `import.meta.env.PROD` og `VITE_GA_MEASUREMENT_ID` | `frontend/src/lib/gaIntegration.jsx` |
| Clarity | samme, plus `VITE_CLARITY_PROJECT_ID` | `frontend/src/lib/clarityIntegration.jsx` |
| Vercel Web Analytics | samme, uden env-nøgle | `frontend/src/lib/vercelAnalyticsIntegration.jsx` |
| web-vitals til GA4 | samme | `frontend/src/lib/webVitalsIntegration.jsx` |
| web-vitals anonymt til PostHog | samme, plus `VITE_POSTHOG_KEY` | `frontend/src/lib/webVitalsIntegration.jsx`, `frontend/src/lib/webVitalsAnon.ts` |
| **PostHog** (klient) | **Kører for alle UNDTAGEN aktivt afviste, admin og testkonti** (ejer 6/10, #7811; `isInternalPosthogUser` kræver rolle og holdopslag før identify): `isPosthogAllowed()` er falsk kun når et BESVARET samtykke har `analytics !== true`. Ubesvaret banner = kører, cookieløst. Den mest restriktive af lokal værdi og DB-værdi (`users.consent_preferences`) gælder: en afvisning ét af stederne lukker, også mens DB-skrivningen efter et klik på "afvis" stadig er undervejs. Afvisning undervejs = `optOut()` med det samme. Plus `import.meta.env.PROD` og `VITE_POSTHOG_KEY`. Intet nyt banner | `frontend/src/lib/posthogClient.js`, `frontend/src/lib/posthogIntegration.jsx` |
| `player_events` (klient) | `hasAnalyticsConsent()` kræver et gemt ja og respekterer straks et nej i hukommelsen. Mens Web Locks venter, har hvert afslag sin egen markør i localStorage. En accept kan kun rydde ældre markører, der fandtes ved klikket, og først efter en vellykket skrivning. Ved ens eller ukendte tidspunkter vinder afslaget. Kun PostHog-spejlingen følger PostHog-gaten. | `frontend/src/lib/consent.jsx` og `frontend/src/lib/logEvent.js` |
| PostHog (server, `first_race_with_own_squad`) | Env `POSTHOG_PROJECT_KEY` på backend ([#6278](https://github.com/NicolaiDolmer/CyclingZone/issues/6278)), aktiv afvisning filtreres før afsendelse | `backend/lib/posthogServer.ts` læser konti med en ny milepæl i `signup_attribution` og spejler source/medium/campaign/content som event-properties og `$set_once`. Uden en række eller ved læsefejl sendes milepælen uden kampagne. |
| Sentry | **ingen gate** | `frontend/src/lib/sentry.jsx`, `backend/instrument.mjs` |
| Traffic beacon | **ingen gate** (cookie-fri, storage-less, kun offentlige sider) | `frontend/src/lib/trafficBeacon.js` |
| First-touch attribution | **ingen gate** (fanges før banneret besvares, skrives først ved signup) | `frontend/src/lib/attribution.js`, på marketing-siderne `marketing/lib/attribution.ts` (samme felter, #5310) |
| Presence (`users.last_seen`) | **ingen gate** (nødvendig drift) | `POST /api/presence`, RPC `touch_user_presence` |
| Server-events (`checkout_started`/`checkout_completed`) | Betalingsloggen skrives service-role. Kampagnefelter og PostHog-spejling følger serverens consent-gate fra første løb | `backend/lib/billingCheckout.js`, `backend/lib/aluntaWebhook.js`, `backend/lib/checkoutCampaign.js` |

Alle fire browser-vendors er monteret i `AnalyticsBoundary` (`frontend/src/lib/sentry.jsx:138-152`), en egen error boundary, så en analytics-fejl aldrig vælter appen. 📄

### 2c. Hvad banneret lover 📄

Ordlyden binder os. Nøglerne i `frontend/public/locales/{en,da,es,fr,nl}/banners.json`:

- `consent.categories.analytics.desc`: "I anonymously measure how the game is used: which buttons frustrate players (Microsoft Clarity), where players come from (Google Analytics) and page views (Vercel Web Analytics), so I can fix bad UX. PostHog counts page views, which fields, buttons and columns you use, and key steps in the game without cookies and links them to your account ID once you log in. Text you type or search for is not included. Rejecting analytics turns PostHog off too."
- `consent.categories.marketing.desc`: "Not used today." Kategorien er reelt ubrugt.
- `consent.categories.email_marketing.desc`: "Occasional newsletters about major season updates or events."

> **PostHog står i teksten (#4321, 6/10)**, både i banneret og i privatlivspolitikken (`privacy.json`, alle fem sprog: dataTypes, thirdParties, cookies.outro): uden cookies, kobles til konto-id efter login, slukkes ved afvisning af analyse. Ændres gaten, skal begge tekster ændres i samme PR. Løftet om skrevet tekst holdes af hvidlisterne i `measuredUrl.ts` (#9824): søgefelter ligger i adressen (`/riders?q=`), så PostHog får kun utm, `tab` og `view`, og Vercel desuden annonce-id'er. Google Analytics læser selv adressen ved hvert sideskift og renses derfor på kontoen: søgning slået fra i Enhanced Measurement og `q` under Data redaction. Clarity har en tilsvarende maskering af felter i adressen. Begge er kontoindstillinger, ikke kode, og blev slået til 25/12 med ejerens ja (se #9824). Det er endnu ikke prøvet med en rigtig søgning bagefter. En udlogget spiller, der åbner et link med en søgning, sendes til `/login?next=…`, og dér står søgeordet inde i `next`; feltet `next` skal derfor også skjules begge steder.

### 2d. `email_marketing` gater `race_digest`, ikke resten af mail-loopet 📄

Mail-sweeps gater alle typer på `users.email_prefs` (opt-out, fravær = tilmeldt). `race_digest` gater derudover på at `consent_preferences.email_marketing === true` (`backend/lib/emailRaceDigestSweep.js:195`, 📄 #4654, verificeret 8/9 af EMAIL_STACK-workeren). `welcome` og `day1` læser bevidst ikke consent, fordi de er onboarding til egen konto. Hjemmel og gate-kæde pr. mailtype hører til i `docs/EMAIL_STACK.md`; her står kun at gate-logikken findes, så ingen forveksler felterne.

## 3. Event-katalog: alle event-navne (player_events, PostHog og server)

Tre skrive-veje:

1. **`player_events` + PostHog-spejling:** klienten via `logEvent()`/`logFirstEvent()`. Postgres-rækken kræver analytics-ja; PostHog-kopien følger PostHog-gaten (§2b). Navnet står i `KNOWN_EVENTS` (`frontend/src/lib/logEvent.js`).
2. **Kun PostHog:** `capturePosthogEvent()` for adfærdsmålinger, der ikke må tælle som aktivitet i retention-RPC'erne. Navnet står i `POSTHOG_ONLY_EVENTS` (`frontend/src/lib/posthogCapture.ts`).
3. **Server:** `player_events`-inserts med service-role (betaling) og PostHog-milepæle fra backend (`captureServerEvent` i `backend/lib/posthogServer.ts`, dedup i `user_milestones`). Adblock-sikre og uafhængige af om spilleren er online.
   Fælles kontrakt for server-milepælene (`first_race_with_own_squad`, `first_auction_won`, `first_lineup_set`):
   - **At-most-once:** `user_milestones`-rækken skrives FØR PostHog-kaldet. Fejler kaldet (timeout, netværk), sendes milepælen ikke igen. Postgres er sandheden; PostHog kan i sjældne tilfælde mangle et event, men får aldrig dubletter.
   - **Samtykke:** `users.consent_preferences.analytics === false` sendes aldrig. `ConsentProvider` skubber altid en nyere lokal afvisning til DB (`frontend/src/lib/consentSync.ts`), også en afvisning før login og en hvor DB-skrivningen fejlede. Serveren sender altså ikke noget, klienten ikke selv ville sende.
   - **Kilde:** kun uforanderlige kilder sweepes (`auctions` efter `completed`). En milepæl med foranderlig kilde (udtagelsen) skrives i det øjeblik handlingen lykkes.
   - **Interne brugere:** admin-rollen sendes aldrig (`isInternalServerUser`, samme regel som klientens `isInternalPosthogUser`); testhold er ude via menneskehold-filteret. Postgres-rækken skrives stadig.

> **Regel:** et nyt event kræver **en række her OG et navn i `KNOWN_EVENTS` eller `POSTHOG_ONLY_EVENTS`** (server-events kun en række). **Og et navn i et katalog skal fyres et sted i koden.** Guarden `node scripts/check-event-catalog.mjs` håndhæver begge retninger: et udokumenteret kaldssted fejler, og et katalognavn uden kaldssted fejler som **dødt event** ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081); `onboarding_first_bid_recommendation_clicked` døde lydløst i #8316). Den scanner `.js/.jsx/.ts/.tsx` i `frontend/src` og de backend-filer, der kalder `captureServerEvent`. Den kører i CI (`frontend-build`, required), i `scripts/preflight-pr.ps1` og som `npm run check:event-catalog` ([#5369](https://github.com/NicolaiDolmer/CyclingZone/issues/5369)).
>
> **Navngivning:** `snake_case`, `<objekt>_<udsagnsord i datid>` (`auction_bid_placed`, `race_viewed`). Milepæle hedder `first_<handling>` og sendes én gang pr. person. Feature-canaries hedder `feature_<flade>_<opened|viewed>`. **Egenskaber** bærer aldrig e-mail, navn, fritekst eller id'er på andre spillere; et id på spillerens egen ting (`race_id`, `team_id`) er tilladt. Personen identificeres kun med intern UUID via `identify`.

### 3a. Tragten fra tilmelding til fastholdelse (PostHog-funnel)

Rækkefølgen er kerne-rejsen. "Ejer" er det område, der skal holde trinnet i live, og som svarer, hvis trinnet tørrer ud. Tæl unikke personer, aldrig rå events.

| Trin | Event | Kilde | Egenskaber | Ejer |
|---|---|---|---|---|
| 1 Tilmelding | `signup` | klient (`flushPendingSignup`) | first-touch `utm_*` som `$set_once` | Vækst/onboarding |
| 2 Starttrup | `team_created`, derefter `team_drafted` | klient | `team_drafted`: `{rider_count}` | Onboarding |
| 3 Første bud | `first_bid` | klient | ingen | Marked/auktioner |
| 4 Vundet auktion | `first_auction_won` | server-sweep (cron, hvert 10. min) | `{auction_id, price, is_youth, days_since_signup, team_id}`, tidspunkt = `actual_end` | Marked/auktioner |
| 5 Udtagelse | `first_lineup_set` | server, i selve gemmet (`PUT /races/:id/selection` og bulk) | `{race_id, days_since_signup, team_id}`, tidspunkt = første vellykkede manuelle gem | Løb/udtagelse |
| 6 Træning | `first_training` | klient (afledt af `TRAINING_ACTION_EVENTS`) | `{via}` | Træning |
| 7 Løb set | `race_viewed` (klient), `first_race_with_own_squad` (server) | klient + server | server: `{race_id, stage_number, squad, days_since_signup}` | Løb/motor |
| 8 Tilbage D1/D7 | PostHog-retention på `$pageview` for identificerede personer | klient | | Vækst |

Sidespor i samme tragt: **scouting** (`feature_rider_scouting_tab_opened`) og **rytterprofiler** (`feature_rider_*_tab_opened`), samt **friktion** (`search_no_results`, `route_not_found` og `action_rejected`).

Kendte grænser, valgt med vilje (variant A, ejer 6/10): den anonyme id lever én page load, så besøg før e-mailbekræftelsen kobles ikke til personen. Kanal-attributionen bæres i stedet af `signup_attribution` → `$set_once`.

Kolonnen "Kendt" = står i `KNOWN_EVENTS` (og er dermed canary-overvåget). Volumen er ✅ målt mod prod 8/9.

### Aktiverings-tragt

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `signup` | ja | `logEvent.js:257` via `flushPendingSignup()` | Konto oprettet. Markøren sættes ved `signUp()` og flushes når brugeren er authenticated, fordi e-mailbekræftelse er slået til i prod |
| `team_created` | ja | `logEvent.js` via `logTeamCreated()` fra `DashboardPage.jsx` | Kerne-rejsens "hold oprettet" ([#4321](https://github.com/NicolaiDolmer/CyclingZone/issues/4321)). Første dashboard-load med et hold oprettet inden for 7 dage (`isTeamNewlyCreated`, `teamDrafted.js`), så eksisterende brugere ikke tæller. `logFirstEvent`, kædet efter signup-flushen |
| `first_training` | ja | `logEvent.js` (afledt i `logEvent()`) | Kerne-rejsens "første træning" ([#4321](https://github.com/NicolaiDolmer/CyclingZone/issues/4321)). Første af `TRAINING_ACTION_EVENTS` (`training_focus_set`, `_bulk`, `training_run_today`, ugeplanerne, `onboarding_step2_one_click`). Bærer `{via}`. `logFirstEvent` |
| `onboarding_completed` | ja | `DashboardPage.jsx:810` | 4 af 4 onboarding-trin klaret. `logFirstEvent`, dedup pr. bruger |
| `team_drafted` | ja | `logEvent.js:225` via `logTeamDrafted()` | Første gang truppen er løbsklar (mindst 8 ryttere) |
| `first_bid` | ja | `useAuctionBidding.js:167` | Brugerens allerførste auktionsbud |
| `first_transfer` | ja | `RiderStatsPage.jsx:220` | Brugerens allerførste transfertilbud |
| `first_race_result_shown` | ja | `MyLatestResultCard.jsx:106` | Dashboardet EKSPONEREDE første gang et uset løbsresultat |
| `first_race_result_viewed` | ja | `TeamResultsTab.jsx:102` | Brugeren ÅBNEDE selv sit holds resultat første gang. Adskilt fra ovenstående med vilje |
| `onboarding_step2_one_click` | ja | `OnboardingProgressCard.jsx:101` | "Brug den anbefalede plan" på kortet Din første dag: sætter assistentens anbefalede fokus for truppen i ét klik; kører ikke dagen ([#8939](https://github.com/NicolaiDolmer/CyclingZone/issues/8939), før: "Kør ugens træning" med `{ridersTrained}`). Bærer `{ridersPlanned}`. Måler om trin 2 stadig er det faldende onboarding-trin ([#5241](https://github.com/NicolaiDolmer/CyclingZone/issues/5241)) |
| `onboarding_first_bid_recommendation_shown` | ja | `AuctionsPage.jsx:1278` | Bud-anbefalingen blev vist til en ny manager |
| `onboarding_first_bid_recommendation_clicked` | ja | `AuctionsPage.jsx` (`openAuctionSheetTracked`) | Anbefalingen blev brugt: manageren åbnede bud-arket på den markerede "First pick"-række. Bærer `{proxy}`. Én gang pr. besøg som `_shown`, så forholdet er selve målingen. Genindført 7/12 ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)) efter at knappen, der fyrede det, forsvandt i #8316, så det stod på 0 fra 17/11 til 7/12 |

### Kerne-loop

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `session_started` | ja | `logEvent.js:176` via `logSessionStart()` | Ny session. Dedup pr. session-id i et 30-minutters vindue efter [#2040](https://github.com/NicolaiDolmer/CyclingZone/issues/2040) (25.280 events fra 50 brugere før) |
| `auction_view` | ja | `AuctionsPage.jsx:1059` | Auktionssiden åbnet |
| `auction_bid_placed` | ja | `useAuctionBidding.js:165` | Bud afgivet |
| `transfer_offer_sent` | ja | `RiderStatsPage.jsx:218` | Transfertilbud sendt |
| `race_viewed` | ja | `RaceDetailPage.jsx:586` | Løbsdetaljer åbnet |
| `notification_clicked` | ja | `NotificationsPage.jsx:830` | Notifikation klikket, bærer `kind` |
| `training_focus_set` | ja | `useTraining.js:87` | Træningsfokus sat for én dag |
| `training_focus_set_bulk` | ja | `useTraining.js:151` | Fokus sat på flere ryttere ad gangen |
| `training_run_today` | ja | `useTraining.js:260` | Dagens træning kørt |
| `training_week_plan_set` | ja | `useTraining.js:176` | Ugeplan gemt for holdet |
| `training_rider_week_plan_set` | ja | `useTraining.js:217` | Ugeplan gemt for én rytter |
| `action_rejected` | ja | `actionTelemetry.js:86` | En spillerhandling blev afvist af en regel (for lavt bud, kontraktloft). Bærer `{action, reason, status}`, aldrig PII. Flyttet hertil fra Sentry ([#3767](https://github.com/NicolaiDolmer/CyclingZone/issues/3767)) |

### Akademi, faciliteter og stab

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `academy_sign` | ja | `useAcademy.js:102` | Akademirytter skrevet under |
| `academy_reject` | ja | `useAcademy.js:122` | Akademirytter afvist |
| `academy_graduate` | ja | `useAcademy.js:142` | Rytter dimitteret fra akademiet |
| `academy_promote` | ja | `useAcademy.js:162` | Rytter rykket op |
| `academy_intake_pull` | ja | `useAcademy.js:180` | Nyt akademi-hold trukket. Flyder i prod (verificeret 22/10), overvåges normalt af Detector E |
| `academy_demote` | ja | `useAcademy.js:200` | Rytter rykket ned |
| `academy_release` | ja | `useAcademy.js:239` | Rytter frigivet |
| `facility_upgrade` | ja | `useFacilities.js:45` | Facilitet opgraderet, bærer `{track, tier}` |
| `staff_hire` | ja | `useFacilities.js:69` | Stab ansat |
| `staff_fire` | ja | `useFacilities.js:84` | Stab fyret |

### Feature-canaries

Navne med præfikset `feature_` grupperes af `get_sprint_metrics` som "top features". Konventionen kommer fra `logEvent.js`.

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `feature_rider_development_tab_opened` | ja | `RiderStatsPage.jsx:1975` | Udviklings-fanen på en rytter |
| `feature_rider_scouting_tab_opened` | ja | `RiderStatsPage.jsx:1976` | Spejder-fanen |
| `feature_rider_history_tab_opened` | ja | `RiderStatsPage.jsx:1977` | Historik-fanen |
| `feature_rider_results_tab_opened` | ja | `RiderStatsPage.jsx:1978` | Resultat-fanen |
| `feature_rider_palmares_tab_opened` | ja | `RiderStatsPage.jsx:1979` | Palmares-fanen |
| `feature_rider_interest_tab_opened` | ja | `RiderStatsPage.jsx:1980` | Interesse-fanen |
| `feature_board_consequences_panel_viewed` | ja | `BoardPage.jsx:1382` | Bestyrelsens konsekvens-panel set |
| `feature_finance_forecast_card_viewed` | ja | `FinancePage.jsx` | Økonomi-prognosekortet hentet. Fyrer igen ved hver ny horisont |
| `finance_viewed` | ja | `financeEvents.ts` | Økonomi åbnet, én gang pr. besøg. Bærer `{device, tab, from[, notification]}`. `from`: `menu`, `dashboard`, `inbox`, `team`, `board`, `season_end`, `other` (andet klik i spillet) eller `direct` (genindlæst, tilbage eller link udefra). Ved `inbox` er `notification` beskedens type, fx `sponsor_paid` (Sponsorudbetaling) ([#4025](https://github.com/NicolaiDolmer/CyclingZone/issues/4025)) |
| `finance_tab_opened` | ja | `financeEvents.ts` | Spilleren skiftede fane på Økonomi. Bærer `{tab, device}`. Den første fane står i `finance_viewed` |
| `finance_forecast_viewed` | ja | `financeEvents.ts` | Prognosekortet vist, én gang pr. besøg. Bærer `{device}`. Brug denne til før og efter; `feature_finance_forecast_card_viewed` tæller hver hentning |
| `finance_horizon_changed` | ja | `financeEvents.ts` | Antal sæsoner i prognosen ændret. Bærer `{seasons, device}` |
| `finance_column_toggled` | ja | `financeEvents.ts` | Skift mellem denne og næste sæson i prognosen (kun på telefon). Bærer `{column}` |
| `finance_tour_started` | ja | `financeEvents.ts` | "Vis mig rundt" trykket på Økonomi. Bærer `{device}` |
| `finance_tour_finished` | ja | `financeEvents.ts` | Rundvisningen på Økonomi sluttede. Bærer `{outcome, step, device}`, hvor `outcome` er `completed` eller `skipped` |
| `finance_history_filtered` | ja | `financeEvents.ts` | Filter brugt på fanen Historik. Bærer `{filter, value}`: sæson som `all`, `active` eller `past`, ellers kategoriens nøgle |
| `finance_loan_started` | ja | `financeEvents.ts` | Første beløb skrevet i låneformularen. Bærer `{type}` |
| `finance_loan_confirmed` | ja | `financeEvents.ts` | Lånet er oprettet. Bærer `{type}`, aldrig beløbet |
| `feature_dayform_line_viewed` | ja | `RaceDetailPage.jsx:1609` | Etaperesultat set med mindst én egen dagsform-replik synlig |
| `feature_hall_of_fame_opened` | ja | `HallOfFamePage.jsx:103` | Hall of Fame åbnet. **Ingen events siden 19/6** |
| `feature_board_meeting_opened` | ja | `AnnualMeetingPage.jsx:63` | Årsmødet åbnet med et mandat |
| `board_meeting_signed` | ja | `AnnualMeetingPage.jsx:119` | Mandatet underskrevet. Funnel-modstykket til ovenstående |
| `board_receipt_opened` | ja | `MandateCard.jsx:142` | Målkvittering foldet ud i Boardroom |

### Release-koordinering og community

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `app_version_reload` | ja | `useReleaseWatch.js:73` og `:115` | Release-koordineringen ([#5033](https://github.com/NicolaiDolmer/CyclingZone/issues/5033)/[#5159](https://github.com/NicolaiDolmer/CyclingZone/issues/5159)). Bærer `{from, to, fromSha, sha, trigger, outcome}`. `outcome` er selve målingen: `arrived` (landede på den nye frontend), `no_effect` (reloadet ændrede ingenting) eller `deferred` (ny frontend fundet, men spilleren havde ugemt arbejde, så banneret blev vist i stedet). Et event alene er IKKE bevis for en undgået ChunkLoadError |
| `discord_invite_clicked` | ja | `DiscordJoinLink.jsx:28`, `NotificationsPage.jsx:708` | Klik på Discord-invitationen. Bærer `{source}`: `notification` (velkomstbeskeden i indbakken) eller `discord_join_link_<variant>` (footer/knap). Måler konvertering fra velkomstbeskeden ([#5130](https://github.com/NicolaiDolmer/CyclingZone/issues/5130)) |
| `table_control_used` | ja | `TableTitleBar.tsx` | Første gang en spiller bruger en kontrol i en tabels titellinje (et valg, filter-arket, kolonne-knappen, søg, en kolonne), én gang pr. kontrol pr. sidebesøg. Bærer KUN `{page, control[, item, shown]}` (`item` er en statisk kolonnenøgle; `shown` siger, om kolonnen blev vist eller skjult, og logges i den færdige tabel hver gang): aldrig søgetekst, filterværdier eller id'er. Bruges til at vælge standardfiltre og standardkolonner ud fra faktisk brug ([#8280](https://github.com/NicolaiDolmer/CyclingZone/issues/8280)) |
| `auctions_feed_toggled` | ja | `AuctionsPage.jsx` | Klik på "Live bud" (vis/skjul feedet). Bærer KUN `{visible}`. Måles 2 uger før feedets standard besluttes ([#9174](https://github.com/NicolaiDolmer/CyclingZone/issues/9174)) |
| `auctions_feed_item_clicked` | ja | `AuctionsSidebarFeed.jsx` | Klik på et punkt i Live bud-feedet (punkterne er ikke links; måler forsøg). Bærer KUN `{own}`: aldrig navne, beløb eller id'er ([#9174](https://github.com/NicolaiDolmer/CyclingZone/issues/9174)) |
| `push_optin_offered` | ja | `offerPushAfterBid.ts`, `PushInboxButton.tsx` | Et push-tilbud blev besluttet (alle regler sagde ja, og banneret blev monteret; et ekstra bud, mens banneret står, tæller ikke). Bærer `{context, platform}`. `offered` minus `shown` = tilbud, som andre bannere tog bundpladsen fra ([#8784](https://github.com/NicolaiDolmer/CyclingZone/issues/8784)) |
| `push_optin_shown` | ja | `PushOptInOffer.tsx`, `PushInboxButton.tsx` | Tilbuddet blev faktisk vist, én gang pr. visning. Bærer `{context, platform}` ([#8784](https://github.com/NicolaiDolmer/CyclingZone/issues/8784)) |
| `push_optin_answered` | ja | `PushOptInOffer.tsx`, `PushNotificationsCard.tsx`, `PushInboxButton.tsx` | Svaret på et push-tilbud. Bærer `{context, outcome, platform}`. `context`: `auction_bid`, `profile` eller `inbox` (knappen i filterrækken på Indbakkens fane Mine). `outcome`: `accepted`, `not_now` (vores knap; ikke fra `inbox`, som ingen "Ikke nu"-knap har), `browser_dismissed` (browserens dialog lukket uden svar), `browser_blocked` (blokeret i browseren), `unsupported` eller `error`. Bemærk Chrome: den stille tilladelses-UI giver `default` uden dialog og tælles som `browser_dismissed`; Chromes embargo giver `denied` og tælles som `browser_blocked` ([#8784](https://github.com/NicolaiDolmer/CyclingZone/issues/8784)) |
| `push_settings_viewed` | ja | `PushNotificationsCard.tsx` | Push-kortet på notifikationsfanen blev vist (kun når push er tændt). Fyrer ved hver åbning af fanen, så tæl unikke spillere, ikke rå antal. Bærer `{support, subscribed, permission, platform}`. Viser hvor mange der kan slå push til, og hvor mange der er blokeret i browseren eller mangler installation på iPhone ([#8784](https://github.com/NicolaiDolmer/CyclingZone/issues/8784)) |
| `push_turned_off` | ja | `PushNotificationsCard.tsx` | Spilleren slog push fra på enheden. Bærer `{context, platform}` ([#8784](https://github.com/NicolaiDolmer/CyclingZone/issues/8784)) |

### Core Web Vitals i PostHog (#8584)

PR #9035 fjerner browserens PostHog-afsendelse af `web_vital_measured`. PostHog-klienten afviser også eventet før netværksafsendelse. Den tidligere transport tilføjede selv konto- eller klient-id og sessions-id, også med en begrænset payload. Historiske PostHog-målinger kan derfor være knyttet til en konto.

Ejerens feltliste for anonym telemetri omfatter hændelsesnavn, enhedstype, side, filter- eller kolonnenavn og **målt værdi** (tilføjet 17/12, ejer ordret "A: Anonymt til PostHog (Anbefalet)", [#9020](https://github.com/NicolaiDolmer/CyclingZone/issues/9020)). Den eksisterende GA4-strøm fortsætter under sit hidtidige samtykke.

**`web_vital_sample` (#9020):** `webVitalsAnon.ts` sender LCP, INP og CLS direkte til `/ingest/i/v0/e/` uden PostHog-SDK'en. `web_vital_measured` er stadig spærret i `posthogClient.js`.
- **Hvornår:** kun i prod og kun med analytics-samtykke. Ved hver afsendelse spørges providerens samtykke synkront (`consentAllowsNow`, sat i samme handler som ændringen, ikke i en effect og ikke fra localStorage). Et måletal lige efter en tilbagetrækning sendes derfor ikke, heller ikke hvis browseren afviser at gemme den. Profilsynken ved login sammenligner med samtykket i hukommelsen, ikke localStorage, så et ældre ja fra profilen ikke genindfører samtykket efter en tilbagetrækning; den nyere tilbagetrækning skubbes i stedet til DB. Det gælder også et ældre nej fra profilen, så tilbagetrækningen beholder sit tidsstempel, og synken venter, til profilen er indlæst. GA4-modtageren spørger samme samtykke ved hver afsendelse, og en tilbagetrækning i en anden fane når frem via BroadcastChannel (`cz_consent_v1`) og storage-eventet (GDPR art. 7(3)). Mellem faner vinder et nej altid over et ja, uanset tidsstempel; tidsstempler afgør kun mellem to ens valg, så et ur, der går bagud, aldrig holder afsendelsen i gang. Et nej fra en anden fane må kun slukke i det gemte, aldrig tænde: står der stadig ja i localStorage til noget, beskeden siger nej til (fx fordi en skrivning fejlede), sættes netop de kategorier til false, og resten bliver som gemt. Så tænder en genindlæsning aldrig telemetrien igen, og et ja fra en anden fane rører aldrig lageret. Bruger de samme web-vitals-callbacks som GA4-strømmen (ingen ekstra observatører).
- **Felter:** `metric`, `value` (ms som heltal, CLS med 3 decimaler), `rating`, `route`, `device` (`mobile`/`desktop`), `load` (`first_load`, kun når indgangssiden kendes fra Navigation Timing; ellers udelades feltet, og ruten er den aktuelle) og evt. `shift_route` (kun CLS).
- **`route`:** rute-skabelonen for den adresse, appen startede på (dokumentets navigation, ikke den aktuelle adresse), normaliseret med `normalizeUnknownPath`. Aldrig query, hash, navne eller id'er.
- **`shift_route` (ejer-ja 31/12, #9020/#9181):** rute-skabelonen ved det største layout-hop i web-vitals' CLS-entries, med samme normalisering som `route`. En liste i RAM holder højst 32 rute-skabeloner med relative tidspunkter fra routerens React-commits, også før samtykke. Query og hash tæller ikke som sideskift. Feltet udelades ved CLS 0, uden entries eller når hoppet er ældre end den bevarede historik. Kun skabelonen sendes.
- **Transport:** kun `fetch` med `keepalive`, `credentials: "omit"` og `referrerPolicy: "no-referrer"`. Ingen `sendBeacon`, fordi den altid sender appens cookies med til `/ingest`.
- **Anonymitet:**
  - `distinct_id` kræves af PostHogs capture-endpoint. Det er et nyt tilfældigt UUID pr. måling fra `crypto.randomUUID`, som ikke gemmes nogen steder. Uden `crypto.randomUUID` sendes intet. Det var med i ejerens valg 17/12 (tilfældigt id, ingen person).
  - `$process_person_profile: false` og `$geoip_disable: true`.
  - **Klient-IP:** `/ingest`-proxyen (vercel.json) sender klientens IP videre til PostHog EU, og det kan den ikke lade være med. Den gemmes ikke, fordi projektet har "Discard client IP data" slået til (`anonymize_ips: true`): PostHog fjerner `$ip` før lagring. `$geoip_disable: true` gør, at der heller ikke afledes land eller by af den. Verificeret 18/12: projektindstillingen via PostHogs API, og 0 af 30.385 gemte events de seneste 7 dage har en IP (`$ip` findes slet ikke i projektets egenskaber). Ikke verificeret: PostHogs bot-detektion ser IP'en kortvarigt før den kasseres (PostHogs egen dokumentation). Slås indstillingen fra, gemmes IP igen; derfor står den her som en betingelse for den anonyme måling.
  - Ingen session, konto, cookie, Referer eller fuld adresse.
- **Prøver:**
  - `webVitalsAnon.test.ts` fejler, hvis et af felterne sendes.
  - `9020-anon-web-vitals-transport.spec.ts` tjekker browserens faktiske headers: ingen cookie og ingen Referer. Testafsenderen findes kun, når `VITE_E2E` er præcis `"1"`.
  - `tests/ui/webVitalsConsent.vitest.tsx` tjekker integrationen: én observatør pr. måling og intet efter tilbagetrækning, selv med et ja i localStorage.
- **p75:** måles pr. `metric`, `route` og `device`.

### Kun PostHog (`POSTHOG_ONLY_EVENTS`)

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `dashboard_card_viewed` | posthog | `dashboardCardEvents.ts` | Første synlighed af et kort pr. dashboardbesøg. Bærer `{card_id}` ([#8448](https://github.com/NicolaiDolmer/CyclingZone/issues/8448)) |
| `dashboard_card_clicked` | posthog | `dashboardCardEvents.ts` | Klik i kortet, også hvor der ingen aktiv handling er. Bærer `{card_id}` ([#8448](https://github.com/NicolaiDolmer/CyclingZone/issues/8448)) |
| `race_view_summary` | posthog | `useRaceViewTelemetry.ts` | Én pr. visning af løbssiden, se afsnittet om løbssiden nedenfor ([#7778](https://github.com/NicolaiDolmer/CyclingZone/issues/7778)) |
| `search_no_results` | posthog | `SidebarSearch.tsx` | Menuens søgning (ryttere + hold) gav 0 resultater. Bærer KUN `{surface, term_length}`, **aldrig søgeteksten** (samme regel som `table_control_used`). Tæl pr. person og pr. `term_length` ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)) |
| `route_not_found` | posthog | `UnknownRoute.tsx` (den ene top-level catch-all i `App.jsx`, uden for den beskyttede layout-rute, så også gæsters døde links logges) | En ukendt adresse blev omdirigeret. Bærer `{path_pattern, fallback, authed}`. `path_pattern` er normaliseret i `routeNotFound.ts` med en allowlist: kun kendte rutenavne fra `App.jsx` sendes ordret, tal/UUID → `:id`, alt andet (også bogstav-slugs som navne og holdnavne) → `:text`, aldrig query eller hash, maks 6 segmenter. Kan ske før PostHog er loadet, så eventet holdes i hukommelsen (maks 20) til klienten er klar; `optOutPosthog` tømmer køen og afviser nye events, indtil samtykke gives igen, så en afvist periode aldrig sendes ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)) |

### Dashboard (kun PostHog, #8448)

Begge kort-events har den faste, ikke-personlige egenskab `card_id`. De bruger PostHogs eksisterende samtykke- og kontogate og skrives ikke til `player_events`.

### Løbssiden (kun PostHog og Clarity, #7778)

Ikke i `player_events`: `capturePosthogEvent` direkte, kun med samtykke.

- **`race_view_summary`**: én hændelse pr. visning af løbssiden. En visning slutter ved skift af fane, etape eller fase, når browserfanen skjules, og når siden forlades. Visninger under 500 ms sendes ikke. Baggrundstid tæller ikke.
- **Felter:** `race_id`, `tab`, `stage`, `phase`, `duration_ms`, `max_scroll_pct`, `first_click_ms`, `click_count`, `ms_<sektion>` og `clicks_<sektion>_<type>`.
- **Sektioner** står i `data-race-section`. Tid tæller, mens sektionen er i midten af skærmen (øverste og nederste 20 % tæller ikke). Sektioner kan ligge inden i hinanden, så tiderne må ikke lægges sammen.
- **Klik** tæller kun inden for `data-race-page`. Typen er `tab`, `button`, `field`, `link` eller `link_<første del af stien>`, aldrig tekst eller id.
- **Clarity:** tags `race_tab` og `race_stage` og eventet `race_tab_<fane>`.

### NPS

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `nps_submitted` | ja | `useNpsPrompt.js:97` | Svar gemt |
| `nps_dismissed` | ja | `useNpsPrompt.js:114` | Prompten lukket uden svar. Forholdet mellem de to er selve målingen ([#4997](https://github.com/NicolaiDolmer/CyclingZone/issues/4997)) |

### Server-side (ikke samtykke-gatet)

| Event | Kendt | Fyrer fra | Betydning |
|---|---|---|---|
| `checkout_started` | server | `backend/lib/billingCheckout.js:140` | Checkout-session oprettet. Bærer `{interval, currency}`. Fire-and-forget: må aldrig vælte et køb |
| `checkout_completed` | server | `backend/lib/aluntaWebhook.js:281` | Betalingen gik igennem. Bærer `{plan_interval, currency}` ([#4646](https://github.com/NicolaiDolmer/CyclingZone/issues/4646)) |
| `first_race_with_own_squad` | server | `backend/lib/posthogServer.ts` (fra løbsfinaliseringen) | Første gang et menneskeholds ryttere har kørt et færdigt officielt løb eller en etape. Kun PostHog + `user_milestones`, aldrig `player_events`. Bærer `{race_id, stage_number, squad, days_since_signup, team_id}` + first-touch `utm_*` ([#6278](https://github.com/NicolaiDolmer/CyclingZone/issues/6278)) |
| `first_auction_won` | server | `backend/lib/journeyMilestones.ts` (cron-sweep hvert 10. min) | Første auktion med status `completed`, hvor `current_bidder_id` er brugerens menneskehold. Kun brugere oprettet de seneste 30 dage (tragtens vindue), ingen backfill. Tidspunkt = `actual_end`. Kun PostHog + `user_milestones`, aldrig `player_events`. Bærer `{auction_id, price, is_youth, days_since_signup, team_id}` ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)) |
| `first_lineup_set` | server | `backend/lib/journeyMilestones.ts` (`recordFirstLineupSet`, kaldt fire-and-forget fra udtagelses-ruterne i `api.js`) | Første vellykkede manuelle gem af en udtagelse med mindst én rytter, for brugerens menneskehold. Registreres i selve gemmet, fordi `race_entries` er foranderlige: hvert gem sletter og genindsætter rækkerne, og "Ryd" sletter dem, så en sweep ville måle den tidligste *overlevende* udtagelse og tabe en, der ryddes før næste tick (Codex P2). Samme vindue og regler som `first_auction_won`. Tidspunkt = gemmets tidspunkt. Bærer `{race_id, days_since_signup, team_id}` ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)) |

### Historiske navne (fyres ikke længere, findes i tabellen)

De ligger i data og skal ikke tælles med i nutidige aggregater.

| Event | Kendt | Sidst set | Hvorfor væk |
|---|---|---|---|
| `survey_banner_shown` | nej | 15/7 | `SurveyBanner.jsx` slettet ([#2467](https://github.com/NicolaiDolmer/CyclingZone/issues/2467)). Admin-preview loggede shown ved hver mount og udgjorde 8 % af hele tabellen |
| `survey_banner_clicked` | nej | 16/5 | Samme |
| `survey_banner_dismissed` | nej | 29/6 | Samme |
| `feature_admin_auction_config_opened` | nej | 20/5 | Den gamle `AdminPage.jsx` blev slettet som dead code ([#1650](https://github.com/NicolaiDolmer/CyclingZone/issues/1650)). Admin-impressions er ikke et meningsfuldt canary-signal |
| `academy_free_agent_sign` | nej | 15/7 | Akademi-flowet lagt om |

## 4. Definitioner: hvad ordene betyder

Navnene her er **bindende**. Bruger et dashboard, et script eller en issue-kommentar et af dem, skal det være denne definition. Er der brug for en anden afgrænsning, får den et nyt navn.

### 4a. Aktivitet

**Vækstoversigtens dagsrækker (#8975).** Jobbet beregner dagens foreløbige UTC-række ved boot og hver time ved minut 05. Kl. 00.05 UTC afsluttes gårsdagen, og boot indhenter et manglende snapshot eller en åben række fra den nye livscyklus. Allerede afsluttede rækker og ældre, eksisterende snapshots fra før livscyklussen bevares. Adminfladen viser dagens beregningstid i UTC og advarer om manglende rækker eller beregninger fra før døgnets udløb i det valgte interval. Ved døgnskiftet logger jobbet også en advarsel for uafsluttede datoer i den seneste uge.

**Historisk rekonstruktion.** Tidsstemplede `player_events` kan genberegnes, hvor de er bevaret. `users.last_seen` gemmer kun seneste kontakt, så presence uden et bevaret event kan gå tabt, også hvis den overskrives kort efter midnat, før jobbet kører. En genberegning efter døgnets udløb betyder, at perioden er lukket for almindelige opdateringer. Den er ikke en garanti for fuld historisk dækning. Feltet kan også påvirke de rullende aktivitets- og retentionstal. En bred historisk backfill kræver en separat vurdering og ejerbeslutning.

**Kanonisk aktivitet** er en union af alle kilder, ikke `player_events` alene (7/9-audit, `docs/audits/launch-cohort-dropoff-2026-09-07.md`):

```
aktivitet = users.last_seen ∪ player_events ∪ auction_bids ∪ manuelle race_entries ∪ xp_log ∪ forum-skrivning
```

- **`aktiv/1d`, `aktiv/7d`, `aktiv/30d`**: brugere med et menneskehold og aktivitet i vinduet.
- **Menneskehold-diskriminatoren**: `teams` med `is_ai = false AND is_test_account = false AND is_bank = false AND user_id IS NOT NULL`, talt som `count(DISTINCT user_id)`. Aldrig `count(*)`: én manager kan have to hold.
- **`sovende`**: ingen aktivitet i 30 dage. Målt på `users.last_seen` alene i `backend/lib/managerActivity.js` (ejer-beslutning 2/9, [#4307](https://github.com/NicolaiDolmer/CyclingZone/issues/4307)).
- **`survey-aktiv`**: `last_seen` inden for 7 dage. Bruges KUN som eligible-population i `docs/SURVEY_SYSTEM.md` §6.2.

> ⚠️ ✅ **Målt 8/9, hvorfor unionen er nødvendig:** af 241 menneskehold var 74 aktive i de sidste 7 dage målt på unionen, men kun **54** hvis man kun spørger `player_events`. Det er en undertælling på 27 %, og den skyldes samtykke-gaten, ikke inaktivitet.

```sql
-- aktiv/7d, den korte udgave (last_seen ∪ player_events)
with human as (
  select distinct user_id from public.teams
   where is_ai = false and is_test_account = false and is_bank = false and user_id is not null
)
select count(*) from (
  select user_id from public.player_events where created_at >= now() - interval '7 days'
  union
  select id from public.users where last_seen >= now() - interval '7 days'
) u join human using (user_id);
```

Den fulde union med `auction_bids`, `race_entries`, `xp_log` og forum lever i `scripts/monday-numbers.mjs` (`docs/GROWTH_STACK.md` §mandagstal). ❓ Scriptet skrives i en søster-PR i samme bølge; indtil den er merget er SQL'en ovenfor den kørbare udgave.

### 4b. Retention

| Navn | Definition | Kilde | Brug |
|---|---|---|---|
| **Kohorte-D1/D3/D7** | Kohorte = signup-uge (mandag 00:00 UTC). Returneret på +Nd = `GREATEST(users.last_seen, max(player_events.created_at)) >= signup + N dage`. **Rolling**, ikke "aktiv præcis på dag N". Eligibility kræver `signup + N <= now()`; yngre kohorter giver `null`, ikke 0 % | `get_cohort_retention(p_weeks)`, `database/2026-06-09-cohort-retention-rpc.sql` | **Gate-tallet.** Det er dette D7 der bruges i go/no-go |
| **Rullende D7** | Andel af ALLE brugere der er 7+ dage gamle, og som har været aktive i de sidste 7 dage | `get_sprint_metrics(p_window)` | **Kun sanity-check.** Isolerer ingen kohorte og må aldrig stå som gate-tal (`docs/archive/launch/2026-06-21-go-nogo.md` §2c) |

> ⚠️ De to tal hedder begge "D7" og er ikke sammenlignelige. Skriv altid hvilket af dem du citerer. Rolling-valget i kohorte-RPC'en er bevidst: bounded ("aktiv præcis dag N") ville give ren nul-støj på en beta-population af denne størrelse.

**DAU/WAU/MAU** i `get_sprint_metrics` er distinct brugere fra `users.last_seen ∪ player_events` i 1/7/30-dages-vinduer. `avg_session_secs` er `max(created_at) - min(created_at)` pr. bruger-dag i `player_events`, kun for dage med 2+ events. **Det er ikke sessionslængde**, men et "aktivt spænd", og det overvurderer systematisk.

### 4c. Signup

`users.created_at` (ækvivalent `auth.users.created_at`). Ikke `player_events`-eventet `signup`, som kun findes for brugere med samtykke og først flushes efter e-mailbekræftelse. Den autoritative signup-attribution er tabellen `signup_attribution`, se §5.

### 4d. Penge

| Navn | Definition | Kilde |
|---|---|---|
| **checkout startet** | `player_events.event_name = 'checkout_started'`. Historisk (før 3/9) aflæses det på `subscriptions.terms_accepted_at`, fordi vilkårsaccepten skrives før betalingen | `player_events`, `subscriptions` |
| **checkout gennemført** | `player_events.event_name = 'checkout_completed'`, historisk `subscriptions.last_event_id like 'checkout.completed%'` | Samme |
| **har nogensinde betalt** | `alunta_subscription_id` sat, ELLER status i {active, cancelled, past_due}, ELLER `current_period_end` sat. `hasEverPaid()` i `backend/lib/growthSnapshot.js`, samme definition i `compute_daily_growth_snapshot` | `subscriptions` |
| **aktivt abonnement** | `current_period_end > nu` OG status i {active, cancelled, past_due}. Identisk med `computeIsPro()`, så admin og spil er enige | `backend/lib/growthSnapshot.js` |
| **MRR** | **Alunta, ekskl. moms.** Aldrig et hardkodet tal i en doc; SSOT'en bærer formlen, kilden bærer tallet | Alunta `get_business_overview` |
| **LTV** | Estimat: `max(1, ceil(dækket tid / periodelængde)) * periodepris`. Ikke en regnskabssum: `subscriptions` har ingen betalingshistorik | `estimateSubscriptionLtvCents()` |

> ⚠️ LTV er **for høj i dag**: halvårsprisen står som 26500 øre i koden mod faktisk 21200. Se §6 og [#5051](https://github.com/NicolaiDolmer/CyclingZone/issues/5051).

Checkout-events får kontoens first-touch fra `signup_attribution`, når serverens samtykkekontrol tillader det. Kun validerede UTM-tags og faste betalingslabels spejles. Køb og webhook-kvittering afhænger aldrig af opslaget eller telemetrien. Kampagneopslaget har en frist på to sekunder, hvorefter betalingsloggen skrives med de eksisterende felter. Brug små bogstaver i utm_campaign, også ved join af historiske first-touch-rækker til campaign_spend_daily. Brug faktiske Alunta-fakturaer til omsætning.

### 4e. NPS

Standarddefinition, `backend/lib/growthSnapshot.js`: promoter = 9-10, passiv = 7-8, detractor = 0-6. `score = 100 * (promoters - detractors) / n`, `null` ved n = 0. Svar ligger i `nps_responses` og hænger på **`user_id`, ikke på et hold**. Prompten er gatet i `frontend/src/lib/npsGating.js`: mindst 3 løbsdage plus 90 dages throttle. NPS blev droppet fra spørgeskemaet 8/9, fordi dashboard-NPS måler det samme løbende (`docs/SURVEY_SYSTEM.md` §5.3).

### 4f. Go/no-go-kategorier

Strukturen fra `docs/archive/SPRINT_DASHBOARD.md` overlever selvom tallene deri er historiske (maj-sprint): et go/no-go-scorecard har fire kategorier, ikke én. **Community** (Discord-medlemmer), **survey** (svar og svarprocent), **interviews** (gennemførte samtaler) og **ratio-metrikker** (fx venteliste mod survey). Blandes de sammen til ét tal, forsvinder signalet.

## 5. Attribution (kort)

First-touch fanges ved **første** besøg i `localStorage["cz_attribution_v1"]` (`frontend/src/lib/attribution.js`): fem UTM-felter plus `referrer` og `landing_path`. "First-touch wins", der overskrives aldrig. Marketing-siderne ligger på samme origin og skriver samme række via et inline-script i root-layoutet (`marketing/lib/attribution.ts`, #5310). En same-origin referrer gemmes aldrig som kanal; dens utm_* udledes i stedet. Målebruddet 14/9 og læse-sidens fallback: `docs/GROWTH_STACK.md` §3.5. Ved holdoprettelse foretrækker serveren kontooprettelsens snapshot i Auth. Browserens payload bruges for ældre konti uden brugbart snapshot. Rækken skrives først server-side ved holdoprettelse (`backend/routes/api.js`, `PUT /api/teams/my`, kun når holdet reelt blev oprettet) til `signup_attribution`, service-role-only, læses via `GET /api/admin/attribution`. 📄

Attributionen er **bevidst uden for samtykke-gaten**: first-touch sker før banneret besvares, og intet persisteres før brugeren selv opretter en konto. Grundlaget er legitim interesse (vurdering, ikke juridisk efterprøvet); om privatlivspolitikken beskriver det, er ikke tjekket ❓

Beacon'en (`trafficBeacon.js`) bærer de tre kanal-bærende UTM-felter plus referrer på anonyme sidevisninger, så trafik- og signup-siden af tragten kan holdes op mod hinanden ([#4320](https://github.com/NicolaiDolmer/CyclingZone/issues/4320)). Den er storage-less: konteksten lever i modul-scope for den ene page-session.

UTM-konventionen og kanal-grupperingen (inklusive kanal-gruppen "AI assistant") hører til i `docs/GROWTH_STACK.md` §3. ❓ Skrives i søster-PR'en.

## 6. Kendte målebrud og drift

Alt herunder er noget der **aktivt gør et tal forkert i dag**. Læs listen før du konkluderer på et dashboard.

| # | Brud | Konsekvens | Status |
|---|---|---|---|
| 1 | **`player_events` er samtykke-gatet** | Undertæller aktivitet med 27 % (✅ målt 8/9: 54 mod 74 aktive/7d). `player_events` alene må aldrig stå som aktivitetsmål | 📄 by design. Løsning er unionen i §4a, ikke at fjerne gaten |
| 2 | **Clarity puster bruger- og sessionstal op** | 17/8 viste Clarity ~4.000 "unikke brugere" mod 35 ægte indloggede, altså 115 gange for højt ([#3819](https://github.com/NicolaiDolmer/CyclingZone/issues/3819)). Kendetegn: self-referral, 1 session = 1 "ny" bruger, umulige enheds-fingeraftryk | 📄 delvist afhjulpet. Frontend tagger self-referral med `entry_referrer=self`; ekskludér det tag i dashboardets filtre. Brug Clarity KUN til friktionsmønstre |
| 3 | **Clarity manglede `consentV2`** | Uden signalet gav Clarity ét nyt id pr. sidevisning for EEA/UK/CH-trafik, så "returning users" var nul i ugevis | ✅ rettet 3/8, `.claude/learnings/2026-08-03-clarity-missing-consentv2-signal.md`. Læringen: at gate OM et værktøj loader er ikke det samme som at fortælle værktøjet HVAD samtykket var |
| 4 | **GA4 Enhanced Measurement er uverificeret** | Appen er en SPA uden manuel `page_view`-wiring. Er "Page changes based on browser history events" slået FRA i GA4-admin, får vi tavst 1 pageview pr. session. Ingen fejl, ingen advarsel, bare forkerte tal | ❓ kun ejeren kan tjekke det (GA4-admin, ingen MCP). Røgtest: åbn sitet, klik gennem 3-4 sider, se om GA4 Realtime tæller op |
| 5 | **Vercel Web Analytics svarer 404** | Ingen programmatisk adgang til sidevisningerne. Ejer siger integrationen er tændt | ❓ målt 27/8, 30/8 og 8/9. Årsag ukendt (plan eller scope) |
| 6 | **LTV bruger forkert halvårspris** | 26500 øre i koden mod faktisk 21200. LTV-kolonnen i `/admin/growth` er systematisk for høj | 📄 [#5051](https://github.com/NicolaiDolmer/CyclingZone/issues/5051) oprettet 8/9. Tre steder: `growthSnapshot.js:18` plus to SQL-migrationer |
| 7 | **`/admin/growth` opdateres ikke automatisk** | Dashboardet kan vise forældede tal uden at sige det | 📄 [#3453](https://github.com/NicolaiDolmer/CyclingZone/issues/3453). §4a beskriver UTC-planen og friskhedsmarkeringen for vækstoversigten |
| 8 | **`users.browser_language` er næsten tom** | ✅ målt 8/9: 4 af 263 rækker udfyldt. Kolonnen kom 3/9 og skrives KUN af `handle_new_user()` ved nye signups | 📄 [#4811](https://github.com/NicolaiDolmer/CyclingZone/issues/4811). Konsistent med kolonnens alder, ikke nødvendigvis en fejl. Sprogfordeling for eksisterende brugere skal tages fra `users.language`, ikke herfra |
| 9 | **Sprint-metrics-snapshottet kører ikke** | `.github/workflows/sprint-metrics-snapshot.yml.disabled`. Der findes ingen automatisk historik på DAU/WAU/MAU ud over `growth_metric_snapshots` | 📄 bevidst deaktiveret. `backend/scripts/snapshot-sprint-metrics.mjs` findes og kan køres manuelt |
| 10 | ~~PostHog-projektet er tomt~~ **forældet 7/12** | Påstanden stod her længe efter at data begyndte at flyde | ✅ Målt 7/12 via MCP: klient- og server-events lander, `$identify` kobler personer ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)). Vagt mod tavs pipeline-død: [#5305](https://github.com/NicolaiDolmer/CyclingZone/issues/5305) |
| 11 | ~~16 events er canary-blinde~~ **lukket 18/9** | De fyrede i prod, men stod ikke i `KNOWN_EVENTS`, så Detector E ville ikke opdage at de tørrede ud | ✅ Alle 16 tilføjet i [#5369](https://github.com/NicolaiDolmer/CyclingZone/issues/5369). 15 flyder (8 til 3.502 pr. 30 dage, målt mod prod 18/9); `academy_intake_pull` flyder nu og er ikke længere whitelistet (22/10). Guarden FEJLER nu på et nyt canary-blindt event |
| 12 | **First-touch tabt på marketing-forsiden fra 14/9** | Signups via marketing-forsiden fik vores egen side som referrer og ingen UTM. Den eksterne referrer er tabt for de rækker | 🔧 [#5310](https://github.com/NicolaiDolmer/CyclingZone/issues/5310): skrive-siden rettet, læse-siden udleder UTM fra referrerens query eller viser "ukendt (tabt i marketing)". Ingen backfill. Se `docs/GROWTH_STACK.md` §3.5 |

## 7. Adgang og scripts

| Script | Hvad | Kør |
|---|---|---|
| `scripts/gsc-report.mjs` | Search Console: separate ejendomstotaler, top queries/sider/lande/enheder og daglig serie. Endelige web-data, Pacific-datoer, tre dages forsinkelse; ingen indekseringsmåling | `infisical run --env=dev -- node scripts/gsc-report.mjs --weekly --out=<privat-sti>/seo-uge.md` (eller `--days=28`, `--json`, `--site=<url>`, `--now=<ISO>`) |
| `scripts/check-event-catalog.mjs` | Tovejs-guard: hvert kaldssted skal stå i §3 og i `KNOWN_EVENTS`/`POSTHOG_ONLY_EVENTS`, og hvert katalognavn skal fyres i koden (døde events fejler, #9081). Kører i CI (`frontend-build`) + preflight | `node scripts/check-event-catalog.mjs` |
| `scripts/sentry-issues.mjs` | Uresolvede prod-fejl uden MCP | `infisical run --env=dev -- node scripts/sentry-issues.mjs --period=24h` |
| `scripts/monday-numbers.mjs` | Ugens tal (`docs/GROWTH_STACK.md`) | ❓ skrives i søster-PR i samme bølge |
| `backend/scripts/snapshot-sprint-metrics.mjs` | Manuelt snapshot af sprint-metrics | Workflowen er `.disabled`, se §6 punkt 9 |
| `backend/scripts/backfill-growth-snapshots.js` | Genskaber historiske `growth_metric_snapshots` | Engangs, ejer-gated |

**GSC-adgang:** servicekonto med Begrænset adgang til GSC-ejendommen og scope `webmasters.readonly`; JSON-nøglen i Infisical som `GSC_SERVICE_ACCOUNT_JSON` (dev/prod). Opsætning kræver ejerens login og mandat. Trin for trin: `docs/runbooks/GSC_SERVICE_ACCOUNT.md`. Rapporter gemmes kun privat, aldrig i GitHub/Actions-artifacts. `--out` afviser Git-mapper og overskrivning. Ugerapporten er rullende syv dage, ikke kalenderuge. Top-queries må aldrig bruges som ejendomstotaler; tomt svar er manglende data.

**Admin-fladen:** `frontend/src/pages/AdminGrowthPage.jsx` (7 faner) mod `GET /api/admin/{metrics, attribution, retention, growth/snapshots, growth/sprint-metrics, growth/customers, growth/nps}` (`backend/routes/api.js:8863-9142`). Alle bag `requireAdmin` med service-role-klienten. 📄

**RPC-adgang:** `get_cohort_retention`, `get_sprint_metrics` og `get_retention_scorecard_activity` er siden 6/9 kun kaldbare af `service_role` ([#4870](https://github.com/NicolaiDolmer/CyclingZone/issues/4870), `database/2026-09-06-4870-revoke-metrics-rpcs.sql`). Kald dem gennem admin-endpointet, ikke fra browseren.

**Roadmap-admin (#6221/#6174):** stats, del-punkt og flag-resync går gennem
`GET /api/admin/roadmap/stats`, `POST /api/admin/roadmap/split` og
`POST /api/admin/roadmap/resync`, alle bag backendens `requireAdmin`.
`roadmap_admin_stats`, `roadmap_split_item` og `roadmap_resync_flags` er
service-only efter `2026-10-06-6221-roadmap-service-rpcs.sql`; browseren har
ingen EXECUTE-adgang, heller ikke med admin-rollen. Drift-scriptets eksisterende
service-kald til resync bevares. Claude applies migrationen efter merge.

**PostHog-MCP:** læs med `read-data-schema` og `execute-sql`. Skriv aldrig event- eller persondata til PostHog fra en session. Insights og dashboards (rene visninger) må oprettes, når et issue beder om det ([#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081)).

**Retention på rå telemetri:** `traffic_events` og `identity_events` slettes efter 180 dage af daglige cron-job (`backend/cron.js`). `identity_events` bærer IP og user agent og er derfor personoplysninger; `traffic_events` er PII-fri, men slettes alligevel.

## 8. Åbne punkter pr. 2026-09-08

| # | Sag | Blokerer |
|---|---|---|
| [#4321](https://github.com/NicolaiDolmer/CyclingZone/issues/4321) / [#9081](https://github.com/NicolaiDolmer/CyclingZone/issues/9081) | PostHog variant A (ejer 6/10) kører i prod med tragt- og D1/D7-dashboard. Rest: søgetekst ved 0 resultater ([#9267](https://github.com/NicolaiDolmer/CyclingZone/issues/9267)) | Produkt-funnels |
| [#3797](https://github.com/NicolaiDolmer/CyclingZone/issues/3797) | GSC-service-konto oprettes af ejeren, så `gsc-report.mjs` kan køre | Søgemåling |
| [#5051](https://github.com/NicolaiDolmer/CyclingZone/issues/5051) | LTV-prisdrift 26500 mod 21200 | Troværdige penge-tal i admin |
| [#3453](https://github.com/NicolaiDolmer/CyclingZone/issues/3453) | `/admin/growth` opdateres ikke automatisk | Tillid til dashboardet |
| [#4811](https://github.com/NicolaiDolmer/CyclingZone/issues/4811) | `browser_language` dækker kun nye signups | Sprogprioritering |
| [#1407](https://github.com/NicolaiDolmer/CyclingZone/issues/1407) | GA4 Enhanced Measurement bekræftes af ejeren | Alle GA4-pageview-tal |
| [#1369](https://github.com/NicolaiDolmer/CyclingZone/issues/1369) | CRO-loop: måling til beslutning til ændring til måling | Systematisk forbedring |
| Uden issue | Vercel Web Analytics 404 | Sidevisninger uden GA4 |

## 9. Faldgruber, kort liste

1. **`player_events` alene er ikke aktivitet.** Den er samtykke-gatet og undertæller med 27 %.
2. **Clarity er ikke en tælling.** 115 gange for højt er målt. Brug den til friktion, aldrig til "hvor mange".
3. **De to D7 er ikke det samme tal.** Kohorte-D7 er gaten, rullende D7 er en sanity-check.
4. **En gate er ikke et signal.** At forhindre et SDK i at loade fortæller ikke SDK'et hvad brugeren valgte. Det kostede uger på Clarity.
5. **GA4's SPA-pageviews hænger på en admin-toggle**, ikke på kode. Ingen fejl vises hvis den står forkert.
6. **`count(*)` på `teams` er ikke antal managere.** Én manager kan have to hold. Brug `count(DISTINCT user_id)`.
7. **Hardkod aldrig et MRR- eller brugertal i en doc.** SSOT'en bærer formlen; kilden bærer tallet. Tre docs stod med tre forskellige MRR-tal 8/9.
8. **Et nyt event uden en række i §3 er usynligt for alle andre end den der skrev det.** Guarden findes netop derfor.
9. **Sammenlign aldrig GA4 og GSC 1:1.** Forskellige målemetoder, bots og samtykke-gate. Uenigheden er forventet.
10. **Slet aldrig TXT-recorden der verificerer GSC-domæne-property'en** (`docs/seo/2026-06-21-seo-ownership.md` §6). Google gen-tjekker den løbende, og data holder op med at opdatere.

## 10. Drift-tjek

```bash
node scripts/check-event-catalog.mjs
```

Fejler hvis et event fyrer i koden uden at stå i §3-tabellen, hvis `KNOWN_EVENTS`/`POSTHOG_ONLY_EVENTS` har et navn der ikke er dokumenteret her, eller hvis et katalognavn ikke fyres nogen steder (dødt event, #9081). Fejler også på events der fyrer og er dokumenteret, men mangler i `KNOWN_EVENTS` (canary-blinde). ✅ Hooket ind i CI (`frontend-build`) og `scripts/preflight-pr.ps1` fra 18/9 ([#5369](https://github.com/NicolaiDolmer/CyclingZone/issues/5369)).

```bash
infisical run --env=dev -- node scripts/gsc-report.mjs --days=28
```

Fejler med exit 2 og en henvisning til runbooken hvis service-kontoen ikke findes endnu.

## 11. Relateret

- `docs/GROWTH_STACK.md` (mandagstal, UTM-konvention, kanaler) ❓ søster-PR
- `docs/EMAIL_STACK.md` (mailtyper, gates, samtykke-hjemmel pr. type) ❓ søster-PR
- `docs/BILLING_STACK.md` (Alunta, Stripe, Dinero, priser)
- `docs/SURVEY_SYSTEM.md` §5-6 (spørgeskema-analyse og eligible-population)
- `docs/clarity/README.md` (ugentlig Clarity-review, self-referral-filtrering, bot-håndtering)
- `docs/seo/2026-06-21-seo-ownership.md` (GSC-property, DNS-verificering, GA4-admin-checkliste)
- `docs/runbooks/GSC_SERVICE_ACCOUNT.md` (ejer-guide til service-kontoen)
- `docs/audits/business-layer-ssot-research-2026-09-08.md` (research-grundlaget for denne SSOT)
- `docs/audits/launch-cohort-dropoff-2026-09-07.md` (hvorfor aktivitet er en union)
- `.claude/learnings/2026-08-03-clarity-missing-consentv2-signal.md`
