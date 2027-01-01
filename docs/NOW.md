# NOW - Aktuel arbejdsstatus

> **Kompas:** [Living World Doctrine](superpowers/specs/2026-06-08-living-world-product-doctrine-design.md) · **Intention:** [GAME_DESIGN_DOCUMENT.md](GAME_DESIGN_DOCUMENT.md) (D-001–D-057) · **Rækkefølge:** [MASTERPLAN.md](MASTERPLAN.md) · **Områder:** hard rule 30 i AGENTS.md · **Orkestrator v2:** CLAUDE.md + `.claude/workflows/wave.js`.
>
> **Regel (ejer 31/12):** Fakta (hvad der er merget, live eller fejler) skriver hver session selv med det samme, med SHA. Planer, datoer og rækkefølge ændres kun efter ejerens ja.

## Planer (kun efter ejerens ja) · Aktiv styring

> **⏰ Påmind ejeren:** fakturaer (Supabase, Railway inkl. pleasing-spontaneity, Vercel, Alunta 61,25 kr., Stripe, AI) · moms/revisor · sikkerhed #691/#720/#748.
> **🎯 Next action (fra 24/12):** tabeller #9329 · #8419 · Økonomi · #8875 · #9824 · #8810 · #9615 · #9240 · spørg om #8545 og #8899 · #9164, #9431. **Januar:** #9856, #9789, #9844. Ingen nye PR'er før under 20 åbne, undtagen fejl og sæsonskiftet.
> **🤖 Working agent:** Claude (NDolmerPC) er dirigent. Sessioner spørger den primære først.
> **🔴 Træningens realisme-regel (ejer 18/9, låst, #5267):** løbsdag = én dato · ét løb ELLER træning · etapeløb binder til sidste etape · lige mange løbsdage overalt. **140 er LÅST (ejer 15/9); spørg aldrig igen.** Måde B (5 pr. dato). §2c: S4 må laves om, indtil sæsonen er aktiv. **Junior må køre fra 16 (ejer 24/9). Juniorer må stå på U23 (YOUTH_RULES §2); trup-reglen er KUN en øvre grænse (#5794).**
> **🔴 Rating-reglen (17/9):** én rating overalt; synlige ratings falder aldrig uden ejerens vidende; `ratingGolden.5321.json` KUN m. ejer-go.
> **🔔 Push (ejer 5/12, #8784):** rytter først · "Byd igen"/"Åbn auktion" · én selvopdaterende push pr. frist (erstatter #9210) · ikon-tal kun "Skal handles" · stille timer valgfri (22-08) · genvibrér ≥10 min · kun indbakkekortet #9223, målt med #9209. B på pause.
> **🔴 Åbne fund:** #6490 aftenspids. **📊 Triage:** `infisical run --env=dev --silent -- node scripts/sentry-issues.mjs --period=24h`.

## Fakta · Senest leveret
- **31/12** · Live: rytterprofilens top `eb0d41190`, `1f29aed1b` (#8281) · løn og sæsonslut læser alle hold `b39ab4975` · tabte bud `6b1486958` · fartgrænser pr. side (#9021) · Safari hver nat `a9bea73d0` (#10064). Slukket: Holdets udseende `8ec0e985f`, film `6afe92e65`, motor `735afb893`, `2b491bd9c`.
- **29-30/12** · Live: fortryd i taktik `d609af1a3`, bonusmål `5f5d608f4`, årsmødet `a26239dfa`, stoppede hold `83c88de52`, aldring `ec32aeaad`. Slukket: udbrud og angreb `7eaa595ac`, startopstilling `0ef2901d9`.
- **24-28/12** · Skiftet til sæson 7 kørt 26/12. Tændt: syv tabeller, Løbscenter, auktioner hen over skiftet, gradvis aldring `42c083ffc`, Deltag `19388f156`, planlægningssiden (#8419).
## Standing context (forever-relaunch)

- **Liga:** pyramide 1/2/4/4 fra S4 (ejer 24/9: D3+D4 samles ved skiftet, script #5669). **Styrke straffes ALDRIG; balance = struktur** (ejer 4/8).
- **Overlap intended**; 1 rytter = 1 løb pr. **løbsdag** (#4209). Pension: afsluttet sæsons alder (`riderSeasonAge.js`, S3=2028). Akademi-nedrykning følger truppens aldersgrænse (#5547). **Graduation Day ved 23** (live 15/9).
- **Race engine:** ÉN v4 (`backend/lib/engine/v4`), flag `race_engine_v4` ON; v4 kører officielle etaper. Kalender-gaten blokerende (#4123 + #5707); `calendarGoldenDiff.mjs` FØR S4-generering.
- **Træning (ejer 15/9, §13.3):** løbsdag som tick; spilleren vælger selv, ellers træner spillet kl. 24.
- **Evner (live):** `teamwork`/`leadership` er data, **ikke i rating-opskriften** (17/9). Lofter `{tactics 55, teamwork 70, leadership 70}`, `aggression` UDE (#5297). Point-flyt (#5268) ejer-gated.
- **Trupper (15/9):** `riders.squad` + `backend/lib/squads.js` live; senior-læserne bruger ÉT delt prædikat (#5396). Loft 30 pr. trup, 60 i klubben (`squads.js`).
- **Forside `/`:** `check-cdn-cache-headers.mjs` før merge. **Priser:** spillere inkl. moms (#5215).
- **Mekanik:** parallelbyg via `wave.js` / `scripts/codex-wave.mjs`; ÉN merge-kø (`scripts/merge-queue.ps1 -Pr "a,b,c"`, aldrig kædede ventere); `mergeStateStatus` FØR vent på CI; commit kun bag guarden (#5094); migrationer via auto-migrate.yml, post-verify STRAKS; workers rører aldrig `docs/NOW.md`; nye frontend-filer = .ts/.tsx; klassifikator-blokeret merge → ejeren kører selv.
