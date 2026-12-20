# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.

## Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
>
> **🎯 Next action (20/12 aften):** Merget 20/12: #9569 #9509 #9602 #9604 #9606 #9610 #9611 #9605 (tog-dom) #9571+#9572 (kl. 24-træning, slukket) #9620 (gitleaks på stablede PR'er). Merget aften: #9579 4a294f4dc (sidste kl. 24-del) · #9608 3eace688c (saldojustering). Ny primær session på NDolmerPC efter genstart; ugeplan ejer-godkendt 20/12 i OneDrive plan-tavle/2026-12-20-primaer-session-prompt.md. I toget med markør: #9607 (auktion må ikke falde, slukket; efter merge: verificér migration, spørg ejer om reparation af 16 rækker + tænding senest 25/12) #9613 (rytterspor, slukket) #9608 (admin-beløbskontrol). **Spørg ejer 21/12:** #9609 bestyrelseskort (billede vist, svar "Spørg mig i morgen"). Codex-bølge (8 spor, gpt-6.3-astra) venter på ejerens TTY-bekræftelse af bølgelås a221c29c. Vercel CDN-alarm 20/12 = ugentlig søndags-Lighthouse fra Google samtidig med Ahrefs site-audit (6/12, 13/12, 20/12), harmløs. Ejer-valg 20/12 (#5113): 6 trøjemønstre, fast palet 24 farver (billede før byg), sponsor bryst+ærmer, holdet vælger briller, trøje fra livery; tracker A/B/C spørg senere. **Mandag 21/12:** S7-kalender A/B (#9431) · testkonto · #9543 del B · #7964 · #9482 · #8086 · #9322 · #8331.
>
> **🤖 Working agent:** Ingen aktiv session (dirigent NDolmerPC 20/12 nat; spor kører selv: codex-nat, tracker-25d, visuals-guide). Ejer 17/12 (#9470): Opus bygger, Fable kun store domme.

> **🔴 Træningens realisme-regel (ejer 18/9, låst, #5267):** løbsdag = én dato · ét løb ELLER træning · etapeløb binder til sidste etape · lige mange løbsdage overalt. **140 er LÅST (ejer 15/9); spørg aldrig igen.** Måde B (5 pr. dato). §2c: S4 må laves om, indtil sæsonen er aktiv. **Junior må køre fra 16 (ejer 24/9). Juniorer må stå på U23 (YOUTH_RULES §2); trup-reglen er KUN en øvre grænse (#5794).**
> **🔴 Rating-reglen (17/9):** én rating overalt; synlige ratings falder aldrig uden ejerens vidende; `ratingGolden.5321.json` KUN m. ejer-go.
> **🔔 Push (ejer 5/12, #8784):** rytter først · "Byd igen"/"Åbn auktion" · én selvopdaterende push pr. frist (erstatter #9210) · ikon-tal kun "Skal handles" · stille timer valgfri (22-08) · genvibrér ≥10 min · kun indbakkekortet #9223, målt med #9209. B på pause.
> **🔴 Åbne fund:** #7832 sent hold mister træningsdato (ingen efterbetaling, ejer 12/11) · #6490 aftenspids · #7139 ranglisten halter · #6504 frigivelse. **📊 Triage:** `infisical run --env=dev --silent -- node scripts/sentry-issues.mjs --period=24h`.

## Senest leveret
- **18/12** · merget: #9533 `5e876b1c` · #9536 · #9534 `b02f8534`. Lukket: #9341 #9334 (erstattet af #9550/#9553).
- **17/12** · merget: #9510 #9517 #9513 #9508 #9498 #9432 #9422 #9476 m.fl., se git-log.
## Standing context (forever-relaunch)

- **Liga:** pyramide 1/2/4/4 fra S4 (ejer 24/9: D3+D4 samles ved skiftet, script #5669). **Styrke straffes ALDRIG; balance = struktur** (ejer 4/8).
- **Overlap intended**; 1 rytter = 1 løb pr. **løbsdag** (#4209). Pension: afsluttet sæsons alder (`riderSeasonAge.js`, S3=2028). Akademi-nedrykning følger truppens aldersgrænse (#5547). **Graduation Day ved 23** (live 15/9).
- **Race engine:** ÉN v4 (`backend/lib/engine/v4`), flag `race_engine_v4` ON; v4 kører officielle etaper. Kalender-gaten blokerende (#4123 + #5707); `calendarGoldenDiff.mjs` FØR S4-generering.
- **Træning (ejer 15/9, §13.3):** løbsdag som tick, sweep ≥ kl. 20 + knap uden bonus.
- **Evner (live):** `teamwork`/`leadership` er data, **ikke i rating-opskriften** (17/9). Lofter `{tactics 55, teamwork 70, leadership 70}`, `aggression` UDE (#5297). Point-flyt (#5268) ejer-gated.
- **Trupper (15/9):** `riders.squad` + `backend/lib/squads.js` live; senior-læserne bruger ÉT delt prædikat (#5396). Loft 30 pr. trup, 60 i klubben (`squads.js`).
- **Forside `/`:** `check-cdn-cache-headers.mjs` før merge. **Priser:** spillere inkl. moms (#5215).
- **Mekanik:** parallelbyg via `wave.js` / `scripts/codex-wave.mjs`; ÉN merge-kø (`scripts/merge-queue.ps1 -Pr "a,b,c"`, aldrig kædede ventere); `mergeStateStatus` FØR vent på CI; commit kun bag guarden (#5094); migrationer via auto-migrate.yml, post-verify STRAKS; workers rører aldrig `docs/NOW.md`; nye frontend-filer = .ts/.tsx; klassifikator-blokeret merge → ejeren kører selv.
