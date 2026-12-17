# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.

## Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
>
> **🎯 Next action (17/12 aften):** 1) #9521/#9522 afventer ejerens merge-ja; #9510 rettes til grøn; #9517's samlejob gøres krævet efter bevis på docs-, Dependabot- og kode-PR. 2) Kalender S7 (#9432 merget): skrives på ejerens "kør" senest lørdag 19/12; så ungdom #9164. 3) Tabelfundament #9512/#9516, så kladderne én ad gangen (#9329). 4) Under rettelse/kontrol, så ejeren: #9492, #9506/#9507, #9524 før #9511, #9523 før #9479, #9475. 5) #9510 + #9514. **Fredag 18/12: sæsonskiftet designes færdigt (#9472, #9435)**; S7 åbner 26/12. **Taktik (ejer 17/12):** #8355, så #8045, så #7884. Fast kalenderopskrift: #9503. Før skiftet: #9258 · #8931 · #8531 · #9357 · #9390 · backup-prøve. **Design (ejer 17/12):** #9447; "I dag" venter på spillerne (#9173). **Fast ja (#9447/#9469):** side rettet ind efter godkendt regel uden ny tekst merges efter grønne prøver + uafhængig kontrol + daglig liste. Hold: #9388 #9397.
>
> **🤖 Working agent:** ÉN primær session (NDolmerPC, Opus) styrer alt. Start i `private-handoffs/primaer-2026-12-16/FORTSAET-HER.md`. **Ejer 17/12 (#9470):** højst 6 åbne kladder · design på pc (højst 2-3), test/værktøjer i skyen · Opus bygger, Fable kun store domme · ingen nye sessioner uden ejerens ja. Senere: #9436 (ændres, se #9435).

> **🔴 Træningens realisme-regel (ejer 18/9, låst, #5267):** løbsdag = én dato · ét løb ELLER træning · etapeløb binder til sidste etape · lige mange løbsdage overalt. **140 er LÅST (ejer 15/9); spørg aldrig igen.** Måde B (5 pr. dato). §2c: S4 må laves om, indtil sæsonen er aktiv. **Junior må køre fra 16 (ejer 24/9). Juniorer må stå på U23 (YOUTH_RULES §2); trup-reglen er KUN en øvre grænse (#5794).**
> **🔴 Rating-reglen (17/9):** én rating overalt; synlige ratings falder aldrig uden ejerens vidende; `ratingGolden.5321.json` KUN m. ejer-go.
> **🔔 Push (ejer 5/12, #8784):** rytter først · "Byd igen"/"Åbn auktion" · én selvopdaterende push pr. frist (erstatter #9210) · ikon-tal kun "Skal handles" · stille timer valgfri (22-08) · genvibrér ≥10 min · kun indbakkekortet #9223, målt med #9209. B på pause.
> **🔴 Åbne fund:** #7832 sent hold mister træningsdato (ingen efterbetaling, ejer 12/11) · #6490 aftenspids · #7139 ranglisten halter · #6504 frigivelse. **📊 Triage:** `infisical run --env=dev --silent -- node scripts/sentry-issues.mjs --period=24h`.

## Senest leveret
- **17/12** · merget: #9517 `fc430471` (CodeQL på PR'er) · #9513 `93fc6e83` · #9515 · #9487 · #9485 · #9502 · #9481 · #9508 `b5abcbd1` (roadmap i måneder, 7.637, DB verificeret) · #9505 · #9501 · #9498 (7.634) · #9432 (S7-kalender) · #9427 · #9422 `f5114ea7` (SLUKKET, #9357) m.fl., se git-log.
- **16/12** · løbssiden #9340 #9406 #9346 · #9430 (7.632) m.fl.
## Standing context (forever-relaunch)

- **Liga:** pyramide 1/2/4/4 fra S4 (ejer 24/9: D3+D4 samles ved skiftet, script #5669). **Styrke straffes ALDRIG; balance = struktur** (ejer 4/8).
- **Overlap intended**; 1 rytter = 1 løb pr. **løbsdag** (#4209). Pension: afsluttet sæsons alder (`riderSeasonAge.js`, S3=2028). Akademi-nedrykning følger truppens aldersgrænse (#5547). **Graduation Day ved 23** (live 15/9).
- **Race engine:** ÉN v4 (`backend/lib/engine/v4`), flag `race_engine_v4` ON; v4 kører officielle etaper. Kalender-gaten blokerende (#4123 + #5707); `calendarGoldenDiff.mjs` FØR S4-generering.
- **Træning (ejer 15/9, §13.3):** løbsdag som tick, sweep ≥ kl. 20 + knap uden bonus.
- **Evner (live):** `teamwork`/`leadership` er data, **ikke i rating-opskriften** (17/9). Lofter `{tactics 55, teamwork 70, leadership 70}`, `aggression` UDE (#5297). Point-flyt (#5268) ejer-gated.
- **Trupper (15/9):** `riders.squad` + `backend/lib/squads.js` live; senior-læserne bruger ÉT delt prædikat (#5396). Loft 30 pr. trup, 60 i klubben (`squads.js`).
- **Forside `/`:** `check-cdn-cache-headers.mjs` før merge. **Priser:** spillere inkl. moms (#5215).
- **Mekanik:** parallelbyg via `wave.js` / `scripts/codex-wave.mjs`; ÉN merge-kø (`scripts/merge-queue.ps1 -Pr "a,b,c"`, aldrig kædede ventere); `mergeStateStatus` FØR vent på CI; commit kun bag guarden (#5094); migrationer via auto-migrate.yml, post-verify STRAKS; workers rører aldrig `docs/NOW.md`; nye frontend-filer = .ts/.tsx; klassifikator-blokeret merge → ejeren kører selv.
