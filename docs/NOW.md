# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.

## Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
>
> **🎯 Next action (22/12 kl. 19):** **Live i dag:** #9705 `2d9cbc11d` (tjek dagslukningen efter kl. 20) · #9715 `f9287af48` · #9682 · #9694 · #9689. **Merge-sessionen fører køen (ejer-ja):** #9742, #9696 (slukket), #9721, #9747 (generalprøve, frist 23/12 kl. 18), #9739 og #9740 (slukket); #9717, #9698 og #9744 følger. **Gør det begyndte færdigt før nyt; mål CPU/RAM/SSD før ny opgave.** **#8810:** potentialet ligger stille, prognosen er det dynamiske tal; 30+ får rettet tal; live før søndag 27/12, prøvetal vises først. **#8531:** gradvis aldring er fast regel også fra S8; særskilt ja før tænding. **#8698:** IBM Plex Sans bygges; ja før live. **#9704/#9588:** træning og skifte skilles ad; kl. 24 tændes 23/12 før kl. 20, hvis grønt. **Efter 26/12:** #7964. **#9580** efter #9717. **#9734:** mailen gennemgås med ejeren efter skiftet. **Frister:** 22/12 #9431 · 23/12 generalprøve · 24/12 #8531 · 25/12 #6912 · 26/12 kl. 17 #9258. Codex: #9685, #9666/#9686, #9651, #9693; #9479 på pause til 26/12. PR-kø: #9644.
>
> **🤖 Working agent:** Claude (NDolmerPC) er dirigent; bølge og fem spor kører. Codex fører sine egne PR'er.

> **🔴 Træningens realisme-regel (ejer 18/9, låst, #5267):** løbsdag = én dato · ét løb ELLER træning · etapeløb binder til sidste etape · lige mange løbsdage overalt. **140 er LÅST (ejer 15/9); spørg aldrig igen.** Måde B (5 pr. dato). §2c: S4 må laves om, indtil sæsonen er aktiv. **Junior må køre fra 16 (ejer 24/9). Juniorer må stå på U23 (YOUTH_RULES §2); trup-reglen er KUN en øvre grænse (#5794).**
> **🔴 Rating-reglen (17/9):** én rating overalt; synlige ratings falder aldrig uden ejerens vidende; `ratingGolden.5321.json` KUN m. ejer-go.
> **🔔 Push (ejer 5/12, #8784):** rytter først · "Byd igen"/"Åbn auktion" · én selvopdaterende push pr. frist (erstatter #9210) · ikon-tal kun "Skal handles" · stille timer valgfri (22-08) · genvibrér ≥10 min · kun indbakkekortet #9223, målt med #9209. B på pause.
> **🔴 Åbne fund:** #7832 sent hold mister træningsdato (ingen efterbetaling, ejer 12/11) · #6490 aftenspids · #7139 ranglisten halter · #6504 frigivelse. **📊 Triage:** `infisical run --env=dev --silent -- node scripts/sentry-issues.mjs --period=24h`.

## Senest leveret
- **22/12** · #9714 `fac6b6148` bonusmål i rigtig sæson (#9702) · #9716 `70da8ebf8` fem småfejl · #9738 `f49f0388a` lettere prøver (#9303) · #9712 `68f162047` låst rytter bliver til dagens løb (#9499) · #9741 `317307b96` divisionsnavne · #9482 `ae024a6f8` pausemail (#8681 åben) · #9743 `a5a928437` let plads.
- **22/12** · 7.681 `e22e1653c` 197 manglende afgange i rytternes historik (#9634), live. **21/12** · #9526 `98025faaf` prognose efter skiftet (#8966), ikke tjekket i spillet.
## Standing context (forever-relaunch)

- **Liga:** pyramide 1/2/4/4 fra S4 (ejer 24/9: D3+D4 samles ved skiftet, script #5669). **Styrke straffes ALDRIG; balance = struktur** (ejer 4/8).
- **Overlap intended**; 1 rytter = 1 løb pr. **løbsdag** (#4209). Pension: afsluttet sæsons alder (`riderSeasonAge.js`, S3=2028). Akademi-nedrykning følger truppens aldersgrænse (#5547). **Graduation Day ved 23** (live 15/9).
- **Race engine:** ÉN v4 (`backend/lib/engine/v4`), flag `race_engine_v4` ON; v4 kører officielle etaper. Kalender-gaten blokerende (#4123 + #5707); `calendarGoldenDiff.mjs` FØR S4-generering.
- **Træning (ejer 15/9, §13.3):** løbsdag som tick, sweep ≥ kl. 20 + knap uden bonus.
- **Evner (live):** `teamwork`/`leadership` er data, **ikke i rating-opskriften** (17/9). Lofter `{tactics 55, teamwork 70, leadership 70}`, `aggression` UDE (#5297). Point-flyt (#5268) ejer-gated.
- **Trupper (15/9):** `riders.squad` + `backend/lib/squads.js` live; senior-læserne bruger ÉT delt prædikat (#5396). Loft 30 pr. trup, 60 i klubben (`squads.js`).
- **Forside `/`:** `check-cdn-cache-headers.mjs` før merge. **Priser:** spillere inkl. moms (#5215).
- **Mekanik:** parallelbyg via `wave.js` / `scripts/codex-wave.mjs`; ÉN merge-kø (`scripts/merge-queue.ps1 -Pr "a,b,c"`, aldrig kædede ventere); `mergeStateStatus` FØR vent på CI; commit kun bag guarden (#5094); migrationer via auto-migrate.yml, post-verify STRAKS; workers rører aldrig `docs/NOW.md`; nye frontend-filer = .ts/.tsx; klassifikator-blokeret merge → ejeren kører selv.
