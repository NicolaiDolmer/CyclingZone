# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.

## Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
>
> **🎯 Next action (21/12 aften):** Merget: tabelpakken #9442-#9446, #9448-#9450 (slukket) · #9523 `d988f2272` · #9526 `98025faaf` (note 7.673) · #9638 · #9657 · #9665 `c81276670` (522-udfald, rullet ud, main grøn). **Kaptajnfejlen:** #9687 merget `3701aa784`, databasen efterkontrolleret. #9682 (`0d73f13ac`) blokeret i nyt Claude-review: hold med afløser kan ikke gemme ordrer fra etape 2, Codex retter. #9685 (`b8dd4023f`): kan merges slukket, må ikke tændes (låserækkefølge), tages efter #9654. #9654, #9666: review rent, venter på ejer-ja (#9666 har en konflikt). #9653 merget `6bd0eb0eb` (kontakt slukket), så #9651 skal rebases og have nyt review. #9686 venter på ejervalg om tekst. Claude-spor: #9692 (telefonpanel #9504, review kører) · #9691 (Aktivitet, sidste prøver) · #9689 (tal i Auktionshistorik, blokeret, rettes) · #9637 (fejl rettet, udvides til alle afgange). Plan for #9431 klar på issuet, ejervalg kl. 7. #9479 på pause til 26/12, #9482 venter på ejeren. **Frister:** 22/12 #9431 kl. 7, #9674 kl. 9, #2840/#9390 kl. 11 · 23/12 #9431 og #8531 · 25/12 #6912 · 26/12 #9258 ved skiftet. PR-kø: #9644.
>
> **🤖 Working agent:** Codex-dirigenten "21.-28. december" fører PR-køen og ejervalg. Claude (NDolmerPC) laver uafhængige reviews og fører Claude-sporene ovenfor. Ejer 17/12 (#9470): Fable kun store domme.

> **🔴 Træningens realisme-regel (ejer 18/9, låst, #5267):** løbsdag = én dato · ét løb ELLER træning · etapeløb binder til sidste etape · lige mange løbsdage overalt. **140 er LÅST (ejer 15/9); spørg aldrig igen.** Måde B (5 pr. dato). §2c: S4 må laves om, indtil sæsonen er aktiv. **Junior må køre fra 16 (ejer 24/9). Juniorer må stå på U23 (YOUTH_RULES §2); trup-reglen er KUN en øvre grænse (#5794).**
> **🔴 Rating-reglen (17/9):** én rating overalt; synlige ratings falder aldrig uden ejerens vidende; `ratingGolden.5321.json` KUN m. ejer-go.
> **🔔 Push (ejer 5/12, #8784):** rytter først · "Byd igen"/"Åbn auktion" · én selvopdaterende push pr. frist (erstatter #9210) · ikon-tal kun "Skal handles" · stille timer valgfri (22-08) · genvibrér ≥10 min · kun indbakkekortet #9223, målt med #9209. B på pause.
> **🔴 Åbne fund:** #7832 sent hold mister træningsdato (ingen efterbetaling, ejer 12/11) · #6490 aftenspids · #7139 ranglisten halter · #6504 frigivelse. **📊 Triage:** `infisical run --env=dev --silent -- node scripts/sentry-issues.mjs --period=24h`.

## Senest leveret
- **21/12** · #9526 `98025faaf` prognose og balance efter skiftet følger motoren (#8966). Endnu ikke tjekket i spillet.
- **18/12** · merget: #9533 `5e876b1c` · #9536 · #9534 `b02f8534`. Lukket: #9341 #9334 (erstattet af #9550/#9553).
## Standing context (forever-relaunch)

- **Liga:** pyramide 1/2/4/4 fra S4 (ejer 24/9: D3+D4 samles ved skiftet, script #5669). **Styrke straffes ALDRIG; balance = struktur** (ejer 4/8).
- **Overlap intended**; 1 rytter = 1 løb pr. **løbsdag** (#4209). Pension: afsluttet sæsons alder (`riderSeasonAge.js`, S3=2028). Akademi-nedrykning følger truppens aldersgrænse (#5547). **Graduation Day ved 23** (live 15/9).
- **Race engine:** ÉN v4 (`backend/lib/engine/v4`), flag `race_engine_v4` ON; v4 kører officielle etaper. Kalender-gaten blokerende (#4123 + #5707); `calendarGoldenDiff.mjs` FØR S4-generering.
- **Træning (ejer 15/9, §13.3):** løbsdag som tick, sweep ≥ kl. 20 + knap uden bonus.
- **Evner (live):** `teamwork`/`leadership` er data, **ikke i rating-opskriften** (17/9). Lofter `{tactics 55, teamwork 70, leadership 70}`, `aggression` UDE (#5297). Point-flyt (#5268) ejer-gated.
- **Trupper (15/9):** `riders.squad` + `backend/lib/squads.js` live; senior-læserne bruger ÉT delt prædikat (#5396). Loft 30 pr. trup, 60 i klubben (`squads.js`).
- **Forside `/`:** `check-cdn-cache-headers.mjs` før merge. **Priser:** spillere inkl. moms (#5215).
- **Mekanik:** parallelbyg via `wave.js` / `scripts/codex-wave.mjs`; ÉN merge-kø (`scripts/merge-queue.ps1 -Pr "a,b,c"`, aldrig kædede ventere); `mergeStateStatus` FØR vent på CI; commit kun bag guarden (#5094); migrationer via auto-migrate.yml, post-verify STRAKS; workers rører aldrig `docs/NOW.md`; nye frontend-filer = .ts/.tsx; klassifikator-blokeret merge → ejeren kører selv.
