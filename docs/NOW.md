# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.

## Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
>
> **🎯 Next action (22/12 kl. 23):** **Merge-køen (ejer-ja):** #9742, #9750, #9746, #9757; slukket: #9739, #9696, #9759, #9720, #9698, #9697, #9719; #9703 når den er grøn. **Kalender S7** skrives, når G5 er grøn (#9431). **Gør det begyndte færdigt før nyt; mål CPU/RAM/SSD før ny opgave.** **#8810:** potentialet ligger stille, prognosen er det dynamiske tal; 30+ får rettet tal; live før søndag 27/12, vis prøvetal først. **#8531:** gradvis aldring er fast regel også fra S8; ja før tænding. **#9545:** ejer-ja, tændes før skiftet, senest 25/12, når hullet er lukket. **#8931:** kun startklare hold har plads. **#5115:** egen sponsor nu, sponsor to senere; briller B; efter skiftet. **#8698:** IBM Plex Sans; ja før live. **#9704/#9588:** træning og skifte skilles ad; kl. 24 kræver nyt ja 23/12, før 19.55. **Efter 26/12:** #7964, #9734 (mailen). **#9580** kan tages. **Frister:** 23/12 kl. 18 generalprøve · 24/12 #8531 · 25/12 #6912 · 26/12 kl. 17 #9258. Codex: #9685, #9666/#9686, #9651, #9693, #9479.
>
> **🤖 Working agent:** Claude (NDolmerPC) er dirigent; bølge og spor kører. Codex fører sine egne PR'er.

> **🔴 Træningens realisme-regel (ejer 18/9, låst, #5267):** løbsdag = én dato · ét løb ELLER træning · etapeløb binder til sidste etape · lige mange løbsdage overalt. **140 er LÅST (ejer 15/9); spørg aldrig igen.** Måde B (5 pr. dato). §2c: S4 må laves om, indtil sæsonen er aktiv. **Junior må køre fra 16 (ejer 24/9). Juniorer må stå på U23 (YOUTH_RULES §2); trup-reglen er KUN en øvre grænse (#5794).**
> **🔴 Rating-reglen (17/9):** én rating overalt; synlige ratings falder aldrig uden ejerens vidende; `ratingGolden.5321.json` KUN m. ejer-go.
> **🔔 Push (ejer 5/12, #8784):** rytter først · "Byd igen"/"Åbn auktion" · én selvopdaterende push pr. frist (erstatter #9210) · ikon-tal kun "Skal handles" · stille timer valgfri (22-08) · genvibrér ≥10 min · kun indbakkekortet #9223, målt med #9209. B på pause.
> **🔴 Åbne fund:** #7832 sent hold mister træningsdato (ingen efterbetaling, ejer 12/11) · #6490 aftenspids · #7139 ranglisten halter · #6504 frigivelse. **📊 Triage:** `infisical run --env=dev --silent -- node scripts/sentry-issues.mjs --period=24h`.

## Senest leveret
- **22/12** · slukket: #9740 `9af9b820c` gradvis aldring · #9722 `441dca34c` træning kl. 24. · 7.684: #9749 `19f2a89a7` bonustilbud skjult under skiftet · #9745 `899ca4187` sidste sæsons bonus væk.
- **22/12** · 7.683: #9721 `80384d279` kalender S7 kender grupperne · #9717 `81d8a3e19` søgbart land · #9747 `fe64e1439` generalprøve. · 7.682: #9714 `fac6b6148` · #9716 `70da8ebf8` · #9712 `68f162047` · #9741 `317307b96` · #9482 `ae024a6f8` (#8681 åben).
## Standing context (forever-relaunch)

- **Liga:** pyramide 1/2/4/4 fra S4 (ejer 24/9: D3+D4 samles ved skiftet, script #5669). **Styrke straffes ALDRIG; balance = struktur** (ejer 4/8).
- **Overlap intended**; 1 rytter = 1 løb pr. **løbsdag** (#4209). Pension: afsluttet sæsons alder (`riderSeasonAge.js`, S3=2028). Akademi-nedrykning følger truppens aldersgrænse (#5547). **Graduation Day ved 23** (live 15/9).
- **Race engine:** ÉN v4 (`backend/lib/engine/v4`), flag `race_engine_v4` ON; v4 kører officielle etaper. Kalender-gaten blokerende (#4123 + #5707); `calendarGoldenDiff.mjs` FØR S4-generering.
- **Træning (ejer 15/9, §13.3):** løbsdag som tick, sweep ≥ kl. 20 + knap uden bonus.
- **Evner (live):** `teamwork`/`leadership` er data, **ikke i rating-opskriften** (17/9). Lofter `{tactics 55, teamwork 70, leadership 70}`, `aggression` UDE (#5297). Point-flyt (#5268) ejer-gated.
- **Trupper (15/9):** `riders.squad` + `backend/lib/squads.js` live; senior-læserne bruger ÉT delt prædikat (#5396). Loft 30 pr. trup, 60 i klubben (`squads.js`).
- **Forside `/`:** `check-cdn-cache-headers.mjs` før merge. **Priser:** spillere inkl. moms (#5215).
- **Mekanik:** parallelbyg via `wave.js` / `scripts/codex-wave.mjs`; ÉN merge-kø (`scripts/merge-queue.ps1 -Pr "a,b,c"`, aldrig kædede ventere); `mergeStateStatus` FØR vent på CI; commit kun bag guarden (#5094); migrationer via auto-migrate.yml, post-verify STRAKS; workers rører aldrig `docs/NOW.md`; nye frontend-filer = .ts/.tsx; klassifikator-blokeret merge → ejeren kører selv.
