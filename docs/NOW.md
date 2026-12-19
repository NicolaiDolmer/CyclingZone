# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.

## Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
>
> **🎯 Next action (18/12):** **Aften 18/12:** smart tilmelding #9307 tændt (on, 4390072, verificér ved næste tilmelding); genveje roadmap-tekst f0bbb4b (main grøn igen); #9480-valg alle A; ejer-merge #9589 #9549 #9548 #9547; spor: Mit hold-hop, #9516 P1, #9388 dry-run. Merget 18/12: #9475 #9506 #9567 #9439 #9546 #9550. Ejer-go i toget: #9438 #9441 #9492 #9507 #9511 #9519 #9537 #9544 #9549 #9551 #9562 #9579; CodeQL #408/#409 = #9528/#9585. #9441+#9562 migration post-merge (Claude); #9511 kun "Prognose"; kl. 24 A m. én besked øverst; TS 7.1/Hotkeys 1.0 tidligst 24/12. 1) #9436 må merges når Codex KLAR + Fable uden fund + prøver grønne. 2) **I dag m. ejeren:** én billedside (#9519/#9520 · #9550 · #9492 · #9475 · #9506) → "merge" pr. PR · #9549 grænsen for balanceret · #9388 · #9474 · Mit hold a-d · #6528 · #5069 · #9535 · slet konto · #8545 · #8855 · S7 "kør" senest 19/12. **Pause til efter 26/12:** #9479 #9523 #9526 #9326. **Mandag 21/12:** #8086 · #9322 · #8331 · #4511/#8712/#720. **Efter 26/12:** #9143 · #9238 · #6923 · #8696 · #8923 · #9133 (B) · #9558.
>
> **🤖 Working agent:** ÉN primær session (NDolmerPC, Opus) styrer alt. Start i `private-handoffs/primaer-2026-12-16/FORTSAET-HER.md`. **Ejer 17/12 (#9470):** højst 6 åbne kladder · design på pc (højst 2-3), test/værktøjer i skyen · Opus bygger, Fable kun store domme · ingen nye sessioner uden ejerens ja. Senere: #9436 (ændres, se #9435).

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
