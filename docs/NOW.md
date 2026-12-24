# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.

## Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
>
> **🎯 Next action (24/12 kl. 09):** **Merge nu (ejer-ja):** #9845 (#9808) alene, så #9697, #9830, #9833, #9834, #9819. Efter #9830: `potential_p_params`. **I dag:** tabeller #9329 til beta, når billederne er vist · #8419: fundlisten tømmes før beta · juniorliste til ejeren kl. 15 · Økonomi · samlet generalprøve i aften på endelig main. **25/12:** #8875 formiddag og #8531 før lørdag kl. 17, begge kun ved helt grøn G11 og G12 · #9796 for alle inden kl. 12 · go/no-go kl. 18. **26/12:** frys kl. 15, skifte kl. 17 (#9258). **27/12:** #9784, #9666, #9686, #9824, Deltag slukket (#9774, #9792, #9811 én ad gangen), #8810-tekst før kl. 14. **28/12:** første løb kl. 11; løbskoden er låst til da, så #9685, #9651, #9719; Node (#9040) om aftenen; spørg om #8545 og #8899. **29/12:** #9615. **30/12:** Deltag (nyt ja). **#9240** efter skiftet. **Januar:** måling, #9789, #9844. Ingen nye PR'er før under 20 åbne, undtagen fejl og sæsonskiftet.
>
> **🤖 Working agent:** Claude (NDolmerPC) er dirigent. Sessioner spørger den primære først.

> **🔴 Træningens realisme-regel (ejer 18/9, låst, #5267):** løbsdag = én dato · ét løb ELLER træning · etapeløb binder til sidste etape · lige mange løbsdage overalt. **140 er LÅST (ejer 15/9); spørg aldrig igen.** Måde B (5 pr. dato). §2c: S4 må laves om, indtil sæsonen er aktiv. **Junior må køre fra 16 (ejer 24/9). Juniorer må stå på U23 (YOUTH_RULES §2); trup-reglen er KUN en øvre grænse (#5794).**
> **🔴 Rating-reglen (17/9):** én rating overalt; synlige ratings falder aldrig uden ejerens vidende; `ratingGolden.5321.json` KUN m. ejer-go.
> **🔔 Push (ejer 5/12, #8784):** rytter først · "Byd igen"/"Åbn auktion" · én selvopdaterende push pr. frist (erstatter #9210) · ikon-tal kun "Skal handles" · stille timer valgfri (22-08) · genvibrér ≥10 min · kun indbakkekortet #9223, målt med #9209. B på pause.
> **🔴 Åbne fund:** #7832 sent hold mister træningsdato (ingen efterbetaling, ejer 12/11) · #6490 aftenspids · #7139 ranglisten halter · #6504 frigivelse. **📊 Triage:** `infisical run --env=dev --silent -- node scripts/sentry-issues.mjs --period=24h`.

## Senest leveret
- **24/12** · Første træning kl. 24 kørt fejlfrit for alle hold (#9588, #9704). · I nat: #9840 `3a812bf5c` og #9848 `5eb7023d9` planlægning (slukket) · #9842 `42d59e5e9` løbscenter (slukket) · #9790 `f406e7e17` endagsløb · #9849 `3dc1718be` UI-sammenligning · #9847, #9838, #9841, #9831.
- **23/12** · Seniorkalenderen for sæson 7 er skrevet: 355 løb, 999 etaper, 11 grupper (#9431). Junior og U23 mangler (#9164). · Tændt: træning kl. 24, #9545, genveje for alle (#6915). · Slukket: #9762, #9804, #9739, #9696.
## Standing context (forever-relaunch)

- **Liga:** pyramide 1/2/4/4 fra S4 (ejer 24/9: D3+D4 samles ved skiftet, script #5669). **Styrke straffes ALDRIG; balance = struktur** (ejer 4/8).
- **Overlap intended**; 1 rytter = 1 løb pr. **løbsdag** (#4209). Pension: afsluttet sæsons alder (`riderSeasonAge.js`, S3=2028). Akademi-nedrykning følger truppens aldersgrænse (#5547). **Graduation Day ved 23** (live 15/9).
- **Race engine:** ÉN v4 (`backend/lib/engine/v4`), flag `race_engine_v4` ON; v4 kører officielle etaper. Kalender-gaten blokerende (#4123 + #5707); `calendarGoldenDiff.mjs` FØR S4-generering.
- **Træning (ejer 15/9, §13.3):** løbsdag som tick; spilleren vælger selv, ellers træner spillet kl. 24.
- **Evner (live):** `teamwork`/`leadership` er data, **ikke i rating-opskriften** (17/9). Lofter `{tactics 55, teamwork 70, leadership 70}`, `aggression` UDE (#5297). Point-flyt (#5268) ejer-gated.
- **Trupper (15/9):** `riders.squad` + `backend/lib/squads.js` live; senior-læserne bruger ÉT delt prædikat (#5396). Loft 30 pr. trup, 60 i klubben (`squads.js`).
- **Forside `/`:** `check-cdn-cache-headers.mjs` før merge. **Priser:** spillere inkl. moms (#5215).
- **Mekanik:** parallelbyg via `wave.js` / `scripts/codex-wave.mjs`; ÉN merge-kø (`scripts/merge-queue.ps1 -Pr "a,b,c"`, aldrig kædede ventere); `mergeStateStatus` FØR vent på CI; commit kun bag guarden (#5094); migrationer via auto-migrate.yml, post-verify STRAKS; workers rører aldrig `docs/NOW.md`; nye frontend-filer = .ts/.tsx; klassifikator-blokeret merge → ejeren kører selv.
